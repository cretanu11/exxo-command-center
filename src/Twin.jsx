import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import proj4 from "proj4";
import { STEREO70 } from "../crs.mjs";
import { acceptFix, haversine } from "./geo.js";

proj4.defs("EPSG:3844", STEREO70);

const statusColor = {
  from_dxf: 0xf9bb36,
  in_progress: 0x74b6ff,
  executed: 0x42d88b,
  validated: 0x21cbd3,
  planned: 0xf9bb36,
};
const DEFAULT_DEPTH = 2; // m, când lipsește cota radier
const PIPE_RADIUS = 0.2;
const SHAFT_RADIUS = 0.5;

function dropPer6m(slopePercent) {
  return (Number(slopePercent) * 6).toFixed(1);
}

function makeLidTexture() {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  const cx = size / 2,
    cy = size / 2;
  ctx.fillStyle = "#2b2f33";
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = "#3a3f44";
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.48, 0, Math.PI * 2);
  ctx.fill();
  for (let r = size * 0.44; r > size * 0.08; r -= size * 0.06) {
    ctx.strokeStyle = "#24282c";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.strokeStyle = "#4a5056";
  ctx.lineWidth = 3;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * size * 0.1, cy + Math.sin(a) * size * 0.1);
    ctx.lineTo(cx + Math.cos(a) * size * 0.46, cy + Math.sin(a) * size * 0.46);
    ctx.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function makeLabel(text, accent = "#f3f5f6") {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#081016e6";
  ctx.beginPath();
  ctx.roundRect(4, 4, 248, 56, 12);
  ctx.fill();
  ctx.fillStyle = accent;
  ctx.font = "700 30px Manrope, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(text, 128, 43);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      depthTest: false,
      sizeAttenuation: false,
    }),
  );
  // Fără atenuare cu distanța: eticheta rămâne lizibilă și de aproape și de departe.
  sprite.scale.set(0.085, 0.02125, 1);
  sprite.center.set(0.5, 0);
  sprite.renderOrder = 10;
  return sprite;
}

// ArcGIS refuză exportul în Stereo 70 și orice rezoluție sub ~0,6 m/px aici,
// așa că cerem anvelopa Web Mercator a terenului și mapăm UV-urile exact prin proj4.
async function loadSatelliteTexture(minX, minY, maxX, maxY) {
  const corners = [
    [minX, minY],
    [maxX, minY],
    [maxX, maxY],
    [minX, maxY],
  ].map((c) => proj4("EPSG:3844", "EPSG:3857", c));
  const extent = {
    xmin: Math.min(...corners.map((c) => c[0])),
    xmax: Math.max(...corners.map((c) => c[0])),
    ymin: Math.min(...corners.map((c) => c[1])),
    ymax: Math.max(...corners.map((c) => c[1])),
  };
  const w = extent.xmax - extent.xmin,
    d = extent.ymax - extent.ymin;
  const px = Math.round(Math.min(2048, w / 0.62));
  const py = Math.round((px * d) / w);
  const url =
    `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?` +
    `bbox=${extent.xmin},${extent.ymin},${extent.xmax},${extent.ymax}&bboxSR=3857&imageSR=3857&size=${px},${py}&format=jpg&f=image`;
  try {
    const tex = await new Promise((resolve, reject) =>
      new THREE.TextureLoader().load(url, resolve, undefined, reject),
    );
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    return { tex, extent };
  } catch {
    return null;
  }
}

// Dimensiuni minime ca obiectele să rămână vizibile și pe rețele întinse.
function visibleSizes(siteRadius) {
  return {
    pipe: Math.min(0.5, Math.max(PIPE_RADIUS, siteRadius / 450)),
    shaft: Math.min(1.1, Math.max(SHAFT_RADIUS, siteRadius / 180)),
  };
}

