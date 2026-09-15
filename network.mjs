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
  return String(value || "")
    .replace(/\\P/gi, "\n")
    .replace(/\\~ /g, " ")
    .replace(/[{}]/g, "")
    .replace(/\\[^;\n]*;/g, "")
    .replace(/\r/g, "")
    .trim();
}

function scanDxfEntities(content) {
  const lines = String(content).split(/\r?\n/);
  const out = [];
  let inEntities = false,
    cur = null;
  const flush = () => {
    if (cur) out.push(cur);
    cur = null;
  };
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = lines[i].trim();
    const val = lines[i + 1];
    if (code === "2" && val.trim() === "ENTITIES") {
      inEntities = true;
      continue;
    }
    if (!inEntities) continue;
    if (code === "0" && val.trim() === "ENDSEC") {
      flush();
      break;
    }
    if (code === "0") {
      flush();
      cur = {
        type: val.trim(),
        texts: [],
        x: null,
        y: null,
        name: "",
        layer: "",
      };
      continue;
    }
    if (!cur) continue;
    if (code === "8") cur.layer = val.trim();
    else if (code === "2") cur.name = val.trim();
    else if (code === "1" || code === "3" || code === "304")
      cur.texts.push(val);
    else if (code === "10" && cur.x == null) cur.x = Number(val);
    else if (code === "20" && cur.y == null) cur.y = Number(val);
  }
  flush();
  return out;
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
const LABEL_SNAP2_M = 60;

