import React, { useEffect, useState } from "react";
import * as I from "lucide-react";
import {
  acceptFix,
  crossTrack,
  distanceToPath,
  haversine,
  nearestAsset,
  nextAlong,
} from "./geo.js";

export default function Excavator({ assets = [], segments = [], onClose }) {
  const [fix, setFix] = useState(null),
    [error, setError] = useState("");
  useEffect(() => {
    document.body.classList.add("hud-open");
    if (!navigator.geolocation) {
      setError("GPS indisponibil.");
      return () => document.body.classList.remove("hud-open");
    }
    const id = navigator.geolocation.watchPosition(
      (p) => {
        const next = {
          lat: p.coords.latitude,
          lon: p.coords.longitude,
          acc: p.coords.accuracy,
          alt: p.coords.altitude,
          at: Date.now(),
        };
        setFix((prev) => (acceptFix(prev, next) ? next : prev));
      },
      () => setError("Activează locația pentru HUD."),
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 },
    );
    return () => {
      navigator.geolocation.clearWatch(id);
      document.body.classList.remove("hud-open");
    };
  }, []);
  const hit = fix ? nearestAsset(assets, fix) : null;
  const here = hit?.asset;
  const nxt = nextAlong(here, assets, segments, fix);
  const to = nxt?.asset;
  const distNext =
    fix && to ? haversine(fix, { lat: to.lat, lon: to.lon }) : hit?.dist;
  const route = nxt?.segment?.geojson?.geometry?.coordinates;
  const offset =
    fix && here && to
      ? (distanceToPath(fix, route) ??
        Math.abs(
          crossTrack(fix, { lat: here.lat, lon: here.lon }, { lat: to.lat, lon: to.lon }),
        ))
      : null;
  const invert = here?.invert_elevation;
  const ok =
    offset != null && offset < Math.max(8, (fix?.acc || 10) * 1.2);
  const tone = !fix ? "wait" : ok ? "ok" : offset != null && offset < 25 ? "warn" : "bad";
  return (
    <div className={"excavator " + tone}>
      <button className="hudClose" onClick={onClose}>
        <I.X />
      </button>
      <p className="hudKicker">MOD EXCAVATOR</p>
      <h1>
        {here?.code || "—"}
        {to ? <span> → {to.code}</span> : null}
      </h1>
      <strong className="hudBig">
        {distNext != null && Number.isFinite(distNext)
          ? distNext < 1000
            ? distNext.toFixed(1)
            : (distNext / 1000).toFixed(2)
          : "—"}
        <small>{distNext != null && distNext >= 1000 ? "km" : "m"}</small>
      </strong>
      <p className="hudLabel">până la următorul CP</p>
      <div className="hudGrid">
        <div>
          <small>OFFSET AX</small>
          <b>
            {offset != null ? `${offset.toFixed(1)} m` : "—"}
          </b>
        </div>
        <div>
          <small>RADIER PROIECTAT</small>
          <b>{invert != null ? invert.toFixed(2) : "nespec."}</b>
        </div>
        <div>
          <small>GPS</small>
          <b>{fix ? `±${Math.round(fix.acc)} m` : "fără fix"}</b>
        </div>
        <div>
          <small>PANTĂ</small>
          <b>
            {nxt?.segment?.slope != null
              ? `${nxt.segment.slope.toFixed(2)}%`
              : here?.slope != null
                ? `${here.slope.toFixed(2)}%`
                : "—"}
          </b>
        </div>
      </div>
      <em className={"hudStatus " + tone}>
        {!fix
          ? error || "Aștept sateliții…"
          : ok
            ? "PE AX · VERDE"
            : "ÎN AFARA AXULUI"}
      </em>
      <span className="hudHint">Rotește telefonul peisaj · cifre de cabină</span>
    </div>
  );
}
