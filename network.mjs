import ExcelJS from "exceljs";
import DxfParser from "dxf-parser";

const MERGE_M = 1.5;
const SNAP_M = 8.2;
const LABEL_SNAP_M = 22;
const ELEV_SNAP_M = 18;
const MAX_PATH_M = 90;
const USEFUL_LAYER = /(canal|menaj|pluvial)/i;
const IN_PLAN = (x, y) =>
  Number.isFinite(x) &&
  Number.isFinite(y) &&
  x > 1e5 &&
  x < 1e7 &&
  y > 1e5 &&
  y < 1e7;

export function cleanDxfText(value) {
  // \P e paragraf nou; \p...; (minuscul) e cod de formatare — se elimină.
  return String(value || "")
    .replace(/\\P/g, "\n")
    .replace(/\\~ /g, " ")
    .replace(/\\[A-Za-z][^;\n]*;/g, "")
    .replace(/[{}]/g, "")
    .replace(/\r/g, "")
    .trim();
}

// Parcurge BLOCKS (semnătura fiecărui bloc: câte entități de fiecare tip) și
// ENTITIES (cu toate perechile 10/20, nu doar prima — la MULTILEADER ultimul
// vârf e săgeata care atinge obiectul).
function scanDxfEntities(content) {
  const lines = String(content).split(/\r?\n/);
  const entities = [];
  const blocks = {};
  let section = null,
    cur = null,
    block = null;
  const flush = () => {
    if (cur) entities.push(cur);
    cur = null;
  };
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = lines[i].trim();
    const val = lines[i + 1];
    const v = val.trim();
    if (code === "0" && v === "SECTION") {
      section = lines[i + 3]?.trim() || null;
      continue;
    }
    if (code === "0" && v === "ENDSEC") {
      flush();
      section = null;
      continue;
    }
    if (section === "BLOCKS") {
      if (code === "0" && v === "BLOCK") block = { name: "", types: {} };
      else if (code === "0" && v === "ENDBLK") {
        if (block) blocks[block.name] = block.types;
        block = null;
      } else if (block && code === "2" && !block.name) block.name = v;
      else if (block && code === "0") block.types[v] = (block.types[v] || 0) + 1;
      continue;
    }
    if (section !== "ENTITIES") continue;
    if (code === "0") {
      flush();
      cur = {
        type: v,
        texts: [],
        x: null,
        y: null,
        pts: [],
        dx: null,
        dy: null,
        radius: null,
        name: "",
        layer: "",
      };
      continue;
    }
    if (!cur) continue;
    if (code === "8") cur.layer = v;
    else if (code === "2") cur.name = v;
    else if (code === "1" || code === "3" || code === "304") cur.texts.push(val);
    else if (code === "10") {
      const x = Number(v);
      if (cur.x == null) cur.x = x;
      cur.pts.push([x]);
    } else if (code === "20") {
      const y = Number(v);
      if (cur.y == null) cur.y = y;
      const last = cur.pts.at(-1);
      if (last && last.length === 1) last.push(y);
    } else if (code === "11" && cur.dx == null) cur.dx = Number(v);
    else if (code === "21" && cur.dy == null) cur.dy = Number(v);
    else if (code === "40" && cur.radius == null) cur.radius = Number(v);
  }
  flush();
  return { entities, blocks };
}

function pairNearest(left, right, maxDist, distFn) {
  const candidates = [];
  left.forEach((a, i) =>
    right.forEach((b, j) => {
      const d = distFn(a, b);
      if (d <= maxDist) candidates.push({ i, j, d });
    }),
  );
  candidates.sort((a, b) => a.d - b.d);
  const usedL = new Map(),
    usedR = new Map(),
    pairs = [];
  for (const c of candidates) {
    if (usedL.has(c.i) || usedR.has(c.j)) continue;
    usedL.set(c.i, pairs.length);
    usedR.set(c.j, pairs.length);
    pairs.push({ i: c.i, j: c.j, left: left[c.i], right: right[c.j], dist: c.d });
  }
  // Greedy-ul de mai sus e doar o aproximare: în ciorchini dese (mai multe
  // cămine apropiate între ele) poate fura simbolul care aparține de fapt
  // altei etichete. O trecere 2-opt încearcă să schimbe perechile două
  // câte două — dacă schimbul scade distanța totală și rămâne în raza
  // permisă, îl aplică. Se oprește când nu mai găsește nicio îmbunătățire.
  let improved = true;
  while (improved) {
    improved = false;
    for (let a = 0; a < pairs.length; a++) {
      for (let b = a + 1; b < pairs.length; b++) {
        const d1 = distFn(pairs[a].left, pairs[b].right);
        const d2 = distFn(pairs[b].left, pairs[a].right);
        if (d1 > maxDist || d2 > maxDist) continue;
        if (d1 + d2 + 1e-9 < pairs[a].dist + pairs[b].dist) {
          const rightA = pairs[a].right,
            jA = pairs[a].j;
          pairs[a] = { ...pairs[a], right: pairs[b].right, j: pairs[b].j, dist: d1 };
          pairs[b] = { ...pairs[b], right: rightA, j: jA, dist: d2 };
          improved = true;
        }
      }
    }
  }
  return { pairs, usedL: new Set(usedL.keys()), usedR: new Set(pairs.map((p) => p.j)) };
}

const LABEL_CONFLICT_M = 1;
const LABEL_SNAP2_M = 35;
const GULLY_SNAP_M = 8;
const ELEV_EXACT_M = 2.5;
const LABEL_RE = /^(CM|CP|GS|SH|C)\s?(\d+(?:\.\d+)?)(?![\d.])\s*(.*)$/i;

export const ASSET_TYPES = {
  CM: "Cămin menajer",
  CP: "Cămin pluvial",
  C: "Cămin",
  GS: "Gură de scurgere",
  SH: "Separator hidrocarburi",
};

export function parseLabel(text) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  const m = clean.match(LABEL_RE);
  if (!m) return null;
  const prefix = m[1].toUpperCase();
  return {
    code: `${prefix}${m[2]}`,
    prefix,
    type: ASSET_TYPES[prefix],
    note: m[3].trim(),
  };
}

// „PVC-KG 250”, „PEHD32”, „DN 315 PP” → material + DN.
export function parsePipeMaterial(text) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  const m = clean.match(
    /^(PVC(?:-KG|-U|-SN\d+)?|PEHD|PE\d*|PP(?:-B)?|PAFSIN|GRP|BETON|FONTA|OTEL|DN)\s*-?\s*(\d{2,4})\b/i,
  );
  if (!m) return null;
  const material = m[1].toUpperCase() === "DN" ? null : m[1].toUpperCase();
  return { material, dn: Number(m[2]) };
}

// „L=28,0m;i=0,0055” → lungime proiectată (m) și pantă (%).
export function parsePipeDesign(text) {
  const clean = String(text || "").replace(/\s+/g, "");
  const length = num(clean.match(/L=(\d+(?:[.,]\d+)?)/i)?.[1]);
  const slopeRaw = clean.match(/i=(\d+(?:[.,]\d+)?)(%|‰)?/i);
  let slope = num(slopeRaw?.[1]);
  if (slope != null) {
    if (slopeRaw[2] === "‰") slope = slope / 10;
    else if (slopeRaw[2] !== "%" && slope < 0.2) slope = slope * 100;
    slope = Math.round(slope * 10000) / 10000;
  }
  if (length == null && slope == null) return null;
  return { length, slope };
}

// Simbol de cămin: câteva cercuri concentrice hașurate, într-un bloc mic.
// Blocurile mari (planuri întregi, cartușe) au și ele cercuri, dar nu sunt simboluri.
function isManholeBlock(types = {}) {
  const total = Object.values(types).reduce((s, n) => s + n, 0);
  return (
    (types.CIRCLE || 0) >= 3 &&
    (types.HATCH || 0) >= 1 &&
    !types.INSERT &&
    total < 200
  );
}

