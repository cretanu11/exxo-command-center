import React, { useEffect, useRef, useState } from "react";
import * as I from "lucide-react";
import {
  acceptFix,
  bearing,
  cameraHeadingFromEvent,
  haversine,
  wrapDelta,
} from "./geo.js";

const FOV = 58;

export default function ArCam({
  assets = [],
  segments = [],
  conflicts = [],
  onClose,
}) {
  const videoRef = useRef(null),
    canvasRef = useRef(null),
    streamRef = useRef(null),
    state = useRef({
      heading: 0,
      pos: null,
      frontFacing: false,
      absoluteSeen: false,
    });
  const [started, setStarted] = useState(false),
    [ready, setReady] = useState(false),
    [msg, setMsg] = useState(""),
    [headingOffset, setHeadingOffset] = useState(
      () => Number(localStorage.getItem("exxo_ar_heading_offset")) || 0,
    );
  const headingOffsetRef = useRef(headingOffset);

  useEffect(() => {
    document.body.classList.add("hud-open");
    let frame,
      dead = false,
      geoId;
    const onOri = (e) => {
      const h = cameraHeadingFromEvent(e);
      if (h != null) {
        state.current.absoluteSeen = true;
        state.current.heading = h;
      }
    };
    const onOriFallback = (e) => {
      if (state.current.absoluteSeen && e.absolute !== true) return;
      const h = cameraHeadingFromEvent(e);
      if (h != null) state.current.heading = h;
    };
    addEventListener("deviceorientationabsolute", onOri, true);
    addEventListener("deviceorientation", onOriFallback, true);
    if (navigator.geolocation)
      geoId = navigator.geolocation.watchPosition(
        (p) => {
          const fix = {
            lat: p.coords.latitude,
            lon: p.coords.longitude,
            acc: p.coords.accuracy,
            at: Date.now(),
          };
          if (acceptFix(state.current.pos, fix)) state.current.pos = fix;
        },
        () => {},
        { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 },
      );
    const draw = () => {
      if (dead) return;
      const canvas = canvasRef.current,
        video = videoRef.current;
      if (canvas) {
        const w = (canvas.width = canvas.clientWidth * devicePixelRatio);
        const h = (canvas.height = canvas.clientHeight * devicePixelRatio);
        const ctx = canvas.getContext("2d");
        ctx.clearRect(0, 0, w, h);
        const pos = state.current.pos;
        // Camera față privește opus direcției fizice a telefonului:
        // rotim axul de referință cu 180° ca markerele să rămână corecte.
        const head = state.current.frontFacing
          ? (state.current.heading + headingOffsetRef.current + 180) % 360
          : (state.current.heading + headingOffsetRef.current) % 360;
        ctx.strokeStyle = "rgba(249,187,54,0.85)";
        ctx.fillStyle = "#f9bb36";
        ctx.font = `${13 * devicePixelRatio}px Manrope, sans-serif`;
        ctx.textAlign = "center";
        if (pos) {
          for (const asset of assets) {
            if (asset.lat == null) continue;
            const dist = haversine(pos, { lat: asset.lat, lon: asset.lon });
            if (dist > 240) continue;
            const br = bearing(pos, { lat: asset.lat, lon: asset.lon });
            const delta = wrapDelta(head, br);
            if (Math.abs(delta) > FOV / 2 + 8) continue;
            const x = w / 2 + (delta / (FOV / 2)) * (w / 2);
            const y = h * 0.42 + Math.min(dist, 80) * 0.8 * devicePixelRatio;
            ctx.beginPath();
            ctx.arc(x, y, 8 * devicePixelRatio, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = "#f3f5f6";
            ctx.fillText(
              `${asset.code} · ${dist.toFixed(0)} m`,
              x,
              y - 12 * devicePixelRatio,
            );
            ctx.fillStyle = "#f9bb36";
          }
          for (const seg of segments) {
            const a = assets.find((x) => x.id === seg.from_asset_id);
            const b = assets.find((x) => x.id === seg.to_asset_id);
            if (!a?.lat || !b?.lat) continue;
            const da = haversine(pos, a),
              db = haversine(pos, b);
            if (Math.min(da, db) > 220) continue;
            const ba = wrapDelta(head, bearing(pos, a));
            const bb = wrapDelta(head, bearing(pos, b));
            if (Math.abs(ba) > FOV && Math.abs(bb) > FOV) continue;
            const xa = w / 2 + (ba / (FOV / 2)) * (w / 2);
            const xb = w / 2 + (bb / (FOV / 2)) * (w / 2);
            const ya = h * 0.55 + Math.min(da, 90) * devicePixelRatio;
            const yb = h * 0.55 + Math.min(db, 90) * devicePixelRatio;
            ctx.beginPath();
            ctx.moveTo(xa, ya);
            ctx.lineTo(xb, yb);
            ctx.lineWidth = 3 * devicePixelRatio;
            ctx.strokeStyle =
              seg.status === "executed" || seg.status === "validated"
                ? "#42d88b"
                : "#f9bb36";
            ctx.stroke();
          }
        }
        if (pos)
          for (const c of conflicts) {
            if (c.lat == null) continue;
            const dist = haversine(pos, { lat: c.lat, lon: c.lon });
            if (dist > 120) continue;
            const delta = wrapDelta(
              head,
              bearing(pos, { lat: c.lat, lon: c.lon }),
            );
            if (Math.abs(delta) > FOV / 2 + 8) continue;
            const x = w / 2 + (delta / (FOV / 2)) * (w / 2);
            const y = h * 0.42 + Math.min(dist, 80) * 0.8 * devicePixelRatio;
            const s = 11 * devicePixelRatio;
            ctx.fillStyle = "#f06b61";
            ctx.beginPath();
            ctx.moveTo(x, y - s);
            ctx.lineTo(x + s, y);
            ctx.lineTo(x, y + s);
            ctx.lineTo(x - s, y);
            ctx.closePath();
            ctx.fill();
            ctx.fillStyle = "#f3f5f6";
            ctx.fillText(
              `${String(c.utility_type).toUpperCase()} · ${dist.toFixed(0)} m`,
              x,
              y - s - 6 * devicePixelRatio,
            );
            ctx.fillStyle = "#f9bb36";
          }
        ctx.strokeStyle = "rgba(243,245,246,0.35)";
        ctx.beginPath();
        ctx.moveTo(w / 2, h * 0.18);
        ctx.lineTo(w / 2, h * 0.82);
        ctx.stroke();
        ctx.fillStyle = "#f3f5f6";
        ctx.fillText(
          pos
            ? `${head.toFixed(0)}° · GPS ±${Math.round(pos.acc || 0)} m`
            : "Aștept GPS…",
          w / 2,
          28 * devicePixelRatio,
        );
      }
      if (video) void video;
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      dead = true;
      cancelAnimationFrame(frame);
      removeEventListener("deviceorientationabsolute", onOri, true);
      removeEventListener("deviceorientation", onOriFallback, true);
      if (geoId) navigator.geolocation.clearWatch(geoId);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      document.body.classList.remove("hud-open");
    };
  }, [assets, segments, conflicts]);

  function flipHeading() {
    const next = headingOffset === 180 ? 0 : 180;
    headingOffsetRef.current = next;
    setHeadingOffset(next);
    localStorage.setItem("exxo_ar_heading_offset", String(next));
  }

  async function start() {
    // Trebuie apelat sincron, direct dintr-un tap: pe iOS,
    // requestPermission() e ignorat/respins dacă rulează în afara
    // stivei unui gest al utilizatorului (ex. într-un useEffect la montare).
    setStarted(true);
    try {
      if (typeof DeviceOrientationEvent?.requestPermission === "function") {
        const result = await DeviceOrientationEvent.requestPermission();
        if (result !== "granted")
          setMsg("Busola a fost refuzată — axul nu poate fi aliniat corect.");
      }
    } catch {
      setMsg("Busola a fost refuzată — axul nu poate fi aliniat corect.");
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { exact: "environment" } },
        audio: false,
      });
    } catch {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
      } catch {
        setMsg("Camera nu e disponibilă.");
        return;
      }
    }
    // Dacă nu s-a putut obține camera spate, folosim camera față dar
    // corectăm direcția: ea privește invers față de convenția axului.
    state.current.frontFacing =
      stream.getVideoTracks()[0]?.getSettings?.().facingMode === "user";
    streamRef.current = stream;
    if (videoRef.current) {
      videoRef.current.srcObject = stream;
      await videoRef.current.play();
    }
    setReady(true);
  }

  if (!started)
    return (
      <div className="arCam arStart">
        <button className="hudClose" onClick={onClose}>
          <I.X />
        </button>
        <I.Compass size={40} />
        <p className="arHint">
          Ax DXF peste camera live. Are nevoie de acces la cameră și busolă.
        </p>
        <button className="primary" onClick={start}>
          Pornește AR
        </button>
        {msg ? <p className="arHint">{msg}</p> : null}
      </div>
    );
  return (
    <div className="arCam">
      <video ref={videoRef} playsInline muted autoPlay />
      <canvas ref={canvasRef} />
      <button className="hudClose" onClick={onClose}>
        <I.X />
      </button>
      <button className="arFlip" onClick={flipHeading}>
        <I.RotateCcw /> Inversează direcția
      </button>
      <p className="arHint">{ready ? "Ax DXF peste camera live" : msg}</p>
    </div>
  );
}
