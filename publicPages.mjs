function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
function photoSrc(filePath) {
  if (!filePath) return "";
  const i = filePath.replaceAll("\\", "/").lastIndexOf("uploads/");
  return i >= 0 ? "/files/" + filePath.slice(i + "uploads/".length) : "";
}

export function assetPage({ project, asset, photos, segment, steps = [], signatures = [] }) {
  const when = (iso) => (iso ? new Date(iso).toLocaleString("ro-RO") : "—");
  const chain = steps
    .map(
      (s) => `<li class="${s.checked ? (s.proof.length ? "ok" : "warn") : ""}">
  <b>${s.checked ? (s.proof.length ? "✓" : "!") : "○"}</b>
  <div><strong>${esc(s.label)}</strong>
  ${
    s.proof.length
      ? s.proof
          .map(
            (p) =>
              `<small>${esc(when(p.at))}${p.by ? " · " + esc(p.by) : ""}${p.lat != null ? ` · GPS ${Number(p.lat).toFixed(5)}, ${Number(p.lon).toFixed(5)}` : ""}</small>` +
              (p.url ? `<a href="${esc(p.url)}"><img src="${esc(p.url)}" alt="${esc(s.label)}" loading="lazy"/></a>` : ""),
          )
          .join("")
      : `<small>${s.checked ? "bifat fără fotografie" : "neînceput"}</small>`
  }</div></li>`,
    )
    .join("");
  const signs = signatures.length
    ? signatures.map((s) => `<li><strong>${esc(s.role || "Semnatar")}</strong> ${esc(s.name || "")} <small>${esc(when(s.at))}</small></li>`).join("")
    : "<li><small>Fără semnături încă.</small></li>";
  const imgs = photos
    .map((p) => photoSrc(p.file_path))
    .filter(Boolean)
    .map(
      (src, i) =>
        `<img src="${esc(src)}" alt="foto ${i + 1}" />`,
    )
    .join("");
  const slope =
    segment?.slope != null
      ? segment.slope.toFixed(2) + "%"
      : asset.slope != null
        ? Number(asset.slope).toFixed(2) + "%"
        : "nedeterminată";
  const map =
    asset.lat != null
      ? `https://www.openstreetmap.org/?mlat=${asset.lat}&mlon=${asset.lon}#map=18/${asset.lat}/${asset.lon}`
      : "";
  return `<!doctype html>
<html lang="ro">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>EXXO · ${esc(asset.code)} · ${esc(project?.name || "")}</title>
<style>
  :root{--bg:#081016;--panel:#101b23;--line:#1d2b34;--text:#f3f5f6;--muted:#8b9aa4;--gold:#f9bb36;--green:#42d88b}
  *{box-sizing:border-box} body{margin:0;background:var(--bg);color:var(--text);font-family:Manrope,system-ui,sans-serif}
  header{padding:28px 22px 12px;border-bottom:1px solid var(--line)}
  header small{letter-spacing:.18em;font-size:11px;color:var(--gold)}
  h1{margin:8px 0 0;font-size:56px;letter-spacing:-2px}
  .meta{display:grid;grid-template-columns:1fr 1fr;gap:10px;padding:18px 22px}
  .meta div{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:14px}
  .meta small{display:block;color:var(--muted);font-size:11px}
  .meta b{font-size:22px}
  .photos{display:grid;gap:8px;padding:0 22px 28px}
  .photos img{width:100%;max-height:52vh;object-fit:cover;border-radius:12px;border:1px solid var(--line)}
  h2{margin:0;padding:10px 22px;font-size:14px;letter-spacing:.12em;color:var(--gold)}
  .chain,.signs{list-style:none;margin:0;padding:0 22px 16px}
  .chain li{display:grid;grid-template-columns:32px 1fr;gap:10px;padding:12px 0;border-bottom:1px solid var(--line)}
  .chain li b{width:28px;height:28px;border-radius:50%;display:grid;place-items:center;border:1px solid var(--line);color:var(--muted)}
  .chain li.ok b{background:var(--green);color:#081016;border-color:var(--green)}
  .chain li.warn b{background:#f06b61;color:#081016;border-color:#f06b61}
  .chain small{display:block;color:var(--muted);font-size:11px;margin:3px 0}
  .chain img{width:100%;max-height:36vh;object-fit:cover;border-radius:10px;border:1px solid var(--line);margin:6px 0}
  .signs li{padding:8px 0;border-bottom:1px solid var(--line)}
  .signs small{color:var(--muted);margin-left:8px}
  a{color:var(--gold)}
  footer{padding:0 22px 40px;color:var(--muted);font-size:12px}
</style>
</head>
<body>
<header>
  <small>EXXO CONSTRUCT · FIȘĂ PUBLICĂ</small>
  <h1>${esc(asset.code)}</h1>
  <p>${esc(project?.name || "")} · ${esc(asset.asset_type || "Cămin")}</p>
</header>
<section class="meta">
  <div><small>X Stereo 70</small><b>${asset.x != null ? Number(asset.x).toFixed(2) : "—"}</b></div>
  <div><small>Y Stereo 70</small><b>${asset.y != null ? Number(asset.y).toFixed(2) : "—"}</b></div>
  <div><small>Cotă capac</small><b>${asset.cover_elevation != null ? Number(asset.cover_elevation).toFixed(2) : "nespecificată"}</b></div>
  <div><small>Cotă radier</small><b>${asset.invert_elevation != null ? Number(asset.invert_elevation).toFixed(2) : "nespecificată"}</b></div>
  <div><small>Pantă</small><b>${esc(slope)}</b></div>
  <div><small>Status</small><b>${esc(asset.status || "from_dxf")}</b></div>
</section>
<h2>LANȚ DE DOVEZI · LUCRĂRI ASCUNSE</h2>
<ul class="chain">${chain}</ul>
<h2>SEMNĂTURI</h2>
<ul class="signs">${signs}</ul>
<h2>ALTE FOTOGRAFII</h2>
<section class="photos">${imgs || "<p>Nicio fotografie încă.</p>"}</section>
<footer>
  ${map ? `<p><a href="${esc(map)}">Deschide pe hartă</a></p>` : ""}
  <p>Coordonate reale. Cotele lipsă rămân nespecificate. Document intern EXXO, link fără autentificare.</p>
</footer>
</body></html>`;
}

