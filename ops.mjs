import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import PDFDocument from "pdfkit";
import webpush from "web-push";

let vapidReady = false;
export function configurePush() {
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return false;
  webpush.setVapidDetails(
    `mailto:${process.env.ADMIN_EMAIL || "office@exxo.ro"}`,
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY,
  );
  vapidReady = true;
  return true;
}
export async function pushToAll(db, payload) {
  if (!vapidReady) return;
  const subs = db.prepare("SELECT * FROM push_subscriptions").all();
  for (const sub of subs) {
    try {
      await webpush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: { p256dh: sub.p256dh, auth: sub.auth },
        },
        JSON.stringify(payload),
      );
    } catch (error) {
      // 404/410 = abonamentul nu mai e valid (dezinstalat, permisiune
      // revocată); îl ștergem ca să nu mai încercăm degeaba.
      if (error.statusCode === 404 || error.statusCode === 410)
        db.prepare("DELETE FROM push_subscriptions WHERE endpoint=?").run(sub.endpoint);
    }
  }
}

export const PROJECTS = [
  {
    id: "corbii",
    name: "Corbii Mari",
    type: "Rețea apă și canalizare",
    county: "Dâmbovița",
    lat: 44.5162,
    lon: 25.4849,
    color: "#f9bb36",
    deadline: "18 oct. 2026",
  },
  {
    id: "buftea",
    name: "Buftea",
    type: "Extindere rețea canalizare",
    county: "Ilfov",
    lat: 44.562,
    lon: 25.948,
    color: "#f06b61",
    deadline: "04 nov. 2026",
  },
  {
    id: "corbeanca",
    name: "Corbeanca",
    type: "Infrastructură rutieră și utilități",
    county: "Ilfov",
    lat: 44.6,
    lon: 26.044,
    color: "#42d88b",
    deadline: "28 sept. 2026",
  },
];

export const projectById = (id) =>
  PROJECTS.find((item) => item.id === id) || PROJECTS[0];
export const projectByName = (name) =>
  PROJECTS.find((item) => item.name === name) || PROJECTS[0];

const WMO = {
  0: "Cer senin",
  1: "Predominant senin",
  2: "Parțial noros",
  3: "Noros",
  45: "Ceață",
  48: "Ceață cu chiciură",
  51: "Burniță slabă",
  53: "Burniță",
  61: "Ploaie slabă",
  63: "Ploaie",
  65: "Ploaie puternică",
  71: "Ninsoare",
  80: "Averse",
  95: "Furtună",
};

export function weatherText(code, temperature) {
  const label = WMO[code] || WMO[Math.floor(code)] || "Condiții locale";
  return temperature == null
    ? label
    : `${Math.round(temperature)}°C · ${label}`;
}

