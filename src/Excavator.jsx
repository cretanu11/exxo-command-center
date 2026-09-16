import React, { useEffect, useRef, useState } from "react";
import * as I from "lucide-react";
import { speakRo } from "./speak.js";
import {
  acceptFix,
  crossTrack,
  distanceToPath,
  haversine,
  nearestAsset,
  nextAlong,
} from "./geo.js";

// „Sună înainte să sapi”: bip + voce când cupa se apropie de o traversare
// de apă/gaz/electric/telecom din plan.
function beep(strength = 1) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "square";
    osc.frequency.value = strength > 1 ? 1200 : 880;
    gain.gain.value = 0.25;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (strength > 1 ? 0.5 : 0.18));
    osc.onended = () => ctx.close();
  } catch {}
}

export default function Excavator({
  assets = [],
  segments = [],
  conflicts = [],
  onClose,
}) {
  const [fix, setFix] = useState(null),
    [error, setError] = useState("");
  const warnedRef = useRef({});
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
  const manholes = assets.filter((a) => !/gur[ăa] de scurgere/i.test(a.asset_type || ""));
  const hit = fix ? nearestAsset(manholes, fix) : null;
  const here = hit?.asset;
  // Ghidarea urmează linia principală; racordurile gurilor de scurgere (2–8 m)
  // ar trimite excavatorul spre o gură de scurgere în loc de căminul următor.
  const mainSegments = segments.filter((s) => s.category !== "racord");
  const nxt = nextAlong(here, assets, mainSegments, fix);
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
  const danger = fix
    ? conflicts
        .filter((c) => c.lat != null && c.lon != null)
        .map((c) => ({ ...c, d: haversine(fix, { lat: c.lat, lon: c.lon }) }))
        .filter((c) => c.d < 30)
        .sort((a, b) => a.d - b.d)[0] || null
    : null;
  useEffect(() => {
    if (!danger) return;
    const key = `${danger.id}`;
    const near = danger.d < 8 + (fix?.acc || 0);
    const last = warnedRef.current[key] || 0;
    if (near && Date.now() - last > 6000) {
      warnedRef.current[key] = Date.now();
      beep(2);
      speakRo(`Atenție. ${danger.utility_type} la ${danger.d.toFixed(0)} metri. Sondaj manual.`);
    } else if (!near && !last) {
      warnedRef.current[key] = 1;
      beep(1);
    }
  }, [danger?.id, danger && danger.d < 8 + (fix?.acc || 0)]);
  return (
    <div className={"excavator " + tone}>
      <button className="hudClose" onClick={onClose}>
        <I.X />
      </button>
      <p className="hudKicker">MOD EXCAVATOR</p>
      {danger ? (
        <div className={"hudAlert" + (danger.d < 8 + (fix?.acc || 0) ? " near" : "")}>
          <I.TriangleAlert />
          <span>
            <b>
              {String(danger.utility_type).toUpperCase()} la {danger.d.toFixed(0)} m
            </b>
            {danger.distance_m === 0 ? "traversare" : `la ${Number(danger.distance_m).toFixed(1)} m de ax`} · sondaj manual
          </span>
        </div>
      ) : null}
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