function planSvg(assets, segments, width = 720, height = 420) {
  const pts = assets.filter((a) => a.x != null && a.y != null);
  if (!pts.length) return "";
  const minX = Math.min(...pts.map((a) => a.x)),
    maxX = Math.max(...pts.map((a) => a.x)),
    minY = Math.min(...pts.map((a) => a.y)),
    maxY = Math.max(...pts.map((a) => a.y));
  const pad = 24;
  const scale = Math.min((width - 2 * pad) / Math.max(1, maxX - minX), (height - 2 * pad) / Math.max(1, maxY - minY));
  const sx = (x) => pad + (x - minX) * scale;
  const sy = (y) => height - pad - (y - minY) * scale;
  const byId = new Map(assets.map((a) => [a.id, a]));
  const lines = segments
    .map((s) => {
      const a = byId.get(s.from_asset_id),
        b = byId.get(s.to_asset_id);
      if (!a || !b) return "";
      const done = s.status === "executed" || s.status === "validated";
      return `<line x1="${sx(a.x).toFixed(1)}" y1="${sy(a.y).toFixed(1)}" x2="${sx(b.x).toFixed(1)}" y2="${sy(b.y).toFixed(1)}" stroke="${done ? "#42d88b" : "#f9bb36"}" stroke-width="${done ? 4 : 2.5}" stroke-dasharray="${done ? "" : "6 4"}" stroke-linecap="round"/>`;
    })
    .join("");
  const nodes = pts
    .map((a) => {
      const gully = /gur[ăa] de scurgere/i.test(a.asset_type || "");
      const done = a.status === "executed" || a.status === "validated";
      return gully
        ? `<rect x="${(sx(a.x) - 2.5).toFixed(1)}" y="${(sy(a.y) - 2.5).toFixed(1)}" width="5" height="5" fill="#74b6ff"/>`
        : `<circle cx="${sx(a.x).toFixed(1)}" cy="${sy(a.y).toFixed(1)}" r="5" fill="${done ? "#42d88b" : "#f9bb36"}" stroke="#081016" stroke-width="2"><title>${esc(a.code)}</title></circle>`;
    })
    .join("");
  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Plan rețea">${lines}${nodes}</svg>`;
}