export function extractDxfPlan(buffer) {
  const entities = scanDxfEntities(buffer.toString("utf8"));
  const symbols = entities.filter(
    (e) =>
      e.type === "INSERT" &&
      e.name === "*U76" &&
      IN_PLAN(e.x, e.y),
  );
  const rawLabels = [];
  const seen = new Set();
  for (const e of entities) {
    if (!["TEXT", "MTEXT"].includes(e.type) || !IN_PLAN(e.x, e.y)) continue;
    const text = cleanDxfText(e.texts.join(" ")).replace(/\s+/g, "");
    const match = text.match(/^(CM|CP)\d+(?:\.\d+)?$/i);
    if (!match) continue;
    const code = match[0].toUpperCase();
    const key = `${code}|${e.x.toFixed(2)}|${e.y.toFixed(2)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rawLabels.push({ code, x: e.x, y: e.y, layer: e.layer });
  }
  // Desenele reale au uneori etichete vechi lăsate în urmă lipite exact
  // peste alta nouă (ex. un cămin renumerotat CP12 → CP14 fără ștergerea
  // textului CP12 original). Nu putem ști care e cea corectă din geometrie
  // — mai bine excludem ambele din potrivirea automată (simbolul rămâne
  // ca "indicativ nedetectat", de completat manual) decât să lipim un
  // indicativ greșit, ales practic la întâmplare, pe un cămin real.
  const groups = [];
  for (const label of rawLabels) {
    const group = groups.find(
      (g) => Math.hypot(g.x - label.x, g.y - label.y) < LABEL_CONFLICT_M,
    );
    if (group) group.items.push(label);
    else groups.push({ x: label.x, y: label.y, items: [label] });
  }
  const labels = [];
  const labelConflicts = [];
  for (const group of groups) {
    const codes = [...new Set(group.items.map((i) => i.code))];
    if (codes.length > 1) {
      labelConflicts.push({ codes, x: group.x, y: group.y });
      continue;
    }
    labels.push(group.items[0]);
  }
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const { pairs, usedL, usedR } = pairNearest(labels, symbols, LABEL_SNAP_M, dist);
  const assets = [];
  for (const { left, right } of pairs) {
    assets.push({
      code: left.code,
      type: left.code.startsWith("CM") ? "Cămin menajer" : "Cămin pluvial",
      layer: right.layer || left.layer || "IS-canalizare",
      x: right.x,
      y: right.y,
      cover: null,
      invert: null,
      source: "Bloc DXF *U76 + indicativ",
    });
  }
  // Ce a rămas nepotrivit la raza strânsă (22 m) încearcă o a doua trecere,
  // mai permisivă, doar între ce a rămas — mult mai fiabil decât să
  // renunțăm la simbol (cămin "pierdut") sau să folosim poziția etichetei
  // ca poziție a căminului (poate fi la câțiva metri de simbolul real).
  const leftoverLabels = labels.filter((_, i) => !usedL.has(i));
  const leftoverSymbols = symbols.filter((_, i) => !usedR.has(i));
  const { pairs: pairs2, usedL: usedL2, usedR: usedR2 } = pairNearest(
    leftoverLabels,
    leftoverSymbols,
    LABEL_SNAP2_M,
    dist,
  );
  for (const { left, right } of pairs2) {
    assets.push({
      code: left.code,
      type: left.code.startsWith("CM") ? "Cămin menajer" : "Cămin pluvial",
      layer: right.layer || left.layer || "IS-canalizare",
      x: right.x,
      y: right.y,
      cover: null,
      invert: null,
      source: "Bloc DXF *U76 + indicativ (potrivire extinsă, verifică poziția)",
    });
  }
  // Simbol fără nicio etichetă în apropiere, chiar și după a doua trecere:
  // îl păstrăm tot — poziția reală a căminului e cunoscută din bloc, doar
  // indicativul lipsește — în loc să dispară complet din import.
  leftoverSymbols.forEach((sym, i) => {
    if (usedR2.has(i)) return;
    assets.push({
      code: `CĂMIN-DXF-${assets.length + 1}`,
      type: "Cămin (indicativ nedetectat)",
      layer: sym.layer || "IS-canalizare",
      x: sym.x,
      y: sym.y,
      cover: null,
      invert: null,
      source: "Bloc DXF *U76 fără indicativ apropiat — completează manual",
    });
  });
  leftoverLabels.forEach((label, i) => {
    if (usedL2.has(i)) return;
    assets.push({
      code: label.code,
      type: label.code.startsWith("CM") ? "Cămin menajer" : "Cămin pluvial",
      layer: label.layer || "G-ANNO-TEXT",
      x: label.x,
      y: label.y,
      cover: null,
      invert: null,
      source: "Indicativ DXF fără bloc apropiat — poziție aproximativă din etichetă",
    });
  });
  const elevations = [];
  for (const e of entities) {
    if (e.type !== "MULTILEADER" || !IN_PLAN(e.x, e.y)) continue;
    const text = cleanDxfText(e.texts.join("\n"));
    const cover = num(text.match(/\bCT\s*=\s*(\d+[.,]\d+)/i)?.[1]);
    const invert = num(text.match(/\bCR\s*=\s*(\d+[.,]\d+)/i)?.[1]);
    if (cover == null && invert == null) continue;
    elevations.push({ x: e.x, y: e.y, cover, invert });
  }
  const { pairs: elevPairs } = pairNearest(
    elevations,
    assets,
    ELEV_SNAP_M,
    (a, b) => Math.hypot(a.x - b.x, a.y - b.y),
  );
  for (const { left, right } of elevPairs) {
    if (left.cover != null) right.cover = left.cover;
    if (left.invert != null) right.invert = left.invert;
    if (!String(right.source || "").includes("cotă"))
      right.source = (right.source || "DXF") + " + cotă MULTILEADER";
  }
  return {
    assets,
    elevations: elevations.length,
    labels: labels.length,
    symbols: symbols.length,
    matchedElevations: elevPairs.length,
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

function assetsNear(assets, x, y, exceptId, snap = SNAP_M) {
  return assets.filter(
    (asset) =>
      asset.id !== exceptId && Math.hypot(asset.x - x, asset.y - y) <= snap,
  );
}

export function buildNetworkTopology({
  db,
  proj4,
  projectId,
  importId,
  now,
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
      if (distance <= SNAP_M) {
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
  db.prepare("DELETE FROM survey_segments WHERE project_id=? AND import_id=?").run(
    projectId,
    importId,
  );
  const insert = db.prepare(
    `INSERT INTO survey_segments(import_id,project_id,name,layer,category,from_asset_id,to_asset_id,from_code,to_code,length_m,invert_from,invert_to,slope,status,geojson,source,warning)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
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
    const geojson = JSON.stringify({
      type: "Feature",
      properties: {
        from: edge.from.code,
        to: edge.to.code,
        length_m: edge.length_m,
        status,
        kind: "segment",
        category: categoryFor(edge.layer),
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
      categoryFor(edge.layer),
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
    const warning =
      fromAsset.code === toAsset.code
        ? `Indicativ duplicat ${fromAsset.code} — două poziții distincte în DXF`
        : segment.warning || "";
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

function minLineDistance(a, b) {
  let min = Infinity;
  for (let i = 1; i < a.length; i++)
    for (let j = 1; j < b.length; j++) {
      min = Math.min(
        min,
        distPointSeg(a[i - 1], b[j - 1], b[j]),
        distPointSeg(a[i], b[j - 1], b[j]),
        distPointSeg(b[j - 1], a[i - 1], a[i]),
        distPointSeg(b[j], a[i - 1], a[i]),
      );
    }
  return min;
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
  const utils = geoms.filter((g) =>
    /gaz|gas|electri|telecom|cablu|fiber|fibre/i.test(g.name || ""),
  );
  const found = [];
  for (const pipe of sewer) {
    const a = stereoLine(proj4, pipe.geojson.geometry?.coordinates || []);
    if (a.length < 2) continue;
    for (const other of utils) {
      const b = stereoLine(proj4, other.geojson.geometry?.coordinates || []);
      if (b.length < 2) continue;
      const distance = minLineDistance(a, b);
      if (distance < 1) {
        const type = /gaz|gas/i.test(other.name)
          ? "gaze"
          : /electri/i.test(other.name)
            ? "electric"
            : "telecom";
        found.push({
          type,
          distance,
          layer: other.name,
          mid: pipe.geojson.geometry.coordinates[0],
        });
      }
    }
  }
  const unique = [];
  for (const item of found) {
    if (unique.some((u) => u.type === item.type && Math.abs(u.distance - item.distance) < 0.05))
      continue;
    unique.push(item);
  }
  for (const item of unique) {
    const title = `Interferență ${item.type} la ${(item.distance * 100).toFixed(0)} cm`;
    const exists = db
      .prepare(
        "SELECT id FROM issues WHERE project_id=? AND title=? AND status!='Rezolvat'",
      )
      .get(projectId, title);
    if (exists) continue;
    const last = db
      .prepare(
        "SELECT code FROM issues WHERE code LIKE 'INC-%' ORDER BY id DESC LIMIT 1",
      )
      .get();
    const n = last ? Number(String(last.code).replace(/\D/g, "")) + 1 : 40;
    const issue = db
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
        `Traseul de canalizare trece la ${item.distance.toFixed(2)} m de ${item.layer}. Prag: 1,00 m.`,
        now(),
      );
    db.prepare(
      "INSERT INTO utility_conflicts(project_id,utility_type,distance_m,lon,lat,issue_id,created_at) VALUES(?,?,?,?,?,?,?)",
    ).run(
      projectId,
      item.type,
      item.distance,
      item.mid?.[0] || null,
      item.mid?.[1] || null,
      issue.lastInsertRowid,
      now(),
    );
  }
  return { conflicts: unique };
}
