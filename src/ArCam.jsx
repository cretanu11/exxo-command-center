import React, { useEffect, useRef, useState } from "react";
import * as I from "lucide-react";
import { bearing, haversine, headingFromEvent, wrapDelta } from "./geo.js";

const FOV = 58;

export default function ArCam({ assets = [], segments = [], onClose }) {
  const videoRef = useRef(null),
    canvasRef = useRef(null),
    state = useRef({ heading: 0, pos: null });
  const [ready, setReady] = useState(false),
    [msg, setMsg] = useState("Permite camera și busola.");
  useEffect(() => {
    document.body.classList.add("hud-open");
    let stream,
      frame,
      dead = false;
    async function boot() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setReady(true);
        setMsg("");
      } catch {
        setMsg("Camera nu e disponibilă.");
      }
      const orient = async () => {
        try {
          if (typeof DeviceOrientationEvent?.requestPermission === "function")
            await DeviceOrientationEvent.requestPermission();
        } catch {}
      };
      await orient();
    }
    boot();
    const onOri = (e) => {
      const h = headingFromEvent(e);
      if (h != null) state.current.heading = h;
    };
    addEventListener("deviceorientation", onOri, true);
    addEventListener("deviceorientationabsolute", onOri, true);
    let geoId;
    if (navigator.geolocation)
      geoId = navigator.geolocation.watchPosition(
        (p) => {
          state.current.pos = {
            lat: p.coords.latitude,
            lon: p.coords.longitude,
          };
        },
        () => {},
        { enableHighAccuracy: true, maximumAge: 1000 },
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
        const head = state.current.heading;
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
        ctx.strokeStyle = "rgba(243,245,246,0.35)";
        ctx.beginPath();
        ctx.moveTo(w / 2, h * 0.18);
        ctx.lineTo(w / 2, h * 0.82);
        ctx.stroke();
        ctx.fillStyle = "#f3f5f6";
        ctx.fillText(
          pos
            ? `${head.toFixed(0)}°`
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
      removeEventListener("deviceorientation", onOri, true);
      removeEventListener("deviceorientationabsolute", onOri, true);
      if (geoId) navigator.geolocation.clearWatch(geoId);
      stream?.getTracks().forEach((t) => t.stop());
      document.body.classList.remove("hud-open");
    };
  }, [assets, segments]);
  return (
    <div className="arCam">
      <video ref={videoRef} playsInline muted autoPlay />
      <canvas ref={canvasRef} />
      <button className="hudClose" onClick={onClose}>
        <I.X />
      </button>
      <p className="arHint">
        {ready ? "Ax DXF peste camera live" : msg}
      </p>
    </div>
  );
}
