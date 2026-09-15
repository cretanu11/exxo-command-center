import React, { useEffect, useRef, useState } from "react";
import * as I from "lucide-react";

export default function LidarCut({ asset, projectId, onClose, onSaved }) {
  const canvasRef = useRef(null),
    samples = useRef([]);
  const [scanning, setScanning] = useState(false),
    [width, setWidth] = useState(1.2),
    [depth, setDepth] = useState(1.5),
    [notice, setNotice] = useState(
      "Ține telefonul spre fața șanțului. Start, apoi balansează mal → radier → mal.",
    ),
    [preview, setPreview] = useState([]);
  useEffect(() => {
    document.body.classList.add("hud-open");
    return () => document.body.classList.remove("hud-open");
  }, []);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const w = (canvas.width = canvas.clientWidth * devicePixelRatio);
    const h = (canvas.height = canvas.clientHeight * devicePixelRatio);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#081016";
    ctx.fillRect(0, 0, w, h);
    const pts = preview.length ? preview : samples.current;
    if (pts.length < 2) {
      ctx.strokeStyle = "#22303a";
      ctx.strokeRect(w * 0.1, h * 0.2, w * 0.8, h * 0.6);
      ctx.fillStyle = "#6b7c86";
      ctx.font = `${12 * devicePixelRatio}px Manrope`;
      ctx.fillText("Secțiune goală", w * 0.12, h * 0.18);
      return;
    }
    const xs = pts.map((p) => p.x),
      zs = pts.map((p) => p.z);
    const minX = Math.min(...xs),
      maxX = Math.max(...xs),
      minZ = Math.min(...zs),
      maxZ = Math.max(...zs);
    const sx = (x) =>
      24 + ((x - minX) / (maxX - minX || 1)) * (w - 48);
    const sy = (z) =>
      24 + ((maxZ - z) / (maxZ - minZ || 1)) * (h - 48);
    ctx.strokeStyle = "#21cbd3";
    ctx.lineWidth = 3 * devicePixelRatio;
    ctx.beginPath();
    pts.forEach((p, i) =>
      i ? ctx.lineTo(sx(p.x), sy(p.z)) : ctx.moveTo(sx(p.x), sy(p.z)),
    );
    ctx.stroke();
    ctx.fillStyle = "#f9bb36";
    pts.forEach((p) => {
      ctx.beginPath();
      ctx.arc(sx(p.x), sy(p.z), 4 * devicePixelRatio, 0, Math.PI * 2);
      ctx.fill();
    });
  }, [preview, scanning]);
  useEffect(() => {
    if (!scanning) return;
    const smoothing = 6;
    const onOri = (e) => {
      const gamma = e.gamma ?? 0;
      const beta = e.beta ?? 0;
      const raw = {
        t: Date.now(),
        x: (gamma / 45) * (Number(width) / 2 || 0.6),
        z: -((beta - 45) / 50) * (Number(depth) || 1.5),
      };
      // Media alunecătoare pe ultimele câteva citiri: telefonul ținut în
      // mână tremură vizibil mai mult decât variația reală a profilului.
      const recent = [...samples.current.slice(-(smoothing - 1)), raw];
      const avg = {
        t: raw.t,
        x: recent.reduce((s, p) => s + p.x, 0) / recent.length,
        z: recent.reduce((s, p) => s + p.z, 0) / recent.length,
      };
      samples.current.push(avg);
      if (samples.current.length % 4 === 0)
        setPreview(samples.current.slice());
    };
    addEventListener("deviceorientation", onOri, true);
    return () => removeEventListener("deviceorientation", onOri, true);
  }, [scanning, width, depth]);
  async function start() {
    try {
      if (typeof DeviceOrientationEvent?.requestPermission === "function")
        await DeviceOrientationEvent.requestPermission();
    } catch {}
    samples.current = [];
    setPreview([]);
    setScanning(true);
    setNotice("Scanez… balansează telefonul peste șanț.");
  }
  function stop() {
    setScanning(false);
    setPreview(samples.current.slice());
    setNotice(`${samples.current.length} puncte. Salvează pe ${asset?.code || "cămin"}.`);
  }
  async function save() {
    const points = samples.current.length ? samples.current : preview;
    if (points.length < 6)
      return setNotice("Prea puține puncte. Scanează din nou.");
    const zs = points.map((p) => p.z);
    const xs = points.map((p) => p.x);
    const r = await fetch("/api/sections", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        assetCode: asset?.code,
        assetId: asset?.id,
        widthM: Number(width) || 1.2,
        depthM: Math.max(...zs) - Math.min(...zs),
        spanM: Math.max(...xs) - Math.min(...xs),
        points,
      }),
    });
    const d = await r.json();
    if (!r.ok) return setNotice(d.error || "Nu am putut salva tăietura.");
    setNotice(`Tăietură salvată pe ${asset?.code}.`);
    onSaved?.(d);
  }
  return (
    <div className="lidarCut">
      <button className="hudClose" onClick={onClose}>
        <I.X />
      </button>
      <p className="hudKicker">TĂIETURĂ ȘANȚ · {asset?.code || "—"}</p>
      <canvas ref={canvasRef} className="lidarCanvas" />
      <label>
        Lățime șanț (m)
        <input
          type="number"
          step="0.1"
          value={width}
          onChange={(e) => setWidth(e.target.value)}
        />
      </label>
      <label>
        Adâncime șanț (m)
        <input
          type="number"
          step="0.1"
          value={depth}
          onChange={(e) => setDepth(e.target.value)}
        />
      </label>
      <p className="fieldNotice">{notice}</p>
      <div className="lidarBtns">
        {scanning ? (
          <button className="primary" onClick={stop}>
            Stop
          </button>
        ) : (
          <button className="primary" onClick={start}>
            Start scan
          </button>
        )}
        <button className="secondary" onClick={save} disabled={scanning}>
          Salvează pe profil
        </button>
      </div>
    </div>
  );
}
