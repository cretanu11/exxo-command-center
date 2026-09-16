import React, { useEffect, useRef, useState } from "react";
import * as I from "lucide-react";
import Excavator from "./Excavator.jsx";
import ArCam from "./ArCam.jsx";
import LidarCut from "./LidarCut.jsx";
import QrScan from "./QrScan.jsx";
import { speakRo } from "./speak.js";
import { queueFieldPush } from "./offlineQueue.js";

const checks = [
  ["excavation", "Săpătură și strat suport"],
  ["pipeLaid", "Pozare conductă"],
  ["backfill", "Compactare învelire"],
  ["photos", "Fotografii GPS"],
];

export default function Field({ live, reload, list, weather, go }) {
  const [projectId, setProjectId] = useState("corbii"),
    [assetId, setAssetId] = useState(null),
    [topo, setTopo] = useState({ assets: [], hiddenWorkChecks: [] }),
    [listening, setListening] = useState(false),
    [said, setSaid] = useState(""),
    [notice, setNotice] = useState(""),
    [ocr, setOcr] = useState(""),
    [mode, setMode] = useState(null);
  const recRef = useRef(null);
  const pendingScanRef = useRef(null);
  const pendingStepRef = useRef(null);
  const stepFileRef = useRef(null);
  const [signRole, setSignRole] = useState("Șef echipă");
  const [signName, setSignName] = useState("");
  const [draft, setDraft] = useState(null);
  const [asbuilt, setAsbuilt] = useState({ cover: "", invert: "", busy: false, result: null });
  // Așteaptă un fix bun (≤ 5 m sau 15 s) înainte să-l trimită ca as-built.
  function bestFix(ms = 15000, good = 5) {
    return new Promise((resolve) => {
      if (!navigator.geolocation) return resolve(null);
      let best = null;
      const done = () => {
        navigator.geolocation.clearWatch(id);
        resolve(best);
      };
      const id = navigator.geolocation.watchPosition(
        (p) => {
          const fix = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, at: Date.now() };
          if (!best || fix.acc < best.acc) best = fix;
          if (best.acc <= good) done();
        },
        () => {},
        { enableHighAccuracy: true, maximumAge: 0, timeout: ms },
      );
      setTimeout(done, ms);
    });
  }
  async function saveAsbuilt() {
    if (!asset) return;
    setAsbuilt((s) => ({ ...s, busy: true, result: null }));
    const fix = await bestFix();
    const r = await fetch("/api/topo/asbuilt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        assetId: asset.id,
        cover: asbuilt.cover === "" ? null : Number(asbuilt.cover),
        invert: asbuilt.invert === "" ? null : Number(asbuilt.invert),
        lat: fix?.lat,
        lon: fix?.lon,
        acc: fix?.acc,
      }),
    });
    const d = await r.json();
    if (!r.ok) return setAsbuilt((s) => ({ ...s, busy: false, result: { text: d.error || "Nu s-a salvat.", alarms: [1] } }));
    if (d.assets) setTopo(d);
    const dv = d.deviations || {};
    const parts = [
      dv.xy != null ? `poziție Δ ${dv.xy.toFixed(2)} m (GPS ±${Math.round(dv.acc || 0)} m)` : "fără GPS",
      dv.cover != null ? `CT Δ ${dv.cover > 0 ? "+" : ""}${dv.cover.toFixed(3)} m` : null,
      dv.invert != null ? `CR Δ ${dv.invert > 0 ? "+" : ""}${dv.invert.toFixed(3)} m` : null,
    ].filter(Boolean);
    const text = `${parts.join(" · ")}${d.alarms?.length ? ` — peste toleranță (${d.tolerance?.tolerance_z ?? 0.05} m): problemă deschisă.` : " — în toleranță."}`;
    setAsbuilt({ cover: "", invert: "", busy: false, result: { text, alarms: d.alarms } });
    speakRo(d.alarms?.length ? `Atenție, abatere as-built la ${asset.code}.` : `As-built ${asset.code} salvat, în toleranță.`);
    reload?.();
  }
  function proposeJournal(parsed) {
    const j = parsed?.journal;
    if (!j) return;
    if (!j.fromCode && j.quantity == null && !j.people && !j.equipment) return;
    setDraft({
      ...j,
      quantity: j.quantity ?? "",
      people: j.people ?? "",
      equipmentHours: j.equipmentHours ?? "",
    });
  }
  async function saveDraft() {
    if (!draft) return;
    const people = Number(draft.people) || 0;
    const body = {
      projectId,
      workDate: draft.workDate,
      team: people ? `${people} oameni` : "",
      equipment: draft.equipment || "",
      notes: `${draft.activity ? draft.activity + " · " : ""}${draft.notes || ""}`.trim(),
      segmentId: draft.segmentId || null,
      fromCode: draft.fromCode || "",
      toCode: draft.toCode || "",
      crew: Array.from({ length: people }, (_, i) => ({ person: `Muncitor ${i + 1}`, hours: 8 })),
      equipmentHours:
        draft.equipment && Number(draft.equipmentHours)
          ? [{ name: draft.equipment, hours: Number(draft.equipmentHours), rate: 0 }]
          : [],
      materials: (draft.materials || []).map((m) => ({
        code: "",
        name: m.name,
        unit: m.unit,
        quantity: m.quantity,
        unitPrice: 0,
      })),
      costs: { labor: 0, equipment: 0, materials: 0, fuel: 0 },
      quantities:
        Number(draft.quantity) > 0
          ? [
              {
                itemId: draft.itemId || null,
                description: draft.itemDescription || draft.activity || "Lucrare dictată",
                quantity: Number(draft.quantity),
                unit: "ml",
              },
            ]
          : [],
    };
    const r = await fetch("/api/logs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!r.ok) return setNotice("Jurnalul nu s-a putut salva.");
    setDraft(null);
    reload?.();
    const msg = `Jurnal salvat: ${draft.fromCode && draft.toCode ? `${draft.fromCode} → ${draft.toCode}` : draft.fromCode || "fără tronson"}${Number(draft.quantity) ? `, ${draft.quantity} metri` : ""}${people ? `, ${people} oameni` : ""}.`;
    setNotice(msg);
    speakRo(msg);
  }
  useEffect(() => {
    fetch(`/api/topo?projectId=${projectId}`)
      .then((r) => r.json())
      .then((d) => {
        setTopo(d);
        const pending = pendingScanRef.current;
        if (pending) {
          const target = (d.assets || []).find(
            (a) => a.id === pending.assetId || a.code === pending.code,
          );
          pendingScanRef.current = null;
          if (target) {
            setAssetId(target.id);
            setNotice(`Cămin ${target.code} găsit prin scanare.`);
            return;
          }
          setNotice(`Cămin ${pending.code} negăsit în proiectul scanat.`);
        }
        if (!assetId && d.assets?.[0]) setAssetId(d.assets[0].id);
      })
      .catch(() => {});
    const flush = async () => {
      const q = JSON.parse(localStorage.getItem("exxo-field-queue") || "[]");
      if (!q.length || !navigator.onLine) return;
      localStorage.setItem("exxo-field-queue", "[]");
      for (const op of q) {
        if (op.type === "hidden")
          await fetch("/api/topo/hidden-work", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(op.body),
          }).catch(() => {});
      }
    };
    addEventListener("online", flush);
    flush();
    return () => removeEventListener("online", flush);
  }, [projectId]);
  const assets = topo.assets || [];
  const asset = assets.find((item) => item.id === Number(assetId)) || assets[0];
  const hidden = (topo.hiddenWorkChecks || []).find(
    (item) => item.asset_code === asset?.code,
  ) || { excavation: 0, pipe_laid: 0, backfill: 0, photos: 0 };
  const values = {
    excavation: !!hidden.excavation,
    pipeLaid: !!hidden.pipe_laid,
    backfill: !!hidden.backfill,
    photos: !!hidden.photos,
  };
  const ready = checks.every(([key]) => values[key]);
  const proofFor = (key) =>
    (topo.attachments || [])
      .filter(
        (a) => a.asset_code === asset?.code && a.kind === "photo" && a.step === key,
      )
      .at(-1);
  async function saveChecks(next) {
    const body = {
      projectId,
      assetCode: asset.code,
      excavation: next.excavation,
      pipeLaid: next.pipeLaid,
      backfill: next.backfill,
      photos: next.photos,
    };
    try {
      const r = await fetch("/api/topo/hidden-work", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const d = await r.json();
      if (!r.ok) {
        setNotice(d.error || "Nu s-a putut salva.");
        return;
      }
      setTopo(d);
      reload?.();
    } catch {
      queueFieldPush({ type: "hidden", body });
      setNotice("Salvat offline. Se trimite când revine semnalul.");
    }
  }
  // Un pas se bifează doar cu fotografia lui: deschidem camera, urcăm poza
  // cu GPS și autor, abia apoi punem bifa. Debifarea e liberă.
  function toggle(key) {
    if (!asset) return;
    if (!values[key] && key !== "photos" && !proofFor(key)) {
      pendingStepRef.current = key;
      stepFileRef.current?.click();
      return;
    }
    saveChecks({ ...values, [key]: !values[key] });
  }
  async function stepPhoto(e) {
    const files = [...(e.target.files || [])];
    const key = pendingStepRef.current;
    e.target.value = "";
    if (!files.length || !asset || !key) return;
    setNotice("Se salvează dovada…");
    const pos = await new Promise((resolve) =>
      navigator.geolocation?.getCurrentPosition(
        (p) => resolve(p.coords),
        () => resolve(null),
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 },
      ),
    );
    const body = new FormData();
    body.append("projectId", projectId);
    body.append("entityType", "asset");
    body.append("entityId", String(asset.id));
    body.append("assetCode", asset.code);
    body.append("kind", "photo");
    body.append("step", key);
    body.append(
      "caption",
      `${asset.code} · ${checks.find(([k]) => k === key)?.[1] || key}`,
    );
    if (pos) {
      body.append("lat", String(pos.latitude));
      body.append("lon", String(pos.longitude));
    }
    const r = await fetch("/api/attachments", { method: "POST", body });
    if (!r.ok) return setNotice("Poza nu s-a putut salva. Încearcă din nou.");
    const d = await r.json();
    if (d.assets) setTopo(d);
    await saveChecks({ ...values, [key]: true });
    setNotice(
      `Dovadă salvată${pos ? ` (GPS ±${Math.round(pos.accuracy)} m)` : " (fără GPS)"}. Pasul e bifat.`,
    );
  }
  async function photo(e) {
    const files = [...(e.target.files || [])];
    if (!files.length || !asset) return;
    const body = new FormData();
    body.append("projectId", projectId);
    body.append("entityType", "asset");
    body.append("entityId", String(asset.id));
    body.append("assetCode", asset.code);
    body.append("kind", "photo");
    body.append("caption", asset.code + " teren");
    for (const file of files) body.append("files", file);
    await fetch("/api/attachments", { method: "POST", body });
    if (!values.photos) await toggle("photos");
    else {
      const r = await fetch(`/api/topo?projectId=${projectId}`);
      setTopo(await r.json());
    }
    setNotice("Poză salvată.");
    e.target.value = "";
  }
  async function recordStart() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      const chunks = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
        const body = new FormData();
        body.append("projectId", projectId);
        body.append("file", blob, "voce.webm");
        const parsed = await fetch("/api/voice/transcribe", {
          method: "POST",
          body,
        }).then((r) => r.json());
        setSaid(parsed.text || parsed.summary || "");
        if (parsed.speak) speakRo(parsed.speak);
        setNotice(
          parsed.speak ||
            (parsed.whisper
              ? parsed.summary
              : "Audio salvat. Ține apăsat cât vorbești. Whisper local lipsește."),
        );
        if (parsed.assetCode) {
          const hit = assets.find((a) => a.code === parsed.assetCode);
          if (hit) setAssetId(hit.id);
        }
        proposeJournal(parsed);
      };
      recRef.current = rec;
      rec.start();
      setListening(true);
    } catch {
      setNotice("Microfonul nu e disponibil.");
    }
  }
  function recordStop() {
    recRef.current?.stop();
    recRef.current = null;
    setListening(false);
  }
  async function recordFallback() {
    await recordStart();
  }
  function listen() {
    const Rec =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Rec) {
      recordFallback();
      return;
    }
    const rec = new Rec();
    rec.lang = "ro-RO";
    rec.interimResults = false;
    rec.onstart = () => setListening(true);
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    rec.onresult = async (event) => {
      const text = event.results[0][0].transcript;
      setSaid(text);
      const parsed = await fetch("/api/voice/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, projectId }),
      }).then((r) => r.json());
      if (parsed.assetCode) {
        const hit = assets.find((a) => a.code === parsed.assetCode);
        if (hit) setAssetId(hit.id);
      }
      if (parsed.speak) speakRo(parsed.speak);
      setNotice(parsed.speak || parsed.summary || text);
      proposeJournal(parsed);
    };
    rec.start();
  }
  const publicUrl = asset
    ? `${location.origin}/p/${projectId}/${encodeURIComponent(asset.code)}`
    : "";
  async function shareSheet() {
    if (!publicUrl) return;
    try {
      if (navigator.share)
        await navigator.share({
          title: `EXXO · ${asset.code}`,
          url: publicUrl,
        });
      else {
        await navigator.clipboard.writeText(publicUrl);
        setNotice("Link copiat.");
      }
    } catch {
      await navigator.clipboard?.writeText(publicUrl);
      setNotice("Link copiat: " + publicUrl);
    }
  }
  if (mode === "excavator")
    return (
      <Excavator
        assets={assets}
        segments={topo.segments || []}
        conflicts={topo.conflicts || []}
        onClose={() => setMode(null)}
      />
    );
  if (mode === "ar")
    return (
      <ArCam
        assets={assets}
        segments={topo.segments || []}
        conflicts={topo.conflicts || []}
        onClose={() => setMode(null)}
      />
    );
  if (mode === "lidar")
    return (
      <LidarCut
        asset={asset}
        projectId={projectId}
        onClose={() => setMode(null)}
        onSaved={(d) => {
          if (d.assets) setTopo(d);
          setMode(null);
          setNotice("Tăietura e pe profilul longitudinal.");
        }}
      />
    );
  if (mode === "qr")
    return (
      <QrScan
        onClose={() => setMode(null)}
        onResult={(parsed) => {
          setMode(null);
          if (parsed.projectId && parsed.projectId !== projectId) {
            pendingScanRef.current = parsed;
            setAssetId(null);
            setProjectId(parsed.projectId);
            setNotice(`Se încarcă proiectul pentru ${parsed.code}…`);
            return;
          }
          const target = assets.find(
            (a) => a.id === parsed.assetId || a.code === parsed.code,
          );
          if (target) {
            setAssetId(target.id);
            setNotice(`Cămin ${target.code} găsit prin scanare.`);
          } else setNotice(`Cămin ${parsed.code} negăsit în date.`);
        }}
      />
    );
  if (!asset)
    return (
      <div className="fieldPage">
        <p>Nu există cămine importate pe acest proiect.</p>
        <button className="secondary" onClick={() => setMode("qr")}>
          <I.QrCode /> Scanează QR
        </button>
      </div>
    );
  return (
    <div className="fieldPage">
      <div className="fieldTop">
        <select
          value={projectId}
          onChange={(e) => {
            setProjectId(e.target.value);
            setAssetId(null);
          }}
        >
          {(list || []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <span>{weather?.summary || "Meteo…"}</span>
      </div>
      <div className="fieldToys">
        <button onClick={() => setMode("excavator")}>
          <I.Gauge /> Excavator
        </button>
        <button onClick={() => setMode("ar")}>
          <I.ScanLine /> Ax live
        </button>
        <button onClick={() => setMode("lidar")}>
          <I.Aperture /> Tăietură
        </button>
        <button onClick={() => setMode("qr")}>
          <I.QrCode /> Scanează QR
        </button>
        <button onClick={shareSheet}>
          <I.Share2 /> Fișă
        </button>
      </div>
      <div className="fieldHero">
        <small>{asset.asset_type}</small>
        <h1>{asset.code}</h1>
        <p>
          X {asset.x.toFixed(2)} · Y {asset.y.toFixed(2)}
        </p>
        <strong className={ready ? "ok" : "wait"}>
          {ready ? "Poate fi astupat" : "Astupare blocată"}
        </strong>
      </div>
      {(topo.duplicates || []).some((d) => d.code === asset.code) ? (
        <p className="fieldNotice">
          {asset.code} e duplicat. Alege explicit poziția nord/sud.
        </p>
      ) : null}
      <select
        className="fieldPick"
        value={asset.id}
        onChange={(e) => setAssetId(Number(e.target.value))}
      >
        {assets.map((item) => (
          <option key={item.id} value={item.id}>
            {item.code} · X {item.x.toFixed(1)} Y {item.y.toFixed(1)}
          </option>
        ))}
      </select>
      <div className="fieldChecks">
        {checks.map(([key, label]) => {
          const proof = proofFor(key);
          return (
            <button
              key={key}
              className={values[key] ? "on" : ""}
              onClick={() => toggle(key)}
            >
              {values[key] ? <I.CheckCircle2 /> : <I.Circle />}
              <span>
                {label}
                <small>
                  {proof
                    ? `dovadă ${new Date(proof.created_at).toLocaleString("ro-RO", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}${proof.lat != null ? " · GPS" : ""}`
                    : key === "photos"
                      ? "orice poză de pe cămin"
                      : "necesită poză la bifare"}
                </small>
              </span>
            </button>
          );
        })}
        <input
          ref={stepFileRef}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={stepPhoto}
        />
      </div>
      <div className="fieldActions">
        <label>
          <I.Camera /> Poză
          <input type="file" accept="image/*" capture="environment" hidden onChange={photo} />
        </label>
        <button
          className={listening ? "live" : ""}
          onPointerDown={() =>
            window.SpeechRecognition || window.webkitSpeechRecognition
              ? listen()
              : recordStart()
          }
          onPointerUp={recordStop}
        >
          <I.Mic /> {listening ? "Ține apăsat…" : "Ține pentru voce"}
        </button>
        <a href={`/api/topo/assets/${asset.id}/qr.svg`} target="_blank" rel="noreferrer">
          <I.QrCode /> QR
        </a>
        <a href={`/api/topo/assets/${asset.id}/pv.pdf`}>
          <I.FileCheck2 /> PV
        </a>
      </div>
      {said ? <p className="fieldSaid">„{said}”</p> : null}
      {notice ? <p className="fieldNotice">{notice}</p> : null}
      {draft ? (
        <div className="voiceDraft">
          <strong>Jurnal propus din voce</strong>
          <label>
            Tronson
            <span>
              <input
                value={draft.fromCode}
                onChange={(e) => setDraft({ ...draft, fromCode: e.target.value.toUpperCase(), segmentId: null })}
                placeholder="de la"
              />
              →
              <input
                value={draft.toCode}
                onChange={(e) => setDraft({ ...draft, toCode: e.target.value.toUpperCase(), segmentId: null })}
                placeholder="până la"
              />
            </span>
          </label>
          <label>
            Metri executați
            <input
              type="number"
              inputMode="decimal"
              value={draft.quantity}
              onChange={(e) => setDraft({ ...draft, quantity: e.target.value })}
            />
          </label>
          <label>
            Oameni
            <input
              type="number"
              inputMode="numeric"
              value={draft.people}
              onChange={(e) => setDraft({ ...draft, people: e.target.value })}
            />
          </label>
          <label>
            Utilaj și ore
            <span>
              <input
                value={draft.equipment}
                onChange={(e) => setDraft({ ...draft, equipment: e.target.value })}
                placeholder="excavator"
              />
              <input
                type="number"
                inputMode="decimal"
                value={draft.equipmentHours}
                onChange={(e) => setDraft({ ...draft, equipmentHours: e.target.value })}
                placeholder="ore"
              />
            </span>
          </label>
          <label>
            Activitate
            <input
              value={draft.activity}
              onChange={(e) => setDraft({ ...draft, activity: e.target.value })}
            />
          </label>
          <small>
            {draft.workDate}
            {draft.itemDescription ? ` · articol: ${draft.itemDescription}` : " · fără articol de deviz (intră ca lucrare fără poziție)"}
            {draft.materials?.length ? ` · ${draft.materials.map((m) => `${m.quantity} ${m.name}`).join(", ")}` : ""}
          </small>
          <div>
            <button className="primary" onClick={saveDraft}>
              <I.CheckCircle2 /> Salvează jurnalul
            </button>
            <button className="fieldGhost" onClick={() => setDraft(null)}>
              Renunță
            </button>
          </div>
        </div>
      ) : null}
      <div className="fieldMeta">
        <span>
          Capac: {asset.cover_elevation ?? "nespecificat"}
          {asset.measured_cover != null ? ` · măsurat ${asset.measured_cover.toFixed(2)}` : ""}
        </span>
        <span>
          Radier: {asset.invert_elevation ?? "nespecificat"}
          {asset.measured_invert != null ? ` · măsurat ${asset.measured_invert.toFixed(2)}` : ""}
        </span>
        <span>Pantă: {asset.slope != null ? `${asset.slope.toFixed(2)}%` : "nedeterminată"}</span>
      </div>
      <div className="asbuilt">
        <strong>
          <I.Ruler /> As-built {asset.code}
          {asset.measured_at ? (
            <small>
              măsurat {new Date(asset.measured_at).toLocaleDateString("ro-RO")}
              {asset.measured_by ? ` · ${asset.measured_by}` : ""}
            </small>
          ) : (
            <small>GPS + cotele citite cu nivela/laserul</small>
          )}
        </strong>
        <div>
          <label>
            CT măsurat
            <input
              type="number"
              step="0.01"
              inputMode="decimal"
              value={asbuilt.cover}
              onChange={(e) => setAsbuilt({ ...asbuilt, cover: e.target.value })}
              placeholder={asset.cover_elevation != null ? String(asset.cover_elevation) : "139.50"}
            />
          </label>
          <label>
            CR măsurat
            <input
              type="number"
              step="0.01"
              inputMode="decimal"
              value={asbuilt.invert}
              onChange={(e) => setAsbuilt({ ...asbuilt, invert: e.target.value })}
              placeholder={asset.invert_elevation != null ? String(asset.invert_elevation) : "137.80"}
            />
          </label>
        </div>
        <button className="primary" disabled={asbuilt.busy} onClick={saveAsbuilt}>
          <I.LocateFixed /> {asbuilt.busy ? "Aștept GPS…" : "Măsoară și salvează"}
        </button>
        {asbuilt.result ? <p className={asbuilt.result.alarms?.length ? "danger" : "ok"}>{asbuilt.result.text}</p> : null}
      </div>
      <div className="fieldSteps">
        <span className={values.excavation ? "on" : ""}>1 Săpătură</span>
        <span className={values.pipeLaid ? "on" : ""}>2 Pozare</span>
        <span className={values.backfill ? "on" : ""}>3 Compactare</span>
        <span className={values.photos ? "on" : ""}>4 Foto</span>
        <span>5 PV/QR</span>
      </div>
      <a className="fieldGhost" href={`/api/reception/${asset.id}.zip`}>
        Descarcă dosar recepție {asset.code}
      </a>
      <button
        className="fieldGhost"
        disabled={!ready}
        onClick={async () => {
          const r = await fetch(`/api/reception/${asset.id}/close`, {
            method: "POST",
          });
          const d = await r.json();
          if (!r.ok) return setNotice(d.error || "Recepția nu s-a închis.");
          setTopo(d);
          setNotice(`Recepție ${asset.code} închisă. Status: validat topo.`);
          reload?.();
        }}
      >
        {ready ? `Închide recepția ${asset.code}` : "Recepție blocată"}
      </button>
      <label>
        OCR țeavă (text de pe marcaj)
        <input
          value={ocr}
          onChange={(e) => setOcr(e.target.value)}
          placeholder="PVC DN250 LOT A12"
        />
      </label>
      <button
        className="fieldGhost"
        onClick={async () => {
          const r = await fetch("/api/ocr", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              projectId,
              text: ocr,
            }),
          }).then((x) => x.json());
          setNotice(
            [r.dn, r.material, r.lot].filter(Boolean).join(" · ") ||
              "Nu am citit DN/material/lot.",
          );
        }}
      >
        Salvează citirea țevii
      </button>
      <p>Semnătură PV</p>
      <div className="signMeta">
        <select value={signRole} onChange={(e) => setSignRole(e.target.value)}>
          <option>Șef echipă</option>
          <option>Diriginte de șantier</option>
          <option>Beneficiar</option>
          <option>Proiectant</option>
        </select>
        <input
          value={signName}
          onChange={(e) => setSignName(e.target.value)}
          placeholder="Nume și prenume"
        />
      </div>
      <canvas
        className="signPad"
        width="560"
        height="140"
        onPointerDown={(e) => {
          const ctx = e.currentTarget.getContext("2d");
          ctx.strokeStyle = "#111";
          ctx.lineWidth = 2;
          ctx.beginPath();
          const r = e.currentTarget.getBoundingClientRect();
          ctx.moveTo(e.clientX - r.left, e.clientY - r.top);
          e.currentTarget._ctx = ctx;
        }}
        onPointerMove={(e) => {
          if (!e.buttons || !e.currentTarget._ctx) return;
          const r = e.currentTarget.getBoundingClientRect();
          e.currentTarget._ctx.lineTo(e.clientX - r.left, e.clientY - r.top);
          e.currentTarget._ctx.stroke();
        }}
      />
      <button
        className="fieldGhost"
        onClick={async () => {
          const canvas = document.querySelector(".signPad");
          await fetch("/api/signatures", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              projectId,
              assetCode: asset.code,
              role: signRole,
              name: signName || signRole,
              image: canvas.toDataURL("image/png"),
            }),
          });
          canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
          setNotice(`Semnătură ${signRole}${signName ? ` (${signName})` : ""} salvată pe ${asset.code}.`);
        }}
      >
        Salvează semnătura
      </button>
      <a className="fieldGhost" href={publicUrl} target="_blank" rel="noreferrer">
        Fișă publică {asset.code}
      </a>
      <a className="fieldGhost" href={`/api/reel/${projectId}`} target="_blank" rel="noreferrer">
        Trailer 12s · vineri
      </a>
      <button className="fieldGhost" onClick={() => go("Site Live")}>
        Deschide jurnalul zilei
      </button>
    </div>
  );
}