// Interpolare IDW a cotei terenului din capacele căminelor cu CT cunoscută.
function makeSurface(covers, fallback) {
  if (!covers.length) return () => fallback;
  return (x, y) => {
    let num = 0,
      den = 0;
    for (const c of covers) {
      const d2 = (c.x - x) ** 2 + (c.y - y) ** 2;
      if (d2 < 0.01) return c.z;
      const w = 1 / (d2 * d2);
      num += w * c.z;
      den += w;
    }
    return num / den;
  };
}

// Profil longitudinal al tronsonului: teren (CT) și radier (CR) proiectat,
// plus radierul măsurat dacă există. Exagerare verticală automată.
function Profile({ segment, assets }) {
  const from = assets.find((a) => a.id === segment.from_asset_id);
  const to = assets.find((a) => a.id === segment.to_asset_id);
  const ctA = from?.cover_elevation,
    ctB = to?.cover_elevation,
    crA = segment.invert_from ?? from?.invert_elevation,
    crB = segment.invert_to ?? to?.invert_elevation;
  if ([ctA, ctB, crA, crB].some((v) => v == null))
    return <span>Profil indisponibil: lipsesc cote CT/CR.</span>;
  const W = 220,
    H = 78,
    px = 34,
    py = 10;
  const measured = [
    from?.measured_invert ?? from?.measured_z,
    to?.measured_invert ?? to?.measured_z,
  ];
  const zs = [ctA, ctB, crA, crB, ...measured.filter((v) => v != null)];
  const zMin = Math.min(...zs),
    zMax = Math.max(...zs);
  const y = (z) =>
    py + (1 - (z - zMin) / Math.max(0.5, zMax - zMin)) * (H - 2 * py);
  const x0 = px,
    x1 = W - px;
  return (
    <svg className="twinProfile" viewBox={`0 0 ${W} ${H}`} role="img">
      <polygon
        points={`${x0},${y(ctA)} ${x1},${y(ctB)} ${x1},${y(crB)} ${x0},${y(crA)}`}
        fill="#f9bb3614"
      />
      <line
        x1={x0}
        y1={y(ctA)}
        x2={x1}
        y2={y(ctB)}
        stroke="#8fa0ad"
        strokeWidth="1.5"
      />
      <line
        x1={x0}
        y1={y(crA)}
        x2={x1}
        y2={y(crB)}
        stroke="#f9bb36"
        strokeWidth="2"
      />
      {measured.map((z, i) =>
        z != null ? (
          <circle key={i} cx={i ? x1 : x0} cy={y(z)} r="3" fill="#42d88b" />
        ) : null,
      )}
      <text x={x0 - 4} y={y(ctA) + 3} textAnchor="end">
        {ctA.toFixed(2)}
      </text>
      <text x={x0 - 4} y={y(crA) + 3} textAnchor="end">
        {crA.toFixed(2)}
      </text>
      <text x={x1 + 4} y={y(ctB) + 3}>
        {ctB.toFixed(2)}
      </text>
      <text x={x1 + 4} y={y(crB) + 3}>
        {crB.toFixed(2)}
      </text>
      <text x={(x0 + x1) / 2} y={H - 1} textAnchor="middle" className="muted">
        {segment.from_code} → {segment.to_code} · {(ctA - crA).toFixed(2)} m /{" "}
        {(ctB - crB).toFixed(2)} m adâncime
      </text>
    </svg>
  );
}

function disposeScene(scene) {
  scene.traverse((obj) => {
    obj.geometry?.dispose?.();
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (!m) continue;
      m.map?.dispose?.();
      m.dispose?.();
    }
  });
}