export function portalPage({ project, kpis, assets, segments, photos, receptions, weather, generatedAt }) {
  const when = (iso) => (iso ? new Date(iso).toLocaleString("ro-RO") : "—");
  const pct = (v) => (v == null ? "—" : `${v}%`);
  return `<!doctype html>
<html lang="ro">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<meta name="robots" content="noindex"/>
<title>${esc(project?.name || "Șantier")} · stadiu lucrări · EXXO</title>
<style>
  :root{--bg:#081016;--panel:#101b23;--line:#1d2b34;--text:#f3f5f6;--muted:#8b9aa4;--gold:#f9bb36;--green:#42d88b;--blue:#74b6ff}
  *{box-sizing:border-box} body{margin:0;background:var(--bg);color:var(--text);font-family:Manrope,system-ui,sans-serif}
  header{padding:28px 22px 14px;border-bottom:1px solid var(--line)}
  header small{letter-spacing:.18em;font-size:11px;color:var(--gold)}
  h1{margin:8px 0 4px;font-size:34px;letter-spacing:-1px}
  header p{margin:0;color:var(--muted)}
  .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;padding:18px 22px}
  .kpis div{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px}
  .kpis small{display:block;color:var(--muted);font-size:11px;letter-spacing:.06em}
  .kpis b{display:block;font-size:28px;margin-top:4px}
  .kpis .bar{height:6px;background:#1d2b34;border-radius:6px;margin-top:10px;overflow:hidden}
  .kpis .bar i{display:block;height:100%;background:var(--green)}
  h2{margin:0;padding:14px 22px 8px;font-size:13px;letter-spacing:.14em;color:var(--gold)}
  .map{margin:0 22px;background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:10px}
  .map svg{width:100%;height:auto;display:block}
  .legend{display:flex;gap:16px;padding:8px 22px 0;color:var(--muted);font-size:12px}
  .legend i{display:inline-block;width:14px;height:4px;border-radius:2px;vertical-align:middle;margin-right:6px}
  .photos{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px;padding:0 22px}
  .photos figure{margin:0}
  .photos img{width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:10px;border:1px solid var(--line)}
  .photos figcaption{color:var(--muted);font-size:11px;margin-top:4px}
  ul{list-style:none;margin:0;padding:0 22px}
  ul li{padding:10px 0;border-bottom:1px solid var(--line);display:flex;justify-content:space-between;gap:12px}
  ul li small{color:var(--muted)}
  a{color:var(--gold)}
  footer{padding:20px 22px 44px;color:var(--muted);font-size:12px}
</style>
</head>
<body>
<header>
  <small>EXXO CONSTRUCT · STADIU LUCRĂRI</small>
  <h1>${esc(project?.name || "Șantier")}</h1>
  <p>${esc(project?.type || "")}${project?.county ? " · " + esc(project.county) : ""}${weather ? " · " + esc(weather) : ""} · actualizat ${esc(when(generatedAt))}</p>
</header>
<section class="kpis">
  <div><small>PROGRES FIZIC</small><b>${pct(kpis.physical)}</b><div class="bar"><i style="width:${kpis.physical}%"></i></div><small>${kpis.doneMl.toFixed(0)} din ${kpis.totalMl.toFixed(0)} ml conductă</small></div>
  <div><small>CĂMINE EXECUTATE</small><b>${kpis.manholesDone}/${kpis.manholesTotal}</b><small>${kpis.receptions} recepții închise cu dovezi</small></div>
  <div><small>PROGRES FINANCIAR</small><b>${pct(kpis.financial)}</b><small>${kpis.financial == null ? "se afișează după importul devizului contractat" : "din valoarea contractului"}</small></div>
  <div><small>ULTIMELE 7 ZILE</small><b>${kpis.weekLogs}</b><small>jurnale de teren · ${Number(kpis.weekMl).toFixed(0)} ml raportați</small></div>
  <div><small>PROBLEME DESCHISE</small><b>${kpis.issuesOpen}</b><small>urmărite în aplicație</small></div>
</section>
<h2>PLAN REȚEA · EXECUTAT VS PLANIFICAT</h2>
<div class="legend"><span><i style="background:#42d88b"></i>executat</span><span><i style="background:#f9bb36"></i>planificat</span><span><i style="background:#74b6ff;height:8px;width:8px"></i>guri de scurgere</span></div>
<div class="map">${planSvg(assets, segments)}</div>
<h2>RECEPȚII ÎNCHISE</h2>
<ul>${receptions.length ? receptions.map((r) => `<li><a href="${esc(r.url)}">${esc(r.code)}</a><small>${esc(when(r.at))}</small></li>`).join("") : "<li><small>Nicio recepție închisă încă.</small></li>"}</ul>
<h2>ULTIMELE FOTOGRAFII DE PE ȘANTIER</h2>
<section class="photos">${photos.length ? photos.map((p) => `<figure><img src="${esc(p.url)}" alt="${esc(p.caption || "")}" loading="lazy"/><figcaption>${esc(p.caption || "")} · ${esc(when(p.at))}</figcaption></figure>`).join("") : "<p style='padding:0 22px;color:var(--muted)'>Nicio fotografie încă.</p>"}</section>
<footer>Pagină generată automat din datele de execuție EXXO. Cotele și cantitățile vin din plan și din jurnalele de teren; nimic nu e introdus manual pentru această pagină. Link privat — nu îl distribuiți public.</footer>
</body></html>`;
}

