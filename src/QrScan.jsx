import React, { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import * as I from "lucide-react";

// Codul QR generat de server e "EXXO|proiect|cod|id|Xnnn|Ynnn", nu un URL
// — păstrăm formatul ca să funcționeze etichetele deja printate.
export function parseExxoQr(text) {
  const parts = String(text || "").split("|");
  if (parts[0] !== "EXXO" || parts.length < 4) return null;
  return { projectId: parts[1], code: parts[2], assetId: Number(parts[3]) };
}

export default function QrScan({ onResult, onClose }) {
  const videoRef = useRef(null),
    canvasRef = useRef(null);
  const [msg, setMsg] = useState("Îndreaptă camera spre eticheta QR a căminului.");
  useEffect(() => {
    document.body.classList.add("hud-open");
    let stream,
      frame,
      dead = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
      } catch {
        setMsg("Camera nu e disponibilă.");
        return;
      }
      const canvas = canvasRef.current;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const tick = () => {
        if (dead) return;
        const video = videoRef.current;
        if (video && video.readyState === video.HAVE_ENOUGH_DATA) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const code = jsQR(image.data, image.width, image.height);
          if (code?.data) {
            const parsed = parseExxoQr(code.data);
            if (parsed) {
              onResult(parsed);
              return;
            }
            setMsg("Cod QR necunoscut — nu e o etichetă EXXO.");
          }
        }
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    })();
    return () => {
      dead = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((t) => t.stop());
      document.body.classList.remove("hud-open");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="qrScan">
      <video ref={videoRef} playsInline muted autoPlay />
      <canvas ref={canvasRef} hidden />
      <div className="qrFrame" />
      <button className="hudClose" onClick={onClose}>
        <I.X />
      </button>
      <p className="arHint">{msg}</p>
    </div>
  );
}