export default function Twin({
  assets = [],
  segments = [],
  playDate = null,
  playing = false,
  selectedAsset = null,
  selectedSegmentId = null,
  onSelectAsset,
  onSelectSegment,
}) {
  const el = useRef(null);
  const stateRef = useRef({});
  const cameraRef = useRef(null);
  const hoverRef = useRef(null);
  const selectedRef = useRef(selectedAsset);
  selectedRef.current = selectedAsset;
  const [pipeInfo, setPipeInfo] = useState(null);
  const [vz, setVz] = useState(1);
  const [xray, setXray] = useState(false);
  const [gpsOn, setGpsOn] = useState(false);
  const [gps, setGps] = useState(null);

  useEffect(() => {
    const host = el.current;
    if (!host) return;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x081016);
    const camera = new THREE.PerspectiveCamera(
      50,
      host.clientWidth / Math.max(host.clientHeight, 1),
      0.2,
      20000,
    );
    // Telefoanele de teren mai slabe: fără antialias, umbre mai mici, DPR limitat.
    const lowEnd =
      (navigator.hardwareConcurrency || 8) <= 4 ||
      (navigator.deviceMemory != null && navigator.deviceMemory <= 4);
    const renderer = new THREE.WebGLRenderer({ antialias: !lowEnd });
    renderer.setPixelRatio(Math.min(devicePixelRatio, lowEnd ? 1.25 : 2));
    renderer.setSize(host.clientWidth, host.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    host.appendChild(renderer.domElement);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.enablePan = true;
    controls.maxPolarAngle = Math.PI * 0.62;
    controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    scene.add(new THREE.HemisphereLight(0xdde9f5, 0x27313a, 1.15));
    const sun = new THREE.DirectionalLight(0xffe6b0, 1.3);
    sun.castShadow = true;
    sun.shadow.mapSize.set(lowEnd ? 1024 : 2048, lowEnd ? 1024 : 2048);
    sun.shadow.bias = -0.0008;
    scene.add(sun);

    const usable = assets.filter(
      (a) => Number.isFinite(a.x) && Number.isFinite(a.y),
    );
    const cx = usable.reduce((s, a) => s + a.x, 0) / (usable.length || 1);
    const cy = usable.reduce((s, a) => s + a.y, 0) / (usable.length || 1);
    const covers = usable
      .filter((a) => a.cover_elevation != null)
      .map((a) => ({ x: a.x, y: a.y, z: a.cover_elevation }));
    const z0 = covers.length
      ? covers.reduce((s, c) => s + c.z, 0) / covers.length
      : 0;
    const surface = makeSurface(covers, z0);
    // Stereo 70 (x est, y nord) → scenă (x est, y sus, z sud)
    const toLocal = (x, y, z) =>
      new THREE.Vector3(x - cx, (z - z0) * vz, -(y - cy));
    const pad = 30;
    const minX = usable.length
      ? Math.min(...usable.map((a) => a.x)) - pad
      : cx - 60;
    const maxX = usable.length
      ? Math.max(...usable.map((a) => a.x)) + pad
      : cx + 60;
    const minY = usable.length
      ? Math.min(...usable.map((a) => a.y)) - pad
      : cy - 60;
    const maxY = usable.length
      ? Math.max(...usable.map((a) => a.y)) + pad
      : cy + 60;
    const groundW = Math.max(80, maxX - minX),
      groundD = Math.max(80, maxY - minY);
    const groundCx = (minX + maxX) / 2,
      groundCy = (minY + maxY) / 2;
    const radius = Math.max(40, Math.hypot(maxX - minX, maxY - minY) / 2);
    const sizes = visibleSizes(radius);

    const groundGeo = new THREE.PlaneGeometry(groundW, groundD, 48, 48);
    const pos = groundGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const gx = groundCx + pos.getX(i),
        gy = groundCy + pos.getY(i);
      pos.setZ(i, (surface(gx, gy) - z0) * vz);
    }
    groundGeo.computeVertexNormals();
    const mapGroundUv = (extent) => {
      const uv = groundGeo.attributes.uv;
      for (let i = 0; i < pos.count; i++) {
        const [mx, my] = proj4("EPSG:3844", "EPSG:3857", [
          groundCx + pos.getX(i),
          groundCy + pos.getY(i),
        ]);
        uv.setXY(
          i,
          (mx - extent.xmin) / (extent.xmax - extent.xmin),
          (my - extent.ymin) / (extent.ymax - extent.ymin),
        );
      }
      uv.needsUpdate = true;
    };
    const groundMat = new THREE.MeshStandardMaterial({
      color: 0x243138,
      roughness: 1,
      metalness: 0,
      transparent: true,
      opacity: xray ? 0.28 : 0.92,
      side: THREE.DoubleSide,
    });
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(groundCx - cx, 0, -(groundCy - cy));
    ground.receiveShadow = true;
    scene.add(ground);
    loadSatelliteTexture(minX, minY, maxX, maxY).then((result) => {
      if (!result || stateRef.current.dead) return;
      mapGroundUv(result.extent);
      groundMat.map = result.tex;
      groundMat.color.set(0xffffff);
      groundMat.needsUpdate = true;
    });
    const half = Math.max(groundW, groundD) / 2;
    sun.position.set(half * 0.6, half * 1.2, half * 0.4);
    sun.shadow.camera.left = -half;
    sun.shadow.camera.right = half;
    sun.shadow.camera.top = half;
    sun.shadow.camera.bottom = -half;
    sun.shadow.camera.far = half * 4;

    const cutoff = playDate ? new Date(playDate).getTime() : Infinity;
    const isExecuted = (segment) => {
      if (segment.status !== "executed" && segment.status !== "validated")
        return false;
      if (!playDate) return true;
      const stamp = segment.executed_at || segment.created_at;
      if (!stamp) return true;
      return new Date(stamp).getTime() <= cutoff;
    };

    const lidTexture = makeLidTexture();
    const pickables = [];
    const assetGroups = new Map();
    const segmentMeshes = new Map();
    const byId = new Map(usable.map((a) => [a.id, a]));
    const coverOf = (a) => a.cover_elevation ?? surface(a.x, a.y);
    const invertOf = (a) => a.invert_elevation ?? coverOf(a) - DEFAULT_DEPTH;
    for (const asset of usable) {
      const gully = /gur[ăa] de scurgere/i.test(asset.asset_type || "");
      const separator = /separator/i.test(asset.asset_type || "");
      const coverZ = coverOf(asset),
        invertZ = Math.min(
          asset.invert_elevation ?? coverZ - (gully ? 1 : DEFAULT_DEPTH),
          coverZ - 0.4,
        );
      const top = toLocal(asset.x, asset.y, coverZ);
      const height = (coverZ - invertZ) * vz;
      const color = new THREE.Color(statusColor[asset.status] || 0xf9bb36);
      const group = new THREE.Group();
      group.position.set(top.x, 0, top.z);
      if (gully) {
        // Gură de scurgere: cutie mică cu grătar, nu cămin cilindric.
        const s = sizes.shaft * 0.9;
        const box = new THREE.Mesh(
          new THREE.BoxGeometry(s, height, s * 0.7),
          new THREE.MeshStandardMaterial({ color: 0x74b6ff, roughness: 0.7 }),
        );
        box.position.y = top.y - height / 2;
        box.castShadow = true;
        const grate = new THREE.Mesh(
          new THREE.BoxGeometry(s * 1.05, s * 0.08, s * 0.75),
          new THREE.MeshStandardMaterial({
            color: 0x2b2f33,
            metalness: 0.6,
            roughness: 0.5,
          }),
        );
        grate.position.y = top.y + s * 0.04;
        group.add(box, grate);
        scene.add(group);
        for (const m of [box, grate]) {
          m.userData.kind = "asset";
          m.userData.asset = asset;
          pickables.push(m);
        }
        const sprite = makeLabel(asset.code, "#9ad0ff");
        sprite.position.set(top.x, top.y + s * 0.5, top.z);
        sprite.userData.minor = true;
        scene.add(sprite);
        assetGroups.set(asset.code, {
          meshes: [box, grate],
          sprite,
          anchor: top.clone(),
        });
        continue;
      }
      const r = sizes.shaft * (separator ? 1.8 : 1);
      const shaft = new THREE.Mesh(
        new THREE.CylinderGeometry(r, r, height, 20),
        new THREE.MeshStandardMaterial({ color, roughness: 0.6 }),
      );
      shaft.position.y = top.y - height / 2;
      shaft.castShadow = true;
      group.add(shaft);
      const collar = new THREE.Mesh(
        new THREE.CylinderGeometry(r * 1.25, r * 1.4, r * 0.24, 24),
        new THREE.MeshStandardMaterial({
          color: 0x3a3f44,
          roughness: 0.5,
          metalness: 0.6,
        }),
      );
      collar.position.y = top.y + r * 0.12;
      collar.castShadow = true;
      group.add(collar);
      const lid = new THREE.Mesh(
        new THREE.CylinderGeometry(r * 1.1, r * 1.1, r * 0.1, 24),
        new THREE.MeshStandardMaterial({
          map: lidTexture,
          roughness: 0.65,
          metalness: 0.4,
        }),
      );
      lid.position.y = top.y + r * 0.25;
      group.add(lid);
      scene.add(group);
      const meshes = [shaft, collar, lid];
      for (const m of meshes) {
        m.userData.kind = "asset";
        m.userData.asset = asset;
        pickables.push(m);
      }
      const sprite = makeLabel(asset.code);
      sprite.position.set(top.x, top.y + r * 0.6, top.z);
      scene.add(sprite);
      assetGroups.set(asset.code, { meshes, sprite, anchor: top.clone() });
    }

    // Raza reală din DN (mm), scalată cu același factor de vizibilitate.
    const pipeRadius = (segment) =>
      segment.dn
        ? Math.max(0.05, (segment.dn / 2000) * (sizes.pipe / PIPE_RADIUS))
        : sizes.pipe;
    const executedPath = [];
    for (const segment of segments) {
      const from = byId.get(segment.from_asset_id);
      const to = byId.get(segment.to_asset_id);
      if (!from || !to) continue;
      const executed = isExecuted(segment);
      const radius = pipeRadius(segment);
      const jointGeo = new THREE.SphereGeometry(radius, 10, 10);
      const coords = segment.geojson?.geometry?.coordinates;
      let xy =
        Array.isArray(coords) && coords.length >= 2
          ? coords.map((c) => proj4("EPSG:4326", "EPSG:3844", [c[0], c[1]]))
          : [
              [from.x, from.y],
              [to.x, to.y],
            ];
      // Traseul din DXF poate fi salvat în sens invers față de amonte → aval.
      if (
        Math.hypot(xy[0][0] - from.x, xy[0][1] - from.y) >
        Math.hypot(xy.at(-1)[0] - from.x, xy.at(-1)[1] - from.y)
      )
        xy = [...xy].reverse();
      xy[0] = [from.x, from.y];
      xy[xy.length - 1] = [to.x, to.y];
      const zFrom = segment.invert_from ?? invertOf(from),
        zTo = segment.invert_to ?? invertOf(to);
      const lengths = [0];
      for (let i = 1; i < xy.length; i++)
        lengths.push(
          lengths[i - 1] +
            Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]),
        );
      const total = lengths.at(-1) || 1;
      const pts = xy.map((p, i) =>
        toLocal(p[0], p[1], zFrom + ((zTo - zFrom) * lengths[i]) / total),
      );
      const material = new THREE.MeshStandardMaterial({
        color: executed ? 0x42d88b : 0xf9bb36,
        roughness: 0.4,
        metalness: 0.1,
      });
      const pipe = new THREE.Group();
      pipe.userData.kind = "segment";
      pipe.userData.segment = segment;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1],
          b = pts[i];
        const dir = new THREE.Vector3().subVectors(b, a);
        const len = dir.length();
        if (len < 0.05) continue;
        const piece = new THREE.Mesh(
          new THREE.CylinderGeometry(radius, radius, len, 12),
          material,
        );
        piece.position.copy(a).add(b).multiplyScalar(0.5);
        piece.quaternion.setFromUnitVectors(
          new THREE.Vector3(0, 1, 0),
          dir.normalize(),
        );
        piece.castShadow = true;
        piece.userData.kind = "segment";
        piece.userData.segment = segment;
        pipe.add(piece);
        pickables.push(piece);
        if (i < pts.length - 1) {
          const joint = new THREE.Mesh(jointGeo, material);
          joint.position.copy(b);
          pipe.add(joint);
        }
      }
      scene.add(pipe);
      segmentMeshes.set(segment.id, { material });
      if (executed) executedPath.push(pts[0], pts.at(-1));
    }

    // Poziția telefonului: disc albastru + inel cu raza preciziei GPS.
    const gpsGroup = new THREE.Group();
    gpsGroup.visible = false;
    const gpsDot = new THREE.Mesh(
      new THREE.CylinderGeometry(0.7, 0.7, 0.2, 24),
      new THREE.MeshStandardMaterial({
        color: 0x3b9dff,
        emissive: 0x1d6fd1,
        emissiveIntensity: 0.8,
      }),
    );
    const gpsRing = new THREE.Mesh(
      new THREE.RingGeometry(0.9, 1, 48),
      new THREE.MeshBasicMaterial({
        color: 0x74b6ff,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    gpsRing.rotation.x = -Math.PI / 2;
    gpsRing.position.y = 0.05;
    const gpsBeam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.06, 0.06, 12, 6),
      new THREE.MeshBasicMaterial({
        color: 0x74b6ff,
        transparent: true,
        opacity: 0.5,
      }),
    );
    gpsBeam.position.y = 6;
    gpsGroup.add(gpsDot, gpsRing, gpsBeam);
    scene.add(gpsGroup);

    // Cadrare pe rețea; pe selecție camera alunecă spre cămin fără să sară.
    const home = new THREE.Vector3(0, 0, 0);
    const saved = cameraRef.current;
    if (saved && saved.assets === assets) {
      // Schimbarea scării verticale reconstruiește scena: păstrăm camera,
      // scalând doar înălțimile cu noul factor.
      const k = vz / saved.vz;
      camera.position.set(saved.pos.x, saved.pos.y * k, saved.pos.z);
      controls.target.set(saved.target.x, saved.target.y * k, saved.target.z);
    } else {
      camera.position.set(radius * 0.55, radius * 0.7, radius * 0.85);
      controls.target.copy(home);
    }
    let flyTo = null;

    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let downPos = null,
      hovered = null;
    function pickAt(clientX, clientY) {
      const rect = renderer.domElement.getBoundingClientRect();
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      return raycaster.intersectObjects(pickables, false)[0]?.object || null;
    }
    function onPointerDown(e) {
      downPos = { x: e.clientX, y: e.clientY };
    }
    function onPointerMove(e) {
      if (e.pointerType !== "mouse") return;
      const hit = pickAt(e.clientX, e.clientY);
      if (hit !== hovered) {
        hovered = hit;
        renderer.domElement.style.cursor = hit ? "pointer" : "";
        hoverRef.current =
          hit?.userData.kind === "asset" ? hit.userData.asset.code : null;
      }
    }
    function onPointerUp(e) {
      if (!downPos) return;
      const moved = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
      downPos = null;
      if (moved > 8) return;
      const hit = pickAt(e.clientX, e.clientY);
      if (!hit) {
        setPipeInfo(null);
        return;
      }
      if (hit.userData.kind === "asset") {
        setPipeInfo(null);
        onSelectAsset?.(hit.userData.asset.code, hit.userData.asset.id);
      } else {
        onSelectSegment?.(hit.userData.segment.id);
        setPipeInfo(hit.userData.segment);
      }
    }
    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointermove", onPointerMove);
    renderer.domElement.addEventListener("pointerup", onPointerUp);

    stateRef.current = {
      assetGroups,
      segmentMeshes,
      groundMat,
      gpsGroup,
      gpsRing,
      toLocal,
      surface,
      recenter: () => {
        flyTo = home.clone();
      },
      focusAsset: (code) => {
        const g = assetGroups.get(code);
        if (g) flyTo = g.anchor.clone();
      },
    };
    let frame;
    const t0 = performance.now();
    const tick = () => {
      if (stateRef.current.dead) return;
      const distance = camera.position.distanceTo(controls.target);
      const close = distance < radius * 1.6;
      const veryClose = distance < radius * 0.7;
      for (const [code, g] of assetGroups)
        g.sprite.visible =
          (g.sprite.userData.minor ? veryClose : close) ||
          code === selectedRef.current ||
          code === hoverRef.current;
      if (flyTo) {
        const delta = new THREE.Vector3()
          .subVectors(flyTo, controls.target)
          .multiplyScalar(0.12);
        controls.target.add(delta);
        camera.position.add(delta);
        if (controls.target.distanceTo(flyTo) < 0.05) flyTo = null;
      }
      if (playing && executedPath.length > 1) {
        const u = ((performance.now() - t0) / 9000) % 1;
        const i = Math.min(
          executedPath.length - 2,
          Math.floor(u * (executedPath.length - 1)),
        );
        const local = u * (executedPath.length - 1) - i;
        const here = executedPath[i].clone().lerp(executedPath[i + 1], local);
        camera.position.copy(here).add(new THREE.Vector3(14, 16, 14));
        controls.target.copy(
          executedPath[Math.min(executedPath.length - 1, i + 1)],
        );
      }
      controls.update();
      renderer.render(scene, camera);
      frame = requestAnimationFrame(tick);
    };
    tick();
    const onResize = () => {
      camera.aspect = host.clientWidth / Math.max(host.clientHeight, 1);
      camera.updateProjectionMatrix();
      renderer.setSize(host.clientWidth, host.clientHeight);
    };
    const ro = new ResizeObserver(onResize);
    ro.observe(host);
    return () => {
      cameraRef.current = {
        assets,
        vz,
        pos: camera.position.clone(),
        target: controls.target.clone(),
      };
      stateRef.current.dead = true;
      cancelAnimationFrame(frame);
      ro.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      controls.dispose();
      disposeScene(scene);
      renderer.dispose();
      host.innerHTML = "";
    };
  }, [assets, segments, playDate, playing, vz]);

  useEffect(() => {
    const mat = stateRef.current.groundMat;
    if (mat) mat.opacity = xray ? 0.28 : 0.92;
  }, [xray]);

  useEffect(() => {
    const groups = stateRef.current.assetGroups;
    if (!groups) return;
    for (const [code, g] of groups) {
      const on = code === selectedAsset;
      for (const mesh of g.meshes) {
        if (!mesh.material.emissive) continue;
        mesh.material.emissive.set(on ? 0xf9bb36 : 0x000000);
        mesh.material.emissiveIntensity = on ? 0.6 : 0;
      }
    }
    if (selectedAsset) stateRef.current.focusAsset?.(selectedAsset);
  }, [selectedAsset]);

  useEffect(() => {
    const meshes = stateRef.current.segmentMeshes;
    if (!meshes) return;
    for (const [id, { material }] of meshes) {
      const on = id === Number(selectedSegmentId);
      material.emissive.set(on ? 0xffffff : 0x000000);
      material.emissiveIntensity = on ? 0.45 : 0;
    }
  }, [selectedSegmentId]);

  // GPS live din telefon, proiectat în Stereo 70 și așezat pe teren.
  useEffect(() => {
    if (!gpsOn) {
      setGps(null);
      if (stateRef.current.gpsGroup) stateRef.current.gpsGroup.visible = false;
      return;
    }
    if (!navigator.geolocation) {
      setGps({ error: "GPS indisponibil pe acest dispozitiv." });
      return;
    }
    let last = null;
    const id = navigator.geolocation.watchPosition(
      (p) => {
        const fix = {
          lat: p.coords.latitude,
          lon: p.coords.longitude,
          acc: p.coords.accuracy,
          at: Date.now(),
        };
        if (!acceptFix(last, fix)) return;
        last = fix;
        const [x, y] = proj4("EPSG:4326", "EPSG:3844", [fix.lon, fix.lat]);
        const { toLocal, surface, gpsGroup, gpsRing } = stateRef.current;
        if (!toLocal) return;
        const p3 = toLocal(x, y, surface(x, y));
        gpsGroup.position.set(p3.x, p3.y + 0.1, p3.z);
        const r = Math.max(1, fix.acc || 1);
        gpsRing.scale.set(r, r, 1);
        gpsGroup.visible = true;
        let nearest = null;
        for (const a of assets) {
          if (a.lat == null) continue;
          const d = haversine(fix, { lat: a.lat, lon: a.lon });
          if (!nearest || d < nearest.d) nearest = { code: a.code, d };
        }
        setGps({ ...fix, nearest });
      },
      () => setGps({ error: "Locația nu e disponibilă. Activează GPS-ul." }),
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [gpsOn, assets]);

  const manholes = assets.filter(
    (a) => !/gur[ăa] de scurgere/i.test(a.asset_type || ""),
  );
  const withInvert = manholes.filter(
    (a) => a.cover_elevation != null && a.invert_elevation != null,
  ).length;
  return (
    <div className="twinWrap">
      <div className="twinStage" ref={el} />
      <div className="twinTools">
        <div className="twinSeg" role="group" aria-label="Scară verticală">
          {[1, 2, 4].map((v) => (
            <button
              key={v}
              className={vz === v ? "active" : ""}
              onClick={() => setVz(v)}
              title="Exagerare verticală"
            >
              ×{v}
            </button>
          ))}
        </div>
        <button
          className={xray ? "active" : ""}
          onClick={() => setXray((v) => !v)}
        >
          Subteran
        </button>
        <button
          className={gpsOn ? "active" : ""}
          onClick={() => setGpsOn((v) => !v)}
        >
          Locația mea
        </button>
        <button onClick={() => stateRef.current.recenter?.()}>
          Recentrează
        </button>
      </div>
      {pipeInfo ? (
        <div className="twinPipeInfo">
          <button className="twinPipeClose" onClick={() => setPipeInfo(null)}>
            ×
          </button>
          <strong>
            {pipeInfo.from_code} → {pipeInfo.to_code}
          </strong>
          <span>
            {pipeInfo.length_m?.toFixed(1)} m
            {pipeInfo.design_length != null
              ? ` · plan ${pipeInfo.design_length.toFixed(1)} m`
              : ""}
          </span>
          {pipeInfo.material || pipeInfo.dn ? (
            <span>
              {[pipeInfo.material, pipeInfo.dn ? `DN${pipeInfo.dn}` : null]
                .filter(Boolean)
                .join(" ")}
            </span>
          ) : null}
          <span>
            {pipeInfo.slope != null
              ? `${pipeInfo.slope.toFixed(2)}% · ${dropPer6m(pipeInfo.slope)} cm / 6 m`
              : "pantă nedeterminată"}
            {pipeInfo.design_slope != null
              ? ` · plan ${pipeInfo.design_slope.toFixed(2)}%`
              : ""}
          </span>
          {pipeInfo.warning ? (
            <span className="danger">{pipeInfo.warning}</span>
          ) : null}
          {pipeInfo.invert_from != null && pipeInfo.invert_to != null ? (
            <span>
              radier {pipeInfo.invert_from.toFixed(2)} →{" "}
              {pipeInfo.invert_to.toFixed(2)}
            </span>
          ) : null}
          <span className={pipeInfo.status === "executed" ? "safeText" : ""}>
            {pipeInfo.status === "executed" ? "Executat" : "Planificat"}
          </span>
          <Profile segment={pipeInfo} assets={assets} />
        </div>
      ) : null}
      <div className="twinLegend">
        {gps?.error ? (
          <span className="danger">{gps.error}</span>
        ) : gps ? (
          <span>
            GPS ±{Math.round(gps.acc || 0)} m
            {gps.nearest
              ? ` · ${gps.nearest.d.toFixed(0)} m până la ${gps.nearest.code}`
              : ""}
          </span>
        ) : gpsOn ? (
          <span>Aștept sateliții…</span>
        ) : (
          <span>
            Scară reală {vz > 1 ? `· adâncimi ×${vz}` : ""} · {withInvert}/
            {manholes.length} cămine cu CT și CR
            {withInvert < manholes.length
              ? ` · restul la ${DEFAULT_DEPTH} m estimat`
              : ""}
          </span>
        )}
      </div>
    </div>
  );
}
