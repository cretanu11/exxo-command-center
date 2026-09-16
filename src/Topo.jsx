import React, { useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import {
  BadgeCheck,
  Bot,
  Camera,
  CheckCircle,
  ClipboardCheck,
  Download,
  FileArchive,
  FileCheck2,
  FileUp,
  Layers3,
  LocateFixed,
  MapPinned,
  MessageSquareText,
  Route,
  RefreshCw,
  Ruler,
  ShieldAlert,
  SlidersHorizontal,
  TriangleAlert,
  UploadCloud,
  Waypoints,
  CloudRain,
  Share2,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { queueTopoPush } from "./offlineQueue.js";
import { nearestAsset } from "./geo.js";
import "maplibre-gl/dist/maplibre-gl.css";
import "./topo.css";
const Twin = React.lazy(() => import("./Twin.jsx"));

maplibregl.setWorkerUrl(maplibreWorkerUrl);

const empty = {
  points: [],
  imports: [],
  geometries: [],
  assets: [],
  segments: [],
  executedSegments: [],
  duplicates: [],
  packages: [],
  rules: null,
};
function statusText(s) {
  return s === "validated" ? "Validat" : "De verificat";
}
// Cât coboară radierul la fiecare 6 m, la panta dată (%) — reper rapid
// pentru verificat șanțul din 6 în 6 m fără calculator la fața locului.
function dropPer6m(slopePercent) {
  return (Number(slopePercent) * 6).toFixed(1);
}
function assetStatusText(status) {
  return (
    {
      from_dxf: "Proiectat · DXF",
      in_progress: "În execuție",
      executed: "Executat",
      validated: "Validat topo",
    }[status] || "Proiectat · DXF"
  );
}
const layerTypes = {
  menajera: { label: "Canalizare menajeră", color: "#ff922b" },
  pluviala: { label: "Canalizare pluvială", color: "#3b9dff" },
  apa: { label: "Apă", color: "#21cbd3" },
  drum: { label: "Drum", color: "#d2dae1" },
  topo: { label: "Topo", color: "#a7b0ba" },
  proiectat: { label: "Alte rețele proiectate", color: "#d84cff" },
  racord: { label: "Racorduri guri de scurgere", color: "#9ad0ff" },
};
const overlayTypes = {
  planificat: { label: "Tronsoane planificate", color: "#f9bb36" },
  executat: { label: "Tronsoane executate", color: "#42d88b" },
};
function categoryFor(layer = "") {
  if (/pluvial/i.test(layer)) return "pluviala";
  if (/menaj|canalizare|canal/i.test(layer)) return "menajera";
  if (/apa|water/i.test(layer)) return "apa";
  if (/drum|aliniament|axe/i.test(layer)) return "drum";
  if (/topo|bndy/i.test(layer)) return "topo";
  return "proiectat";
}
function lineLength(coords = []) {
  let meters = 0;
  for (let i = 1; i < coords.length; i++) {
    const [a, b] = [coords[i - 1], coords[i]],
      lat = ((a[1] + b[1]) / 2) * (Math.PI / 180),
      dx = (b[0] - a[0]) * 111320 * Math.cos(lat),
      dy = (b[1] - a[1]) * 110540;
    meters += Math.hypot(dx, dy);
  }
  return meters;
}
function extendGeometryBounds(bounds, coordinates) {
  if (!Array.isArray(coordinates)) return;
  if (typeof coordinates[0] === "number") bounds.extend(coordinates);
  else coordinates.forEach((item) => extendGeometryBounds(bounds, item));
}
function fitFeatureCollection(map, collection) {
  const bounds = new maplibregl.LngLatBounds();
  for (const feature of collection.features || [])
    extendGeometryBounds(bounds, feature.geometry?.coordinates);
  if (bounds.isEmpty()) return false;
  map.fitBounds(bounds, { padding: 48, maxZoom: 16.5, duration: 0 });
  return true;
}
const BASE_TILES = {
  night:
    "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
  day: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
};
function TopoMap({
  data,
  visibleLayers,
  assets,
  selectedAsset,
  onSelectAsset,
  onSelectSegment,
  satellite,
  playDate,
  playing,
  radar,
  theme = "night",
  weather,
}) {
  const el = useRef(null),
    mapRef = useRef(null),
    radarRef = useRef(radar),
    [weatherOpen, setWeatherOpen] = useState(false);
  radarRef.current = radar;
  const geo = useMemo(
    () => ({
      type: "FeatureCollection",
      features: [
        ...data.points.map((p) => ({
          type: "Feature",
          id: p.id,
          properties: {
            id: p.id,
            code: p.point_code,
            status: p.status,
            warning: p.warning,
            type: p.object_type,
          },
          geometry: { type: "Point", coordinates: [p.lon, p.lat] },
        })),
        ...data.geometries
          .filter((g) => visibleLayers[categoryFor(g.name)])
          .map((g) => ({
            ...g.geojson,
            properties: {
              ...g.geojson.properties,
              category: categoryFor(g.name),
            },
          })),
        ...assets.map((asset) => ({
          type: "Feature",
          id: `asset-${asset.id}`,
          properties: {
            assetCode: asset.code,
            assetId: asset.id,
            code: asset.code,
            kind: "asset",
            assetStatus:
              playDate &&
              (data.segments || []).some(
                (segment) =>
                  (segment.from_asset_id === asset.id ||
                    segment.to_asset_id === asset.id) &&
                  (segment.status === "executed" ||
                    segment.status === "validated") &&
                  (!segment.executed_at ||
                    new Date(segment.executed_at) <= new Date(playDate)),
              )
                ? "executed"
                : asset.status,
            duplicate: (data.duplicates || []).some(
              (item) => item.code === asset.code,
            ),
          },
          geometry: { type: "Point", coordinates: [asset.lon, asset.lat] },
        })),
        ...(data.segments || [])
          .filter((segment) => {
            const category = segment.category || categoryFor(segment.layer);
            if (!visibleLayers[category]) return false;
            const executedNow =
              (segment.status === "executed" ||
                segment.status === "validated") &&
              (!playDate ||
                !segment.executed_at ||
                new Date(segment.executed_at) <= new Date(playDate));
            if (executedNow) return visibleLayers.executat;
            return visibleLayers.planificat;
          })
          .map((segment) => ({
            ...segment.geojson,
            properties: {
              ...segment.geojson.properties,
              kind: "segment",
              segmentId: segment.id,
              from: segment.from_code,
              to: segment.to_code,
              role:
                (segment.status === "executed" ||
                  segment.status === "validated") &&
                (!playDate ||
                  !segment.executed_at ||
                  new Date(segment.executed_at) <= new Date(playDate))
                  ? "executed"
                  : "planned",
              category: segment.category || categoryFor(segment.layer),
            },
          })),
      ],
    }),
    [data, visibleLayers, assets, playDate],
  );
  const latestGeoRef = useRef(geo),
    fittedRef = useRef(false);
  latestGeoRef.current = geo;
  useEffect(() => {
    if (mapRef.current) return;
    const map = new maplibregl.Map({
      container: el.current,
      center: [25.4849, 44.5162],
      zoom: 15.2,
      minZoom: 6,
      maxZoom: 18,
      attributionControl: false,
      style: {
        version: 8,
        glyphs: "https://fonts.openmaptiles.org/{fontstack}/{range}.pbf",
        sources: {
          osm: {
            type: "raster",
            tiles: [BASE_TILES[theme] || BASE_TILES.night],
            tileSize: 256,
            // Dark Gray returnează tile-ul-placeholder „Map data not yet
            // available” peste nivelul 16. MapLibre face overscaling din
            // ultimul nivel nativ, păstrând harta vizibilă la zoom 17–18.
            maxzoom: theme === "night" ? 16 : 19,
            attribution: "Esri, OpenStreetMap",
          },
          satellite: {
            type: "raster",
            tiles: [
              "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
            ],
            tileSize: 256,
            maxzoom: 18,
            attribution: "Esri World Imagery",
          },
          radar: {
            type: "raster",
            tiles: [
              "https://tilecache.rainviewer.com/v2/radar/0/256/{z}/{x}/{y}/2/1_1.png",
            ],
            tileSize: 256,
            maxzoom: 7,
            minzoom: 0,
            attribution: "RainViewer",
          },
        },
        layers: [
          {
            id: "base",
            type: "raster",
            source: "osm",
          },
          {
            id: "satellite",
            type: "raster",
            source: "satellite",
            layout: { visibility: "none" },
          },
          {
            id: "radar",
            type: "raster",
            source: "radar",
            paint: { "raster-opacity": 0.55, "raster-resampling": "linear" },
            layout: { visibility: "none" },
          },
        ],
      },
    });
    map.addControl(
      new maplibregl.NavigationControl({ showCompass: false }),
      "top-right",
    );
    map.addControl(
      new maplibregl.GeolocateControl({
        positionOptions: { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
        trackUserLocation: true,
        showAccuracyCircle: true,
        fitBoundsOptions: { maxZoom: 18 },
      }),
      "top-right",
    );
    map.on("load", () => {
      const latestGeo = latestGeoRef.current;
      map.addSource("survey", { type: "geojson", data: latestGeo });
      map.addLayer({
        id: "survey-lines",
        type: "line",
        source: "survey",
        filter: ["==", ["geometry-type"], "LineString"],
        paint: {
          "line-color": [
            "match",
            ["get", "category"],
            "menajera",
            "#ff922b",
            "pluviala",
            "#3b9dff",
            "racord",
            "#9ad0ff",
            "apa",
            "#21cbd3",
            "drum",
            "#d2dae1",
            "topo",
            "#a7b0ba",
            "#d84cff",
          ],
          "line-width": ["case", ["==", ["get", "category"], "drum"], 1.2, 3.5],
          "line-opacity": [
            "case",
            ["==", ["get", "category"], "topo"],
            0.35,
            0.45,
          ],
        },
      });
      map.addLayer({
        id: "planned-segments",
        type: "line",
        source: "survey",
        filter: ["==", ["get", "role"], "planned"],
        paint: {
          "line-color": "#f9bb36",
          "line-width": 4,
          "line-dasharray": [1.6, 1.4],
          "line-opacity": 0.95,
        },
      });
      map.addLayer({
        id: "executed-segments",
        type: "line",
        source: "survey",
        filter: ["==", ["get", "role"], "executed"],
        paint: {
          "line-color": "#42d88b",
          "line-width": 5.5,
          "line-opacity": 0.96,
        },
      });
      map.addLayer({
        id: "survey-points",
        type: "circle",
        source: "survey",
        filter: ["==", ["geometry-type"], "Point"],
        paint: {
          "circle-radius": ["case", ["==", ["get", "kind"], "asset"], 7, 6],
          "circle-color": [
            "case",
            ["==", ["get", "assetStatus"], "executed"],
            "#42d88b",
            ["==", ["get", "assetStatus"], "validated"],
            "#21cbd3",
            ["==", ["get", "kind"], "asset"],
            "#f9bb36",
            "#42d88b",
          ],
          "circle-stroke-color": "#081016",
          "circle-stroke-width": 3,
        },
      });
      map.addLayer({
        id: "survey-labels",
        type: "symbol",
        source: "survey",
        filter: ["==", ["geometry-type"], "Point"],
        layout: {
          "text-field": ["get", "code"],
          "text-font": ["Open Sans Regular"],
          "text-size": 12,
          "text-offset": [0, 1.4],
          "text-allow-overlap": false,
          "text-padding": 4,
        },
        paint: {
          "text-color": "#ffffff",
          "text-halo-color": "#081016",
          "text-halo-width": 2,
        },
      });
      map.on("click", "survey-points", (e) => {
        const props = e.features?.[0]?.properties;
        if (props?.assetCode) onSelectAsset(props.assetCode, props.assetId);
      });
      const pickSegment = (e) => {
        const props = e.features?.[0]?.properties;
        if (props?.segmentId) onSelectSegment?.(Number(props.segmentId));
      };
      map.on("click", "planned-segments", pickSegment);
      map.on("click", "executed-segments", pickSegment);
      // Cadrele RainViewer expiră după ~2 h; le reîmprospătăm periodic.
      let frames = [],
        i = 0;
      const refreshFrames = () =>
        fetch("/api/radar")
          .then((r) => (r.ok ? r.json() : { frames: [] }))
          .then((d) => {
            frames = d.frames || [];
          })
          .catch(() => {
            frames = [];
          });
      const paint = () => {
        if (!map.getSource("radar")) return;
        if (!radarRef.current || !frames.length) {
          map.setLayoutProperty("radar", "visibility", "none");
          return;
        }
        map.setLayoutProperty("radar", "visibility", "visible");
        const frame = frames[i % frames.length];
        const src = map.getSource("radar");
        if (typeof src.setTiles === "function") src.setTiles([frame.tiles]);
        i += 1;
      };
      refreshFrames().then(paint);
      map._radarTimer = setInterval(paint, 700);
      map._radarRefresh = setInterval(refreshFrames, 5 * 60 * 1000);
      map.getCanvas().style.cursor = "crosshair";
      fittedRef.current = fitFeatureCollection(map, latestGeo);
    });
    mapRef.current = map;
    return () => {
      clearInterval(map._radarTimer);
      clearInterval(map._radarRefresh);
      map.remove();
    };
  }, []);
  useEffect(() => {
    const map = mapRef.current;
    if (map?.getLayer("satellite"))
      map.setLayoutProperty(
        "satellite",
        "visibility",
        satellite ? "visible" : "none",
      );
  }, [satellite]);
  useEffect(() => {
    const map = mapRef.current;
    if (!radar && map?.getLayer("radar"))
      map.setLayoutProperty("radar", "visibility", "none");
  }, [radar]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !playDate) return;
    const feats = (data.segments || []).filter(
      (s) =>
        s.executed_at?.slice(0, 10) === String(playDate).slice(0, 10) &&
        s.geojson,
    );
    if (!feats.length) return;
    const b = new maplibregl.LngLatBounds();
    feats.forEach((s) =>
      extendGeometryBounds(b, s.geojson.geometry?.coordinates),
    );
    if (b.isEmpty()) return;
    map.easeTo({
      center: b.getCenter(),
      zoom: Math.min(16.5, Math.max(map.getZoom(), 15.2)),
      duration: 720,
      pitch: playing ? 45 : map.getPitch(),
      bearing: playing ? map.getBearing() + 8 : map.getBearing(),
    });
  }, [playDate, playing, data.segments]);
  useEffect(() => {
    const src = mapRef.current?.getSource("survey");
    if (!src) return;
    src.setData(geo);
    if (!fittedRef.current)
      fittedRef.current = fitFeatureCollection(mapRef.current, geo);
  }, [geo]);
  return (
    <>
      <div className="topoMap" ref={el} />
      <div
        className={
          "mapWeather" +
          (weather?.halt ? " halt" : "") +
          (weatherOpen ? "" : " collapsed")
        }
        onClick={() => setWeatherOpen((value) => !value)}
        role="button"
        tabIndex={0}
      >
        <CloudRain />
        {weatherOpen ? (
          <div>
            <strong>
              {weather?.summary || (radar ? "Radar ploaie pornit" : "Radar oprit")}
            </strong>
            <small>
              {weather?.haltReason ||
                (radar
                  ? "Ploaia e peste rețea · zoom până la 18"
                  : "Bifează Radar ploaie în straturi")}
            </small>
          </div>
        ) : (
          <strong>
            {weather?.temperature != null
              ? `${Math.round(weather.temperature)}°C`
              : weather?.summary || "Meteo"}
          </strong>
        )}
      </div>
    </>
  );
}
export default function Topo({
  projects,
  initialView = "map",
  theme = "night",
  weather = null,
}) {
  const [projectId, setProjectId] = useState("corbii"),
    [data, setData] = useState(empty),
    [selected, setSelected] = useState(null),
    [notice, setNotice] = useState(""),
    [online, setOnline] = useState(navigator.onLine),
    [filter, setFilter] = useState("all"),
    [visibleLayers, setVisibleLayers] = useState(() =>
      Object.fromEntries(
        [...Object.keys(layerTypes), ...Object.keys(overlayTypes)].map(
          (key) => [key, true],
        ),
      ),
    ),
    [selectedAsset, setSelectedAsset] = useState(null),
    [selectedAssetId, setSelectedAssetId] = useState(null),
    [selectedSegmentId, setSelectedSegmentId] = useState(null),
    [satellite, setSatellite] = useState(false),
    [radar, setRadar] = useState(true),
    [layersOpen, setLayersOpen] = useState(false),
    [wx, setWx] = useState(null),
    [tab, setTab] = useState("book"),
    [view, setView] = useState(initialView),
    [playing, setPlaying] = useState(false),
    [playDate, setPlayDate] = useState(""),
    [photoCount, setPhotoCount] = useState(3),
    [hiddenChecks, setHiddenChecks] = useState([false, false, false, false]),
    [brainQuestion, setBrainQuestion] = useState(""),
    [brainAnswer, setBrainAnswer] = useState(""),
    [renaming, setRenaming] = useState(false),
    [renameValue, setRenameValue] = useState(""),
    [boq, setBoq] = useState(null),
    fileRef = useRef(null),
    profileRef = useRef(null);
  const load = () =>
    fetch(`/api/topo?projectId=${projectId}`)
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then(setData);
  useEffect(() => {
    const cached = localStorage.getItem(`exxo-topo-${projectId}`);
    if (cached) {
      try {
        setData(JSON.parse(cached));
      } catch {}
    }
    load().catch(() => setNotice("Mod offline: afișăm ultima stare salvată."));
    fetch(`/api/weather?projectId=${projectId}`)
      .then((r) => r.json())
      .then(setWx)
      .catch(() => {});
    const on = () => setOnline(true),
      off = () => setOnline(false);
    addEventListener("online", on);
    addEventListener("offline", off);
    return () => {
      removeEventListener("online", on);
      removeEventListener("offline", off);
    };
  }, [projectId]);
  useEffect(() => {
    if (data.points.length || data.imports.length)
      localStorage.setItem(`exxo-topo-${projectId}`, JSON.stringify(data));
  }, [data, projectId]);
  useEffect(() => {
    fetch(`/api/topo/boq?projectId=${projectId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then(setBoq)
      .catch(() => {});
  }, [projectId, data.segments?.length, data.assets?.length]);
  useEffect(() => {
    if (!online) return;
    const queue = JSON.parse(localStorage.getItem("exxo-topo-queue") || "[]");
    if (queue.length)
      fetch("/api/topo/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operations: queue }),
      })
        .then((r) => r.json())
        .then(() => {
          localStorage.removeItem("exxo-topo-queue");
          load();
          setNotice("Datele culese offline au fost sincronizate.");
        })
        .catch(() => {});
  }, [online]);
  const points = data.points.filter(
      (p) =>
        filter === "all" ||
        (filter === "warnings" ? p.warning : p.object_type === filter),
    ),
    active = data.points.find((p) => p.id === Number(selected));
  const assets = data.assets || [];
  const segments = data.segments || [];
  const inspectedAsset = assets.find((asset) =>
    selectedAssetId
      ? asset.id === Number(selectedAssetId)
      : asset.code === selectedAsset,
  );
  const inspectedSegment = segments.find(
    (segment) => segment.id === Number(selectedSegmentId),
  );
  const assetSegments = inspectedAsset
    ? segments.filter(
        (segment) =>
          segment.from_asset_id === inspectedAsset.id ||
          segment.to_asset_id === inspectedAsset.id,
      )
    : [];
  const duplicateWarning = (data.duplicates || []).find(
    (item) => item.code === inspectedAsset?.code,
  );
  function selectAsset(code, id) {
    setSelectedAsset(code);
    setSelectedAssetId(id || null);
    setSelectedSegmentId(null);
  }
  function selectSegment(id) {
    setSelectedSegmentId(id);
    const segment = segments.find((item) => item.id === Number(id));
    if (segment) {
      setSelectedAsset(segment.from_code);
      setSelectedAssetId(segment.from_asset_id);
    }
  }
  useEffect(() => {
    if (!selectedAsset) return;
    const saved = (data.hiddenWorkChecks || []).find(
      (item) => item.asset_code === selectedAsset,
    );
    setHiddenChecks(
      saved
        ? [
            !!saved.excavation,
            !!saved.pipe_laid,
            !!saved.backfill,
            !!saved.photos,
          ]
        : [false, false, false, false],
    );
  }, [selectedAsset, data.hiddenWorkChecks]);
  // Din tronsoane: metri liniari pe material + DN (structura unui deviz) și
  // bucăți pe tip de obiect. Racordurile GS se numără, nu se însumează pe DN.
  const pipeQuantities = useMemo(() => {
    const pipes = {};
    let racorduri = 0;
    for (const segment of segments) {
      if (segment.category === "racord") {
        racorduri++;
        continue;
      }
      const label =
        [segment.material, segment.dn ? `DN${segment.dn}` : null]
          .filter(Boolean)
          .join(" ") || "Conductă fără DN în plan";
      pipes[label] = (pipes[label] || 0) + (segment.length_m || 0);
    }
    const counts = {};
    for (const asset of assets) {
      const type = /gur[ăa] de scurgere/i.test(asset.asset_type || "")
        ? "Guri de scurgere"
        : /separator/i.test(asset.asset_type || "")
          ? "Separatoare"
          : "Cămine";
      counts[type] = (counts[type] || 0) + 1;
    }
    if (racorduri) counts["Racorduri GS"] = racorduri;
    return {
      pipes: Object.entries(pipes).sort((a, b) => b[1] - a[1]),
      counts: Object.entries(counts),
    };
  }, [segments, assets]);
  const quantities = useMemo(() => {
    const totals = {};
    for (const geometry of data.geometries) {
      const category = categoryFor(geometry.name);
      totals[category] =
        (totals[category] || 0) +
        lineLength(geometry.geojson.geometry?.coordinates);
    }
    return totals;
  }, [data.geometries]);
  async function importFile(e) {
    const file = e.target.files[0];
    if (!file) return;
    const body = new FormData();
    body.append("file", file);
    body.append("projectId", projectId);
    body.append(
      "sourceCrs",
      file.name.match(/geojson|kml/i) ? "EPSG:4326" : "EPSG:3844",
    );
    const r = await fetch("/api/topo/import", { method: "POST", body }),
      d = await r.json();
    if (!r.ok) {
      setNotice(d.error);
      return;
    }
    setData(d);
    setNotice(
      `${d.importedPoints} puncte, ${d.importedGeometries} geometrii, ${d.importedAssets || 0} obiecte DXF și ${d.importedSegments || 0} tronsoane; ${d.warnings} avertizări.` +
        (d.slopeAlarms?.length
          ? ` ${d.slopeAlarms.length} alarme pantă/cotă create automat.`
          : ""),
    );
    e.target.value = "";
  }
  async function importElevations(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const body = new FormData();
    body.append("file", file);
    body.append("projectId", projectId);
    const response = await fetch("/api/topo/profile", {
      method: "POST",
      body,
    });
    const result = await response.json();
    if (!response.ok)
      return setNotice(result.error || "Importul profilului a eșuat.");
    setData(result);
    const unmatched = result.unmatched?.length
      ? ` Neasociate: ${result.unmatched.join(", ")}.`
      : "";
    setNotice(
      `${result.updated} cămine cu cote din profil. ${result.calculated || 0} pante calculate din radier și lungimea tronsonului.${unmatched}`,
    );
    e.target.value = "";
  }
  async function rebuildNetwork() {
    const response = await fetch("/api/topo/rebuild", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId }),
    });
    const result = await response.json();
    if (!response.ok)
      return setNotice(result.error || "Topologia nu a putut fi reconstruită.");
    setData(result);
    setNotice(
      `${result.rebuilt?.assets ?? result.assets?.length ?? 0} cămine, ${result.rebuilt?.matchedElevations ?? 0} cu CT/CR, ${result.rebuilt?.segments ?? result.segments?.length ?? 0} tronsoane.`,
    );
  }
  async function markSegmentExecuted(segment) {
    if (!segment) return;
    const response = await fetch("/api/topo/executed", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        segmentId: segment.id,
        quantity: segment.length_m,
        unit: "ml",
      }),
    });
    const result = await response.json();
    if (!response.ok)
      return setNotice(result.error || "Tronsonul nu a putut fi marcat.");
    setData(result);
    setNotice(
      `${segment.from_code} → ${segment.to_code} marcat ca executat (${segment.length_m.toFixed(1)} m).`,
    );
  }
  async function toggleHiddenWork(index) {
    if (!selectedAsset) {
      setNotice("Selectează întâi căminul sau obiectul verificat.");
      return;
    }
    const next = hiddenChecks.map((item, itemIndex) =>
      itemIndex === index ? !item : item,
    );
    setHiddenChecks(next);
    const response = await fetch("/api/topo/hidden-work", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        assetCode: selectedAsset,
        excavation: next[0],
        pipeLaid: next[1],
        backfill: next[2],
        photos: next[3],
      }),
    });
    if (response.ok) setData(await response.json());
  }
  async function setAssetStatus(status) {
    if (!inspectedAsset) return;
    const response = await fetch(
      `/api/topo/assets/${inspectedAsset.id}/status`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      },
    );
    if (response.ok) {
      setData(await response.json());
      setNotice(`${inspectedAsset.code}: status actualizat.`);
    }
  }
  async function validate(id) {
    await fetch(`/api/topo/points/${id}/validate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "Verificat de administrator" }),
    });
    await load();
    setNotice("Punct validat și inclus în dosarul As-Built.");
  }
  function capture() {
    navigator.geolocation?.getCurrentPosition(
      async (pos) => {
        const payload = {
          projectId,
          sourceCrs: "EPSG:4326",
          x: pos.coords.longitude,
          y: pos.coords.latitude,
          z: pos.coords.altitude,
          code: `TEREN-${Date.now().toString().slice(-5)}`,
          type: "Punct teren",
          notes: "Capturat din aplicația mobilă",
        };
        try {
          const r = await fetch("/api/topo/points", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          if (!r.ok) throw Error();
          await load();
          const near = nearestAsset(assets, {
            lat: pos.coords.latitude,
            lon: pos.coords.longitude,
          });
          setNotice(
            near
              ? `Punct capturat (GPS ±${Math.round(pos.coords.accuracy || 0)} m). Ecart față de ${near.asset.code} din DXF: ${near.dist.toFixed(1)} m.`
              : "Punct capturat și sincronizat.",
          );
        } catch {
          queueTopoPush({ clientId: crypto.randomUUID(), payload });
          setNotice("Punct salvat offline; va fi sincronizat automat.");
        }
      },
      () =>
        setNotice("Locația nu este disponibilă. Activează permisiunea GPS."),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    );
  }
  async function addPhoto(e) {
    const files = [...(e.target.files || [])];
    if (!files.length) return;
    const body = new FormData();
    body.append("projectId", projectId);
    body.append("entityType", "asset");
    body.append("entityId", String(inspectedAsset?.id || selectedAsset || ""));
    body.append("assetCode", selectedAsset || inspectedAsset?.code || "");
    body.append("kind", "photo");
    body.append("caption", selectedAsset || "foto teren");
    for (const file of files) body.append("files", file);
    const pos = await new Promise((resolve) =>
      navigator.geolocation?.getCurrentPosition(
        (p) => resolve(p.coords),
        () => resolve(null),
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
      ),
    );
    if (pos) {
      body.append("lon", String(pos.longitude));
      body.append("lat", String(pos.latitude));
    }
    const response = await fetch("/api/attachments", { method: "POST", body });
    if (response.ok) {
      const result = await response.json();
      setData((current) => ({ ...current, ...result }));
      setPhotoCount((count) => count + files.length);
      setNotice("Fotografie persistată pe obiect, cu coordonate dacă au fost disponibile.");
    } else setNotice("Fotografierea nu a putut fi salvată.");
    e.target.value = "";
  }
  function askBrain() {
    const q = brainQuestion.trim().toLowerCase();
    if (!q) return;
    if (q.includes("pant"))
      setBrainAnswer(
        segments.some((segment) => segment.slope != null)
          ? `${segments.filter((segment) => segment.slope < 0.4).length} tronsoane calculate sunt sub 0,40%. Pantele vin din cote de radier și lungimea reală, nu din valori presupuse.`
          : "Nu există cote de radier asociate căminelor. Nu calculez pante până la importul profilului longitudinal.",
      );
    else if (q.includes("foto"))
      setBrainAnswer(
        "Fotografiile de execuție nu sunt incluse în DXF; se asociază din jurnalul de teren.",
      );
    else if (q.includes("lung") || q.includes("metri"))
      setBrainAnswer(
        `În plan sunt ${(quantities.menajera || 0).toFixed(0)} m canalizare și ${(quantities.pluviala || 0).toFixed(0)} m pluvială.`,
      );
    else
      setBrainAnswer(
        "Pot verifica pantele, fotografiile lipsă, cantitățile și neconformitățile din Corbii Mari.",
      );
  }
  const counts = {
    validated: data.points.filter((p) => p.status === "validated").length,
    warnings: data.points.filter((p) => p.warning).length,
  };
  const days = useMemo(() => {
    const stamps = [
      ...(data.executedSegments || []).map((item) =>
        item.created_at?.slice(0, 10),
      ),
      ...(data.segments || []).map((item) => item.executed_at?.slice(0, 10)),
    ].filter(Boolean);
    const unique = [...new Set(stamps)].sort();
    if (unique.length >= 2) {
      const out = [];
      const start = new Date(unique[0] + "T12:00:00");
      const end = new Date(unique.at(-1) + "T12:00:00");
      for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1))
        out.push(d.toISOString().slice(0, 10));
      return out.length ? out : unique;
    }
    if (unique.length) return unique;
    const out = [];
    for (let i = 7; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      out.push(d.toISOString().slice(0, 10));
    }
    return out;
  }, [data]);
  useEffect(() => {
    if (!playing) return;
    const tick = setInterval(() => {
      setPlayDate((current) => {
        const index = Math.max(0, days.indexOf(current));
        const next = days[index + 1];
        if (!next) {
          setPlaying(false);
          return days.at(-1);
        }
        return next;
      });
    }, 900);
    return () => clearInterval(tick);
  }, [playing, days]);
  return (
    <>
      <div className="pageHead">
        <div>
          <h1>Topo & As-Built</h1>
          <p>
            Măsurători, abateri și dosarul tehnic de predare într-un singur loc.
          </p>
        </div>
        <div className={"connectivity " + (online ? "online" : "offline")}>
          <i />
          {online ? "Online · sincronizat" : "Offline · salvare locală"}
        </div>
      </div>
      {notice ? (
        <div className="notice">
          <ShieldAlert />
          {notice}
        </div>
      ) : null}
      <div className="topoToolbar panel">
        <label>
          Proiect
          <select
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <div className="viewSwitch">
          <button
            className={view === "map" ? "active" : ""}
            onClick={() => setView("map")}
          >
            Hartă
          </button>
          <button
            className={view === "twin" ? "active" : ""}
            onClick={() => setView("twin")}
          >
            Twin 3D
          </button>
        </div>
        <label className="lapse">
          Time-lapse
          <input
            type="range"
            min="0"
            max={days.length - 1}
            value={Math.max(0, days.indexOf(playDate || days.at(-1)))}
            onChange={(e) => {
              setPlaying(false);
              setPlayDate(days[Number(e.target.value)]);
            }}
          />
          <small>{playDate || days.at(-1)}</small>
        </label>
        <button
          className="secondary"
          onClick={() => {
            if (!playing) setPlayDate(days[0]);
            setPlaying((value) => !value);
          }}
        >
          {playing ? "Stop" : "Play"}
        </button>
        <small className="lapseDelta">
          +
          {segments
            .filter(
              (segment) =>
                segment.executed_at &&
                segment.executed_at.slice(0, 10) ===
                  (playDate || days.at(-1)),
            )
            .reduce((sum, segment) => sum + (segment.length_m || 0), 0)
            .toFixed(1)}{" "}
          m în {playDate || days.at(-1)}
        </small>
        <div className="topoStats">
          <span>
            <Waypoints />
            <b>{segments.length}</b> tronsoane
          </span>
          <span>
            <BadgeCheck />
            <b>{assets.length}</b> obiecte
          </span>
          <span>
            <BadgeCheck />
            <b>
              {assets.filter((a) => a.status === "validated").length}/
              {assets.length || 0}
            </b>{" "}
            recepție
          </span>
          <span className="warn">
            <ShieldAlert />
            <b>{counts.warnings}</b> abateri
          </span>
        </div>
        <div className="topoActions">
          <button className="secondary" onClick={() => fileRef.current.click()}>
            <FileUp /> Importă
          </button>
          <button
            className="secondary"
            onClick={() => profileRef.current.click()}
          >
            <Ruler /> Importă profil
          </button>
          <button className="secondary" onClick={rebuildNetwork}>
            <RefreshCw /> Recalculează rețeaua
          </button>
          <a className="secondary" href={`/api/topo/official.csv?projectId=${projectId}`}>
            CSV Stereo 70
          </a>
          <a className="secondary" href={`/api/topo/official.pdf?projectId=${projectId}`}>
            PDF oficial
          </a>
          <a className="secondary" href={`/api/reel/${projectId}`}>
            Cutie neagră
          </a>
          <input
            ref={profileRef}
            type="file"
            hidden
            accept=".csv,.xlsx,.xls,.pdf,.dxf"
            onChange={importElevations}
          />
          <input
            ref={fileRef}
            type="file"
            hidden
            accept=".csv,.xlsx,.xls,.geojson,.json,.kml,.dxf,.dwg,.pdf,.dat,.txt,.xml"
            onChange={importFile}
          />
          <button className="secondary" onClick={capture}>
            <LocateFixed /> Punct GPS
          </button>
          <label className="secondary photoAction">
            <Camera /> Foto geotagată
            <input
              type="file"
              hidden
              accept="image/*"
              capture="environment"
              onChange={addPhoto}
            />
          </label>
          <button
            className="secondary"
            onClick={async () => {
              const r = await fetch(`/api/portal/${projectId}/link`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: "{}",
              });
              const d = await r.json();
              if (!r.ok) return setNotice(d.error || "Portalul nu e disponibil.");
              try {
                await navigator.clipboard?.writeText(d.url);
              } catch {}
              window.open(d.url, "_blank", "noopener");
              setNotice(`Link portal beneficiar copiat: ${d.url}`);
            }}
          >
            <Share2 /> Portal beneficiar
          </button>
          <a className="primary" href={`/api/topo/package/${projectId}.zip`}>
            <FileArchive /> Dosar As-Built
          </a>
        </div>
      </div>
      <div className="topoLayout">
        <section className={"panel mapPanel" + (view === "twin" ? " twinMode" : "")}>
          {view === "map" ? (
            <>
          <div className="mapLegend">
            <span>
              <i className="ok" />
              Validat
            </span>
            <span>
              <i className="bad" />
              De verificat
            </span>
            <small>EPSG:3844 → WGS84 · planificat vs executat</small>
          </div>
          <div className={"layerControl" + (layersOpen ? "" : " collapsed")}>
            <strong
              className="layerControlToggle"
              onClick={() => setLayersOpen((value) => !value)}
            >
              <Layers3 /> Straturi hartă
              {layersOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </strong>
            {layersOpen ? (
              <>
                <label>
                  <input
                    type="checkbox"
                    checked={satellite}
                    onChange={() => setSatellite((value) => !value)}
                  />
                  <i style={{ background: "#6aa84f" }} /> Ortofoto satelit
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={radar}
                    onChange={() => setRadar((value) => !value)}
                  />
                  <i style={{ background: "#3b9dff" }} />
                  <CloudRain size={12} /> Radar ploaie
                </label>
                {Object.entries(overlayTypes).map(([key, meta]) => (
                  <label key={key}>
                    <input
                      type="checkbox"
                      checked={visibleLayers[key]}
                      onChange={() =>
                        setVisibleLayers((state) => ({
                          ...state,
                          [key]: !state[key],
                        }))
                      }
                    />
                    <i style={{ background: meta.color }} /> {meta.label}
                  </label>
                ))}
                {Object.entries(layerTypes).map(([key, meta]) => (
                  <label key={key}>
                    <input
                      type="checkbox"
                      checked={visibleLayers[key]}
                      onChange={() =>
                        setVisibleLayers((state) => ({
                          ...state,
                          [key]: !state[key],
                        }))
                      }
                    />
                    <i style={{ background: meta.color }} /> {meta.label}
                  </label>
                ))}
              </>
            ) : null}
          </div>
            </>
          ) : null}
          {view === "twin" ? (
            <React.Suspense
              fallback={<div className="empty">Se încarcă twin-ul 3D…</div>}
            >
              <Twin
                assets={assets}
                segments={segments}
                playDate={playDate || days.at(-1)}
                playing={playing}
                selectedAsset={selectedAsset}
                selectedSegmentId={selectedSegmentId}
                onSelectAsset={selectAsset}
                onSelectSegment={selectSegment}
              />
            </React.Suspense>
          ) : (
            <TopoMap
              key={`${projectId}-${data.points.length}-${data.geometries.length}-${segments.length}-${theme}`}
              data={data}
              visibleLayers={visibleLayers}
              assets={assets}
              selectedAsset={selectedAsset}
              onSelectAsset={selectAsset}
              onSelectSegment={selectSegment}
              satellite={satellite}
              playDate={playDate || days.at(-1)}
              playing={playing}
              radar={radar}
              theme={theme}
              weather={wx || weather}
            />
          )}
        </section>
        <section className="panel pointPanel">
          {inspectedAsset ? (
            <>
              <div className="pointHead">
                <div>
                  <small>{inspectedAsset.asset_type}</small>
                  {renaming ? (
                    <form
                      className="renameForm"
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const r = await fetch(
                          `/api/topo/assets/${inspectedAsset.id}/rename`,
                          {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ code: renameValue }),
                          },
                        );
                        const d = await r.json();
                        if (!r.ok) return setNotice(d.error || "Redenumirea a eșuat.");
                        setData(d);
                        setRenaming(false);
                        selectAsset(renameValue.trim().toUpperCase(), null);
                        setNotice(`${inspectedAsset.code} redenumit ${renameValue.trim().toUpperCase()}. Se păstrează și la reimport.`);
                      }}
                    >
                      <input
                        autoFocus
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        placeholder="ex. CP14"
                        aria-label="Indicativ nou"
                      />
                      <button type="submit" className="primary">
                        Salvează
                      </button>
                      <button type="button" onClick={() => setRenaming(false)}>
                        Anulează
                      </button>
                    </form>
                  ) : (
                    <h2>
                      {inspectedAsset.code}
                      <button
                        className="renameButton"
                        title="Redenumește"
                        aria-label="Redenumește"
                        onClick={() => {
                          setRenameValue(
                            inspectedAsset.code.startsWith("CĂMIN") ? "" : inspectedAsset.code,
                          );
                          setRenaming(true);
                        }}
                      >
                        <SlidersHorizontal size={13} />
                      </button>
                    </h2>
                  )}
                  {inspectedAsset.note ? <small>{inspectedAsset.note}</small> : null}
                  <span
                    className={
                      inspectedAsset.status === "Neconform"
                        ? "danger"
                        : "safeText"
                    }
                  >
                    {assetStatusText(inspectedAsset.status)}
                  </span>
                </div>
                <button
                  onClick={() => {
                    setSelectedAsset(null);
                    setSelectedAssetId(null);
                    setSelectedSegmentId(null);
                  }}
                >
                  ×
                </button>
              </div>
              {duplicateWarning ? (
                <p className="duplicateWarn">
                  <TriangleAlert /> Indicativ duplicat în DXF: {duplicateWarning.count} poziții distincte. Nu unific automat.
                </p>
              ) : null}
              <div className="coords">
                <div>
                  <small>X Stereo 70</small>
                  <strong>{inspectedAsset.x.toFixed(3)}</strong>
                </div>
                <div>
                  <small>Y Stereo 70</small>
                  <strong>{inspectedAsset.y.toFixed(3)}</strong>
                </div>
                <div>
                  <small>Adâncime</small>
                  <strong>
                    {inspectedAsset.cover_elevation != null &&
                    inspectedAsset.invert_elevation != null
                      ? `${(inspectedAsset.cover_elevation - inspectedAsset.invert_elevation).toFixed(3)} m`
                      : "—"}
                  </strong>
                </div>
              </div>
              <div className="deviations">
                <h3>Cartea conductei</h3>
                <div>
                  <span>Cotă capac</span>
                  <strong>
                    {inspectedAsset.cover_elevation != null
                      ? `${inspectedAsset.cover_elevation.toFixed(3)} m`
                      : "Nespecificată"}
                  </strong>
                </div>
                <div>
                  <span>Cotă radier</span>
                  <strong>
                    {inspectedAsset.invert_elevation != null
                      ? `${inspectedAsset.invert_elevation.toFixed(3)} m`
                      : "Nespecificată"}
                  </strong>
                </div>
                <div>
                  <span>Pantă tronson</span>
                  <strong>
                    {assetSegments.find((segment) => segment.slope != null)
                      ? `${assetSegments
                          .filter((segment) => segment.slope != null)
                          .map((segment) => segment.slope.toFixed(2) + "%")
                          .join(" · ")}`
                      : "Nedeterminată"}
                  </strong>
                </div>
                {assetSegments.some((segment) => segment.design_slope != null) ? (
                  <div>
                    <span>Pantă proiectată (plan)</span>
                    <strong>
                      {[...new Set(
                        assetSegments
                          .filter((segment) => segment.design_slope != null)
                          .map((segment) => segment.design_slope.toFixed(2) + "%"),
                      )].join(" · ")}
                    </strong>
                  </div>
                ) : null}
                {assetSegments.some((segment) => segment.material || segment.dn) ? (
                  <div>
                    <span>Conductă (plan)</span>
                    <strong>
                      {[...new Set(
                        assetSegments
                          .filter((segment) => segment.material || segment.dn)
                          .map((segment) =>
                            [segment.material, segment.dn ? `DN${segment.dn}` : null]
                              .filter(Boolean)
                              .join(" "),
                          ),
                      )].join(" · ")}
                    </strong>
                  </div>
                ) : null}
                {assetSegments.some((segment) => /Pantă din cote/.test(segment.warning || "")) ? (
                  <p>
                    <TriangleAlert />{" "}
                    {assetSegments.find((segment) => /Pantă din cote/.test(segment.warning || "")).warning}
                  </p>
                ) : assetSegments.some(
                  (segment) => segment.slope != null && segment.slope < 0.4,
                ) ? (
                  <p>
                    <TriangleAlert /> Pantă sub limita de 0,40%
                  </p>
                ) : assetSegments.some((segment) => segment.slope != null) ? (
                  <p className="safe">
                    <CheckCircle /> Pantă calculată din radier și lungime
                  </p>
                ) : (
                  <p>
                    <TriangleAlert /> Sunt necesare cotele de radier din profil
                  </p>
                )}
              </div>
              {assetSegments.length ? (
                <div className="segmentList">
                  <h3>Tronsoane conectate</h3>
                  {assetSegments.map((segment) => (
                    <button
                      key={segment.id}
                      className={
                        selectedSegmentId === segment.id ? "active" : ""
                      }
                      onClick={() => selectSegment(segment.id)}
                    >
                      <strong>
                        {segment.from_code} → {segment.to_code}
                      </strong>
                      <small>
                        {segment.length_m.toFixed(1)} m ·{" "}
                        {segment.slope != null
                          ? `${segment.slope.toFixed(2)}% (${dropPer6m(segment.slope)} cm / 6 m)`
                          : "pantă nedeterminată"}{" "}
                        · {segment.status === "executed" ? "executat" : "planificat"}
                      </small>
                      {segment.material || segment.dn || segment.design_slope != null ? (
                        <small>
                          {[
                            [segment.material, segment.dn ? `DN${segment.dn}` : null]
                              .filter(Boolean)
                              .join(" "),
                            segment.design_length != null
                              ? `L proiectat ${segment.design_length.toFixed(1)} m`
                              : null,
                            segment.design_slope != null
                              ? `i proiectat ${segment.design_slope.toFixed(2)}%`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </small>
                      ) : null}
                      {segment.warning ? (
                        <small className="danger">{segment.warning}</small>
                      ) : null}
                    </button>
                  ))}
                </div>
              ) : null}
              {inspectedSegment ? (
                <button
                  className="primary validate"
                  onClick={() => markSegmentExecuted(inspectedSegment)}
                >
                  <CheckCircle /> Marchează tronsonul executat
                </button>
              ) : null}
              <a
                className="primary validate"
                href={`/p/${projectId}/${encodeURIComponent(inspectedAsset.code)}`}
                target="_blank"
                rel="noreferrer"
              >
                <Share2 /> Fișă publică {inspectedAsset.code}
              </a>
              <a
                className="primary validate"
                href={`/api/reception/${inspectedAsset.id}.zip`}
              >
                Dosar recepție {inspectedAsset.code}
              </a>
              <button
                className="secondary"
                onClick={async () => {
                  const r = await fetch(
                    `/api/reception/${inspectedAsset.id}/close`,
                    { method: "POST" },
                  );
                  const d = await r.json();
                  if (!r.ok)
                    return setNotice(d.error || "Recepția e incompletă.");
                  setData(d);
                  setNotice(`Recepție ${inspectedAsset.code} închisă.`);
                }}
              >
                Închide recepția
              </button>
              <div className="assetTabs">
                <button
                  className={tab === "photos" ? "active" : ""}
                  onClick={() => setTab("photos")}
                >
                  <Camera /> Fotografii teren
                </button>
                <button
                  className={tab === "pv" ? "active" : ""}
                  onClick={() => setTab("pv")}
                >
                  <FileCheck2 /> Procese-verbale
                </button>
              </div>
              {tab === "photos" ? (
                <div className="photoStrip">
                  {(data.attachments || [])
                    .filter(
                      (item) =>
                        item.asset_code === inspectedAsset.code &&
                        item.kind === "photo",
                    )
                    .map((item) => (
                      <a
                        key={item.id}
                        href={item.file_path?.includes("uploads")
                          ? `/files/${item.file_path.split("uploads/").pop()}`
                          : `/api/documents/${item.id}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {item.caption || "foto"}
                      </a>
                    ))}
                  {!(data.attachments || []).some(
                    (item) => item.asset_code === inspectedAsset.code,
                  ) ? (
                    <small>Nicio fotografie persistată.</small>
                  ) : null}
                </div>
              ) : null}
              {tab === "pv" ? (
                <a
                  className="primary validate"
                  href={`/api/topo/assets/${inspectedAsset.id}/pv.pdf`}
                >
                  <FileCheck2 /> Descarcă PV {inspectedAsset.code}
                </a>
              ) : (
                <a
                  className="primary validate"
                  href={`/api/topo/assets/${inspectedAsset.id}/qr.svg`}
                  target="_blank"
                  rel="noreferrer"
                >
                  <FileArchive /> QR + carte {inspectedAsset.code}
                </a>
              )}
              <div className="assetStatusActions">
                <button onClick={() => setAssetStatus("in_progress")}>
                  În execuție
                </button>
                <button onClick={() => setAssetStatus("executed")}>
                  Executat
                </button>
                <button onClick={() => setAssetStatus("validated")}>
                  Validat topo
                </button>
              </div>
            </>
          ) : active ? (
            <>
              <div className="pointHead">
                <div>
                  <small>{active.object_type}</small>
                  <h2>{active.point_code}</h2>
                  <span>{active.section}</span>
                </div>
                <button onClick={() => setSelected(null)}>×</button>
              </div>
              <div className="coords">
                <div>
                  <small>X Stereo 70</small>
                  <strong>{active.x.toFixed(3)}</strong>
                </div>
                <div>
                  <small>Y Stereo 70</small>
                  <strong>{active.y.toFixed(3)}</strong>
                </div>
                <div>
                  <small>Cotă Z</small>
                  <strong>{active.z?.toFixed(3) || "—"}</strong>
                </div>
              </div>
              <div className="deviations">
                <h3>Control proiectat / executat</h3>
                <div>
                  <span>Abatere XY</span>
                  <strong>
                    {active.deviation_xy != null
                      ? (active.deviation_xy * 100).toFixed(0) + " cm"
                      : "—"}
                  </strong>
                </div>
                <div>
                  <span>Abatere Z</span>
                  <strong>
                    {active.deviation_z != null
                      ? (active.deviation_z * 100).toFixed(0) + " cm"
                      : "—"}
                  </strong>
                </div>
                {active.warning ? (
                  <p>
                    <ShieldAlert />
                    {active.warning}
                  </p>
                ) : (
                  <p className="safe">
                    <CheckCircle /> În toleranță
                  </p>
                )}
              </div>
              <div className="pointEvidence">
                <button>
                  <Camera /> Fotografii
                </button>
                <button>
                  <Ruler /> Profil
                </button>
              </div>
              {active.status !== "validated" ? (
                <button
                  className="primary validate"
                  onClick={() => validate(active.id)}
                >
                  <CheckCircle /> Validează punctul
                </button>
              ) : (
                <div className="validated">
                  <BadgeCheck /> Validat de administrator
                </div>
              )}
            </>
          ) : (
            <div className="emptyPoint">
              <MapPinned />
              <h2>Selectează un punct</h2>
              <p>Vezi coordonatele, cotele, abaterile și dovezile asociate.</p>
            </div>
          )}
        </section>
      </div>
      {boq?.lines?.length ? (
        <section className="panel boqPanel">
          <div className="panelTitle">
            <h2>
              Plan → contract
              <small>
                {boq.contractItems
                  ? `${boq.lines.filter((l) => l.item).length}/${boq.lines.length} linii din plan au articol în contract · plan ${boq.planValue.toFixed(0)} lei vs contract ${boq.contractValue.toFixed(0)} lei`
                  : "Niciun deviz contractat importat — creează devizul teoretic din plan ca jurnalele să aibă pe ce articole să se așeze."}
              </small>
            </h2>
            <div className="boqActions">
              <button
                className="secondary"
                onClick={async () => {
                  const r = await fetch("/api/estimates/from-plan", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ projectId }),
                  });
                  const d = await r.json();
                  setNotice(
                    r.ok
                      ? `Deviz teoretic creat/actualizat: ${d.items} articole din plan (prețuri 0, le completezi în Situații).`
                      : d.error || "Nu s-a putut crea devizul.",
                  );
                }}
              >
                Creează deviz din plan
              </button>
              <a
                className="secondary"
                href={`/api/topo/boq.pdf?projectId=${projectId}`}
                target="_blank"
                rel="noreferrer"
              >
                PDF
              </a>
            </div>
          </div>
          <div className="boqTable">
            <div className="boqRow head">
              <span>Din plan (DXF)</span>
              <span>Cant.</span>
              <span>Articol contract</span>
              <span>Contract</span>
              <span>Δ</span>
            </div>
            {boq.lines.map((line) => (
              <div className="boqRow" key={line.description}>
                <span>{line.description}</span>
                <span>
                  {line.qty} {line.unit}
                </span>
                <span className={line.item ? "" : "danger"}>
                  {line.item
                    ? `${line.item.code} · ${line.item.description}`
                    : "fără articol în contract"}
                </span>
                <span>
                  {line.item
                    ? `${line.item.contract_qty ?? "—"} ${line.item.unit || ""}`
                    : "—"}
                </span>
                <span
                  className={
                    line.deltaQty == null
                      ? ""
                      : Math.abs(line.deltaQty) > Math.max(1, line.qty * 0.05)
                        ? "danger"
                        : "safeText"
                  }
                >
                  {line.deltaQty == null
                    ? "—"
                    : `${line.deltaQty > 0 ? "+" : ""}${line.deltaQty} ${line.unit}${line.deltaValue ? ` · ${line.deltaValue > 0 ? "+" : ""}${line.deltaValue.toFixed(0)} lei` : ""}`}
                </span>
              </div>
            ))}
            {boq.unmatchedContract?.map((item) => (
              <div className="boqRow muted" key={`c-${item.id}`}>
                <span>— (nu apare în plan)</span>
                <span>—</span>
                <span>
                  {item.code} · {item.description}
                </span>
                <span>
                  {item.contract_qty ?? "—"} {item.unit || ""}
                </span>
                <span className="danger">în contract, fără plan</span>
              </div>
            ))}
          </div>
        </section>
      ) : null}
      <div className="topoOps">
        <section className="panel opPanel">
          <h3>
            <Route /> Cantități din hartă
          </h3>
          {Object.entries(layerTypes)
            .slice(0, 5)
            .map(([key, meta]) => (
              <div className="opRow" key={key}>
                <span>
                  <i style={{ background: meta.color }} />
                  {meta.label}
                </span>
                <strong>{(quantities[key] || 0).toFixed(0)} m</strong>
              </div>
            ))}
          {pipeQuantities.pipes.map(([label, meters]) => (
            <div className="opRow" key={label}>
              <span>{label}</span>
              <strong>{meters.toFixed(0)} m</strong>
            </div>
          ))}
          {pipeQuantities.counts.map(([label, count]) => (
            <div className="opRow" key={label}>
              <span>{label}</span>
              <strong>{count} buc</strong>
            </div>
          ))}
          <a
            className="secondary"
            href={`/api/topo/anomalies.pdf?projectId=${projectId}`}
            target="_blank"
            rel="noreferrer"
          >
            <TriangleAlert /> Neconcordanțe DXF (PDF)
          </a>
        </section>
        <section className="panel opPanel slopePanel">
          <h3>
            <SlidersHorizontal /> Control pantă
          </h3>
          <div className="opMetric">
            <strong>
              {
                segments.filter(
                  (segment) => segment.slope != null && segment.slope >= 0.4,
                ).length
              }
            </strong>
            <small>conforme</small>
            <strong className="danger">
              {
                segments.filter(
                  (segment) => segment.slope != null && segment.slope < 0.4,
                ).length
              }
            </strong>
            <small>neconforme</small>
          </div>
          <p>
            {segments.some((segment) => segment.slope != null)
              ? "Pantă = |CR amonte − CR aval| / lungime · 100"
              : "În așteptarea profilului longitudinal cu cote de radier"}
          </p>
          <button
            onClick={() => {
              const bad = segments.find(
                (segment) => segment.slope != null && segment.slope < 0.4,
              );
              if (bad) selectSegment(bad.id);
              setNotice(
                bad
                  ? `Deschis ${bad.from_code} → ${bad.to_code}: pantă ${bad.slope.toFixed(2)}%.`
                  : segments.some((segment) => segment.slope != null)
                    ? "Toate pantele calculate sunt conforme."
                    : "Nu calculez pante fără cote de radier importate.",
              );
            }}
          >
            Verifică automat
          </button>
        </section>
        <section className="panel opPanel checklistPanel">
          <h3>
            <ClipboardCheck /> Lucrări ascunse
          </h3>
          {[
            "Săpătură și strat suport",
            "Pozare conductă",
            "Compactare strat învelire",
            "Foto + coordonate GPS",
          ].map((label, index) => (
            <label key={label}>
              <input
                type="checkbox"
                checked={hiddenChecks[index]}
                onChange={() => toggleHiddenWork(index)}
              />
              {label}
            </label>
          ))}
          <small>
            {selectedAsset ? `${selectedAsset} · ` : "selectează un obiect · "}
            {hiddenChecks.filter(Boolean).length}/4 confirmate · astuparea este{" "}
            {hiddenChecks.every(Boolean) ? "permisă" : "blocată"}
          </small>
        </section>
        <section className="panel opPanel issuesPanel">
          <h3>
            <TriangleAlert /> Control date <b>{assets.length}</b>
          </h3>
          <div>
            <i className="amberDot" /> Coordonate{" "}
            <span>citite din blocurile DXF</span>
          </div>
          <div>
            <i className="amberDot" /> Cote capac/radier{" "}
            <span>
              {assets.some((asset) => asset.invert_elevation != null)
                ? "din profil importat"
                : "neidentificate în plan"}
            </span>
          </div>
          <div>
            <i className="amberDot" /> {data.duplicates?.[0]?.code || "CP12"}{" "}
            <span>
              {data.duplicates?.[0]
                ? `${data.duplicates[0].count} poziții în DXF`
                : "fără duplicate"}
            </span>
          </div>
          <button
            onClick={() =>
              setNotice(
                data.duplicates?.[0]
                  ? `${data.duplicates[0].code} apare de ${data.duplicates[0].count} ori în DXF. Cotele nu se aplică automat pe duplicate.`
                  : "Nu există indicative duplicate. Cotele rămân nespecificate până la profil.",
              )
            }
          >
            Generează notă
          </button>
        </section>
        <section className="panel opPanel docsPanel">
          <h3>
            <FileCheck2 /> Generează document
          </h3>
          <a href={`/api/topo/package/${projectId}.zip`}>
            Dosar As-Built complet
          </a>
          <a href={`/api/topo/package/${projectId}.zip`}>Registru coordonate</a>
          <a href={`/api/topo/hidden-work/${projectId}/all.pdf`}>
            Raport lucrări ascunse
          </a>
          {inspectedAsset ? (
            <a href={`/api/topo/assets/${inspectedAsset.id}/pv.pdf`}>
              Proces-verbal {inspectedAsset.code}
            </a>
          ) : (
            <a href={`/api/topo/package/${projectId}.zip`}>
              Proces-verbal recepție
            </a>
          )}
        </section>
        <section className="panel opPanel brainPanel">
          <h3>
            <Bot /> EXXO Brain
          </h3>
          <div>
            <input
              value={brainQuestion}
              onChange={(e) => setBrainQuestion(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && askBrain()}
              placeholder="Întreabă despre hartă…"
            />
            <button onClick={askBrain}>↑</button>
          </div>
          {brainAnswer ? (
            <p>{brainAnswer}</p>
          ) : (
            <>
              {[
                "Arată pantele sub 0,4%",
                "Ce cămine nu au fotografii?",
                "Câți metri sunt în plan?",
              ].map((q) => (
                <button
                  className="quickAsk"
                  key={q}
                  onClick={() => {
                    setBrainQuestion(q);
                    setTimeout(() => {}, 0);
                    if (q.includes("pante"))
                      setBrainAnswer(
                        "Nu raportez pante până când cotele de radier nu sunt asociate explicit căminelor.",
                      );
                    else if (q.includes("fotografii"))
                      setBrainAnswer(
                        "DXF-ul nu conține fotografii de execuție; acestea se adaugă din teren.",
                      );
                    else
                      setBrainAnswer(
                        `În plan sunt ${((quantities.menajera || 0) + (quantities.pluviala || 0)).toFixed(0)} m de canalizare.`,
                      );
                  }}
                >
                  {q}
                </button>
              ))}
            </>
          )}
        </section>
      </div>
      {(data.chains || []).length ? (
        <section className="panel profileChart">
          <div className="panelTitle">
            <h2>
              Profil longitudinal
              <small>
                Galben = CR proiectat · Cyan = Z măsurat · U cyan = tăietură șanț.
              </small>
            </h2>
          </div>
          {(data.chains || []).slice(0, 3).map((chain, index) => {
            const width = 900;
            const height = 140;
            const step = (width - 40) / Math.max(1, chain.length - 1);
            const values = chain
              .flatMap((node) => [node.invert, node.measured])
              .filter((value) => value != null);
            const min = values.length ? Math.min(...values) - 0.5 : 0;
            const max = values.length ? Math.max(...values) + 0.5 : 1;
            const yOf = (value) =>
              value == null
                ? null
                : 20 + ((max - value) / (max - min || 1)) * (height - 40);
            const pts = chain
              .map((node, i) => {
                const y = yOf(node.invert);
                return y == null ? null : `${20 + i * step},${y}`;
              })
              .filter(Boolean)
              .join(" ");
            const measured = chain
              .map((node, i) => {
                const y = yOf(node.measured);
                return y == null ? null : `${20 + i * step},${y}`;
              })
              .filter(Boolean)
              .join(" ");
            const cuts = (data.sections || []).filter((s) =>
              chain.some((node) => node.code === s.asset_code),
            );
            return (
              <svg
                key={index}
                viewBox={`0 0 ${width} ${height}`}
                className="profileSvg"
              >
                <polyline
                  fill="none"
                  stroke="#f9bb36"
                  strokeWidth="2"
                  points={pts}
                />
                {measured ? (
                  <polyline
                    fill="none"
                    stroke="#21cbd3"
                    strokeWidth="2"
                    strokeDasharray="4 3"
                    points={measured}
                  />
                ) : null}
                {chain.map((node, i) => (
                  <g key={node.id || i}>
                    <circle
                      cx={20 + i * step}
                      cy={yOf(node.invert) || height - 18}
                      r="4"
                      fill={node.invert == null ? "#f06b61" : "#42d88b"}
                    />
                    <text
                      x={20 + i * step}
                      y={height - 4}
                      textAnchor="middle"
                      fill="#c6d0d7"
                      fontSize="10"
                    >
                      {node.code}
                    </text>
                  </g>
                ))}
                {cuts.map((cut) => {
                  const idx = chain.findIndex((n) => n.code === cut.asset_code);
                  if (idx < 0) return null;
                  const cx = 20 + idx * step;
                  const top = yOf(chain[idx]?.cover) || 28;
                  const bot = yOf(chain[idx]?.invert) || height - 28;
                  const half = Math.min(18, (cut.width_m || 1.2) * 8);
                  return (
                    <polyline
                      key={cut.id}
                      fill="none"
                      stroke="#21cbd3"
                      strokeWidth="1.6"
                      points={`${cx - half},${top} ${cx - half * 0.4},${bot} ${cx + half * 0.4},${bot} ${cx + half},${top}`}
                    />
                  );
                })}
              </svg>
            );
          })}
        </section>
      ) : null}
      <section className="panel topoRegister">
        <div className="panelTitle">
          <h2>
            Registru coordonate
            <small>{points.length + assets.length} puncte afișate</small>
          </h2>
          <div className="topoFilters">
            <button
              className={filter === "all" ? "active" : ""}
              onClick={() => setFilter("all")}
            >
              Toate
            </button>
            <button
              className={filter === "warnings" ? "active" : ""}
              onClick={() => setFilter("warnings")}
            >
              Abateri
            </button>
            <button
              className={filter === "Cămin" ? "active" : ""}
              onClick={() => setFilter("Cămin")}
            >
              Cămine
            </button>
          </div>
        </div>
        <div className="pointRow head">
          <span>Cod</span>
          <span>Tip / tronson</span>
          <span>X / Y</span>
          <span>Z</span>
          <span>Abatere</span>
          <span>Status</span>
        </div>
        {points.map((p) => (
          <button
            className="pointRow"
            key={p.id}
            onClick={() => setSelected(p.id)}
          >
            <strong>{p.point_code}</strong>
            <span>
              <b>{p.object_type}</b>
              <small>{p.section}</small>
            </span>
            <span>
              <b>{p.x.toFixed(2)}</b>
              <small>{p.y.toFixed(2)}</small>
            </span>
            <strong>{p.z?.toFixed(2) || "—"}</strong>
            <span className={p.warning ? "danger" : ""}>
              {p.deviation_xy != null
                ? (p.deviation_xy * 100).toFixed(0) + " cm"
                : "—"}
            </span>
            <span className={"pointStatus " + p.status}>
              {statusText(p.status)}
            </span>
          </button>
        ))}
        {(filter === "all" || filter === "Cămin" ? assets : []).map((asset) => (
          <button
            className="pointRow"
            key={`asset-row-${asset.id}`}
            onClick={() => selectAsset(asset.code, asset.id)}
          >
            <strong>{asset.code}</strong>
            <span>
              <b>{asset.asset_type}</b>
              <small>{asset.layer}</small>
            </span>
            <span>
              <b>{asset.x.toFixed(2)}</b>
              <small>{asset.y.toFixed(2)}</small>
            </span>
            <strong>—</strong>
            <span>—</span>
            <span
              className={`pointStatus ${asset.status === "from_dxf" ? "" : "validated"}`}
            >
              {assetStatusText(asset.status)}
            </span>
          </button>
        ))}
      </section>
      <section className="panel topoRegister">
        <div className="panelTitle">
          <h2>
            Topologie rețea
            <small>
              {segments.length} tronsoane cămin → conductă → cămin ·{" "}
              {segments.filter((segment) => segment.status === "executed").length}{" "}
              executate
            </small>
          </h2>
        </div>
        <div className="pointRow head">
          <span>Amonte</span>
          <span>Aval</span>
          <span>Lungime</span>
          <span>Pantă</span>
          <span>Rețea</span>
          <span>Status</span>
        </div>
        {segments.map((segment) => (
          <button
            className="pointRow"
            key={`seg-${segment.id}`}
            onClick={() => selectSegment(segment.id)}
          >
            <strong>{segment.from_code}</strong>
            <span>
              <b>{segment.to_code}</b>
              <small>{segment.name}</small>
            </span>
            <strong>{segment.length_m.toFixed(1)} m</strong>
            <span className={segment.slope != null && segment.slope < 0.4 ? "danger" : ""}>
              <b>{segment.slope != null ? `${segment.slope.toFixed(2)}%` : "—"}</b>
              {segment.slope != null ? (
                <small>{dropPer6m(segment.slope)} cm/6m</small>
              ) : null}
            </span>
            <span>{layerTypes[segment.category]?.label || segment.category}</span>
            <span
              className={`pointStatus ${segment.status === "executed" ? "validated" : ""}`}
            >
              {segment.status === "executed" ? "Executat" : "Planificat"}
            </span>
          </button>
        ))}
        {!segments.length ? (
          <div className="empty">
            Importă DXF-ul, apoi reconstruiește rețeaua. Cotele nu sunt inventate.
          </div>
        ) : null}
      </section>
    </>
  );
}