export function trailerPage({
  project,
  ml,
  weather,
  photos,
  assets,
  segments,
}) {
  const nodes = (assets || [])
    .filter((a) => a.x != null && a.y != null)
    .map((a) => ({
      code: a.code,
      x: a.x,
      y: a.y,
      done: a.status === "executed" || a.status === "validated",
    }));
  const pipes = (segments || [])
    .map((s) => {
      const a = (assets || []).find((x) => x.id === s.from_asset_id);
      const b = (assets || []).find((x) => x.id === s.to_asset_id);
      if (!a || !b) return null;
      return {
        x1: a.x,
        y1: a.y,
        x2: b.x,
        y2: b.y,
        done: s.status === "executed" || s.status === "validated",
      };
    })
    .filter(Boolean);
  const imgs = (photos || [])
    .map((p) => photoSrc(p.file_path))
    .filter(Boolean)
    .slice(0, 8);
  const doneCount = nodes.filter((n) => n.done).length;
  return `<!doctype html>
<html lang="ro">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>EXXO · Trailer ${esc(project?.name || "")}</title>
<style>
  html,body{margin:0;height:100%;background:#05080c;color:#f3f5f6;font-family:Manrope,system-ui,sans-serif;overflow:hidden}
  canvas{position:absolute;inset:0;width:100%;height:100%}
  .vignette{position:absolute;inset:0;z-index:1;pointer-events:none;
    background:radial-gradient(ellipse at center,transparent 45%,rgba(5,8,12,0.55) 100%)}
  .hud{position:absolute;left:28px;top:28px;z-index:2;opacity:0;transition:opacity .6s ease}
  .hud.on{opacity:1}
  .hud small{letter-spacing:.22em;color:#f9bb36;font-size:11px}
  h1{margin:8px 0 0;font-size:44px;letter-spacing:-1.5px;text-shadow:0 4px 24px #000a}
  .hud p{color:#c3ccd2;margin:4px 0 0}
  .photo{position:absolute;right:28px;bottom:28px;width:min(42vw,360px);height:28vh;object-fit:cover;
    border-radius:14px;border:1px solid #1d2b34;box-shadow:0 20px 50px #000a;opacity:0;
    transform:scale(1.04);transition:opacity .6s ease,transform .6s ease;z-index:2}
  .photo.on{opacity:1;transform:scale(1)}
  .bar{position:absolute;left:0;bottom:0;height:4px;background:linear-gradient(90deg,#f9bb36,#42d88b);width:0;z-index:3;transition:width .1s linear}
  .outro{position:absolute;inset:0;z-index:4;display:flex;flex-direction:column;align-items:center;
    justify-content:center;text-align:center;background:#05080cf2;opacity:0;transition:opacity .7s ease}
  .outro.on{opacity:1}
  .outro small{letter-spacing:.22em;color:#f9bb36;font-size:11px}
  .outro h2{font-size:40px;margin:10px 0 4px;letter-spacing:-1px}
  .outro .stats{display:flex;gap:28px;margin-top:22px}
  .outro .stats div{text-align:center}
  .outro .stats b{display:block;font-size:30px;color:#42d88b}
  .outro .stats small{color:#8b9aa4;letter-spacing:0;font-size:11px}
</style>
</head>
<body>
<canvas id="c"></canvas>
<div class="vignette"></div>
<div class="hud" id="hud">
  <small>EXXO · CUTIE NEAGRĂ 12s</small>
  <h1>${esc(project?.name || "Șantier")}</h1>
  <p>${Number(ml || 0).toFixed(1)} ml executați · ${esc(weather || "fără meteo")}</p>
</div>
${imgs.map((src, i) => `<img class="photo" data-i="${i}" src="${esc(src)}" alt=""/>`).join("")}
<div class="bar" id="bar"></div>
<div class="outro" id="outro">
  <small>EXXO CONSTRUCT</small>
  <h2>${esc(project?.name || "Șantier")}</h2>
  <div class="stats">
    <div><b>${Number(ml || 0).toFixed(0)}</b><small>ML EXECUTAȚI</small></div>
    <div><b>${doneCount}/${nodes.length || 0}</b><small>CĂMINE GATA</small></div>
  </div>
</div>
<script>
const nodes = ${JSON.stringify(nodes)};
const pipes = ${JSON.stringify(pipes)};
const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');
const photos = [...document.querySelectorAll('.photo')];
const hud = document.getElementById('hud');
const outro = document.getElementById('outro');
const T = 12000;
const OUTRO_AT = 0.86;
const t0 = performance.now();
function fit(){canvas.width=innerWidth*devicePixelRatio;canvas.height=innerHeight*devicePixelRatio}
fit(); addEventListener('resize', fit);
const xs = nodes.map(n=>n.x), ys = nodes.map(n=>n.y);
const minX = xs.length?Math.min(...xs):0, maxX = xs.length?Math.max(...xs):1;
const minY = ys.length?Math.min(...ys):0, maxY = ys.length?Math.max(...ys):1;
const easeInOut = (t) => t<0.5 ? 2*t*t : 1-Math.pow(-2*t+2,2)/2;
function xy(x,y,zoom,cx,cy){
  const w=canvas.width,h=canvas.height;
  const sx = (x-cx)*zoom, sy=(cy-y)*zoom;
  return [w/2+sx, h/2+sy];
}
function tick(now){
  const u = Math.min(1, (now-t0)/T);
  const e = easeInOut(u);
  document.getElementById('bar').style.width = (u*100)+'%';
  hud.classList.toggle('on', u>0.04 && u<OUTRO_AT);
  const cx = (minX+maxX)/2 + Math.sin(e*Math.PI*1.4)*((maxX-minX)*0.07);
  const cy = (minY+maxY)/2 + Math.cos(e*Math.PI*0.9)*((maxY-minY)*0.05);
  const zoom = (0.6 + e*0.85) * Math.min(canvas.width,canvas.height) / Math.max(maxX-minX, maxY-minY, 40);
  const grad = ctx.createRadialGradient(canvas.width/2,canvas.height*0.4,0,canvas.width/2,canvas.height/2,canvas.width*0.7);
  grad.addColorStop(0,'#0b141c'); grad.addColorStop(1,'#05080c');
  ctx.fillStyle=grad; ctx.fillRect(0,0,canvas.width,canvas.height);
  if (!nodes.length){
    ctx.fillStyle='#8b9aa4';
    ctx.font=(13*devicePixelRatio)+'px Manrope';
    ctx.textAlign='center';
    ctx.fillText('Fără poziții topo importate încă', canvas.width/2, canvas.height/2);
  }
  for (const p of pipes){
    ctx.beginPath();
    const a=xy(p.x1,p.y1,zoom,cx,cy), b=xy(p.x2,p.y2,zoom,cx,cy);
    ctx.moveTo(a[0],a[1]); ctx.lineTo(b[0],b[1]);
    ctx.strokeStyle = p.done ? 'rgba(66,216,139,0.95)' : 'rgba(249,187,54,0.45)';
    ctx.lineWidth = (p.done ? 5 : 2.5) * devicePixelRatio;
    ctx.lineCap = 'round';
    ctx.stroke();
  }
  ctx.font = (11*devicePixelRatio)+'px Manrope';
  ctx.textAlign='center';
  for (const n of nodes){
    const [x,y]=xy(n.x,n.y,zoom,cx,cy);
    ctx.fillStyle = n.done ? '#42d88b' : '#f9bb36';
    ctx.beginPath(); ctx.arc(x,y,5*devicePixelRatio,0,Math.PI*2); ctx.fill();
    ctx.fillStyle='#f3f5f6'; ctx.fillText(n.code,x,y-10*devicePixelRatio);
  }
  if (photos.length && u<OUTRO_AT){
    const span = OUTRO_AT - 0.1;
    const idx = Math.min(photos.length-1, Math.floor(Math.max(0,u-0.1)/span*photos.length));
    photos.forEach((im,i)=>im.classList.toggle('on', i===idx && u>0.1));
  } else photos.forEach((im)=>im.classList.remove('on'));
  outro.classList.toggle('on', u>=OUTRO_AT);
  if (u<1) requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
</script>
</body></html>`;
}