export function extractDxfPlan(buffer) {
  const { entities, blocks } = scanDxfEntities(buffer.toString("utf8"));
  const manholeBlocks = new Set(
    Object.entries(blocks)
      .filter(([, types]) => isManholeBlock(types))
      .map(([name]) => name),
  );
  if (!manholeBlocks.size) manholeBlocks.add("*U76");
  const inserts = entities.filter(
    (e) => e.type === "INSERT" && IN_PLAN(e.x, e.y),
  );
  const symbols = inserts.filter((e) => manholeBlocks.has(e.name));
  const gullySymbols = inserts.filter(
    (e) =>
      !manholeBlocks.has(e.name) && /pluvial|gur|scurg|\bGS\b/i.test(e.layer),
  );

  const rawLabels = [];
  const seen = new Set();
  for (const e of entities) {
    if (!["TEXT", "MTEXT"].includes(e.type) || !IN_PLAN(e.x, e.y)) continue;
    const parsed = parseLabel(cleanDxfText(e.texts.join(" ")));
    if (!parsed) continue;
    const key = `${parsed.code}|${e.x.toFixed(2)}|${e.y.toFixed(2)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rawLabels.push({ ...parsed, x: e.x, y: e.y, layer: e.layer });
  }
  // Etichete vechi lăsate exact peste una nouă (CP12 renumerotat CP14, fără
  // ștergerea textului). Dacă un cod din grup apare curat în altă parte a
  // planului, e o copie rămasă și se elimină; dacă rămâne un singur cod, el
  // e cel real. Altfel simbolul rămâne „indicativ nedetectat”.
  const groups = [];
  for (const label of rawLabels) {
    const group = groups.find(
      (g) => Math.hypot(g.x - label.x, g.y - label.y) < LABEL_CONFLICT_M,
    );
    if (group) group.items.push(label);
    else groups.push({ x: label.x, y: label.y, items: [label] });
  }
  const cleanCodes = new Set(
    groups
      .filter((g) => new Set(g.items.map((i) => i.code)).size === 1)
      .map((g) => g.items[0].code),
  );
  const labels = [];
  const labelConflicts = [];
  for (const group of groups) {
    const codes = [...new Set(group.items.map((i) => i.code))];
    if (codes.length === 1) {
      labels.push(group.items[0]);
      continue;
    }
    const fresh = codes.filter((code) => !cleanCodes.has(code));
    if (fresh.length === 1) {
      labels.push({
        ...group.items.find((i) => i.code === fresh[0]),
        note: `etichete vechi suprapuse: ${codes.filter((c) => c !== fresh[0]).join(", ")}`,
      });
      continue;
    }
    labelConflicts.push({ codes, x: group.x, y: group.y });
  }
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const manholeLabels = labels.filter((l) =>
    ["CM", "CP", "C"].includes(l.prefix),
  );
  const gullyLabels = labels.filter((l) => l.prefix === "GS");
  const separatorLabels = labels.filter((l) => l.prefix === "SH");

  const assets = [];
  const push = (label, pos, source) =>
    assets.push({
      code: label.code,
      type: label.type,
      layer: pos.layer || label.layer || "IS-canalizare",
      x: pos.x,
      y: pos.y,
      cover: null,
      invert: null,
      source,
      note: label.note || "",
    });

  const { pairs, usedL, usedR } = pairNearest(
    manholeLabels,
    symbols,
    LABEL_SNAP_M,
    dist,
  );
  for (const { left, right } of pairs)
    push(left, right, "Bloc DXF cămin + indicativ");
  let leftoverLabels = manholeLabels.filter((_, i) => !usedL.has(i));
  let leftoverSymbols = symbols.filter((_, i) => !usedR.has(i));
  const second = pairNearest(
    leftoverLabels,
    leftoverSymbols,
    LABEL_SNAP2_M,
    dist,
  );
  for (const { left, right } of second.pairs)
    push(
      left,
      right,
      "Bloc DXF cămin + indicativ (potrivire extinsă, verifică poziția)",
    );
  leftoverLabels = leftoverLabels.filter((_, i) => !second.usedL.has(i));
  leftoverSymbols = leftoverSymbols.filter((_, i) => !second.usedR.has(i));

  // Guri de scurgere: simbolul propriu de pe stratul pluvial + eticheta GS.
  const gully = pairNearest(gullyLabels, gullySymbols, GULLY_SNAP_M, dist);
  for (const { left, right } of gully.pairs)
    push(left, right, "Bloc DXF gură de scurgere + indicativ");
  let leftoverGully = gullyLabels.filter((_, i) => !gully.usedL.has(i));
  // Un bloc de cămin cu doar o etichetă GS lipită de el: proiectantul a folosit
  // simbolul de cămin pentru gura de scurgere.
  const stray = pairNearest(leftoverGully, leftoverSymbols, 5, dist);
  for (const { left, right } of stray.pairs)
    push(left, right, "Bloc DXF cămin cu indicativ GS — gură de scurgere");
  leftoverGully = leftoverGully.filter((_, i) => !stray.usedL.has(i));
  leftoverSymbols = leftoverSymbols.filter((_, i) => !stray.usedR.has(i));

  leftoverSymbols.forEach((sym) => {
    assets.push({
      code: `CĂMIN-DXF-${assets.length + 1}`,
      type: "Cămin (indicativ nedetectat)",
      layer: sym.layer || "IS-canalizare",
      x: sym.x,
      y: sym.y,
      cover: null,
      invert: null,
      source: "Bloc DXF cămin fără indicativ apropiat — redenumește din panou",
      note: "",
    });
  });
  for (const label of [...leftoverLabels, ...leftoverGully])
    push(
      label,
      label,
      "Indicativ DXF fără bloc apropiat — poziție aproximativă din etichetă",
    );

  // Separatoare de hidrocarburi: desenate din cercuri, nu din bloc; luăm
  // centrul cercurilor lipite de etichetă sau, în lipsă, eticheta.
  const circles = entities.filter(
    (e) => e.type === "CIRCLE" && IN_PLAN(e.x, e.y) && (e.radius || 0) > 0.2,
  );
  for (const label of separatorLabels) {
    const near = circles.filter((c) => dist(c, label) < 10);
    const pos = near.length
      ? {
          x: near.reduce((s, c) => s + c.x, 0) / near.length,
          y: near.reduce((s, c) => s + c.y, 0) / near.length,
          layer: near[0].layer,
        }
      : label;
    push(
      label,
      pos,
      near.length
        ? "Cercuri DXF separator + indicativ"
        : "Indicativ DXF separator — poziție din etichetă",
    );
  }

  // Cote: vârful săgeții MULTILEADER (ultimul 10/20 din plan) atinge obiectul.
  const elevations = [];
  for (const e of entities) {
    if (e.type !== "MULTILEADER") continue;
    const text = cleanDxfText(e.texts.join("\n"));
    const cover = num(text.match(/\bCT\s*=\s*(\d+[.,]\d+)/i)?.[1]);
    const invert = num(text.match(/\bCR\s*=\s*(\d+[.,]\d+)/i)?.[1]);
    if (cover == null && invert == null) continue;
    const inPlan = e.pts.filter((p) => p.length === 2 && IN_PLAN(p[0], p[1]));
    if (!inPlan.length) continue;
    const tip = inPlan.at(-1);
    elevations.push({ x: tip[0], y: tip[1], cover, invert });
  }
  // CT/CR se dau pe cămine și separatoare; gurile de scurgere n-au cote în plan.
  const withElevation = assets.filter((a) => a.type !== ASSET_TYPES.GS);
  const exact = pairNearest(elevations, withElevation, ELEV_EXACT_M, dist);
  const applyElevation = (left, right, how) => {
    if (left.cover != null) right.cover = left.cover;
    if (left.invert != null) right.invert = left.invert;
    right.source = `${right.source} + cotă MULTILEADER${how}`;
  };
  for (const { left, right } of exact.pairs) applyElevation(left, right, "");
  const restElev = elevations.filter((_, i) => !exact.usedL.has(i));
  const restAssets = withElevation.filter((_, i) => !exact.usedR.has(i));
  const loose = pairNearest(restElev, restAssets, ELEV_SNAP_M, dist);
  for (const { left, right } of loose.pairs) {
    // Cămin desenat doar ca etichetă: vârful săgeții de cotă e poziția reală.
    if (/poziție aproximativă din etichetă/.test(right.source)) {
      right.x = left.x;
      right.y = left.y;
      right.source = "Indicativ DXF fără bloc — poziție din vârful cotei MULTILEADER";
      applyElevation(left, right, "");
    } else applyElevation(left, right, " (apropiere, verifică)");
  }

  // Adnotări de țeavă: „PVC-KG 250” și „L=28,0m;i=0,0055”, aliniate pe tronson.
  const pipeNotes = [];
  for (const e of entities) {
    if (!["TEXT", "MTEXT"].includes(e.type) || !IN_PLAN(e.x, e.y)) continue;
    const text = cleanDxfText(e.texts.join(" "));
    const material = parsePipeMaterial(text);
    const design = parsePipeDesign(text);
    if (!material && !design) continue;
    pipeNotes.push({
      x: e.x,
      y: e.y,
      dx: Number.isFinite(e.dx) ? e.dx : null,
      dy: Number.isFinite(e.dy) ? e.dy : null,
      text,
      material: material?.material ?? null,
      dn: material?.dn ?? null,
      designLength: design?.length ?? null,
      designSlope: design?.slope ?? null,
    });
  }

  return {
    assets,
    pipeNotes,
    elevations: elevations.length,
    labels: labels.length,
    symbols: symbols.length,
    gullies: gullySymbols.length,
    matchedElevations: exact.pairs.length + loose.pairs.length,
    labelConflicts,
  };
}

export function num(value) {
  if (value == null || value === "") return null;
  if (typeof value === "object") {
    if (value.result != null) return num(value.result);
    if (value.richText)
      return num(value.richText.map((part) => part.text).join(""));
    if (value.text != null) return num(value.text);
    return null;
  }
  const parsed = Number(
    String(value)
      .replace("%", "")
      .replace(/\s/g, "")
      .replace(",", "."),
  );
  return Number.isFinite(parsed) ? parsed : null;
}

export function codeOf(value) {
  const text = String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
  const match = text.match(/^(CM|CP)\d+(?:\.\d+)?$/);
  return match ? match[0] : text || "";
}

export function categoryFor(layer = "") {
  if (/pluvial/i.test(layer)) return "pluviala";
  if (/menaj|canalizare|canal/i.test(layer)) return "menajera";
  if (/apa|water/i.test(layer)) return "apa";
  if (/drum|aliniament|axe/i.test(layer)) return "drum";
  if (/topo|bndy/i.test(layer)) return "topo";
  return "proiectat";
}

function stereoLength(pts) {
  let meters = 0;
  for (let i = 1; i < pts.length; i++)
    meters += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return meters;
}

function toWgs(proj4, pts) {
  return pts.map((pt) => proj4("EPSG:3844", "EPSG:4326", pt));
}

export function ensureNetworkSchema(db) {
  db.exec(`
CREATE TABLE IF NOT EXISTS survey_segments(
  id INTEGER PRIMARY KEY,
  import_id INTEGER,
  project_id TEXT,
  name TEXT,
  layer TEXT,
  category TEXT,
  from_asset_id INTEGER,
  to_asset_id INTEGER,
  from_code TEXT,
  to_code TEXT,
  length_m REAL,
  invert_from REAL,
  invert_to REAL,
  slope REAL,
  status TEXT DEFAULT 'planned',
  geojson TEXT,
  source TEXT,
  warning TEXT
);
CREATE TABLE IF NOT EXISTS executed_segments(
  id INTEGER PRIMARY KEY,
  project_id TEXT,
  segment_id INTEGER,
  log_id INTEGER,
  estimate_item_id INTEGER,
  from_asset_id INTEGER,
  to_asset_id INTEGER,
  from_code TEXT,
  to_code TEXT,
  length_m REAL,
  quantity REAL,
  unit TEXT,
  value REAL,
  geojson TEXT,
  status TEXT DEFAULT 'executed',
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS survey_profiles(
  id INTEGER PRIMARY KEY,
  project_id TEXT,
  import_id INTEGER,
  name TEXT,
  format TEXT,
  matched_count INTEGER,
  unmatched TEXT,
  created_at TEXT
);`);
  const add = (table, column, def) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!cols.includes(column))
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
  };
  add("executed_quantities", "segment_id", "INTEGER");
  add("executed_quantities", "from_code", "TEXT");
  add("executed_quantities", "to_code", "TEXT");
  add("executed_quantities", "value", "REAL");
  add("operational_costs", "estimate_item_id", "INTEGER");
  add("operational_costs", "segment_id", "INTEGER");
  add("daily_logs", "segment_id", "INTEGER");
  add("daily_logs", "from_code", "TEXT");
  add("daily_logs", "to_code", "TEXT");
  add("survey_assets", "note", "TEXT");
  add("attachments", "step", "TEXT");
  add("attachments", "by_name", "TEXT");
  for (const column of ["measured_cover", "measured_invert", "measured_lat", "measured_lon", "measured_acc"])
    add("survey_assets", column, "REAL");
  add("survey_assets", "measured_at", "TEXT");
  add("survey_assets", "measured_by", "TEXT");
  add("survey_segments", "dn", "INTEGER");
  add("survey_segments", "material", "TEXT");
  add("survey_segments", "design_length", "REAL");
  add("survey_segments", "design_slope", "REAL");
  db.exec(`CREATE TABLE IF NOT EXISTS asset_overrides(
  id INTEGER PRIMARY KEY,
  project_id TEXT,
  x REAL,
  y REAL,
  code TEXT,
  asset_type TEXT,
  created_at TEXT
);`);
}

// Redenumirile făcute din aplicație se păstrează după poziție, ca să
// supraviețuiască reimportului DXF (care șterge și reface obiectele).
export function applyAssetOverrides(db, projectId, assets) {
  const overrides = db
    .prepare("SELECT * FROM asset_overrides WHERE project_id=? ORDER BY id")
    .all(projectId);
  if (!overrides.length) return assets;
  for (const asset of assets) {
    const hit = overrides.findLast(
      (o) => Math.hypot(o.x - asset.x, o.y - asset.y) < 1.5,
    );
    if (!hit) continue;
    asset.code = hit.code;
    if (hit.asset_type) asset.type = hit.asset_type;
    asset.source = `${asset.source || "DXF"} · redenumit manual`;
  }
  return assets;
}

export function typeForCode(code) {
  const parsed = parseLabel(code);
  return parsed?.type || "Cămin";
}

function distToPolyline(p, pts) {
  let best = Infinity;
  for (let i = 1; i < pts.length; i++)
    best = Math.min(best, distPointSeg(p, pts[i - 1], pts[i]));
  return best;
}

// Adnotările „PVC-KG 250” / „L=…;i=…” stau lângă tronson, rotite pe direcția lui.
function attachPipeNotes(edges, pipeNotes = []) {
  const list = [...edges.values()];
  const nearestEdge = (note) => {
    let best = null;
    for (const edge of list) {
      const d = distToPolyline([note.x, note.y], edge.coords);
      if (d > 12) continue;
      // Lungimea proiectată trebuie să semene cu cea a tronsonului, altfel
      // adnotarea e a unei conducte vecine (ex. evacuarea de după ultimul cămin).
      if (
        note.designLength != null &&
        Math.abs(edge.length_m - note.designLength) >
          Math.max(6, note.designLength * 0.5)
      )
        continue;
      let aligned = 0;
      if (note.dx != null && note.dy != null) {
        const a = edge.coords[0],
          b = edge.coords.at(-1);
        const ex = b[0] - a[0],
          ey = b[1] - a[1];
        const cos =
          Math.abs(note.dx * ex + note.dy * ey) /
          (Math.hypot(note.dx, note.dy) * Math.hypot(ex, ey) || 1);
        aligned = cos > 0.85 ? 0 : 6;
      }
      const score = d + aligned;
      if (!best || score < best.score) best = { edge, score, d };
    }
    return best;
  };
  const attach = (edge, d, note) => {
    edge.notes = edge.notes || {};
    const put = (key, value) => {
      if (value == null) return;
      if (edge.notes[key] == null || d < edge.notes[key].d)
        edge.notes[key] = { value, d };
    };
    put("dn", note.dn);
    put("material", note.material);
    put("design_length", note.designLength);
    put("design_slope", note.designSlope);
  };
  // Întâi adnotările cu L/i (au verificarea de lungime), apoi cele de material,
  // care stau lipite de o adnotare L/i și merg pe același tronson.
  const design = pipeNotes.filter((n) => n.designLength != null || n.designSlope != null);
  const placed = [];
  for (const note of design) {
    const best = nearestEdge(note);
    if (!best) continue;
    attach(best.edge, best.d, note);
    placed.push({ note, edge: best.edge, d: best.d });
  }
  for (const note of pipeNotes) {
    if (design.includes(note)) continue;
    const twin = placed.find(
      (p) => Math.hypot(p.note.x - note.x, p.note.y - note.y) < 2.5,
    );
    if (twin) attach(twin.edge, twin.d, note);
    else {
      const best = nearestEdge(note);
      if (best) attach(best.edge, best.d, note);
    }
  }
}

export function duplicateCodes(assets = []) {
  const groups = new Map();
  for (const asset of assets) {
    const code = String(asset.code || "").toUpperCase();
    if (!groups.has(code)) groups.set(code, []);
    groups.get(code).push(asset);
  }
  return [...groups.entries()]
    .filter(([, items]) => items.length > 1)
    .map(([code, items]) => ({
      code,
      count: items.length,
      positions: items.map((item) => ({
        id: item.id,
        x: item.x,
        y: item.y,
        lon: item.lon,
        lat: item.lat,
      })),
    }));
}

function snapPoint(points, x, y, merge = MERGE_M) {
  for (const point of points) {
    if (Math.hypot(point.x - x, point.y - y) <= merge) return point;
  }
  const point = { id: points.length, x, y, edges: [] };
  points.push(point);
  return point;
}

// Gurile de scurgere stau la 1–2 m de conducta principală; cu raza mare a
// căminelor ar „prinde” traseul principal și l-ar tăia în bucăți GS → cămin.
const GULLY_WALK_SNAP_M = 2.2;
function snapFor(asset) {
  return asset?.asset_type === ASSET_TYPES.GS ? GULLY_WALK_SNAP_M : SNAP_M;
}
function assetsNear(assets, x, y, exceptId) {
  return assets.filter(
    (asset) =>
      asset.id !== exceptId &&
      Math.hypot(asset.x - x, asset.y - y) <= snapFor(asset),
  );
}

export function buildNetworkTopology({
  db,
  proj4,
  projectId,
  importId,
  now,
  pipeNotes = [],
}) {
  const assets = db
    .prepare(
      "SELECT * FROM survey_assets WHERE project_id=? AND import_id=? ORDER BY id",
    )
    .all(projectId, importId);
  const geometries = db
    .prepare(
      "SELECT id,name,geojson FROM survey_geometries WHERE project_id=? AND import_id=?",
    )
    .all(projectId, importId);
  const lines = [];
  for (const geometry of geometries) {
    if (!USEFUL_LAYER.test(geometry.name || "")) continue;
    const feature = JSON.parse(geometry.geojson);
    const coordinates = feature.geometry?.coordinates;
    if (!coordinates || coordinates.length < 2) continue;
    const pts = coordinates.map((c) =>
      proj4("EPSG:4326", "EPSG:3844", [c[0], c[1]]),
    );
    lines.push({
      id: geometry.id,
      name: geometry.name,
      layer: feature.properties?.layer || geometry.name,
      pts,
    });
  }
  const points = [];
  for (const line of lines) {
    const length = stereoLength(line.pts);
    const a = snapPoint(points, line.pts[0][0], line.pts[0][1]);
    const b = snapPoint(points, line.pts.at(-1)[0], line.pts.at(-1)[1]);
    if (a.id === b.id) continue;
    a.edges.push({ to: b.id, len: length, pts: line.pts, layer: line.layer });
    b.edges.push({
      to: a.id,
      len: length,
      pts: [...line.pts].reverse(),
      layer: line.layer,
    });
  }
  function walk(start) {
    const queue = [];
    const seen = new Set();
    for (const point of points) {
      const distance = Math.hypot(point.x - start.x, point.y - start.y);
      if (distance <= snapFor(start)) {
        queue.push({
          id: point.id,
          len: distance,
          coords: [
            [start.x, start.y],
            [point.x, point.y],
          ],
          layer: null,
        });
        seen.add(point.id);
      }
    }
    const found = [];
    while (queue.length) {
      const current = queue.shift();
      const node = points[current.id];
      const hits = assetsNear(assets, node.x, node.y, start.id);
      if (hits.length) {
        for (const asset of hits)
          found.push({
            asset,
            len: current.len + Math.hypot(asset.x - node.x, asset.y - node.y),
            coords: current.coords.concat([[asset.x, asset.y]]),
            layer: current.layer,
          });
        continue;
      }
      for (const edge of node.edges) {
        if (seen.has(edge.to) || current.len + edge.len > MAX_PATH_M) continue;
        seen.add(edge.to);
        queue.push({
          id: edge.to,
          len: current.len + edge.len,
          coords: current.coords.concat(edge.pts.slice(1)),
          layer: current.layer || edge.layer,
        });
      }
    }
    const best = new Map();
    for (const item of found) {
      if (!best.has(item.asset.id) || item.len < best.get(item.asset.id).len)
        best.set(item.asset.id, item);
    }
    return [...best.values()];
  }
  const edges = new Map();
  for (const asset of assets) {
    for (const hit of walk(asset)) {
      const key = [asset.id, hit.asset.id].sort((a, b) => a - b).join("-");
      if (!edges.has(key) || hit.len < edges.get(key).length_m) {
        const oriented = orientSegment(asset, hit.asset, hit);
        edges.set(key, oriented);
      }
    }
  }
  attachPipeNotes(edges, pipeNotes);
  db.prepare("DELETE FROM survey_segments WHERE project_id=? AND import_id=?").run(
    projectId,
    importId,
  );
  const insert = db.prepare(
    `INSERT INTO survey_segments(import_id,project_id,name,layer,category,from_asset_id,to_asset_id,from_code,to_code,length_m,invert_from,invert_to,slope,status,geojson,source,warning,dn,material,design_length,design_slope)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  const isGully = (asset) => asset.asset_type === ASSET_TYPES.GS;
  const executed = db
    .prepare("SELECT * FROM executed_segments WHERE project_id=?")
    .all(projectId);
  const duplicated = new Set(duplicateCodes(assets).map((item) => item.code));
  for (const edge of edges.values()) {
    const status = executed.some(
      (row) =>
        (row.from_asset_id === edge.from.id && row.to_asset_id === edge.to.id) ||
        (row.from_asset_id === edge.to.id && row.to_asset_id === edge.from.id) ||
        (`${row.from_code}-${row.to_code}` === `${edge.from.code}-${edge.to.code}`),
    )
      ? "executed"
      : "planned";
    const category =
      isGully(edge.from) || isGully(edge.to) ? "racord" : categoryFor(edge.layer);
    const notes = edge.notes || {};
    const geojson = JSON.stringify({
      type: "Feature",
      properties: {
        from: edge.from.code,
        to: edge.to.code,
        length_m: edge.length_m,
        status,
        kind: "segment",
        category,
        dn: notes.dn?.value ?? null,
        material: notes.material?.value ?? null,
      },
      geometry: {
        type: "LineString",
        coordinates: toWgs(proj4, edge.coords),
      },
    });
    const created = insert.run(
      importId,
      projectId,
      `${edge.from.code} → ${edge.to.code}`,
      edge.layer || "",
      category,
      edge.from.id,
      edge.to.id,
      edge.from.code,
      edge.to.code,
      edge.length_m,
      edge.from.invert_elevation ?? null,
      edge.to.invert_elevation ?? null,
      null,
      status,
      geojson,
      "Topologie DXF: lanț de trasee între blocurile *U76",
      duplicated.has(edge.from.code) || duplicated.has(edge.to.code)
        ? `Indicativ duplicat ${[edge.from.code, edge.to.code].filter((code, index, all) => duplicated.has(code) && all.indexOf(code) === index).join(", ")} — două poziții distincte în DXF`
        : "",
      notes.dn?.value ?? null,
      notes.material?.value ?? null,
      notes.design_length?.value ?? null,
      notes.design_slope?.value ?? null,
    );
    if (status === "executed") {
      db.prepare(
        `UPDATE executed_segments SET segment_id=? WHERE project_id=? AND ((from_asset_id=? AND to_asset_id=?) OR (from_asset_id=? AND to_asset_id=?))`,
      ).run(
        created.lastInsertRowid,
        projectId,
        edge.from.id,
        edge.to.id,
        edge.to.id,
        edge.from.id,
      );
      db.prepare(
        `UPDATE daily_logs SET segment_id=? WHERE project_id=? AND ((from_code=? AND to_code=?) OR (from_code=? AND to_code=?))`,
      ).run(
        created.lastInsertRowid,
        projectId,
        edge.from.code,
        edge.to.code,
        edge.to.code,
        edge.from.code,
      );
    }
  }
  recalculateSegmentSlopes(db, projectId, importId);
  return {
    segments: edges.size,
    assets: assets.length,
    duplicates: duplicateCodes(assets),
  };
}

function orientSegment(a, b, hit) {
  const invertA = num(a.invert_elevation);
  const invertB = num(b.invert_elevation);
  if (invertA != null && invertB != null && invertB > invertA) {
    return {
      from: b,
      to: a,
      length_m: hit.len,
      coords: [...hit.coords].reverse(),
      layer: hit.layer || "",
    };
  }
  return {
    from: a,
    to: b,
    length_m: hit.len,
    coords: hit.coords,
    layer: hit.layer || "",
  };
}

export function recalculateSegmentSlopes(db, projectId, importId) {
  const segments = db
    .prepare(
      "SELECT * FROM survey_segments WHERE project_id=? AND import_id=?",
    )
    .all(projectId, importId);
  const update = db.prepare(
    "UPDATE survey_segments SET invert_from=?,invert_to=?,slope=?,from_asset_id=?,to_asset_id=?,from_code=?,to_code=?,name=?,geojson=?,warning=? WHERE id=?",
  );
  const updateAsset = db.prepare(
    "UPDATE survey_assets SET slope=? WHERE id=? AND (slope IS NULL OR source NOT LIKE '%tabel cote%')",
  );
  let calculated = 0;
  for (const segment of segments) {
    const from = db
      .prepare("SELECT * FROM survey_assets WHERE id=?")
      .get(segment.from_asset_id);
    const to = db
      .prepare("SELECT * FROM survey_assets WHERE id=?")
      .get(segment.to_asset_id);
    if (!from || !to) continue;
    let invertFrom = num(from.invert_elevation);
    let invertTo = num(to.invert_elevation);
    let fromAsset = from;
    let toAsset = to;
    let geojson = JSON.parse(segment.geojson);
    if (
      invertFrom != null &&
      invertTo != null &&
      invertTo > invertFrom &&
      Array.isArray(geojson.geometry?.coordinates)
    ) {
      [fromAsset, toAsset] = [to, from];
      [invertFrom, invertTo] = [invertTo, invertFrom];
      geojson.geometry.coordinates = [...geojson.geometry.coordinates].reverse();
    }
    const slope =
      invertFrom != null && invertTo != null && segment.length_m > 0
        ? (Math.abs(invertFrom - invertTo) / segment.length_m) * 100
        : null;
    if (slope != null) calculated++;
    geojson.properties = {
      ...geojson.properties,
      from: fromAsset.code,
      to: toAsset.code,
      slope,
      status: segment.status,
    };
    let warning =
      fromAsset.code === toAsset.code
        ? `Indicativ duplicat ${fromAsset.code} — două poziții distincte în DXF`
        : String(segment.warning || "").replace(/Pantă din cote[^;]*(;\s*)?/g, "").trim();
    // Panta din cote trebuie să bată cu cea proiectată din plan; dacă nu,
    // aproape sigur o cotă de radier e greșită sau lipită de alt cămin.
    const design = num(segment.design_slope);
    if (slope != null && design != null && Math.abs(slope - design) > Math.max(0.15, design * 0.5))
      warning = [
        `Pantă din cote ${slope.toFixed(2)}% ≠ proiectat ${design.toFixed(2)}% — verifică CR la ${fromAsset.code}/${toAsset.code}`,
        warning,
      ]
        .filter(Boolean)
        .join("; ");
    else if (slope != null && design == null && slope > 5)
      warning = [
        `Pantă din cote ${slope.toFixed(2)}% neobișnuit de mare — verifică CR la ${fromAsset.code}/${toAsset.code}`,
        warning,
      ]
        .filter(Boolean)
        .join("; ");
    update.run(
      invertFrom,
      invertTo,
      slope,
      fromAsset.id,
      toAsset.id,
      fromAsset.code,
      toAsset.code,
      `${fromAsset.code} → ${toAsset.code}`,
      JSON.stringify(geojson),
      warning,
      segment.id,
    );
    if (slope != null) updateAsset.run(slope, fromAsset.id);
  }
  return calculated;
}

export function applyElevationRows(db, projectId, rows) {
  const latest = db
    .prepare("SELECT MAX(id) id FROM survey_imports WHERE project_id=?")
    .get(projectId);
  if (!latest?.id) return { updated: 0, unmatched: [] };
  const update = db.prepare(
    `UPDATE survey_assets
     SET cover_elevation=COALESCE(?,cover_elevation),invert_elevation=COALESCE(?,invert_elevation),slope=CASE WHEN ? IS NOT NULL THEN ? ELSE slope END,source=CASE WHEN source LIKE '%tabel cote%' THEN source ELSE source||' + tabel cote' END
     WHERE project_id=? AND UPPER(code)=UPPER(?) AND import_id=?`,
  );
  let updated = 0;
  const unmatched = [];
  for (const row of rows) {
    const code = codeOf(
      row.code ?? row.cod ?? row.camin ?? row.indicativ ?? row.asset,
    );
    if (!code) continue;
    const cover = num(
      row.cover ?? row.ct ?? row.cota_capac ?? row["cota capac"] ?? row.teren,
    );
    const invert = num(
      row.invert ??
        row.cr ??
        row.cota_radier ??
        row["cota radier"] ??
        row.radier,
    );
    const slope = num(row.slope ?? row.panta ?? row["panta %"]);
    if (cover == null && invert == null && slope == null) continue;
    const matches = db
      .prepare(
        "SELECT id FROM survey_assets WHERE project_id=? AND UPPER(code)=UPPER(?) AND import_id=?",
      )
      .all(projectId, code, latest.id);
    if (matches.length > 1) {
      unmatched.push(`${code} (duplicat în DXF, cotele nu sunt aplicate automat)`);
      continue;
    }
    const changes = update.run(
      cover,
      invert,
      slope,
      slope,
      projectId,
      code,
      latest.id,
    ).changes;
    if (changes) updated += changes;
    else unmatched.push(code);
  }
  const calculated = recalculateSegmentSlopes(db, projectId, latest.id);
  return { updated, unmatched, calculated, importId: latest.id };
}

function headerMap(row) {
  const map = {};
  if (!row) return map;
  row.eachCell((cell, index) => {
    map[String(cell.value ?? "").trim().toLowerCase()] = index;
  });
  return map;
}

function pick(row, headers, names) {
  for (const name of names) {
    if (headers[name] != null) return row.getCell(headers[name]).value;
  }
  return null;
}

export async function parseProfileFile(file) {
  const name = file.originalname || "profil";
  const ext = (file.originalname.split(".").pop() || "").toLowerCase();
  if (["xlsx", "xls"].includes(ext)) {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(file.buffer);
    const rows = [];
    for (const sheet of workbook.worksheets) {
      const headers = headerMap(sheet.getRow(1));
      const hasCode = Object.keys(headers).some((key) =>
        /cod|camin|indicativ|code/.test(key),
      );
      if (!hasCode) continue;
      for (let n = 2; n <= sheet.rowCount; n++) {
        const row = sheet.getRow(n);
        const code = pick(row, headers, [
          "cod",
          "code",
          "camin",
          "indicativ",
          "cămin",
          "caminul",
        ]);
        if (!code) continue;
        rows.push({
          code,
          cover: pick(row, headers, [
            "ct",
            "cover",
            "cota_capac",
            "cota capac",
            "cota teren",
            "teren",
          ]),
          invert: pick(row, headers, [
            "cr",
            "invert",
            "cota_radier",
            "cota radier",
            "radier",
          ]),
          slope: pick(row, headers, ["panta", "slope", "panta %", "i(%)"]),
        });
      }
      if (rows.length) break;
    }
    return { rows, format: ext, name };
  }
  if (ext === "csv") {
    const lines = file.buffer.toString("utf8").trim().split(/\r?\n/);
    const separator = lines[0]?.includes(";") ? ";" : ",";
    const headers = lines
      .shift()
      .split(separator)
      .map((value) => value.trim().toLowerCase());
    const rows = lines.map((line) => {
      const values = line.split(separator).map((value) => value.trim());
      return Object.fromEntries(headers.map((header, index) => [header, values[index]]));
    });
    return { rows, format: "csv", name };
  }
  if (ext === "pdf") {
    return { rows: parseProfilePdf(file.buffer), format: "pdf", name };
  }
  if (ext === "dxf") {
    return { rows: parseProfileDxf(file.buffer), format: "dxf", name };
  }
  throw Object.assign(Error("Format de profil nesuportat. Folosește CSV, XLSX, PDF sau DXF."), {
    status: 400,
  });
}

function parseProfilePdf(buffer) {
  const source = buffer.toString("latin1");
  const chunks = [];
  for (const match of source.matchAll(/\((?:\\.|[^\\)])*\)/g)) {
    chunks.push(
      match[0]
        .slice(1, -1)
        .replace(/\\n/g, " ")
        .replace(/\\r/g, " ")
        .replace(/\\(.)/g, "$1"),
    );
  }
  const text = chunks.join(" ").replace(/\s+/g, " ");
  const rows = [];
  const seen = new Set();
  const labeled =
    /(CM|CP)\s*(\d+(?:\.\d+)?).*?\bCT\b\s*[:=]?\s*(\d+[.,]\d+).*?\bCR\b\s*[:=]?\s*(\d+[.,]\d+)/gi;
  for (const match of text.matchAll(labeled)) {
    const code = `${match[1]}${match[2]}`.toUpperCase();
    if (seen.has(code)) continue;
    seen.add(code);
    rows.push({ code, cover: match[3], invert: match[4] });
  }
  const tabular =
    /\b((?:CM|CP)\d+(?:\.\d+)?)\b[^\d]{0,12}(\d+[.,]\d+)[^\d]{1,12}(\d+[.,]\d+)/gi;
  for (const match of text.matchAll(tabular)) {
    const code = match[1].toUpperCase();
    if (seen.has(code)) continue;
    const cover = num(match[2]);
    const invert = num(match[3]);
    if (cover == null || invert == null || invert >= cover) continue;
    seen.add(code);
    rows.push({ code, cover, invert });
  }
  return rows;
}

function parseProfileDxf(buffer) {
  const dxf = new DxfParser().parseSync(buffer.toString("utf8"));
  const clean = (value) =>
    String(value || "")
      .replace(/\\P/g, " ")
      .replace(/[{}]/g, "")
      .replace(/\\[^;]*;/g, "")
      .trim();
  const texts = (dxf.entities || [])
    .filter((entity) => ["TEXT", "MTEXT"].includes(entity.type) && entity.position)
    .map((entity) => ({
      text: clean(entity.text),
      x: entity.position.x,
      y: entity.position.y,
    }));
  const labels = texts.filter((item) => /^(CM|CP)\d+(?:\.\d+)?$/i.test(item.text));
  const rows = [];
  for (const label of labels) {
    const nearby = texts.filter(
      (item) =>
        item !== label &&
        Math.hypot(item.x - label.x, item.y - label.y) <= SNAP_M,
    );
    const coverHits = [];
    const invertHits = [];
    for (const item of nearby) {
      const cover = item.text.match(/\bCT\b\s*[:=]?\s*(\d+[.,]\d+)/i);
      const invert = item.text.match(/\bCR\b\s*[:=]?\s*(\d+[.,]\d+)/i);
      if (cover) coverHits.push(num(cover[1]));
      if (invert) invertHits.push(num(invert[1]));
    }
    const unique = (values) => [...new Set(values.filter((value) => value != null))];
    const covers = unique(coverHits);
    const inverts = unique(invertHits);
    if (covers.length > 1 || inverts.length > 1) continue;
    if (!covers.length && !inverts.length) continue;
    rows.push({
      code: label.text.toUpperCase(),
      cover: covers[0] ?? null,
      invert: inverts[0] ?? null,
    });
  }
  return rows;
}

// Devizul teoretic al planului: ce ar trebui să conțină contractul dacă
// planul e corect. Se compară cu devizul contractat ca să iasă la iveală
// cantitățile lipsă sau în plus înainte de execuție.
function depthClass(asset) {
  if (asset.cover_elevation == null || asset.invert_elevation == null)
    return "adâncime nespecificată";
  const depth = asset.cover_elevation - asset.invert_elevation;
  if (depth < 1.5) return "H < 1,5 m";
  if (depth <= 2.5) return "H 1,5–2,5 m";
  return "H > 2,5 m";
}

export function planBillOfQuantities(db, projectId) {
  const importId = db
    .prepare("SELECT MAX(id) id FROM survey_imports WHERE project_id=?")
    .get(projectId)?.id;
  if (!importId) return [];
  const assets = db
    .prepare("SELECT * FROM survey_assets WHERE project_id=? AND import_id=?")
    .all(projectId, importId);
  const segments = db
    .prepare("SELECT * FROM survey_segments WHERE project_id=? AND import_id=?")
    .all(projectId, importId);
  const lines = new Map();
  const add = (key, line, qty) => {
    const current = lines.get(key) || { ...line, qty: 0, count: 0 };
    current.qty += qty;
    current.count += 1;
    lines.set(key, current);
  };
  for (const s of segments) {
    if (s.category === "racord") {
      add("racord", { kind: "racord", description: "Racord gură de scurgere", unit: "buc" }, 1);
      add("racord-ml", { kind: "pipe", description: "Conductă racord GS", unit: "ml", dn: s.dn, material: s.material }, s.length_m || 0);
      continue;
    }
    const material = s.material || "";
    const dn = s.dn || null;
    const label = [material, dn ? `DN${dn}` : ""].filter(Boolean).join(" ");
    add(
      `pipe|${material}|${dn}|${s.category}`,
      {
        kind: "pipe",
        description: `Conductă ${label || "fără DN în plan"}${s.category === "pluviala" ? " (pluvială)" : s.category === "menajera" ? " (menajeră)" : ""}`,
        unit: "ml",
        dn,
        material,
        category: s.category,
      },
      s.length_m || 0,
    );
  }
  for (const a of assets) {
    const type = a.asset_type || "";
    if (/gur[ăa] de scurgere/i.test(type))
      add("gully", { kind: "gully", description: "Gură de scurgere cu grătar", unit: "buc" }, 1);
    else if (/separator/i.test(type))
      add("separator", { kind: "separator", description: "Separator de hidrocarburi", unit: "buc" }, 1);
    else {
      const cls = depthClass(a);
      const kind = /pluvial/i.test(type) ? "pluvial" : /menajer/i.test(type) ? "menajer" : "cămin";
      add(`manhole|${kind}|${cls}`, {
        kind: "manhole",
        subtype: kind,
        description: `Cămin ${kind === "cămin" ? "" : kind + " "}${cls}`.replace(/\s+/g, " ").trim(),
        unit: "buc",
      }, 1);
    }
  }
  return [...lines.values()].map((l) => ({ ...l, qty: Math.round(l.qty * 100) / 100 }));
}

// Potrivește o linie din plan (sau un tronson) cu articolul de deviz cel mai
// probabil, după DN, material și tip de obiect. Scor 0 = nicio potrivire.
export function matchEstimateItem(items, line) {
  const hay = (item) => `${item.code} ${item.description}`.toLowerCase();
  const wantUnit = String(line.unit || "").toLowerCase();
  let best = null;
  for (const item of items || []) {
    const h = hay(item);
    let score = 0;
    const unit = String(item.unit || "").toLowerCase();
    if (wantUnit && unit && unit.replace(".", "") === wantUnit.replace(".", "")) score += 2;
    if (line.kind === "pipe") {
      if (!/conduct|teav|țeav|tub|canal|cnl|colector|racord/.test(h)) continue;
      if (line.dn && new RegExp(`(dn|d|ø|Ø)?\\s*${line.dn}\\b`).test(h)) score += 5;
      else if (line.dn) score -= 3;
      const material = String(line.material || "").toLowerCase();
      if (material && h.includes(material.split("-")[0])) score += 3;
      if (line.category === "pluviala" && /pluvial/.test(h)) score += 2;
      if (line.category === "menajera" && /menajer/.test(h)) score += 2;
      if (line.description && /racord/i.test(line.description) && /racord/.test(h)) score += 3;
    } else if (line.kind === "manhole") {
      if (!/c[ăa]min/.test(h)) continue;
      score += 3;
      if (line.subtype === "pluvial" && /pluvial/.test(h)) score += 2;
      if (line.subtype === "menajer" && /menajer/.test(h)) score += 2;
      const m = h.match(/h\s*(<|>|=)?\s*(\d+(?:[.,]\d+)?)/);
      if (m && line.description.includes(m[2].replace(".", ","))) score += 2;
    } else if (line.kind === "gully") {
      if (!/gur|scurgere|geigher|gaiger|receptor/.test(h)) continue;
      score += 5;
    } else if (line.kind === "separator") {
      if (!/separator/.test(h)) continue;
      score += 5;
    } else if (line.kind === "racord") {
      if (!/racord/.test(h)) continue;
      score += 5;
    }
    if (score > 0 && (!best || score > best.score)) best = { item, score };
  }
  return best;
}

export function suggestEstimateItem(items, segment) {
  const list = items || [];
  const category = segment?.category || "";
  const hay = (item) => `${item.code} ${item.description}`.toLowerCase();
  if (category === "apa")
    return list.find((item) => /apa|pehd|water/.test(hay(item))) || null;
  if (category === "pluviala")
    return (
      list.find((item) => /pluvial/.test(hay(item))) ||
      list.find((item) => /cnl|canal/.test(hay(item))) ||
      null
    );
  return (
    list.find((item) => /cnl|canal/.test(hay(item))) ||
    list.find((item) => item.unit === "ml") ||
    null
  );
}

export function computeMargins(db) {
  const items = db
    .prepare(
      `SELECT i.*,e.project_id FROM estimate_items i JOIN estimates e ON e.id=i.estimate_id`,
    )
    .all();
  const itemById = new Map(items.map((item) => [item.id, item]));
  const quantities = db
    .prepare(
      `SELECT q.*,l.project_id,l.work_date FROM executed_quantities q JOIN daily_logs l ON l.id=q.log_id`,
    )
    .all();
  const costs = db.prepare("SELECT * FROM operational_costs").all();
  const logs = db.prepare("SELECT * FROM daily_logs ORDER BY id DESC").all();
  const executedSegs = db.prepare("SELECT * FROM executed_segments").all();
  const byProject = new Map();
  const ensure = (projectId) => {
    if (!byProject.has(projectId))
      byProject.set(projectId, {
        projectId,
        contract: 0,
        previousValue: 0,
        journalRevenue: 0,
        journalCost: 0,
        pairedRevenue: 0,
        pairedCost: 0,
        unallocatedCost: 0,
        mappedQty: 0,
      });
    return byProject.get(projectId);
  };
  for (const item of items) {
    const bucket = ensure(item.project_id);
    bucket.contract += (item.contract_qty || 0) * (item.unit_price || 0);
    bucket.previousValue += (item.previous_qty || 0) * (item.unit_price || 0);
  }
  const logRevenue = new Map();
  const logMappedItem = new Map();
  for (const quantity of quantities) {
    const item = quantity.estimate_item_id
      ? itemById.get(quantity.estimate_item_id)
      : null;
    const value =
      quantity.value != null
        ? quantity.value
        : item
          ? quantity.quantity * (item.unit_price || 0)
          : 0;
    const bucket = ensure(quantity.project_id);
    if (item) {
      bucket.journalRevenue += value;
      bucket.mappedQty += quantity.quantity || 0;
      logRevenue.set(
        quantity.log_id,
        (logRevenue.get(quantity.log_id) || 0) + value,
      );
      logMappedItem.set(quantity.log_id, item.id);
    }
  }
  for (const cost of costs) {
    const total =
      (cost.labor_cost || 0) +
      (cost.equipment_cost || 0) +
      (cost.material_cost || 0) +
      (cost.fuel_cost || 0);
    const bucket = ensure(cost.project_id);
    bucket.journalCost += total;
    const revenue = logRevenue.get(cost.log_id) || 0;
    if (revenue > 0) {
      bucket.pairedRevenue += revenue;
      bucket.pairedCost += total;
    } else bucket.unallocatedCost += total;
  }
  const projects = [...byProject.values()].map((bucket) => ({
    ...bucket,
    executedValue: bucket.previousValue + bucket.journalRevenue,
    periodMargin: bucket.pairedRevenue - bucket.pairedCost,
    complete:
      bucket.pairedRevenue > 0 &&
      bucket.unallocatedCost === 0 &&
      bucket.journalCost > 0,
  }));
  const byLog = logs.map((log) => {
    const costRow = costs.find((row) => row.log_id === log.id);
    const cost = costRow
      ? (costRow.labor_cost || 0) +
        (costRow.equipment_cost || 0) +
        (costRow.material_cost || 0) +
        (costRow.fuel_cost || 0)
      : 0;
    const revenue = logRevenue.get(log.id) || 0;
    return {
      logId: log.id,
      projectId: log.project_id,
      workDate: log.work_date,
      fromCode: log.from_code,
      toCode: log.to_code,
      segmentId: log.segment_id,
      revenue,
      cost,
      margin: revenue && cost ? revenue - cost : null,
      complete: revenue > 0 && cost > 0,
    };
  });
  const byItem = items.map((item) => {
    const related = quantities.filter((row) => row.estimate_item_id === item.id);
    const journalQty = related.reduce((sum, row) => sum + (row.quantity || 0), 0);
    const revenue = related.reduce((sum, row) => {
      const value =
        row.value != null ? row.value : journalQty * (item.unit_price || 0);
      return sum + (row.value != null ? row.value : row.quantity * (item.unit_price || 0));
    }, 0);
    const relatedCosts = costs.filter(
      (row) =>
        row.estimate_item_id === item.id ||
        (row.estimate_item_id == null &&
          logMappedItem.get(row.log_id) === item.id),
    );
    const cost = relatedCosts.reduce(
      (sum, row) =>
        sum +
        (row.labor_cost || 0) +
        (row.equipment_cost || 0) +
        (row.material_cost || 0) +
        (row.fuel_cost || 0),
      0,
    );
    return {
      itemId: item.id,
      projectId: item.project_id,
      code: item.code,
      description: item.description,
      unit: item.unit,
      contractQty: item.contract_qty,
      previousQty: item.previous_qty,
      journalQty,
      unitPrice: item.unit_price,
      revenue,
      cost,
      margin: revenue && cost ? revenue - cost : null,
    };
  });
  const bySegment = executedSegs.map((segment) => ({
    id: segment.id,
    projectId: segment.project_id,
    segmentId: segment.segment_id,
    fromCode: segment.from_code,
    toCode: segment.to_code,
    lengthM: segment.length_m,
    quantity: segment.quantity,
    unit: segment.unit,
    revenue: segment.value || 0,
  }));
  return { projects, byLog, byItem, bySegment };
}

export function raiseSlopeAlarms(db, projectId, now) {
  const latest = db
    .prepare("SELECT MAX(id) id FROM survey_imports WHERE project_id=?")
    .get(projectId);
  if (!latest?.id) return { alarms: [], applied: 0 };
  const points = db
    .prepare(
      "SELECT * FROM survey_points WHERE project_id=? AND import_id=?",
    )
    .all(projectId, latest.id);
  const assets = db
    .prepare(
      `SELECT * FROM survey_assets WHERE project_id=? AND import_id=?`,
    )
    .all(projectId, latest.id);
  const grouped = new Map();
  for (const asset of assets) {
    const key = String(asset.code || "").toUpperCase();
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(asset);
  }
  let applied = 0;
  const alarms = [];
  for (const point of points) {
    const key = String(point.point_code || "").toUpperCase();
    const matches = grouped.get(key) || [];
    if (matches.length !== 1 || point.z == null) continue;
    const asset = matches[0];
    try {
      db.prepare("UPDATE survey_assets SET measured_z=? WHERE id=?").run(
        point.z,
        asset.id,
      );
    } catch {}
    const type = `${point.object_type || ""} ${point.notes || ""}`;
    const invert = /radier|invert|\bcr\b/i.test(type);
    const cover = /capac|cover|teren|\bct\b/i.test(type);
    if (invert) {
      db.prepare("UPDATE survey_assets SET invert_elevation=? WHERE id=?").run(
        point.z,
        asset.id,
      );
      applied++;
    } else if (cover) {
      db.prepare("UPDATE survey_assets SET cover_elevation=? WHERE id=?").run(
        point.z,
        asset.id,
      );
      applied++;
    } else if (asset.cover_elevation != null) {
      const delta = Math.abs(point.z - asset.cover_elevation);
      if (delta > 0.05) {
        alarms.push({
          code: asset.code,
          reason: `Abatere cotă as-built ${delta.toFixed(2)} m la ${asset.code}`,
        });
      }
    }
  }
  recalculateSegmentSlopes(db, projectId, latest.id);
  const bad = db
    .prepare(
      "SELECT * FROM survey_segments WHERE project_id=? AND import_id=? AND slope IS NOT NULL AND slope < 0.4",
    )
    .all(projectId, latest.id);
  for (const segment of bad) {
    alarms.push({
      code: `${segment.from_code}-${segment.to_code}`,
      reason: `Pantă as-built ${segment.slope.toFixed(2)}% pe ${segment.from_code} → ${segment.to_code} (sub 0,40%)`,
    });
  }
  for (const alarm of alarms) {
    const exists = db
      .prepare(
        "SELECT id FROM issues WHERE project_id=? AND title=? AND status!='Rezolvat'",
      )
      .get(projectId, alarm.reason);
    if (exists) continue;
    const last = db
      .prepare(
        "SELECT code FROM issues WHERE code LIKE 'INC-%' ORDER BY id DESC LIMIT 1",
      )
      .get();
    const n = last ? Number(String(last.code).replace(/\D/g, "")) + 1 : 30;
    db.prepare(
      "INSERT INTO issues(project_id,code,title,priority,status,asset_code,note,created_at) VALUES(?,?,?,?,?,?,?,?)",
    ).run(
      projectId,
      `INC-${String(n).padStart(3, "0")}`,
      alarm.reason,
      "Critic",
      "Deschis",
      alarm.code,
      "Generat automat din import as-built. Nu s-au inventat cote: doar valori măsurate sau pante calculate din radier.",
      now(),
    );
  }
  return { alarms, applied };
}

function stereoLine(proj4, coordinates = []) {
  return coordinates
    .filter((c) => Array.isArray(c) && typeof c[0] === "number")
    .map((c) => proj4("EPSG:4326", "EPSG:3844", [c[0], c[1]]));
}

function distPointSeg(p, a, b) {
  const dx = b[0] - a[0],
    dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (!len2) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function segmentsCross(a1, a2, b1, b2) {
  const d = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = d(b1, b2, a1),
    d2 = d(b1, b2, a2),
    d3 = d(a1, a2, b1),
    d4 = d(a1, a2, b2);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    const t = d1 / (d1 - d2);
    return [a1[0] + t * (a2[0] - a1[0]), a1[1] + t * (a2[1] - a1[1])];
  }
  return null;
}

// Distanța minimă între două polilinii și punctul de pe prima în care se
// ating (intersecție sau cea mai apropiată apropiere).
function closestApproach(a, b) {
  let min = Infinity,
    at = null;
  for (let i = 1; i < a.length; i++)
    for (let j = 1; j < b.length; j++) {
      const cross = segmentsCross(a[i - 1], a[i], b[j - 1], b[j]);
      if (cross) return { distance: 0, at: cross };
      for (const [p, s1, s2, onA] of [
        [a[i - 1], b[j - 1], b[j], true],
        [a[i], b[j - 1], b[j], true],
        [b[j - 1], a[i - 1], a[i], false],
        [b[j], a[i - 1], a[i], false],
      ]) {
        const dist = distPointSeg(p, s1, s2);
        if (dist < min) {
          min = dist;
          at = onA ? p : projectOnSeg(p, s1, s2);
        }
      }
    }
  return { distance: min, at };
}
function projectOnSeg(p, a, b) {
  const dx = b[0] - a[0],
    dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (!len2) return a;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return [a[0] + t * dx, a[1] + t * dy];
}
function minLineDistance(a, b) {
  return closestApproach(a, b).distance;
}

export function detectUtilityConflicts(db, proj4, projectId, now) {
  const latest = db
    .prepare("SELECT MAX(id) id FROM survey_imports WHERE project_id=?")
    .get(projectId);
  if (!latest?.id) return { conflicts: [] };
  const geoms = db
    .prepare(
      "SELECT * FROM survey_geometries WHERE project_id=? AND import_id=?",
    )
    .all(projectId, latest.id)
    .map((row) => ({ ...row, geojson: JSON.parse(row.geojson) }));
  const sewer = geoms.filter((g) =>
    /canal|menaj|pluvial/i.test(g.name || ""),
  );
  // Apa e inclusă: în același șanț sau traversând, e ce se sparge cel mai des.
  const utils = geoms.filter((g) =>
    /gaz|gas|electri|telecom|cablu|fiber|fibre|apa|water|hidrant|aductiune/i.test(g.name || ""),
  );
  const found = [];
  for (const pipe of sewer) {
    const a = stereoLine(proj4, pipe.geojson.geometry?.coordinates || []);
    if (a.length < 2) continue;
    for (const other of utils) {
      const b = stereoLine(proj4, other.geojson.geometry?.coordinates || []);
      if (b.length < 2) continue;
      const { distance, at } = closestApproach(a, b);
      if (distance < 1 && at) {
        const type = /gaz|gas/i.test(other.name)
          ? "gaze"
          : /electri/i.test(other.name)
            ? "electric"
            : /apa|water|hidrant|aductiune/i.test(other.name)
              ? "apă"
              : "telecom";
        found.push({
          type,
          distance,
          layer: other.name,
          mid: proj4("EPSG:3844", "EPSG:4326", at),
          x: at[0],
          y: at[1],
        });
      }
    }
  }
  // Același punct de traversare apare de pe mai multe polilinii: păstrăm unul.
  const unique = [];
  for (const item of found) {
    if (unique.some((u) => u.type === item.type && Math.hypot(u.x - item.x, u.y - item.y) < 2))
      continue;
    unique.push(item);
  }
  // Lista de conflicte se reface din planul curent; issue-urile deschise rămân.
  db.prepare("DELETE FROM utility_conflicts WHERE project_id=?").run(projectId);
  for (const item of unique) {
    const title = `Interferență ${item.type} la ${(item.distance * 100).toFixed(0)} cm (${item.x.toFixed(0)}, ${item.y.toFixed(0)})`;
    let issue = db
      .prepare(
        "SELECT id FROM issues WHERE project_id=? AND title=? AND status!='Rezolvat'",
      )
      .get(projectId, title);
    if (!issue) {
      const last = db
        .prepare(
          "SELECT code FROM issues WHERE code LIKE 'INC-%' ORDER BY id DESC LIMIT 1",
        )
        .get();
      const n = last ? Number(String(last.code).replace(/\D/g, "")) + 1 : 40;
      const created = db
        .prepare(
          "INSERT INTO issues(project_id,code,title,priority,status,asset_code,note,created_at) VALUES(?,?,?,?,?,?,?,?)",
        )
        .run(
          projectId,
          `INC-${String(n).padStart(3, "0")}`,
          title,
          "Critic",
          "Deschis",
          "",
          `Traseul de canalizare ${item.distance === 0 ? "traversează" : `trece la ${item.distance.toFixed(2)} m de`} ${item.layer}. Prag: 1,00 m. Sondaj manual înainte de săpătură mecanizată.`,
          now(),
        );
      issue = { id: created.lastInsertRowid };
    }
    db.prepare(
      "INSERT INTO utility_conflicts(project_id,utility_type,distance_m,lon,lat,issue_id,created_at) VALUES(?,?,?,?,?,?,?)",
    ).run(
      projectId,
      item.type,
      item.distance,
      item.mid?.[0] || null,
      item.mid?.[1] || null,
      issue.id,
      now(),
    );
  }
  return { conflicts: unique };
}