export function ensureOpsSchema(db) {
  db.exec(`
CREATE TABLE IF NOT EXISTS documents(
  id INTEGER PRIMARY KEY,
  project_id TEXT,
  name TEXT,
  category TEXT,
  file_path TEXT,
  mime TEXT,
  size INTEGER,
  source TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS issues(
  id INTEGER PRIMARY KEY,
  project_id TEXT,
  code TEXT UNIQUE,
  title TEXT,
  priority TEXT,
  status TEXT DEFAULT 'Deschis',
  asset_code TEXT,
  note TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS attachments(
  id INTEGER PRIMARY KEY,
  project_id TEXT,
  entity_type TEXT,
  entity_id TEXT,
  asset_code TEXT,
  kind TEXT,
  file_path TEXT,
  mime TEXT,
  caption TEXT,
  lon REAL,
  lat REAL,
  step TEXT,
  by_name TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS trench_sections(
  id INTEGER PRIMARY KEY,
  project_id TEXT,
  asset_id INTEGER,
  asset_code TEXT,
  width_m REAL,
  depth_m REAL,
  span_m REAL,
  points_json TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS material_stock(
  id INTEGER PRIMARY KEY,
  project_id TEXT,
  item_code TEXT,
  name TEXT,
  unit TEXT,
  quantity REAL,
  unit_price REAL,
  movement TEXT,
  nir_number TEXT,
  log_id INTEGER,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS equipment_hours(
  id INTEGER PRIMARY KEY,
  log_id INTEGER,
  project_id TEXT,
  name TEXT,
  hours REAL,
  rate REAL,
  cost REAL,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS invoices(
  id INTEGER PRIMARY KEY,
  statement_id INTEGER,
  project_id TEXT,
  number TEXT,
  total REAL,
  status TEXT DEFAULT 'issued',
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS whatsapp_messages(
  id INTEGER PRIMARY KEY,
  project_id TEXT,
  sender TEXT,
  body TEXT,
  asset_code TEXT,
  media_path TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS weather_snapshots(
  id INTEGER PRIMARY KEY,
  project_id TEXT,
  log_id INTEGER,
  work_date TEXT,
  temperature REAL,
  weather_code INTEGER,
  windspeed REAL,
  precipitation REAL,
  summary TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS notifications(
  id INTEGER PRIMARY KEY,
  title TEXT,
  body TEXT,
  href TEXT,
  read INTEGER DEFAULT 0,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS doc_chunks(
  id INTEGER PRIMARY KEY,
  document_id INTEGER,
  project_id TEXT,
  title TEXT,
  body TEXT
);
CREATE TABLE IF NOT EXISTS site_projects(
  id TEXT PRIMARY KEY,
  name TEXT,
  type TEXT,
  county TEXT,
  deadline TEXT,
  contract REAL DEFAULT 0,
  currency TEXT DEFAULT 'RON',
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS crew_timesheets(
  id INTEGER PRIMARY KEY,
  log_id INTEGER,
  project_id TEXT,
  person TEXT,
  hours REAL,
  segment_id INTEGER,
  from_code TEXT,
  to_code TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS utility_conflicts(
  id INTEGER PRIMARY KEY,
  project_id TEXT,
  utility_type TEXT,
  from_code TEXT,
  to_code TEXT,
  distance_m REAL,
  lon REAL,
  lat REAL,
  issue_id INTEGER,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS receptions(
  id INTEGER PRIMARY KEY,
  project_id TEXT,
  asset_id INTEGER,
  asset_code TEXT,
  status TEXT DEFAULT 'open',
  created_at TEXT,
  closed_at TEXT
);
CREATE TABLE IF NOT EXISTS briefs(
  id INTEGER PRIMARY KEY,
  project_id TEXT,
  week_key TEXT,
  text TEXT,
  document_id INTEGER,
  sent_at TEXT
);
CREATE TABLE IF NOT EXISTS signatures(
  id INTEGER PRIMARY KEY,
  project_id TEXT,
  asset_code TEXT,
  role TEXT,
  name TEXT,
  image_path TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS ocr_scans(
  id INTEGER PRIMARY KEY,
  project_id TEXT,
  segment_id INTEGER,
  dn TEXT,
  material TEXT,
  lot TEXT,
  raw TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS app_meta(
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY,
  role TEXT,
  name TEXT,
  title TEXT,
  username TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS sso_assertions(
  jti TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS crew_accounts(
  username TEXT PRIMARY KEY,
  password_hash TEXT,
  salt TEXT,
  name TEXT,
  title TEXT DEFAULT 'Echipă teren',
  active INTEGER DEFAULT 1,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS push_subscriptions(
  endpoint TEXT PRIMARY KEY,
  p256dh TEXT,
  auth TEXT,
  username TEXT,
  role TEXT,
  created_at TEXT
);`);
  const cols = db.prepare("PRAGMA table_info(survey_assets)").all().map((c) => c.name);
  if (!cols.includes("measured_z"))
    db.exec("ALTER TABLE survey_assets ADD COLUMN measured_z REAL");
  const attachmentCols = db.prepare("PRAGMA table_info(attachments)").all().map((c) => c.name);
  if (!attachmentCols.includes("step"))
    db.exec("ALTER TABLE attachments ADD COLUMN step TEXT");
  if (!attachmentCols.includes("by_name"))
    db.exec("ALTER TABLE attachments ADD COLUMN by_name TEXT");
  const projectCols = db.prepare("PRAGMA table_info(site_projects)").all().map((c) => c.name);
  if (!projectCols.includes("currency"))
    db.exec("ALTER TABLE site_projects ADD COLUMN currency TEXT DEFAULT 'RON'");
  const crewCols = db.prepare("PRAGMA table_info(crew_accounts)").all().map((c) => c.name);
  if (!crewCols.includes("active"))
    db.exec("ALTER TABLE crew_accounts ADD COLUMN active INTEGER DEFAULT 1");
  const sessionCols = db.prepare("PRAGMA table_info(sessions)").all().map((c) => c.name);
  if (!sessionCols.includes("username"))
    db.exec("ALTER TABLE sessions ADD COLUMN username TEXT");
  try {
    db.exec(
      "CREATE VIRTUAL TABLE IF NOT EXISTS doc_fts USING fts5(title, body, project_id, document_id UNINDEXED)",
    );
  } catch {}
  // Retire the old seeded login without storing its credentials in source.
  db.exec("BEGIN IMMEDIATE");
  try {
    if (!db.prepare("SELECT 1 FROM app_meta WHERE key='retired_seed_login_v1'").get()) {
      const accounts = db.prepare("SELECT username, salt, password_hash FROM crew_accounts").all();
      for (const account of accounts) {
        const { username, salt, password_hash } = account;
        if (!salt || !password_hash || !verifyPassword(username, salt, password_hash)) continue;
        const replacement = hashPassword(crypto.randomBytes(32).toString("hex"));
        db.prepare("UPDATE crew_accounts SET password_hash=?, salt=? WHERE username=?")
          .run(replacement.hash, replacement.salt, username);
        db.prepare("DELETE FROM sessions WHERE role='field' AND username=?").run(username);
      }
      db.prepare("INSERT INTO app_meta(key,value) VALUES('retired_seed_login_v1','1')").run();
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

const BACKUP_PREFIX = "exxo-";
const BACKUP_SUFFIX = ".sqlite";
function backupsDir(dataDir) {
  const dir = path.join(dataDir, "backups");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
export function backupDatabase(db, dataDir, keep = 14) {
  const dir = backupsDir(dataDir);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(dir, `${BACKUP_PREFIX}${stamp}${BACKUP_SUFFIX}`);
  // VACUUM INTO scrie un fișier consistent chiar dacă alte cereri scriu
  // concurent în baza vie — nu e o simplă copiere de fișier care ar putea
  // prinde un scris pe jumătate.
  db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(BACKUP_PREFIX) && f.endsWith(BACKUP_SUFFIX))
    .sort();
  while (files.length > keep) fs.unlinkSync(path.join(dir, files.shift()));
  return path.basename(file);
}
export function listBackups(dataDir) {
  const dir = backupsDir(dataDir);
  return fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(BACKUP_PREFIX) && f.endsWith(BACKUP_SUFFIX))
    .sort()
    .reverse()
    .map((name) => {
      const stat = fs.statSync(path.join(dir, name));
      return { name, size: stat.size, created_at: stat.mtime.toISOString() };
    });
}
export function backupFilePath(dataDir, name) {
  if (!/^exxo-[\w-]+\.sqlite$/.test(name)) return null;
  const full = path.join(backupsDir(dataDir), name);
  return fs.existsSync(full) ? full : null;
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return { salt, hash };
}

export function verifyPassword(password, salt, hash) {
  const attempt = crypto.scryptSync(String(password || ""), salt, 64);
  const expected = Buffer.from(hash, "hex");
  return (
    attempt.length === expected.length &&
    crypto.timingSafeEqual(attempt, expected)
  );
}

export function purgeDemo(db) {
  const done = db.prepare("SELECT value FROM app_meta WHERE key='purged_demo'").get();
  if (done?.value === "1") return;
  const tables = [
    "issues",
    "notifications",
    "material_stock",
    "daily_logs",
    "executed_quantities",
    "operational_costs",
    "claims",
    "statements",
    "statement_lines",
    "executed_segments",
    "crew_timesheets",
    "whatsapp_messages",
    "weather_snapshots",
    "hidden_work_checks",
    "receptions",
    "briefs",
    "invoices",
    "equipment_hours",
    "documents",
    "doc_chunks",
    "attachments",
    "utility_conflicts",
    "signatures",
    "ocr_scans",
  ];
  for (const table of tables) {
    try {
      db.exec(`DELETE FROM ${table}`);
    } catch {}
  }
  try {
    db.exec("DELETE FROM estimates");
    db.exec("DELETE FROM estimate_items");
  } catch {}
  try {
    db.exec("UPDATE survey_segments SET status='planned'");
    db.exec("UPDATE survey_assets SET status='from_dxf'");
  } catch {}
  db.prepare("INSERT OR REPLACE INTO app_meta(key,value) VALUES('purged_demo','1')").run();
}

export function seedOps(_db, _now) {}

export function nextIssueCode(db) {
  const last = db
    .prepare(
      "SELECT code FROM issues WHERE code LIKE 'INC-%' ORDER BY id DESC LIMIT 1",
    )
    .get();
  const n = last ? Number(String(last.code).replace(/\D/g, "")) + 1 : 25;
  return `INC-${String(n).padStart(3, "0")}`;
}

export function detectAssetCode(text = "") {
  const match = String(text)
    .toUpperCase()
    .match(/\b(CM|CP)\d+(?:\.\d+)?\b/);
  return match ? match[0] : "";
}

const EQUIPMENT_RE =
  /(buldoexcavator|miniexcavator|excavator|cilindru compactor|compactor|cilindru|plac[ăa] vibratoare|mai compactor|camion|basculant[ăa]|autobasculant[ăa]|autoutilitar[ăa]|macara|pomp[ăa] de ap[ăa]|motopomp[ăa]|generator)/i;
const ACTIVITY_WORDS = [
  [/s[ăa]p(at|[ăa]tur)/i, "săpătură"],
  [/pat de nisip|strat suport/i, "pat de nisip"],
  [/poz(at|are)|mont(at|aj) (de )?(tub|țeav|teav|conduct)/i, "pozare conductă"],
  [/prob[ăa] (de )?(etan[șs]eitate|presiune)/i, "probă de etanșeitate"],
  [/compact(at|are)/i, "compactare"],
  [/astup(at|are)|umplut(ur[ăa])?/i, "umplutură"],
  [/c[ăa]min/i, "cămin"],
  [/gur[ăa] de scurgere|guri de scurgere/i, "guri de scurgere"],
  [/racord/i, "racord"],
  [/refacere|asfalt/i, "refacere sistem rutier"],
];

// Transformă o propoziție dictată în șantier („azi am pozat CP7 CP8, 28 de
// metri, 4 oameni, excavator 6 ore, 30 de tuburi”) într-o ciornă de jurnal.
export function parseVoiceText(text = "") {
  const raw = String(text);
  const normalized = raw
    .toUpperCase()
    .replace(/\b(CM|CP|GS|SH|C)\s+(\d)/g, "$1$2")
    .replace(/\b(CM|CP|GS|SH|C)(\d+),(\d+)\b/g, "$1$2.$3");
  const codes = [...normalized.matchAll(/\b(CM|CP|GS|SH)\d+(?:\.\d+)?\b|\bC\d{1,3}(?:\.\d+)?\b/g)].map(
    (m) => m[0],
  );
  const num = (v) => (v == null ? null : Number(String(v).replace(",", ".")));
  const qty = raw.match(/(\d+(?:[.,]\d+)?)\s*(?:de\s+)?(ml|m\b|metri|metru|metro)/i);
  const people = raw.match(/(\d+)\s*(?:de\s+)?(oameni|persoane|muncitori|om\b|b[ăa]ie[țt]i)/i);
  const equipmentMatch = raw.match(EQUIPMENT_RE);
  const hours = raw.match(/(\d+(?:[.,]\d+)?)\s*(ore|or[ăa]|h)\b/i);
  const materials = [
    ...raw.matchAll(/(\d+)\s*(?:de\s+)?(tuburi|tub|[țt]evi|[țt]eav[ăa]|buc[ăa][țt]i|buc\b|saci|m[cp]\b|metri cubi)/gi),
  ].map((m) => ({
    quantity: Number(m[1]),
    unit: /m[cp]|cubi/i.test(m[2]) ? "mc" : "buc",
    name: /tub|[țt]e/i.test(m[2]) ? "tuburi" : m[2].toLowerCase(),
  }));
  const activities = ACTIVITY_WORDS.filter(([re]) => re.test(raw)).map(([, label]) => label);
  const yesterday = /\bieri\b/i.test(raw);
  const workDate = new Date(Date.now() - (yesterday ? 86400000 : 0)).toISOString().slice(0, 10);
  const fromCode = codes[0] || "";
  const toCode = codes[1] || "";
  const quantity = qty ? num(qty[1]) : null;
  const equipment = equipmentMatch ? equipmentMatch[1].toLowerCase() : "";
  const equipmentHours = hours ? num(hours[1]) : null;
  const journal =
    fromCode || quantity != null || people || equipment || materials.length
      ? {
          fromCode,
          toCode,
          quantity,
          unit: quantity != null ? "ml" : "",
          people: people ? Number(people[1]) : null,
          equipment,
          equipmentHours,
          materials,
          activity: activities.join(", "),
          workDate,
          notes: raw,
        }
      : null;
  return {
    text: raw,
    fromCode,
    toCode,
    assetCode: fromCode,
    quantity,
    unit: quantity != null ? "ml" : "",
    hours: equipmentHours,
    activity: activities.join(", ") || raw,
    journal,
    summary:
      [
        fromCode && toCode ? `${fromCode} → ${toCode}` : fromCode,
        quantity != null ? `${quantity} ml` : "",
        people ? `${people[1]} oameni` : "",
        equipment ? `${equipment}${equipmentHours != null ? ` ${equipmentHours} h` : ""}` : hours ? `${hours[1]} h utilaj` : "",
        ...materials.map((m) => `${m.quantity} ${m.name}`),
        activities.length ? activities.join(", ") : "",
      ]
        .filter(Boolean)
        .join(" · ") || raw,
  };
}

export function speakFromField({ parsed, asset, checks, segment }) {
  const code = parsed?.assetCode || asset?.code;
  const slope = segment?.slope ?? asset?.slope;
  const missing = [];
  if (checks) {
    if (!checks.excavation) missing.push("săpătura");
    if (!checks.pipe_laid) missing.push("pozarea");
    if (!checks.backfill) missing.push("compactarea");
    if (!checks.photos) missing.push("fotografia");
  }
  if (slope != null && slope < 0)
    return `Stop. Contrapantă pe ${code || "tronson"}. Nu astupa.`;
  if (slope != null && slope < 0.4)
    return `Stop. Pantă ${Number(slope).toFixed(2)} la sută. Sub toleranță. Nu astupa.`;
  const j = parsed?.journal;
  if (j && (j.toCode || j.quantity != null || j.people))
    return `Jurnal pregătit: ${j.fromCode || "tronson"}${j.toCode ? ` către ${j.toCode}` : ""}${j.quantity != null ? `, ${Number(j.quantity).toFixed(0)} metri` : ""}${j.people ? `, ${j.people} oameni` : ""}. Verifică și salvează.`;
  if (code && checks && !missing.length && slope != null)
    return `${code}, pantă ${Number(slope).toFixed(1)}, poți astupa.`;
  if (code && checks && !missing.length)
    return `${code}, bife complete, poți astupa.`;
  if (code && missing.length)
    return `${code}. Mai trebuie ${missing.join(", ")}.`;
  if (parsed?.quantity)
    return `Am notat ${parsed.quantity} ml${code ? " pe " + code : ""}.`;
  if (code) return `${code}. Am înregistrat.`;
  return parsed?.summary || parsed?.text || "Am înregistrat.";
}

export function composeBrief({
  project,
  weather,
  issues = [],
  segments = [],
  margins,
  duplicates = [],
  logs = [],
}) {
  const open = issues.filter((item) => item.status !== "Rezolvat");
  const executed = segments.filter(
    (item) => item.status === "executed" || item.status === "validated",
  );
  const planned = segments.filter((item) => item.status === "planned");
  const bad = segments.filter(
    (item) => item.slope != null && item.slope < 0.4,
  );
  const lines = [
    `EXXO · Brief ${project?.name || "șantier"}`,
    weather?.summary ? `Meteo: ${weather.summary}` : "Meteo: indisponibil",
    `Tronsoane: ${executed.length} executate / ${segments.length} în rețea · ${planned.length} rămase planificate`,
    margins
      ? `Bani: venit jurnale ${Math.round(margins.journalRevenue || 0)} lei · cost ${Math.round(margins.journalCost || 0)} lei · marjă ${Math.round(margins.periodMargin || 0)} lei · nealocat ${Math.round(margins.unallocatedCost || 0)} lei`
      : "Bani: fără jurnale mapate",
    open.length
      ? `Probleme deschise (${open.length}): ${open
          .slice(0, 4)
          .map((item) => item.code || item.title)
          .join("; ")}`
      : "Probleme: niciuna deschisă",
    duplicates[0]
      ? `Atenție DXF: ${duplicates[0].code} apare de ${duplicates[0].count} ori`
      : "",
    bad.length
      ? `Pante sub 0,40%: ${bad.map((s) => s.from_code + "→" + s.to_code).join(", ")}`
      : "Pante calculate: toate conforme sau încă fără radier",
    logs[0]
      ? `Ultimul jurnal: ${logs[0].work_date} · ${logs[0].from_code || logs[0].team || ""}`
      : "Niciun jurnal azi",
    "Nu inventez cote. Ce lipsește rămâne nespecificat.",
  ].filter(Boolean);
  return lines.join("\n");
}

export function saveUpload(dataDir, file, prefix = "file") {
  const dir = path.join(dataDir, "uploads", prefix);
  fs.mkdirSync(dir, { recursive: true });
  const safe = `${Date.now()}-${String(file.originalname || "fisier").replace(/[^\w.-]+/g, "_")}`;
  const dest = path.join(dir, safe);
  fs.writeFileSync(dest, file.buffer);
  return dest;
}

export function indexDocument(db, documentId, projectId, title, body) {
  const text = String(body || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 20000);
  if (!text) return;
  db.prepare(
    "INSERT INTO doc_chunks(document_id,project_id,title,body) VALUES(?,?,?,?)",
  ).run(documentId, projectId, title, text);
  try {
    db.prepare(
      "INSERT INTO doc_fts(title,body,project_id,document_id) VALUES(?,?,?,?)",
    ).run(title, text, projectId, documentId);
  } catch {}
}

export function searchRag(db, query, limit = 8) {
  const q = String(query || "").trim();
  if (!q) return [];
  try {
    const rows = db
      .prepare(
        `SELECT title, body, project_id, document_id FROM doc_fts WHERE doc_fts MATCH ? LIMIT ?`,
      )
      .all(q.replace(/[^\wăâîșțĂÂÎȘȚ.\- ]+/g, " "), limit);
    if (rows.length) return rows;
  } catch {}
  const like = `%${q}%`;
  return db
    .prepare(
      `SELECT title, body, project_id, document_id FROM doc_chunks WHERE body LIKE ? OR title LIKE ? ORDER BY id DESC LIMIT ?`,
    )
    .all(like, like, limit);
}

const weatherCache = new Map();

export async function fetchWeather(projectId) {
  const cached = weatherCache.get(projectId);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.value;
  try {
    const project = projectById(projectId);
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${project.lat}&longitude=${project.lon}&current=temperature_2m,weather_code,wind_speed_10m,precipitation&timezone=Europe%2FBucharest`;
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw Error("Serviciul meteo nu răspunde.");
    const data = await response.json();
    const current = data.current || {};
    const value = {
      projectId,
      temperature: current.temperature_2m,
      weatherCode: current.weather_code,
      windspeed: current.wind_speed_10m,
      precipitation: current.precipitation,
      summary: weatherText(current.weather_code, current.temperature_2m),
      time: current.time,
      halt:
        Number(current.precipitation) >= 8 ||
        Number(current.weather_code) >= 95,
      haltReason:
        Number(current.weather_code) >= 95
          ? "Furtună — nu se astupă / nu se toarnă"
          : Number(current.precipitation) >= 8
            ? `Ploaie ${current.precipitation} mm — oprire astupare`
            : "",
      stale: false,
    };
    weatherCache.set(projectId, { at: Date.now(), value });
    return value;
  } catch (error) {
    if (cached) return { ...cached.value, stale: true };
    return {
      projectId,
      summary: "Meteo indisponibil",
      haltReason: "",
      halt: false,
      stale: true,
      error: error.message || "Serviciul meteo nu răspunde.",
    };
  }
}

export function stockBalance(db, projectId) {
  const rows = db
    .prepare(
      `SELECT item_code,name,unit,SUM(CASE WHEN movement='nir' THEN quantity ELSE -quantity END) qty,
        MAX(unit_price) unit_price
       FROM material_stock WHERE project_id=? GROUP BY item_code,name,unit`,
    )
    .all(projectId);
  return rows;
}

export function opsBundle(db) {
  return {
    documents: db
      .prepare("SELECT * FROM documents ORDER BY id DESC LIMIT 200")
      .all(),
    issues: db.prepare("SELECT * FROM issues ORDER BY id DESC").all(),
    attachments: db
      .prepare("SELECT * FROM attachments ORDER BY id DESC LIMIT 300")
      .all(),
    stock: db
      .prepare("SELECT * FROM material_stock ORDER BY id DESC LIMIT 200")
      .all(),
    stockBalance: PROJECTS.flatMap((project) =>
      stockBalance(db, project.id).map((row) => ({
        ...row,
        project_id: project.id,
      })),
    ),
    equipmentHours: db
      .prepare("SELECT * FROM equipment_hours ORDER BY id DESC LIMIT 200")
      .all(),
    invoices: db.prepare("SELECT * FROM invoices ORDER BY id DESC").all(),
    whatsapp: db
      .prepare("SELECT * FROM whatsapp_messages ORDER BY id DESC LIMIT 100")
      .all(),
    weather: db
      .prepare("SELECT * FROM weather_snapshots ORDER BY id DESC LIMIT 50")
      .all(),
    notifications: db
      .prepare("SELECT * FROM notifications ORDER BY id DESC LIMIT 40")
      .all(),
    siteProjects: db.prepare("SELECT * FROM site_projects ORDER BY name").all(),
    projectsMeta: PROJECTS,
    crew: db
      .prepare("SELECT * FROM crew_timesheets ORDER BY id DESC LIMIT 200")
      .all(),
    conflicts: db
      .prepare("SELECT * FROM utility_conflicts ORDER BY id DESC LIMIT 100")
      .all(),
    receptions: db.prepare("SELECT * FROM receptions ORDER BY id DESC").all(),
    briefs: db.prepare("SELECT * FROM briefs ORDER BY id DESC LIMIT 20").all(),
    signatures: db
      .prepare("SELECT * FROM signatures ORDER BY id DESC LIMIT 100")
      .all(),
    ocr: db.prepare("SELECT * FROM ocr_scans ORDER BY id DESC LIMIT 100").all(),
  };
}

export function parsePipeOcr(text = "") {
  const raw = String(text).toUpperCase();
  const dn = (raw.match(/\bDN\s*(\d{2,4})\b/) || raw.match(/\b(\d{2,4})\s*MM\b/) || [])[1];
  const material = (raw.match(/\b(PVC|PEHD|PE-HD|PP|BETON|GRPP|FONTA)\b/) || [])[1] || "";
  const lot = (raw.match(/\b(?:LOT|SARJA|ȘARJA|SHARJA)[:\s-]*([A-Z0-9-]+)/) || [])[1] || "";
  return { dn: dn ? `DN${dn}` : "", material, lot, raw: String(text).slice(0, 500) };
}

export function supplyQueue(db, projectId) {
  const planned = db
    .prepare(
      `SELECT COALESCE(SUM(length_m),0) m FROM survey_segments WHERE project_id=? AND status='planned'`,
    )
    .get(projectId).m;
  const stock = db
    .prepare(
      `SELECT item_code,name,unit,SUM(CASE WHEN movement='nir' THEN quantity ELSE -quantity END) qty
       FROM material_stock WHERE project_id=? GROUP BY item_code,name,unit`,
    )
    .all(projectId);
  const pipe = stock.find((s) => /pvc|dn|pehd|conduct/i.test(`${s.item_code} ${s.name}`));
  const sand = stock.find((s) => /nisip/i.test(`${s.item_code} ${s.name}`));
  return {
    plannedMl: planned,
    pipeNeed: planned,
    pipeStock: pipe?.qty || 0,
    pipeGap: Math.max(0, planned - (pipe?.qty || 0)),
    sandNeed: planned * 0.08,
    sandStock: sand?.qty || 0,
    sandGap: Math.max(0, planned * 0.08 - (sand?.qty || 0)),
  };
}

export function notify(db, now, title, body, href = "") {
  db.prepare(
    "INSERT INTO notifications(title,body,href,created_at) VALUES(?,?,?,?)",
  ).run(title, body, href, now());
  pushToAll(db, { title, body, href }).catch(() => {});
}

export function parseWhatsAppText(text) {
  const lines = String(text || "").split(/\r?\n/);
  const messages = [];
  const pattern =
    /^\[?(\d{1,2}[./]\d{1,2}[./]\d{2,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?)\]?\s*-?\s*([^:]+):\s*(.*)$/;
  for (const line of lines) {
    const match = line.match(pattern);
    if (!match) continue;
    messages.push({
      sender: match[3].trim(),
      body: match[4].trim(),
      assetCode: detectAssetCode(match[4]),
    });
  }
  return messages;
}

export function writeSimplePdf(res, filename, title, lines) {
  const doc = new PDFDocument({ size: "A4", margin: 45 });
  res.set({
    "Content-Type": "application/pdf",
    "Content-Disposition": `attachment; filename="${filename}"`,
  });
  doc.pipe(res);
  doc.font("Helvetica-Bold").fontSize(18).text("EXXO CONSTRUCT");
  doc.fontSize(13).text(title).moveDown(0.4);
  doc.font("Helvetica").fontSize(10).fillColor("#333");
  for (const line of lines) {
    doc.text(String(line)).moveDown(0.25);
  }
  doc.end();
}

export function profileChains(segments = []) {
  const nodes = new Map();
  for (const segment of segments) {
    if (!nodes.has(segment.from_asset_id))
      nodes.set(segment.from_asset_id, {
        id: segment.from_asset_id,
        code: segment.from_code,
        invert: segment.invert_from,
        edges: [],
      });
    if (!nodes.has(segment.to_asset_id))
      nodes.set(segment.to_asset_id, {
        id: segment.to_asset_id,
        code: segment.to_code,
        invert: segment.invert_to,
        edges: [],
      });
    nodes.get(segment.from_asset_id).edges.push(segment);
  }
  const used = new Set();
  const chains = [];
  const starts = [...nodes.values()].filter((node) => {
    const inbound = segments.filter((s) => s.to_asset_id === node.id).length;
    return inbound === 0 && node.edges.length;
  });
  function walk(nodeId, acc) {
    if (acc.some((item) => item.id === nodeId)) return;
    const node = nodes.get(nodeId);
    if (!node) return;
    acc.push(node);
    const next = node.edges.find((edge) => !used.has(edge.id));
    if (!next) return;
    used.add(next.id);
    walk(next.to_asset_id, acc);
  }
  for (const start of starts) {
    const acc = [];
    walk(start.id, acc);
    if (acc.length > 1) chains.push(acc);
  }
  for (const segment of segments) {
    if (used.has(segment.id)) continue;
    chains.push([
      {
        id: segment.from_asset_id,
        code: segment.from_code,
        invert: segment.invert_from,
      },
      {
        id: segment.to_asset_id,
        code: segment.to_code,
        invert: segment.invert_to,
      },
    ]);
  }
  return chains;
}
