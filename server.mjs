import express from "express";
import multer from "multer";
import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import proj4 from "proj4";
import DxfParser from "dxf-parser";
import { XMLParser } from "fast-xml-parser";
import { ZipArchive } from "archiver";
const archiver = (_format, options) => new ZipArchive(options);
import { DatabaseSync } from "node:sqlite";
import { STEREO70, STEREO70_LEGACY } from "./crs.mjs";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import {
  applyAssetOverrides,
  applyElevationRows,
  buildNetworkTopology,
  matchEstimateItem,
  planBillOfQuantities,
  typeForCode,
  computeMargins,
  duplicateCodes,
  ensureNetworkSchema,
  extractDxfPlan,
  parseProfileFile,
  suggestEstimateItem,
  raiseSlopeAlarms,
  detectUtilityConflicts,
} from "./network.mjs";
import {
  ensureOpsSchema,
  seedOps,
  purgeDemo,
  parsePipeOcr,
  supplyQueue,
  opsBundle,
  fetchWeather,
  saveUpload,
  detectAssetCode,
  parseWhatsAppText,
  parseVoiceText,
  speakFromField,
  composeBrief,
  indexDocument,
  searchRag,
  writeSimplePdf,
  nextIssueCode,
  notify,
  projectById,
  profileChains,
  verifyPassword,
  hashPassword,
  configurePush,
  backupDatabase,
  listBackups,
  backupFilePath,
} from "./ops.mjs";
import QRCode from "qrcode";
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { assetPage, portalPage, trailerPage } from "./publicPages.mjs";

// O eroare sincronă scăpată de Express (ex. într-un callback de stream,
// un timer, sau înainte ca serverul să pornească) lasă procesul într-o
// stare nedefinită — poate agăța conexiuni la nesfârșit, cum s-a
// întâmplat cu generarea PDF-urilor. Mai sigur e să logăm complet și să
// ieșim; docker-compose are `restart: unless-stopped`, deci procesul
// repornește curat în loc să servească cereri dintr-o stare coruptă.
process.on("uncaughtException", (error) => {
  console.error("uncaughtException — oprire pentru repornire curată:", error);
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  console.error("unhandledRejection — oprire pentru repornire curată:", reason);
  process.exit(1);
});

const FIELD_WRITE = [
  "/api/logs",
  "/api/attachments",
  "/api/topo/hidden-work",
  "/api/topo/asbuilt",
  "/api/topo/points",
  "/api/topo/executed",
  "/api/signatures",
  "/api/ocr",
  "/api/reception",
  "/api/whatsapp",
  "/api/voice",
  "/api/auth",
  "/api/sections",
  "/api/push",
];

const PORT = Number(process.env.PORT || 8787),
  HOST = process.env.HOST || "127.0.0.1",
  PUBLIC_URL = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, ""),
  DEVISTIQ_URL = (process.env.DEVISTIQ_URL || "https://devistiq.ro").replace(/\/$/, ""),
  ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || "office@exxo.ro").trim().toLowerCase(),
  SESSION_COOKIE = "exxo_session",
  dataDir = path.resolve(process.env.DATA_DIR || "work/data");
if (!process.env.EXXO_SSO_SECRET || process.env.EXXO_SSO_SECRET.length < 32)
  throw new Error("EXXO_SSO_SECRET lipsește sau este prea scurt (minim 32 caractere).");
fs.mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(path.join(dataDir, "exxo.sqlite"));
db.transaction = (fn) => () => {
  db.exec("BEGIN");
  try {
    const value = fn();
    db.exec("COMMIT");
    return value;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
};
db.exec(`PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS estimates(id INTEGER PRIMARY KEY,project_id TEXT,name TEXT,source TEXT,imported_at TEXT);
CREATE TABLE IF NOT EXISTS estimate_items(id INTEGER PRIMARY KEY,estimate_id INTEGER,code TEXT,description TEXT,unit TEXT,contract_qty REAL,unit_price REAL,previous_qty REAL DEFAULT 0,UNIQUE(estimate_id,code));
CREATE TABLE IF NOT EXISTS daily_logs(id INTEGER PRIMARY KEY,project_id TEXT,work_date TEXT,team TEXT,equipment TEXT,notes TEXT,status TEXT DEFAULT 'submitted',created_at TEXT);
CREATE TABLE IF NOT EXISTS executed_quantities(id INTEGER PRIMARY KEY,log_id INTEGER,estimate_item_id INTEGER,description TEXT,quantity REAL,unit TEXT,mapped INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS statements(id INTEGER PRIMARY KEY,project_id TEXT,period TEXT,status TEXT DEFAULT 'draft',total REAL DEFAULT 0,created_at TEXT,approved_at TEXT);
CREATE TABLE IF NOT EXISTS statement_lines(id INTEGER PRIMARY KEY,statement_id INTEGER,item_id INTEGER,current_qty REAL,cumulative_qty REAL,value REAL);
CREATE TABLE IF NOT EXISTS claims(id INTEGER PRIMARY KEY,project_id TEXT,title TEXT,reason TEXT,quantity REAL,unit TEXT,status TEXT DEFAULT 'open',log_id INTEGER,created_at TEXT);
CREATE TABLE IF NOT EXISTS audit_events(id INTEGER PRIMARY KEY,entity_type TEXT,entity_id INTEGER,action TEXT,details TEXT,created_at TEXT);
CREATE TABLE IF NOT EXISTS survey_imports(id INTEGER PRIMARY KEY,project_id TEXT,name TEXT,format TEXT,source_crs TEXT,version INTEGER DEFAULT 1,file_path TEXT,status TEXT DEFAULT 'imported',created_at TEXT);
CREATE TABLE IF NOT EXISTS survey_points(id INTEGER PRIMARY KEY,client_id TEXT UNIQUE,import_id INTEGER,project_id TEXT,point_code TEXT,object_type TEXT,section TEXT,x REAL,y REAL,z REAL,lon REAL,lat REAL,design_x REAL,design_y REAL,design_z REAL,deviation_xy REAL,deviation_z REAL,status TEXT DEFAULT 'to_review',warning TEXT,notes TEXT,version INTEGER DEFAULT 1,created_at TEXT,validated_at TEXT);
CREATE TABLE IF NOT EXISTS survey_geometries(id INTEGER PRIMARY KEY,import_id INTEGER,project_id TEXT,name TEXT,geometry_type TEXT,geojson TEXT,status TEXT DEFAULT 'to_review');
CREATE TABLE IF NOT EXISTS survey_assets(id INTEGER PRIMARY KEY,import_id INTEGER,project_id TEXT,code TEXT,asset_type TEXT,layer TEXT,x REAL,y REAL,lon REAL,lat REAL,cover_elevation REAL,invert_elevation REAL,slope REAL,source TEXT,status TEXT DEFAULT 'from_dxf');
CREATE TABLE IF NOT EXISTS hidden_work_checks(id INTEGER PRIMARY KEY,project_id TEXT,asset_code TEXT,excavation INTEGER DEFAULT 0,pipe_laid INTEGER DEFAULT 0,backfill INTEGER DEFAULT 0,photos INTEGER DEFAULT 0,updated_at TEXT,UNIQUE(project_id,asset_code));
CREATE TABLE IF NOT EXISTS operational_costs(id INTEGER PRIMARY KEY,log_id INTEGER,project_id TEXT,labor_cost REAL DEFAULT 0,equipment_cost REAL DEFAULT 0,material_cost REAL DEFAULT 0,fuel_cost REAL DEFAULT 0,created_at TEXT);
CREATE TABLE IF NOT EXISTS asbuilt_packages(id INTEGER PRIMARY KEY,project_id TEXT,name TEXT,status TEXT DEFAULT 'draft',point_count INTEGER,warning_count INTEGER,created_at TEXT,closed_at TEXT);
CREATE TABLE IF NOT EXISTS validation_rules(id INTEGER PRIMARY KEY,project_id TEXT UNIQUE,tolerance_xy REAL DEFAULT .10,tolerance_z REAL DEFAULT .05,require_z INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS sync_operations(id INTEGER PRIMARY KEY,client_id TEXT UNIQUE,operation TEXT,payload TEXT,status TEXT,created_at TEXT);`);
ensureNetworkSchema(db);
ensureOpsSchema(db);
configurePush();
try {
  backupDatabase(db, dataDir);
} catch (error) {
  console.error("Backup inițial eșuat:", error);
}
setInterval(() => {
  try {
    backupDatabase(db, dataDir);
  } catch (error) {
    console.error("Backup programat eșuat:", error);
  }
}, 6 * 60 * 60 * 1000).unref();
proj4.defs("EPSG:3844", STEREO70);
proj4.defs("EXXO:3844-legacy", STEREO70_LEGACY);
const now = () => new Date().toISOString();
const row = (sql, ...p) => db.prepare(sql).get(...p),
  all = (sql, ...p) => db.prepare(sql).all(...p);
function audit(type, id, action, details = "") {
  db.prepare(
    "INSERT INTO audit_events(entity_type,entity_id,action,details,created_at) VALUES(?,?,?,?,?)",
  ).run(type, id, action, details, now());
}
function seed() {}
seed();
purgeDemo(db);
seedOps(db, now);
function seedTopo() {
  db.prepare("DELETE FROM survey_points WHERE client_id LIKE 'seed-%'").run();
  for (const id of ["corbii", "buftea", "corbeanca"])
    db.prepare(
      "INSERT OR IGNORE INTO validation_rules(project_id) VALUES(?)",
    ).run(id);
}
seedTopo();
// Datele importate înainte de corecția de datum au lon/lat deplasate cu ~150 m.
// Refacem lon/lat din X/Y Stereo 70 (sau X/Y din lon/lat pentru puncte GPS).
function migrateStereoDatum() {
  if (row("SELECT value FROM app_meta WHERE key='stereo70_datum'")?.value === "towgs84")
    return;
  const importCrs = new Map(
    all("SELECT id, source_crs FROM survey_imports").map((i) => [i.id, i.source_crs]),
  );
  const fromLegacy = (lon, lat) =>
    proj4("EPSG:3844", "EPSG:4326", proj4("EPSG:4326", "EXXO:3844-legacy", [lon, lat]));
  const fixCoords = (c) =>
    typeof c[0] === "number" ? [...fromLegacy(c[0], c[1]), ...c.slice(2)] : c.map(fixCoords);
  const fixGeojson = (text) => {
    if (!text) return text;
    try {
      const f = JSON.parse(text);
      const g = f.geometry || f;
      if (g?.coordinates) g.coordinates = fixCoords(g.coordinates);
      return JSON.stringify(f);
    } catch {
      return text;
    }
  };
  db.exec("BEGIN");
  try {
    const setAsset = db.prepare("UPDATE survey_assets SET lon=?, lat=? WHERE id=?");
    for (const a of all("SELECT id,x,y FROM survey_assets")) {
      if (!Number.isFinite(a.x) || !Number.isFinite(a.y)) continue;
      const [lon, lat] = proj4("EPSG:3844", "EPSG:4326", [a.x, a.y]);
      setAsset.run(lon, lat, a.id);
    }
    const setPointLl = db.prepare("UPDATE survey_points SET lon=?, lat=? WHERE id=?");
    const setPointXy = db.prepare("UPDATE survey_points SET x=?, y=? WHERE id=?");
    for (const p of all("SELECT id,import_id,x,y,lon,lat FROM survey_points")) {
      const gpsSource = !p.import_id || importCrs.get(p.import_id) === "EPSG:4326";
      if (gpsSource && Number.isFinite(p.lon) && Number.isFinite(p.lat))
        setPointXy.run(...proj4("EPSG:4326", "EPSG:3844", [p.lon, p.lat]), p.id);
      else if (Number.isFinite(p.x) && Number.isFinite(p.y))
        setPointLl.run(...proj4("EPSG:3844", "EPSG:4326", [p.x, p.y]), p.id);
    }
    const setGeom = db.prepare("UPDATE survey_geometries SET geojson=? WHERE id=?");
    for (const g of all("SELECT id,import_id,geojson FROM survey_geometries"))
      if (importCrs.get(g.import_id) !== "EPSG:4326") setGeom.run(fixGeojson(g.geojson), g.id);
    for (const table of ["survey_segments", "executed_segments"]) {
      const set = db.prepare(`UPDATE ${table} SET geojson=? WHERE id=?`);
      for (const s of all(`SELECT id,geojson FROM ${table} WHERE geojson IS NOT NULL`))
        set.run(fixGeojson(s.geojson), s.id);
    }
    const setConflict = db.prepare("UPDATE utility_conflicts SET lon=?, lat=? WHERE id=?");
    for (const c of all("SELECT id,lon,lat FROM utility_conflicts"))
      if (Number.isFinite(c.lon) && Number.isFinite(c.lat))
        setConflict.run(...fromLegacy(c.lon, c.lat), c.id);
    db.prepare(
      "INSERT OR REPLACE INTO app_meta(key,value) VALUES('stereo70_datum','towgs84')",
    ).run();
    db.exec("COMMIT");
    console.log("Stereo 70: lon/lat recalculate cu transformare de datum.");
  } catch (error) {
    db.exec("ROLLBACK");
    console.error("Migrarea de datum a eșuat:", error);
  }
}
migrateStereoDatum();
function persistPlanAssets(importId, projectId, assets) {
  db.prepare("DELETE FROM survey_segments WHERE import_id=?").run(importId);
  db.prepare("DELETE FROM survey_assets WHERE import_id=?").run(importId);
  const insert = db.prepare(
    `INSERT INTO survey_assets(import_id,project_id,code,asset_type,layer,x,y,lon,lat,cover_elevation,invert_elevation,source,note)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  for (const asset of applyAssetOverrides(db, projectId, assets || [])) {
    const [lon, lat] = proj4("EPSG:3844", "EPSG:4326", [asset.x, asset.y]);
    insert.run(
      importId,
      projectId,
      asset.code,
      asset.type,
      asset.layer,
      asset.x,
      asset.y,
      lon,
      lat,
      asset.cover ?? null,
      asset.invert ?? null,
      asset.source,
      asset.note || null,
    );
  }
}
function refreshDxfPlan(projectId) {
  const latest = row(
    "SELECT * FROM survey_imports WHERE project_id=? AND format='dxf' ORDER BY id DESC",
    projectId,
  );
  if (!latest?.file_path || !fs.existsSync(latest.file_path)) return null;
  const extracted = extractDxfPlan(fs.readFileSync(latest.file_path));
  persistPlanAssets(latest.id, projectId, extracted.assets);
  const network = buildNetworkTopology({
    db,
    proj4,
    projectId,
    importId: latest.id,
    now,
    pipeNotes: extracted.pipeNotes,
  });
  const clashes = detectUtilityConflicts(db, proj4, projectId, now);
  return { ...extracted, ...network, conflicts: clashes.conflicts };
}
function rebuildLatestTopology(projectId) {
  const refreshed = refreshDxfPlan(projectId);
  if (refreshed) return refreshed;
  const latest = row(
    "SELECT MAX(id) id FROM survey_imports WHERE project_id=?",
    projectId,
  );
  if (!latest?.id) return null;
  return buildNetworkTopology({
    db,
    proj4,
    projectId,
    importId: latest.id,
    now,
  });
}
if (!row("SELECT COUNT(*) n FROM survey_segments").n)
  rebuildLatestTopology("corbii");
{
  const snap = row(
    `SELECT COUNT(*) n, SUM(cover_elevation IS NOT NULL) ct
     FROM survey_assets WHERE project_id='corbii'
       AND import_id=(SELECT MAX(id) FROM survey_imports WHERE project_id='corbii')`,
  );
  if (!snap?.ct || snap.n < 30) refreshDxfPlan("corbii");
}
seedOps(db, now);
const uploadsRoot = path.join(dataDir, "uploads");
fs.mkdirSync(uploadsRoot, { recursive: true });

const app = express(),
  upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 100 * 1024 * 1024 },
  });
app.disable("x-powered-by");
app.use(express.json({ limit: "5mb" }));
app.set("trust proxy", 1);
function cookieValue(req, name) {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const index = part.indexOf("=");
    if (index < 0 || part.slice(0, index).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(index + 1).trim()); } catch { return ""; }
  }
  return "";
}
function setSessionCookie(res, token) {
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=28800`,
  );
}
function clearSessionCookie(res) {
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
  );
}
const LOGIN_MAX_ATTEMPTS = 5,
  LOGIN_WINDOW_MS = 15 * 60 * 1000,
  loginAttempts = new Map();
function loginRateLimited(key) {
  const entry = loginAttempts.get(key);
  if (!entry || Date.now() > entry.resetAt) return false;
  return entry.count >= LOGIN_MAX_ATTEMPTS;
}
function recordLoginFailure(key) {
  const entry = loginAttempts.get(key);
  if (!entry || Date.now() > entry.resetAt) {
    loginAttempts.set(key, { count: 1, resetAt: Date.now() + LOGIN_WINDOW_MS });
  } else entry.count++;
}
function clearLoginFailures(key) {
  loginAttempts.delete(key);
}
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of loginAttempts)
    if (now > entry.resetAt) loginAttempts.delete(key);
}, 5 * 60 * 1000).unref();
app.use((req, res, next) => {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ")
    ? header.slice(7)
    : cookieValue(req, SESSION_COOKIE);
  req.user = token
    ? row("SELECT * FROM sessions WHERE token=?", token) || null
    : null;
  if (req.user && Date.now() - Date.parse(req.user.created_at) > 8 * 60 * 60 * 1000) {
    db.prepare("DELETE FROM sessions WHERE token=?").run(req.user.token);
    req.user = null;
  }
  next();
});
app.use((req, res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method) || !req.user) return next();
  const origin = String(req.headers.origin || "");
  const fetchSite = String(req.headers["sec-fetch-site"] || "");
  if ((origin && origin !== PUBLIC_URL) || (fetchSite && fetchSite !== "same-origin"))
    return res.status(403).json({ error: "Cerere cross-site refuzată." });
  next();
});
app.get("/health", (_req, res) => res.json({ ok: true }));
app.get("/api/auth/login", (_req, res) => {
  const callback = `${PUBLIC_URL}/api/auth/sso/callback`;
  res.redirect(302, `${DEVISTIQ_URL}/api/exxo-sso?return=${encodeURIComponent(callback)}`);
});
app.get("/api/auth/sso/callback", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  let identity;
  try {
    identity = jwt.verify(String(req.query.token || ""), process.env.EXXO_SSO_SECRET, {
      algorithms: ["HS256"],
      audience: "exxo-command-sso",
      issuer: "devistiq",
    });
  } catch {
    return res.status(401).send("Autentificarea DEVISTIQ a expirat sau este invalidă.");
  }
  if (!identity.admin || String(identity.email || "").toLowerCase() !== ADMIN_EMAIL)
    return res.status(403).send("Accesul este rezervat administratorului DEVISTIQ.");
  if (!identity.jti || !identity.exp)
    return res.status(401).send("Tokenul SSO nu conține identificatorul necesar.");
  db.prepare("DELETE FROM sso_assertions WHERE expires_at < ?").run(Math.floor(Date.now() / 1000));
  try {
    db.prepare("INSERT INTO sso_assertions(jti,expires_at) VALUES(?,?)").run(identity.jti, identity.exp);
  } catch {
    return res.status(401).send("Tokenul SSO a fost deja folosit.");
  }
  const token = crypto.randomBytes(24).toString("hex");
  db.prepare(
    "INSERT INTO sessions(token,role,name,title,created_at) VALUES(?,?,?,?,?)",
  ).run(token, "office", identity.name || identity.email, "Administrator DEVISTIQ", now());
  setSessionCookie(res, token);
  res.redirect(303, "/");
});
app.post("/api/auth/field-login", (req, res) => {
  const rateKey = req.ip;
  if (loginRateLimited(rateKey))
    return res.status(429).json({
      error: "Prea multe încercări greșite. Așteaptă câteva minute.",
    });
  const username = String(req.body.username || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  const account = row("SELECT * FROM crew_accounts WHERE username=?", username);
  // Verifică mereu un hash, chiar dacă userul nu există, ca timpul de
  // răspuns să nu dea de gol care useri sunt valizi.
  const dummySalt = crypto.randomBytes(16).toString("hex");
  const dummyHash = crypto.randomBytes(64).toString("hex");
  const valid = verifyPassword(
    password,
    account?.salt || dummySalt,
    account?.password_hash || dummyHash,
  );
  if (!account || !valid || !account.active) {
    recordLoginFailure(rateKey);
    return res.status(401).json({ error: "Utilizator sau parolă greșite." });
  }
  clearLoginFailures(rateKey);
  const token = crypto.randomBytes(24).toString("hex");
  db.prepare(
    "INSERT INTO sessions(token,role,name,title,username,created_at) VALUES(?,?,?,?,?,?)",
  ).run(token, "field", account.name, account.title || "Echipă teren", account.username, now());
  setSessionCookie(res, token);
  res.json({ ok: true });
});
app.post("/api/auth/logout", (req, res) => {
  if (req.user)
    db.prepare("DELETE FROM sessions WHERE token=?").run(req.user.token);
  clearSessionCookie(res);
  res.json({ ok: true });
});
app.get("/api/auth/me", (req, res) => {
  if (!req.user) return res.status(401).json({ error: "Neautentificat." });
  res.json({
    role: req.user.role,
    name: req.user.name,
    title: req.user.title,
  });
});
const OFFICE_ONLY = [
  "/api/portal",
  "/api/money",
  "/api/weekly",
  "/api/brief",
  "/api/fronts",
  "/api/invoices",
  "/api/statements",
  "/api/stock",
  "/api/import",
  "/api/projects",
  "/api/crew",
  "/api/backups",
  "/api/audit",
];
app.use((req, res, next) => {
  if (req.path.startsWith("/api/auth")) return next();
  // Fișele publice (QR pe capac, link pentru diriginte) și pozele lor se
  // deschid fără cont; semnăturile din /files/signs rămân după autentificare.
  if (
    req.method === "GET" &&
    (req.path.startsWith("/p/") || req.path.startsWith("/files/evidence"))
  )
    return next();
  if (!req.user) {
    if (req.method === "GET" && !req.path.startsWith("/api/"))
      return res.redirect(302, "/api/auth/login");
    return res.status(401).json({ error: "Neautentificat." });
  }
  const officeOnly = OFFICE_ONLY.some((prefix) => req.path.startsWith(prefix));
  if (req.method === "GET" || req.method === "HEAD") {
    if (!officeOnly) return next();
    if (!req.user) return res.status(401).json({ error: "Introdu PIN-ul." });
    if (req.user.role !== "office")
      return res.status(403).json({ error: "Cont de teren: fără bani și contract." });
    return next();
  }
  if (!req.user) return res.status(401).json({ error: "Introdu PIN-ul." });
  if (req.user.role === "office") return next();
  const allowed = FIELD_WRITE.some((prefix) => req.path.startsWith(prefix));
  if (!allowed)
    return res.status(403).json({ error: "Cont de teren: doar șanț și jurnal." });
  next();
});

app.get("/api/crew/accounts", (_req, res) => {
  res.json({
    accounts: all(
      "SELECT username,name,title,active,created_at FROM crew_accounts ORDER BY created_at DESC",
    ),
  });
});
app.post("/api/crew/accounts", (req, res, next) => {
  try {
    const username = String(req.body.username || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    const name = String(req.body.name || "").trim();
    if (!/^[a-z0-9._-]{3,32}$/.test(username))
      return res.status(400).json({
        error: "Utilizator invalid (3-32 caractere: litere, cifre, . _ -).",
      });
    if (password.length < 4)
      return res.status(400).json({ error: "Parola trebuie să aibă minim 4 caractere." });
    if (!name) return res.status(400).json({ error: "Numele este obligatoriu." });
    if (row("SELECT username FROM crew_accounts WHERE username=?", username))
      return res.status(409).json({ error: "Există deja un cont cu acest utilizator." });
    const { salt, hash } = hashPassword(password);
    db.prepare(
      "INSERT INTO crew_accounts(username,password_hash,salt,name,title,active,created_at) VALUES(?,?,?,?,?,1,?)",
    ).run(username, hash, salt, name, req.body.title || "Echipă teren", now());
    audit("crew_account", 0, "created", username);
    res.status(201).json({
      accounts: all(
        "SELECT username,name,title,active,created_at FROM crew_accounts ORDER BY created_at DESC",
      ),
    });
  } catch (error) {
    next(error);
  }
});
app.post("/api/crew/accounts/:username/password", (req, res, next) => {
  try {
    const account = row(
      "SELECT * FROM crew_accounts WHERE username=?",
      req.params.username,
    );
    if (!account) return res.sendStatus(404);
    const password = String(req.body.password || "");
    if (password.length < 4)
      return res.status(400).json({ error: "Parola trebuie să aibă minim 4 caractere." });
    const { salt, hash } = hashPassword(password);
    db.prepare(
      "UPDATE crew_accounts SET password_hash=?,salt=? WHERE username=?",
    ).run(hash, salt, account.username);
    audit("crew_account", 0, "password_reset", account.username);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});
app.post("/api/crew/accounts/:username/active", (req, res, next) => {
  try {
    const account = row(
      "SELECT * FROM crew_accounts WHERE username=?",
      req.params.username,
    );
    if (!account) return res.sendStatus(404);
    const active = req.body.active ? 1 : 0;
    db.prepare("UPDATE crew_accounts SET active=? WHERE username=?").run(
      active,
      account.username,
    );
    if (!active)
      db.prepare(
        "DELETE FROM sessions WHERE role='field' AND username=?",
      ).run(account.username);
    audit("crew_account", 0, active ? "activated" : "deactivated", account.username);
    res.json({
      accounts: all(
        "SELECT username,name,title,active,created_at FROM crew_accounts ORDER BY created_at DESC",
      ),
    });
  } catch (error) {
    next(error);
  }
});
app.get("/api/audit", (req, res) => {
  const limit = Math.min(500, Number(req.query.limit) || 100);
  const before = Number(req.query.beforeId) || Number.MAX_SAFE_INTEGER;
  const q = String(req.query.q || "").trim();
  const rows = q
    ? all(
        `SELECT * FROM audit_events WHERE id<? AND (entity_type LIKE ? OR action LIKE ? OR details LIKE ?)
         ORDER BY id DESC LIMIT ?`,
        before,
        `%${q}%`,
        `%${q}%`,
        `%${q}%`,
        limit,
      )
    : all("SELECT * FROM audit_events WHERE id<? ORDER BY id DESC LIMIT ?", before, limit);
  res.json({ events: rows });
});
app.get("/api/backups", (_req, res) => {
  res.json({ backups: listBackups(dataDir) });
});
app.post("/api/backups", (_req, res, next) => {
  try {
    const name = backupDatabase(db, dataDir);
    audit("backup", 0, "created", name);
    res.status(201).json({ backups: listBackups(dataDir) });
  } catch (error) {
    next(error);
  }
});
app.get("/api/backups/:name", (req, res) => {
  const file = backupFilePath(dataDir, req.params.name);
  if (!file) return res.sendStatus(404);
  res.download(file, req.params.name);
});

app.get("/api/ollama/tags", (_req, res) => {
  res.json({ models: process.env.GROQ_API_KEY ? [{ name: "qwen3:4b" }] : [] });
});
app.post("/api/ollama/chat", async (req, res, next) => {
  try {
    if (!process.env.GROQ_API_KEY)
      return res.status(503).json({ error: "Motorul AI nu este configurat." });
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: process.env.GROQ_TEXT_MODEL || "openai/gpt-oss-120b",
        messages: Array.isArray(req.body?.messages) ? req.body.messages.slice(-30) : [],
        temperature: Number(req.body?.options?.temperature ?? 0.2),
        stream: false,
      }),
      signal: AbortSignal.timeout(60000),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok)
      return res.status(502).json({ error: payload?.error?.message || "Serviciul AI nu răspunde." });
    res.json({ message: { content: payload.choices?.[0]?.message?.content || "" } });
  } catch (error) {
    next(error);
  }
});
function state() {
  return {
    estimates: all(
      `SELECT e.*,COUNT(i.id) item_count,COALESCE(SUM(i.contract_qty*i.unit_price),0) contract_total FROM estimates e LEFT JOIN estimate_items i ON i.estimate_id=e.id GROUP BY e.id ORDER BY e.id DESC`,
    ),
    items: all(
      `SELECT i.*,e.project_id,e.name estimate_name FROM estimate_items i JOIN estimates e ON e.id=i.estimate_id ORDER BY e.project_id,i.code`,
    ),
    logs: all("SELECT * FROM daily_logs ORDER BY id DESC LIMIT 50"),
    statements: all("SELECT * FROM statements ORDER BY id DESC"),
    claims: all("SELECT * FROM claims ORDER BY id DESC"),
    audit: all("SELECT * FROM audit_events ORDER BY id DESC LIMIT 50"),
    costs: all("SELECT * FROM operational_costs ORDER BY id DESC LIMIT 100"),
    quantities: all(
      `SELECT q.*,l.project_id,l.work_date,l.from_code,l.to_code FROM executed_quantities q JOIN daily_logs l ON l.id=q.log_id ORDER BY q.id DESC LIMIT 200`,
    ),
    executedSegments: all(
      "SELECT * FROM executed_segments ORDER BY id DESC LIMIT 200",
    ),
    margins: computeMargins(db),
    ...opsBundle(db),
  };
}
app.get("/api/state", (req, res) => {
  const payload = state();
  if (req.user?.role === "field") {
    delete payload.margins;
    delete payload.invoices;
    delete payload.items;
    delete payload.stock;
    delete payload.stockBalance;
    payload.role = "field";
  }
  res.json({ ...payload, me: req.user ? { role: req.user.role, name: req.user.name, title: req.user.title } : null });
});
app.use("/files", express.static(uploadsRoot));
app.get("/api/brief", async (req, res, next) => {
  try {
    const projectId = req.query.projectId || "corbii";
    const weather = await fetchWeather(projectId).catch(() => null);
    const snapshot = state();
    const topo = topoState(projectId);
    const text = composeBrief({
      project: projectById(projectId),
      weather,
      issues: (snapshot.issues || []).filter(
        (item) => item.project_id === projectId,
      ),
      segments: topo.segments || [],
      margins: (snapshot.margins?.projects || []).find(
        (item) => item.projectId === projectId,
      ),
      duplicates: topo.duplicates || [],
      logs: (snapshot.logs || []).filter((item) => item.project_id === projectId),
    });
    res.json({
      text,
      whatsapp: "https://wa.me/?text=" + encodeURIComponent(text),
    });
  } catch (error) {
    next(error);
  }
});
// Contextul unei propoziții dictate: căminul, bifele lui, tronsonul (în orice
// sens) și articolul de deviz pe care s-ar așeza cantitatea.
function voiceContext(projectId, parsed) {
  const asset = parsed.assetCode
    ? row(
        "SELECT * FROM survey_assets WHERE project_id=? AND code=? ORDER BY id DESC",
        projectId,
        parsed.assetCode,
      )
    : null;
  const checks = asset
    ? row(
        "SELECT * FROM hidden_work_checks WHERE project_id=? AND asset_code=?",
        projectId,
        asset.code,
      )
    : null;
  const segment =
    parsed.fromCode && parsed.toCode
      ? row(
          "SELECT * FROM survey_segments WHERE project_id=? AND ((from_code=? AND to_code=?) OR (from_code=? AND to_code=?)) ORDER BY id DESC",
          projectId,
          parsed.fromCode,
          parsed.toCode,
          parsed.toCode,
          parsed.fromCode,
        )
      : asset
        ? row(
            "SELECT * FROM survey_segments WHERE project_id=? AND (from_code=? OR to_code=?) AND category!='racord' LIMIT 1",
            projectId,
            asset.code,
            asset.code,
          )
        : null;
  const item = segment
    ? matchEstimateItem(estimateItemsFor(projectId, { includePlan: true }), {
        kind: "pipe",
        unit: "ml",
        dn: segment.dn,
        material: segment.material,
        category: segment.category,
        description: segment.category === "racord" ? "racord" : "",
      })?.item || null
    : null;
  const journal = parsed.journal
    ? {
        ...parsed.journal,
        segmentId: segment?.id || null,
        fromCode: segment?.from_code || parsed.journal.fromCode,
        toCode: segment?.to_code || parsed.journal.toCode,
        quantity: parsed.journal.quantity ?? (segment ? Math.round(segment.length_m * 10) / 10 : null),
        itemId: item?.id || null,
        itemDescription: item?.description || "",
      }
    : null;
  return { asset, checks, segment, journal };
}
app.post("/api/voice/parse", (req, res) => {
  const parsed = parseVoiceText(req.body.text || "");
  const projectId = req.body.projectId || "corbii";
  const { asset, checks, segment, journal } = voiceContext(projectId, parsed);
  const speak = speakFromField({ parsed, asset, checks, segment });
  res.json({
    ...parsed,
    journal,
    speak,
    slope: segment?.slope ?? asset?.slope ?? null,
    ready: !!(
      checks?.excavation &&
      checks?.pipe_laid &&
      checks?.backfill &&
      checks?.photos
    ),
  });
});
app.get("/api/radar", async (req, res, next) => {
  try {
    const r = await fetch("https://api.rainviewer.com/public/weather-maps.json");
    if (!r.ok) throw Error("Radar indisponibil.");
    const d = await r.json();
    const host = d?.host || "https://tilecache.rainviewer.com";
    // API v2: tile-urile se cer după `path` (hash), nu după timestamp — altfel 410.
    const frames = [...(d?.radar?.past || []), ...(d?.radar?.nowcast || [])].filter(
      (f) => f.path,
    );
    const slice = frames.slice(-8);
    res.set("Cache-Control", "public, max-age=120");
    res.json({
      time: slice.at(-1)?.time || null,
      maxzoom: 7,
      frames: slice.map((f) => ({
        time: f.time,
        tiles: `${host}${f.path}/256/{z}/{x}/{y}/2/1_1.png`,
      })),
    });
  } catch (error) {
    next(error);
  }
});
function publicAssetPayload(asset) {
  if (!asset) return null;
  const photos = all(
    "SELECT * FROM attachments WHERE project_id=? AND asset_code=? AND kind='photo' ORDER BY id DESC LIMIT 12",
    asset.project_id,
    asset.code,
  );
  const segment = row(
    "SELECT * FROM survey_segments WHERE project_id=? AND (from_code=? OR to_code=?) LIMIT 1",
    asset.project_id,
    asset.code,
    asset.code,
  );
  const chain = evidenceChain(asset.project_id, asset.code);
  return {
    project: projectById(asset.project_id),
    asset,
    photos,
    segment,
    steps: chain.steps,
    signatures: chain.signatures.map((s) => ({ role: s.role, name: s.name, at: s.created_at })),
  };
}
// Portal pentru beneficiar / diriginte: o pagină fără cont, cu link secret,
// care arată exact ce arată și aplicația — nu un raport scris de mână.
function portalToken(projectId, create = false) {
  const key = `portal_token:${projectId}`;
  let token = row("SELECT value FROM app_meta WHERE key=?", key)?.value;
  if (!token && create) {
    token = crypto.randomBytes(18).toString("base64url");
    db.prepare("INSERT OR REPLACE INTO app_meta(key,value) VALUES(?,?)").run(key, token);
  }
  return token || null;
}
app.post("/api/portal/:projectId/link", (req, res, next) => {
  try {
    const projectId = req.params.projectId;
    if (!projectById(projectId)) return res.sendStatus(404);
    if (req.body?.rotate)
      db.prepare("DELETE FROM app_meta WHERE key=?").run(`portal_token:${projectId}`);
    const token = portalToken(projectId, true);
    audit("portal", 0, req.body?.rotate ? "rotated" : "link", projectId);
    res.json({ url: `${PUBLIC_URL}/p/${projectId}/portal?t=${token}` });
  } catch (error) {
    next(error);
  }
});
app.get("/p/:projectId/portal", (req, res, next) => {
  try {
    const projectId = req.params.projectId;
    const token = portalToken(projectId);
    if (!token || String(req.query.t || "") !== token)
      return res.status(404).send("Link invalid sau expirat.");
    const project = projectById(projectId);
    const topo = topoState(projectId);
    const segments = (topo.segments || []).filter((s) => s.category !== "racord");
    const done = (s) => s.status === "executed" || s.status === "validated";
    const totalMl = segments.reduce((s, x) => s + (x.length_m || 0), 0);
    const doneMl = segments.filter(done).reduce((s, x) => s + (x.length_m || 0), 0);
    const manholes = (topo.assets || []).filter((a) => !/gur[ăa] de scurgere/i.test(a.asset_type || ""));
    const receptions = all("SELECT * FROM receptions WHERE project_id=? ORDER BY id DESC", projectId);
    const since = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
    const weekLogs = all("SELECT * FROM daily_logs WHERE project_id=? AND work_date>=? ORDER BY work_date DESC", projectId, since);
    const weekMl = all(
      "SELECT COALESCE(SUM(q.quantity),0) ml FROM executed_quantities q JOIN daily_logs l ON l.id=q.log_id WHERE l.project_id=? AND l.work_date>=? AND q.unit IN ('ml','m')",
      projectId,
      since,
    )[0]?.ml || 0;
    const photos = all(
      "SELECT * FROM attachments WHERE project_id=? AND kind='photo' AND file_path LIKE '%evidence%' ORDER BY id DESC LIMIT 12",
      projectId,
    ).map((p) => ({ url: publicFile(p.file_path), caption: p.caption, at: p.created_at, step: p.step }));
    const margins = computeMargins(db).projects.find((p) => p.projectId === projectId);
    const issuesOpen = row("SELECT COUNT(*) n FROM issues WHERE project_id=? AND status!='Rezolvat'", projectId)?.n || 0;
    const weather = row("SELECT summary FROM weather_snapshots WHERE project_id=? ORDER BY id DESC LIMIT 1", projectId)?.summary || "";
    res.type("html").send(
      portalPage({
        project,
        kpis: {
          physical: totalMl ? Math.round((doneMl / totalMl) * 100) : 0,
          doneMl,
          totalMl,
          manholesDone: manholes.filter((a) => done(a)).length,
          manholesTotal: manholes.length,
          receptions: receptions.length,
          financial:
            margins && margins.contract > 0 ? Math.round((margins.executedValue / margins.contract) * 100) : null,
          issuesOpen,
          weekLogs: weekLogs.length,
          weekMl,
        },
        assets: topo.assets || [],
        segments,
        photos,
        receptions: receptions.slice(0, 12).map((r) => ({ code: r.asset_code, at: r.closed_at || r.created_at, url: `/p/${projectId}/${encodeURIComponent(r.asset_code)}` })),
        weather,
        generatedAt: now(),
      }),
    );
  } catch (error) {
    next(error);
  }
});
app.get("/p/:projectId/:code", (req, res) => {
  const asset = row(
    "SELECT * FROM survey_assets WHERE project_id=? AND code=? ORDER BY id DESC",
    req.params.projectId,
    String(req.params.code || "").toUpperCase(),
  );
  if (!asset) return res.status(404).send("Obiectul nu există.");
  res.type("html").send(assetPage(publicAssetPayload(asset)));
});
app.get("/api/public/asset/:id", (req, res) => {
  const asset = row("SELECT * FROM survey_assets WHERE id=?", req.params.id);
  if (!asset) return res.sendStatus(404);
  res.json(publicAssetPayload(asset));
});
app.post("/api/sections", (req, res, next) => {
  try {
    const b = req.body || {};
    if (!b.assetCode && !b.assetId)
      return res.status(400).json({ error: "Alege un obiect (cămin, gură de scurgere)." });
    const asset = b.assetId
      ? row("SELECT * FROM survey_assets WHERE id=?", b.assetId)
      : row(
          "SELECT * FROM survey_assets WHERE project_id=? AND code=? ORDER BY id DESC",
          b.projectId || "corbii",
          b.assetCode,
        );
    if (!asset) return res.status(404).json({ error: "Obiectul nu există." });
    const id = db
      .prepare(
        `INSERT INTO trench_sections(project_id,asset_id,asset_code,width_m,depth_m,span_m,points_json,created_at)
         VALUES(?,?,?,?,?,?,?,?)`,
      )
      .run(
        asset.project_id,
        asset.id,
        asset.code,
        Number(b.widthM) || null,
        Number(b.depthM) || null,
        Number(b.spanM) || null,
        JSON.stringify(b.points || []),
        now(),
      ).lastInsertRowid;
    audit("section", id, "scanned", asset.code);
    res.status(201).json({ id, ...topoState(asset.project_id) });
  } catch (error) {
    next(error);
  }
});
app.get("/api/weather", async (req, res, next) => {
  try {
    res.json(await fetchWeather(req.query.projectId || "corbii"));
  } catch (error) {
    next(error);
  }
});
app.post("/api/logs", (req, res) => {
  const b = req.body,
    created = now();
  const tx = db.transaction(() => {
    const segment = b.segmentId
      ? row("SELECT * FROM survey_segments WHERE id=?", b.segmentId)
      : null;
    const l = db
      .prepare(
        "INSERT INTO daily_logs(project_id,work_date,team,equipment,notes,created_at,segment_id,from_code,to_code) VALUES(?,?,?,?,?,?,?,?,?)",
      )
      .run(
        b.projectId,
        b.workDate || created.slice(0, 10),
        b.team || "",
        b.equipment || "",
        b.notes || "",
        created,
        segment?.id || null,
        segment?.from_code || b.fromCode || "",
        segment?.to_code || b.toCode || "",
      );
    for (const q of b.quantities || []) {
      const item = q.itemId
        ? row("SELECT * FROM estimate_items WHERE id=?", q.itemId)
        : null;
      if (!item) {
        db.prepare(
          "INSERT INTO executed_quantities(log_id,description,quantity,unit,mapped) VALUES(?,?,?,?,0)",
        ).run(l.lastInsertRowid, q.description, q.quantity, q.unit);
        const c = db
          .prepare(
            "INSERT INTO claims(project_id,title,reason,quantity,unit,log_id,created_at) VALUES(?,?,?,?,?,?,?)",
          )
          .run(
            b.projectId,
            `Lucrare fără poziție: ${q.description}`,
            "Cantitatea nu este asociată unui articol contractual",
            q.quantity,
            q.unit,
            l.lastInsertRowid,
            created,
          );
        audit(
          "claim",
          c.lastInsertRowid,
          "created",
          "Creat automat din jurnal",
        );
        continue;
      }
      const executed = row(
        "SELECT COALESCE(SUM(quantity),0) q FROM executed_quantities WHERE estimate_item_id=?",
        item.id,
      ).q;
      if (executed + q.quantity + item.previous_qty > item.contract_qty) {
        const extra =
          executed + q.quantity + item.previous_qty - item.contract_qty;
        const allowed = Math.max(0, q.quantity - extra);
        if (allowed)
          db.prepare(
            "INSERT INTO executed_quantities(log_id,estimate_item_id,description,quantity,unit,segment_id,from_code,to_code,value) VALUES(?,?,?,?,?,?,?,?,?)",
          ).run(
            l.lastInsertRowid,
            item.id,
            item.description,
            allowed,
            item.unit,
            segment?.id || null,
            segment?.from_code || "",
            segment?.to_code || "",
            allowed * item.unit_price,
          );
        const c = db
          .prepare(
            "INSERT INTO claims(project_id,title,reason,quantity,unit,log_id,created_at) VALUES(?,?,?,?,?,?,?)",
          )
          .run(
            b.projectId,
            `Depășire ${item.code}`,
            "Cantitate peste limita contractuală",
            extra,
            item.unit,
            l.lastInsertRowid,
            created,
          );
        audit(
          "claim",
          c.lastInsertRowid,
          "created",
          "Depășire contractuală blocată",
        );
      } else {
        const value = q.quantity * item.unit_price;
        db.prepare(
          "INSERT INTO executed_quantities(log_id,estimate_item_id,description,quantity,unit,segment_id,from_code,to_code,value) VALUES(?,?,?,?,?,?,?,?,?)",
        ).run(
          l.lastInsertRowid,
          item.id,
          item.description,
          q.quantity,
          item.unit,
          segment?.id || null,
          segment?.from_code || "",
          segment?.to_code || "",
          value,
        );
      }
    }
    const costs = b.costs || {};
    const firstItemId = (b.quantities || []).find((q) => q.itemId)?.itemId || null;
    db.prepare(
      "INSERT INTO operational_costs(log_id,project_id,labor_cost,equipment_cost,material_cost,fuel_cost,created_at,estimate_item_id,segment_id) VALUES(?,?,?,?,?,?,?,?,?)",
    ).run(
      l.lastInsertRowid,
      b.projectId,
      Number(costs.labor) || 0,
      Number(costs.equipment) || 0,
      Number(costs.materials) || 0,
      Number(costs.fuel) || 0,
      created,
      firstItemId,
      segment?.id || null,
    );
    for (const member of b.crew || []) {
      db.prepare(
        "INSERT INTO crew_timesheets(log_id,project_id,person,hours,segment_id,from_code,to_code,created_at) VALUES(?,?,?,?,?,?,?,?)",
      ).run(
        l.lastInsertRowid,
        b.projectId,
        member.person || member.name || "Necunoscut",
        Number(member.hours) || 0,
        segment?.id || null,
        segment?.from_code || b.fromCode || "",
        segment?.to_code || b.toCode || "",
        created,
      );
    }
    for (const hour of b.equipmentHours || []) {
      const hours = Number(hour.hours) || 0,
        rate = Number(hour.rate) || 0;
      db.prepare(
        "INSERT INTO equipment_hours(log_id,project_id,name,hours,rate,cost,created_at) VALUES(?,?,?,?,?,?,?)",
      ).run(
        l.lastInsertRowid,
        b.projectId,
        hour.name || b.equipment || "Utilaj",
        hours,
        rate,
        hours * rate,
        created,
      );
    }
    for (const mat of b.materials || []) {
      db.prepare(
        "INSERT INTO material_stock(project_id,item_code,name,unit,quantity,unit_price,movement,log_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
      ).run(
        b.projectId,
        mat.code || mat.item_code || "",
        mat.name || mat.description || "Material",
        mat.unit || "buc",
        Number(mat.quantity) || 0,
        Number(mat.unitPrice || mat.unit_price) || 0,
        "consumption",
        l.lastInsertRowid,
        created,
      );
    }
    if (b.weather) {
      db.prepare(
        "INSERT INTO weather_snapshots(project_id,log_id,work_date,temperature,weather_code,windspeed,precipitation,summary,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
      ).run(
        b.projectId,
        l.lastInsertRowid,
        b.workDate || created.slice(0, 10),
        b.weather.temperature ?? null,
        b.weather.weatherCode ?? null,
        b.weather.windspeed ?? null,
        b.weather.precipitation ?? null,
        b.weather.summary || "",
        created,
      );
    }
    if (segment) {
      db.prepare(
        "UPDATE survey_segments SET status='executed' WHERE id=?",
      ).run(segment.id);
      const value = (b.quantities || []).reduce((sum, q) => {
        const item = q.itemId
          ? row("SELECT * FROM estimate_items WHERE id=?", q.itemId)
          : null;
        return sum + (item ? q.quantity * item.unit_price : 0);
      }, 0);
      const qty = (b.quantities || []).reduce(
        (sum, q) => sum + (Number(q.quantity) || 0),
        0,
      );
      db.prepare(
        `INSERT INTO executed_segments(project_id,segment_id,log_id,estimate_item_id,from_asset_id,to_asset_id,from_code,to_code,length_m,quantity,unit,value,geojson,status,created_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        b.projectId,
        segment.id,
        l.lastInsertRowid,
        firstItemId,
        segment.from_asset_id,
        segment.to_asset_id,
        segment.from_code,
        segment.to_code,
        segment.length_m,
        qty || segment.length_m,
        (b.quantities || [])[0]?.unit || "ml",
        value,
        segment.geojson,
        "executed",
        created,
      );
      for (const assetId of [segment.from_asset_id, segment.to_asset_id])
        db.prepare(
          "UPDATE survey_assets SET status=CASE WHEN status='from_dxf' THEN 'in_progress' ELSE status END WHERE id=?",
        ).run(assetId);
    }
    audit("daily_log", l.lastInsertRowid, "created", "Jurnal transmis");
    return l.lastInsertRowid;
  });
  const id = tx();
  res.status(201).json({ id, ...state() });
});
async function parseWorkbook(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0],
    header = {};
  ws.getRow(1).eachCell(
    (c, n) => (header[String(c.value).trim().toLowerCase()] = n),
  );
  const pick = (r, names) => {
    for (const n of names) if (header[n]) return r.getCell(header[n]).value;
    return null;
  };
  const items = [];
  for (let n = 2; n <= ws.rowCount; n++) {
    const r = ws.getRow(n),
      code = pick(r, ["cod", "cod articol", "code"]);
    if (!code) continue;
    items.push({
      code: String(code),
      description: String(
        pick(r, ["descriere", "denumire", "description"]) || "",
      ),
      unit: String(pick(r, ["um", "unitate", "unit"]) || ""),
      contractQty: Number(
        pick(r, [
          "cantitate",
          "cantitate contractată",
          "contractat",
          "quantity",
        ]) || 0,
      ),
      unitPrice: Number(
        pick(r, ["preț unitar", "pret unitar", "unit price"]) || 0,
      ),
      previousQty: Number(
        pick(r, ["anterior", "cantitate anterior situaționată", "previous"]) ||
          0,
      ),
    });
  }
  return items;
}
app.post("/api/import/excel", upload.single("file"), async (req, res, next) => {
  try {
    const items = await parseWorkbook(req.file.buffer);
    if (!items.length)
      return res
        .status(400)
        .json({ error: "Nu am găsit poziții valide în fișier." });
    const projectId = req.body.projectId,
      name = req.body.name || req.file.originalname;
    const tx = db.transaction(() => {
      const e = db
        .prepare(
          "INSERT INTO estimates(project_id,name,source,imported_at) VALUES(?,?,?,?)",
        )
        .run(projectId, name, "excel", now());
      for (const i of items)
        db.prepare(
          "INSERT INTO estimate_items(estimate_id,code,description,unit,contract_qty,unit_price,previous_qty) VALUES(?,?,?,?,?,?,?)",
        ).run(
          e.lastInsertRowid,
          i.code,
          i.description,
          i.unit,
          i.contractQty,
          i.unitPrice,
          i.previousQty,
        );
      audit(
        "estimate",
        e.lastInsertRowid,
        "imported",
        `${items.length} poziții din Excel`,
      );
      return e.lastInsertRowid;
    });
    res.status(201).json({ id: tx(), items: items.length });
  } catch (e) {
    next(e);
  }
});
app.post("/api/import/devistiq", (req, res) => {
  const { projectId, name, items = [] } = req.body;
  if (!items.length)
    return res
      .status(400)
      .json({ error: "Exportul Devistiq nu conține poziții." });
  const tx = db.transaction(() => {
    const e = db
      .prepare(
        "INSERT INTO estimates(project_id,name,source,imported_at) VALUES(?,?,?,?)",
      )
      .run(projectId, name || "Import Devistiq", "devistiq", now());
    for (const i of items)
      db.prepare(
        "INSERT INTO estimate_items(estimate_id,code,description,unit,contract_qty,unit_price,previous_qty) VALUES(?,?,?,?,?,?,?)",
      ).run(
        e.lastInsertRowid,
        i.code,
        i.description,
        i.unit,
        i.contractQty,
        i.unitPrice,
        i.previousQty || 0,
      );
    audit(
      "estimate",
      e.lastInsertRowid,
      "imported",
      `${items.length} poziții Devistiq`,
    );
    return e.lastInsertRowid;
  });
  res.status(201).json({ id: tx() });
});
app.post("/api/statements/draft", (req, res) => {
  const { projectId, period } = req.body;
  const exists = row(
    `SELECT id FROM statements WHERE project_id=? AND period=? AND status!='invoiced'`,
    projectId,
    period,
  );
  if (exists) return res.json({ id: exists.id, reused: true });
  const tx = db.transaction(() => {
    const s = db
      .prepare(
        "INSERT INTO statements(project_id,period,created_at) VALUES(?,?,?)",
      )
      .run(projectId, period, now());
    // Cantitățile vin din jurnale și, pentru tronsoanele marcate executate pe
    // hartă fără jurnal în perioada respectivă, din executed_segments.
    const baseItems = all(
      `SELECT i.* FROM estimate_items i JOIN estimates e ON e.id=i.estimate_id WHERE e.project_id=?`,
      projectId,
    );
    const fromLogs = all(
      `SELECT q.estimate_item_id item_id,q.segment_id,SUM(q.quantity) q FROM executed_quantities q JOIN daily_logs l ON l.id=q.log_id WHERE l.project_id=? AND l.work_date LIKE ? AND q.estimate_item_id IS NOT NULL GROUP BY q.estimate_item_id,q.segment_id`,
      projectId,
      period + "%",
    );
    const fromSegments = all(
      `SELECT estimate_item_id item_id,segment_id,quantity q FROM executed_segments WHERE project_id=? AND created_at LIKE ? AND estimate_item_id IS NOT NULL`,
      projectId,
      period + "%",
    );
    const items = baseItems.map((i) => {
      const logged = fromLogs.filter((r) => r.item_id === i.id);
      const loggedSegments = new Set(logged.map((r) => r.segment_id).filter(Boolean));
      const current =
        logged.reduce((s, r) => s + (r.q || 0), 0) +
        fromSegments
          .filter((r) => r.item_id === i.id && !loggedSegments.has(r.segment_id))
          .reduce((s, r) => s + (r.q || 0), 0);
      return { ...i, current_qty: current };
    });
    let total = 0;
    for (const i of items) {
      if (!i.current_qty) continue;
      const cumulative = i.previous_qty + i.current_qty,
        value = i.current_qty * i.unit_price;
      total += value;
      db.prepare(
        "INSERT INTO statement_lines(statement_id,item_id,current_qty,cumulative_qty,value) VALUES(?,?,?,?,?)",
      ).run(s.lastInsertRowid, i.id, i.current_qty, cumulative, value);
    }
    db.prepare("UPDATE statements SET total=?,status=? WHERE id=?").run(
      total,
      "ready_for_review",
      s.lastInsertRowid,
    );
    audit("statement", s.lastInsertRowid, "generated", `Total ${total}`);
    return s.lastInsertRowid;
  });
  res.status(201).json({ id: tx() });
});
app.get("/api/statements/:id", (req, res) => {
  const statement = row("SELECT * FROM statements WHERE id=?", req.params.id);
  if (!statement) return res.sendStatus(404);
  res.json({
    ...statement,
    lines: all(
      `SELECT l.*,i.code,i.description,i.unit,i.contract_qty,i.unit_price,i.previous_qty FROM statement_lines l JOIN estimate_items i ON i.id=l.item_id WHERE l.statement_id=?`,
      statement.id,
    ),
  });
});
app.post("/api/statements/:id/approve", (req, res) => {
  const s = row("SELECT * FROM statements WHERE id=?", req.params.id);
  if (!s) return res.sendStatus(404);
  db.prepare(
    "UPDATE statements SET status='approved',approved_at=? WHERE id=?",
  ).run(now(), s.id);
  audit(
    "statement",
    s.id,
    "approved",
    req.body.justification || "Aprobat de administrator",
  );
  res.json({ ok: true });
});
function statementData(id) {
  const s = row("SELECT * FROM statements WHERE id=?", id);
  if (!s) throw Object.assign(Error("Situația nu există"), { status: 404 });
  return {
    ...s,
    lines: all(
      `SELECT l.*,i.code,i.description,i.unit,i.contract_qty,i.unit_price,i.previous_qty FROM statement_lines l JOIN estimate_items i ON i.id=l.item_id WHERE l.statement_id=?`,
      id,
    ),
  };
}
app.get("/api/statements/:id/export.xlsx", async (req, res, next) => {
  try {
    const s = statementData(req.params.id),
      wb = new ExcelJS.Workbook(),
      ws = wb.addWorksheet("Situație lucrări");
    ws.columns = [
      { header: "Cod", key: "code", width: 16 },
      { header: "Descriere", key: "description", width: 45 },
      { header: "UM", key: "unit", width: 10 },
      { header: "Contractat", key: "contract_qty", width: 14 },
      { header: "Anterior", key: "previous_qty", width: 14 },
      { header: "Curent", key: "current_qty", width: 14 },
      { header: "Cumulat", key: "cumulative_qty", width: 14 },
      { header: "Preț unitar", key: "unit_price", width: 16 },
      { header: "Valoare curentă", key: "value", width: 18 },
    ];
    ws.addRows(s.lines);
    ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    ws.getRow(1).fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF161F26" },
    };
    ws.getColumn("unit_price").numFmt = '#,##0.00 "lei"';
    ws.getColumn("value").numFmt = '#,##0.00 "lei"';
    ws.addRow({
      description: "TOTAL",
      value: { formula: `SUM(I2:I${s.lines.length + 1})` },
    }).font = { bold: true };
    res.set({
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="situatie-${s.id}.xlsx"`,
    });
    await wb.xlsx.write(res);
    res.end();
    audit("statement", s.id, "exported_xlsx");
  } catch (e) {
    next(e);
  }
});
function makePdf(res, s, appendix = false) {
  const doc = new PDFDocument({ size: "A4", margin: 45 });
  doc.font("Helvetica");
  res.set({
    "Content-Type": "application/pdf",
    "Content-Disposition": `attachment; filename="${appendix ? "anexa" : "situatie"}-${s.id}.pdf"`,
  });
  doc.pipe(res);
  doc
    .font("Helvetica-Bold")
    .fontSize(18)
    .text("EXXO CONSTRUCT", { characterSpacing: 2 })
    .moveDown(0.3)
    .fontSize(14)
    .text(appendix ? "Anexă trasabilitate" : "Situație de lucrări")
    .font("Helvetica")
    .fontSize(9)
    .fillColor("#555")
    .text(
      `Proiect: ${s.project_id}  |  Perioada: ${s.period}  |  Status: ${s.status}`,
    )
    .moveDown();
  doc.fillColor("#111");
  if (appendix) {
    const logs = all(
      "SELECT * FROM daily_logs WHERE project_id=? AND work_date LIKE ? ORDER BY work_date",
      s.project_id,
      s.period + "%",
    );
    for (const l of logs)
      doc
        .font("Helvetica-Bold")
        .fontSize(11)
        .text(`${l.work_date} — ${l.team}`)
        .font("Helvetica")
        .fontSize(9)
        .fillColor("#555")
        .text(`${l.equipment}\n${l.notes}`)
        .moveDown()
        .fillColor("#111");
    const claims = all("SELECT * FROM claims WHERE project_id=?", s.project_id);
    if (claims.length) {
      doc
        .addPage()
        .font("Helvetica-Bold")
        .fontSize(14)
        .text("Claims excluse din situație")
        .moveDown();
      for (const c of claims)
        doc
          .font("Helvetica")
          .fontSize(10)
          .text(`${c.title}: ${c.quantity} ${c.unit} — ${c.reason}`)
          .moveDown(0.5);
    }
  } else {
    doc.font("Helvetica").fontSize(8);
    for (const [n, l] of s.lines.entries()) {
      doc
        .fillColor(n % 2 ? "#555" : "#111")
        .text(
          `${l.code} | ${l.description} | ${l.current_qty} ${l.unit} × ${l.unit_price.toFixed(2)} lei = ${l.value.toFixed(2)} lei`,
          { continued: false },
        )
        .moveDown(0.45);
    }
    doc
      .moveDown()
      .fillColor("#111")
      .font("Helvetica-Bold")
      .fontSize(13)
      .text(`TOTAL: ${s.total.toFixed(2)} lei`, { align: "right" })
      .moveDown(3)
      .font("Helvetica")
      .fontSize(9)
      .text("Administrator: ____________________", { align: "right" });
  }
  doc.end();
  audit("statement", s.id, appendix ? "exported_appendix" : "exported_pdf");
}
app.get("/api/statements/:id/export.pdf", (req, res, next) => {
  try {
    makePdf(res, statementData(req.params.id), false);
  } catch (e) {
    next(e);
  }
});
app.get("/api/statements/:id/appendix.pdf", (req, res, next) => {
  try {
    makePdf(res, statementData(req.params.id), true);
  } catch (e) {
    next(e);
  }
});
function topoState(projectId) {
  const where = projectId ? " WHERE project_id=?" : "";
  const params = projectId ? [projectId] : [];
  const estimateItems = projectId
    ? all(
        `SELECT i.* FROM estimate_items i JOIN estimates e ON e.id=i.estimate_id WHERE e.project_id=?`,
        projectId,
      )
    : all("SELECT * FROM estimate_items");
  const executedRows = projectId
    ? all(
        "SELECT * FROM executed_segments WHERE project_id=? ORDER BY id DESC",
        projectId,
      )
    : all("SELECT * FROM executed_segments ORDER BY id DESC");
  return {
    points: all(
      `SELECT * FROM survey_points${where} ORDER BY id DESC`,
      ...params,
    ),
    imports: all(
      `SELECT * FROM survey_imports${where} ORDER BY id DESC`,
      ...params,
    ),
    geometries: all(
      projectId
        ? `SELECT * FROM survey_geometries WHERE project_id=? AND import_id=(SELECT MAX(id) FROM survey_imports WHERE project_id=?) ORDER BY id DESC`
        : `SELECT * FROM survey_geometries ORDER BY id DESC`,
      ...(projectId ? [projectId, projectId] : []),
    ).map((g) => ({ ...g, geojson: JSON.parse(g.geojson) })),
    assets: all(
      projectId
        ? `SELECT * FROM survey_assets WHERE project_id=? AND import_id=(SELECT MAX(id) FROM survey_imports WHERE project_id=?) ORDER BY code`
        : `SELECT * FROM survey_assets ORDER BY code`,
      ...(projectId ? [projectId, projectId] : []),
    ),
    hiddenWorkChecks: projectId
      ? all("SELECT * FROM hidden_work_checks WHERE project_id=?", projectId)
      : all("SELECT * FROM hidden_work_checks"),
    segments: (
      projectId
        ? all(
            `SELECT * FROM survey_segments WHERE project_id=? AND import_id=(SELECT MAX(id) FROM survey_imports WHERE project_id=?) ORDER BY from_code,to_code`,
            projectId,
            projectId,
          )
        : all("SELECT * FROM survey_segments ORDER BY from_code,to_code")
    ).map((segment) => ({
      ...segment,
      geojson: JSON.parse(segment.geojson),
      suggestedItem: suggestEstimateItem(estimateItems, segment),
      executed_at: executedRows.find(
        (row) =>
          row.segment_id === segment.id ||
          (row.from_code === segment.from_code &&
            row.to_code === segment.to_code),
      )?.created_at,
    })),
    executedSegments: projectId
      ? all(
          "SELECT * FROM executed_segments WHERE project_id=? ORDER BY id DESC",
          projectId,
        ).map((segment) => ({
          ...segment,
          geojson: segment.geojson ? JSON.parse(segment.geojson) : null,
        }))
      : all("SELECT * FROM executed_segments ORDER BY id DESC").map(
          (segment) => ({
            ...segment,
            geojson: segment.geojson ? JSON.parse(segment.geojson) : null,
          }),
        ),
    duplicates: duplicateCodes(
      projectId
        ? all(
            `SELECT * FROM survey_assets WHERE project_id=? AND import_id=(SELECT MAX(id) FROM survey_imports WHERE project_id=?)`,
            projectId,
            projectId,
          )
        : all("SELECT * FROM survey_assets"),
    ),
    packages: all(
      `SELECT * FROM asbuilt_packages${where} ORDER BY id DESC`,
      ...params,
    ),
    rules: projectId
      ? row("SELECT * FROM validation_rules WHERE project_id=?", projectId)
      : all("SELECT * FROM validation_rules"),
    attachments: projectId
      ? all(
          "SELECT * FROM attachments WHERE project_id=? ORDER BY id DESC",
          projectId,
        )
      : all("SELECT * FROM attachments ORDER BY id DESC LIMIT 200"),
    chains: (() => {
      const segs = projectId
        ? all(
            `SELECT * FROM survey_segments WHERE project_id=? AND import_id=(SELECT MAX(id) FROM survey_imports WHERE project_id=?)`,
            projectId,
            projectId,
          )
        : [];
      const assetRows = projectId
        ? all(
            `SELECT * FROM survey_assets WHERE project_id=? AND import_id=(SELECT MAX(id) FROM survey_imports WHERE project_id=?)`,
            projectId,
            projectId,
          )
        : [];
      const byId = new Map(assetRows.map((asset) => [asset.id, asset]));
      return profileChains(segs).map((chain) =>
        chain.map((node) => {
          const asset = byId.get(node.id);
          return {
            ...node,
            measured: asset?.measured_z ?? null,
            cover: asset?.cover_elevation ?? null,
          };
        }),
      );
    })(),
    conflicts: projectId
      ? all(
          "SELECT * FROM utility_conflicts WHERE project_id=? ORDER BY id DESC",
          projectId,
        )
      : all("SELECT * FROM utility_conflicts ORDER BY id DESC"),
    sections: projectId
      ? all(
          "SELECT * FROM trench_sections WHERE project_id=? ORDER BY id DESC",
          projectId,
        ).map((row) => ({
          ...row,
          points: row.points_json ? JSON.parse(row.points_json) : [],
        }))
      : all("SELECT * FROM trench_sections ORDER BY id DESC LIMIT 50").map(
          (row) => ({
            ...row,
            points: row.points_json ? JSON.parse(row.points_json) : [],
          }),
        ),
  };
}
app.get("/api/topo", (req, res) => res.json(topoState(req.query.projectId)));
app.post("/api/topo/elevations", (req, res, next) => {
  try {
    const { projectId, rows = [] } = req.body;
    const result = applyElevationRows(db, projectId, rows);
    audit(
      "survey_profile",
      0,
      "imported",
      `${result.updated} cămine actualizate, ${result.calculated || 0} pante calculate`,
    );
    res.json({ ...result, ...topoState(projectId) });
  } catch (error) {
    next(error);
  }
});
app.post("/api/topo/profile", upload.single("file"), async (req, res, next) => {
  try {
    if (!req.file)
      return res.status(400).json({ error: "Încarcă un fișier de profil." });
    const projectId = req.body.projectId;
    const parsed = await parseProfileFile(req.file);
    if (!parsed.rows.length)
      return res.status(400).json({
        error:
          "Nu am găsit cote CT/CR asociate explicit căminelor. Nu inventez valori.",
      });
    const result = applyElevationRows(db, projectId, parsed.rows);
    db.prepare(
      "INSERT INTO survey_profiles(project_id,import_id,name,format,matched_count,unmatched,created_at) VALUES(?,?,?,?,?,?,?)",
    ).run(
      projectId,
      result.importId || null,
      parsed.name,
      parsed.format,
      result.updated,
      JSON.stringify(result.unmatched || []),
      now(),
    );
    audit(
      "survey_profile",
      0,
      "imported",
      `${result.updated} cote din ${parsed.format.toUpperCase()}`,
    );
    res.json({
      format: parsed.format,
      parsed: parsed.rows.length,
      ...result,
      ...topoState(projectId),
    });
  } catch (error) {
    next(error);
  }
});
app.post("/api/topo/rebuild", (req, res, next) => {
  try {
    const projectId = req.body.projectId;
    const summary = rebuildLatestTopology(projectId);
    if (!summary)
      return res.status(400).json({ error: "Nu există import DXF pentru proiect." });
    audit(
      "survey_network",
      0,
      "rebuilt",
      `${summary.segments} tronsoane din ${summary.assets} cămine`,
    );
    res.json({ rebuilt: summary, ...topoState(projectId) });
  } catch (error) {
    next(error);
  }
});
app.post("/api/topo/executed", (req, res, next) => {
  try {
    const b = req.body;
    let segment = b.segmentId
      ? row("SELECT * FROM survey_segments WHERE id=?", b.segmentId)
      : null;
    if (!segment && b.fromCode && b.toCode) {
      segment = row(
        `SELECT * FROM survey_segments WHERE project_id=? AND ((from_code=? AND to_code=?) OR (from_code=? AND to_code=?)) ORDER BY id DESC`,
        b.projectId,
        b.fromCode,
        b.toCode,
        b.toCode,
        b.fromCode,
      );
    }
    if (!segment && b.fromCode && b.toCode && b.projectId) {
      const from = row(
        `SELECT * FROM survey_assets WHERE project_id=? AND UPPER(code)=UPPER(?) ORDER BY id LIMIT 1`,
        b.projectId,
        b.fromCode,
      );
      const to = row(
        `SELECT * FROM survey_assets WHERE project_id=? AND UPPER(code)=UPPER(?) ORDER BY id LIMIT 1`,
        b.projectId,
        b.toCode,
      );
      if (from && to) {
        const length = Math.hypot(from.x - to.x, from.y - to.y);
        const geojson = JSON.stringify({
          type: "Feature",
          properties: {
            from: from.code,
            to: to.code,
            kind: "segment",
            role: "executed",
          },
          geometry: {
            type: "LineString",
            coordinates: [
              [from.lon, from.lat],
              [to.lon, to.lat],
            ],
          },
        });
        const latest = row(
          "SELECT MAX(id) id FROM survey_imports WHERE project_id=?",
          b.projectId,
        );
        const createdSeg = db
          .prepare(
            `INSERT INTO survey_segments(import_id,project_id,name,layer,category,from_asset_id,to_asset_id,from_code,to_code,length_m,status,geojson,source)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            latest?.id || null,
            b.projectId,
            `${from.code} → ${to.code}`,
            "executat teren",
            "menajera",
            from.id,
            to.id,
            from.code,
            to.code,
            length,
            "executed",
            geojson,
            "Desenat din Site Live",
          );
        segment = row(
          "SELECT * FROM survey_segments WHERE id=?",
          createdSeg.lastInsertRowid,
        );
      }
    }
    if (!segment)
      return res.status(400).json({ error: "Selectează un tronson existent." });
    const created = now();
    // Fără articol ales explicit, tronsonul se așază singur pe articolul de
    // deviz potrivit după DN/material, ca să intre în situația de lucrări.
    let estimateItemId = b.estimateItemId || null;
    let unitPrice = 0;
    if (!estimateItemId) {
      const items = estimateItemsFor(segment.project_id, { includePlan: true });
      const match = matchEstimateItem(items, {
        kind: "pipe",
        unit: "ml",
        dn: segment.dn,
        material: segment.material,
        category: segment.category,
        description: segment.category === "racord" ? "racord" : "",
      });
      if (match) {
        estimateItemId = match.item.id;
        unitPrice = match.item.unit_price || 0;
      }
    } else unitPrice = row("SELECT unit_price FROM estimate_items WHERE id=?", estimateItemId)?.unit_price || 0;
    db.prepare("UPDATE survey_segments SET status=? WHERE id=?").run(
      ["in_progress", "executed", "validated"].includes(b.status)
        ? b.status
        : "executed",
      segment.id,
    );
    const geojson = b.coordinates
      ? JSON.stringify({
          type: "Feature",
          properties: {
            from: segment.from_code,
            to: segment.to_code,
            kind: "segment",
            role: "executed",
            category: segment.category,
          },
          geometry: { type: "LineString", coordinates: b.coordinates },
        })
      : segment.geojson;
    const id = db
      .prepare(
        `INSERT INTO executed_segments(project_id,segment_id,log_id,estimate_item_id,from_asset_id,to_asset_id,from_code,to_code,length_m,quantity,unit,value,geojson,status,created_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        segment.project_id,
        segment.id,
        b.logId || null,
        estimateItemId,
        segment.from_asset_id,
        segment.to_asset_id,
        segment.from_code,
        segment.to_code,
        segment.length_m,
        b.quantity ?? segment.length_m,
        b.unit || "ml",
        b.value || (b.quantity ?? segment.length_m) * unitPrice,
        typeof geojson === "string" ? geojson : JSON.stringify(geojson),
        "executed",
        created,
      ).lastInsertRowid;
    audit("executed_segment", id, "created", `${segment.from_code} → ${segment.to_code}`);
    res.status(201).json({ id, ...topoState(segment.project_id) });
  } catch (error) {
    next(error);
  }
});
app.post("/api/topo/segments/:id/status", (req, res, next) => {
  try {
    const segment = row("SELECT * FROM survey_segments WHERE id=?", req.params.id);
    if (!segment) return res.sendStatus(404);
    const status = [
      "planned",
      "in_progress",
      "executed",
      "validated",
    ].includes(req.body.status)
      ? req.body.status
      : "planned";
    db.prepare("UPDATE survey_segments SET status=? WHERE id=?").run(
      status,
      segment.id,
    );
    audit("survey_segment", segment.id, "status_changed", status);
    res.json(topoState(segment.project_id));
  } catch (error) {
    next(error);
  }
});
// Lanțul de dovezi pentru lucrări ascunse: fiecare pas bifat trebuie să aibă
// o fotografie proprie (cu GPS și autor). Ce nu e dovedit înainte de
// astupare nu există la recepție.
const HIDDEN_STEPS = {
  excavation: { column: "excavation", label: "Săpătură și strat suport" },
  pipeLaid: { column: "pipe_laid", label: "Pozare conductă" },
  backfill: { column: "backfill", label: "Compactare învelire" },
  final: { column: "photos", label: "Fotografie finală" },
};
function evidenceChain(projectId, assetCode) {
  const photos = all(
    "SELECT * FROM attachments WHERE project_id=? AND asset_code=? AND kind='photo' ORDER BY id",
    projectId,
    assetCode,
  );
  const signatures = all(
    "SELECT * FROM signatures WHERE project_id=? AND asset_code=? ORDER BY id",
    projectId,
    assetCode,
  );
  const checks = row(
    "SELECT * FROM hidden_work_checks WHERE project_id=? AND asset_code=?",
    projectId,
    assetCode,
  );
  const steps = Object.entries(HIDDEN_STEPS).map(([key, meta]) => {
    const proof = photos.filter((p) => p.step === key);
    return {
      key,
      label: meta.label,
      checked: !!checks?.[meta.column],
      proof: proof.map((p) => ({
        id: p.id,
        file: path.basename(p.file_path || ""),
        url: publicFile(p.file_path),
        at: p.created_at,
        by: p.by_name || "",
        lat: p.lat,
        lon: p.lon,
      })),
    };
  });
  return { steps, photos, signatures, checks };
}
app.get("/api/topo/assets/:id/evidence", (req, res, next) => {
  try {
    const asset = row("SELECT * FROM survey_assets WHERE id=?", req.params.id);
    if (!asset) return res.sendStatus(404);
    res.json(evidenceChain(asset.project_id, asset.code));
  } catch (error) {
    next(error);
  }
});
app.post("/api/topo/hidden-work", (req, res, next) => {
  try {
    const b = req.body;
    const previous = row(
      "SELECT * FROM hidden_work_checks WHERE project_id=? AND asset_code=?",
      b.projectId,
      b.assetCode,
    );
    const chain = evidenceChain(b.projectId, b.assetCode);
    const office = req.user?.role === "office" && b.force;
    for (const [key, meta] of Object.entries(HIDDEN_STEPS)) {
      if (key === "final") continue;
      const wanted = !!b[key];
      const had = !!previous?.[meta.column];
      const proof = chain.steps.find((s) => s.key === key)?.proof || [];
      if (wanted && !had && !proof.length && !office)
        return res.status(400).json({
          error: `„${meta.label}” se bifează doar cu fotografie de pe teren. Fă poza pasului, apoi bifa.`,
          missingStep: key,
        });
    }
    db.prepare(
      `INSERT INTO hidden_work_checks(project_id,asset_code,excavation,pipe_laid,backfill,photos,updated_at)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(project_id,asset_code) DO UPDATE SET excavation=excluded.excavation,pipe_laid=excluded.pipe_laid,backfill=excluded.backfill,photos=excluded.photos,updated_at=excluded.updated_at`,
    ).run(
      b.projectId,
      b.assetCode,
      b.excavation ? 1 : 0,
      b.pipeLaid ? 1 : 0,
      b.backfill ? 1 : 0,
      b.photos ? 1 : 0,
      now(),
    );
    res.json(topoState(b.projectId));
  } catch (error) {
    next(error);
  }
});
app.post("/api/topo/assets/:id/rename", (req, res, next) => {
  try {
    const asset = row("SELECT * FROM survey_assets WHERE id=?", req.params.id);
    if (!asset) return res.sendStatus(404);
    const code = String(req.body.code || "")
      .trim()
      .toUpperCase()
      .replace(/\s+/g, "");
    if (!/^[A-ZĂÂÎȘȚ][A-Z0-9ĂÂÎȘȚ.\-]{0,23}$/.test(code))
      return res.status(400).json({ error: "Indicativ invalid (ex. CP14, CM3, GS12)." });
    const clash = row(
      "SELECT id FROM survey_assets WHERE project_id=? AND UPPER(code)=? AND id!=?",
      asset.project_id,
      code,
      asset.id,
    );
    if (clash)
      return res.status(409).json({ error: `Indicativul ${code} există deja pe alt obiect.` });
    db.prepare(
      "INSERT INTO asset_overrides(project_id,x,y,code,asset_type,created_at) VALUES(?,?,?,?,?,?)",
    ).run(asset.project_id, asset.x, asset.y, code, typeForCode(code), now());
    audit("survey_asset", asset.id, "renamed", `${asset.code} → ${code}`);
    rebuildLatestTopology(asset.project_id);
    res.json(topoState(asset.project_id));
  } catch (error) {
    next(error);
  }
});
app.post("/api/topo/assets/:id/status", (req, res, next) => {
  try {
    const asset = row("SELECT * FROM survey_assets WHERE id=?", req.params.id);
    if (!asset) return res.sendStatus(404);
    const status = [
      "from_dxf",
      "in_progress",
      "executed",
      "validated",
    ].includes(req.body.status)
      ? req.body.status
      : "from_dxf";
    db.prepare("UPDATE survey_assets SET status=? WHERE id=?").run(
      status,
      asset.id,
    );
    audit("survey_asset", asset.id, "status_changed", status);
    res.json(topoState(asset.project_id));
  } catch (error) {
    next(error);
  }
});
function normalizePoint(raw, projectId, importId, sourceCrs = "EPSG:3844") {
  const latWgs = Number(raw.b ?? raw.B ?? raw.lat ?? raw.latitude);
  const lonWgs = Number(raw.l ?? raw.L ?? raw.lon ?? raw.lng ?? raw.longitude);
  let x = Number(
      raw.x ??
        raw.X ??
        raw.est ??
        raw.E ??
        raw.e ??
        raw.east ??
        raw.easting ??
        raw["grid e"],
    ),
    y = Number(
      raw.y ??
        raw.Y ??
        raw.nord ??
        raw.N ??
        raw.n ??
        raw.north ??
        raw.northing ??
        raw["grid n"],
    ),
    z = Number(
      raw.z ??
        raw.Z ??
        raw.cota ??
        raw.elevation ??
        raw.h ??
        raw.H ??
        raw.u ??
        raw.U ??
        raw.height,
    ),
    lon,
    lat,
    warning = "";
  if (
    Number.isFinite(latWgs) &&
    Number.isFinite(lonWgs) &&
    latWgs >= 43 &&
    latWgs <= 49 &&
    lonWgs >= 19 &&
    lonWgs <= 31 &&
    (!Number.isFinite(x) || !Number.isFinite(y))
  ) {
    lon = lonWgs;
    lat = latWgs;
    [x, y] = proj4("EPSG:4326", "EPSG:3844", [lon, lat]);
  } else if (sourceCrs === "EPSG:4326") {
    lon = x;
    lat = y;
    [x, y] = proj4("EPSG:4326", "EPSG:3844", [lon, lat]);
  } else [lon, lat] = proj4("EPSG:3844", "EPSG:4326", [x, y]);
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw Error("Coordonate X/Y invalide");
  if (
    sourceCrs === "EPSG:3844" &&
    (x < 100000 || x > 900000 || y < 100000 || y > 900000)
  )
    warning = "Coordonate în afara domeniului Stereo 70";
  if (lat < 43 || lat > 49 || lon < 19 || lon > 31)
    warning = warning || "Punct în afara României";
  const dx = Number(raw.design_x ?? raw.x_proiectat),
    dy = Number(raw.design_y ?? raw.y_proiectat),
    dz = Number(raw.design_z ?? raw.z_proiectat),
    dxy =
      Number.isFinite(dx) && Number.isFinite(dy)
        ? Math.hypot(x - dx, y - dy)
        : null,
    dzv = Number.isFinite(z) && Number.isFinite(dz) ? Math.abs(z - dz) : null,
    rule = row(
      "SELECT * FROM validation_rules WHERE project_id=?",
      projectId,
    ) || { tolerance_xy: 0.1, tolerance_z: 0.05 };
  if (dxy != null && dxy > rule.tolerance_xy)
    warning = `Abatere planimetrică ${(dxy * 100).toFixed(0)} cm`;
  else if (dzv != null && dzv > rule.tolerance_z)
    warning = `Abatere cotă ${(dzv * 100).toFixed(0)} cm`;
  return {
    clientId: String(raw.client_id || raw.id || crypto.randomUUID()),
    importId,
    projectId,
    code: String(
      raw.code ??
        raw.cod ??
        raw.point_code ??
        raw.name ??
        raw["point name"] ??
        raw.punct ??
        raw["name of points"] ??
        "P-" + Date.now(),
    ),
    type: String(
      raw.type ??
        raw.tip ??
        raw.object_type ??
        raw.description ??
        raw.desc ??
        raw.cod ??
        "Punct topo",
    ),
    section: String(raw.section ?? raw.tronson ?? ""),
    x,
    y,
    z: Number.isFinite(z) ? z : null,
    lon,
    lat,
    dx: Number.isFinite(dx) ? dx : null,
    dy: Number.isFinite(dy) ? dy : null,
    dz: Number.isFinite(dz) ? dz : null,
    dxy,
    dzv,
    status: warning ? "to_review" : "validated",
    warning,
    notes: String(raw.notes ?? raw.observatii ?? ""),
  };
}
function savePoint(p) {
  const near = row(
    "SELECT id FROM survey_points WHERE project_id=? AND ABS(x-?)<.03 AND ABS(y-?)<.03",
    p.projectId,
    p.x,
    p.y,
  );
  if (near)
    ((p.warning = p.warning || `Posibil duplicat cu punctul #${near.id}`),
      (p.status = "to_review"));
  return db
    .prepare(
      `INSERT OR IGNORE INTO survey_points(client_id,import_id,project_id,point_code,object_type,section,x,y,z,lon,lat,design_x,design_y,design_z,deviation_xy,deviation_z,status,warning,notes,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      p.clientId,
      p.importId,
      p.projectId,
      p.code,
      p.type,
      p.section,
      p.x,
      p.y,
      p.z,
      p.lon,
      p.lat,
      p.dx,
      p.dy,
      p.dz,
      p.dxy,
      p.dzv,
      p.status,
      p.warning,
      p.notes,
      now(),
    ).lastInsertRowid;
}
async function parseTopoFile(file, format) {
  if (["xlsx", "xls"].includes(format)) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file.buffer);
    const ws = wb.worksheets[0],
      headers = {};
    ws.getRow(1).eachCell(
      (c, i) => (headers[String(c.value).trim().toLowerCase()] = i),
    );
    const result = [];
    for (let n = 2; n <= ws.rowCount; n++) {
      const r = ws.getRow(n),
        o = {};
      for (const [k, i] of Object.entries(headers)) o[k] = r.getCell(i).value;
      if (Object.values(o).some(Boolean)) result.push(o);
    }
    return { points: result, geometries: [], assets: [] };
  }
  if (format === "csv") {
    const lines = file.buffer.toString("utf8").trim().split(/\r?\n/),
      sep = lines[0].includes(";") ? ";" : ",",
      h = lines
        .shift()
        .split(sep)
        .map((x) => x.trim().toLowerCase());
    return {
      points: lines.map((line) =>
        Object.fromEntries(line.split(sep).map((v, i) => [h[i], v.trim()])),
      ),
      geometries: [],
      assets: [],
    };
  }
  if (format === "dat" || format === "txt") {
    const lines = file.buffer
      .toString("utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (!lines.length) return { points: [], geometries: [], assets: [] };
    const headerish = /name|punct|cod|north|east|[nezxy]/i.test(lines[0]);
    if (headerish && (lines[0].includes(",") || lines[0].includes(";"))) {
      const sep = lines[0].includes(";") ? ";" : ",";
      const h = lines
        .shift()
        .split(sep)
        .map((x) => x.trim().toLowerCase());
      return {
        points: lines.map((line) =>
          Object.fromEntries(line.split(sep).map((v, i) => [h[i], v.trim()])),
        ),
        geometries: [],
        assets: [],
      };
    }
    const points = [];
    for (const line of lines) {
      const parts = line.split(/[,\s;]+/).filter(Boolean);
      const nums = parts
        .map((part, index) => ({ part, index, n: Number(part.replace(",", ".")) }))
        .filter((item) => Number.isFinite(item.n) && Math.abs(item.n) > 1);
      if (nums.length < 2) continue;
      const code =
        parts.find((part) => /^(CM|CP|[A-Z]{1,6})\d/i.test(part)) ||
        parts[0];
      const north = nums.find((item) => item.n > 100000 && item.n < 800000);
      const east = nums.find(
        (item) => item !== north && item.n > 100000 && item.n < 900000,
      );
      points.push({
        code,
        n: north?.n ?? nums[0].n,
        e: east?.n ?? nums[1]?.n,
        z: nums[2]?.n,
        type: "Punct Hi-Target",
      });
    }
    return { points, geometries: [], assets: [] };
  }
  if (format === "xml") {
    const parsed = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: "",
    }).parse(file.buffer.toString("utf8"));
    const blob = JSON.stringify(parsed);
    const cgPoints = [
      ...blob.matchAll(
        /"cgPoint"[^[]*\[(?:[^\]]*)\]|"name":"([^"]+)".*?"coordinates":"([^"]+)"/gi,
      ),
    ];
    const points = [];
    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      if (node.cgPoint) {
        const list = Array.isArray(node.cgPoint) ? node.cgPoint : [node.cgPoint];
        for (const point of list) {
          const coords = String(point["#text"] || point.coordinates || "")
            .trim()
            .split(/\s+/)
            .map(Number);
          if (coords.length >= 2)
            points.push({
              code: point.name || point.pntRef || `HT-${points.length + 1}`,
              y: coords[0],
              x: coords[1],
              z: coords[2],
              type: "Punct LandXML / Hi-Target",
            });
        }
      }
      for (const value of Object.values(node)) {
        if (value && typeof value === "object") walk(value);
      }
    };
    walk(parsed);
    if (!points.length) {
      for (const match of blob.matchAll(
        /"name":"([^"]+)".{0,80}"([0-9.]+)[ ,]+([0-9.]+)[ ,]+([0-9.]+)"/g,
      ))
        points.push({
          code: match[1],
          y: Number(match[2]),
          x: Number(match[3]),
          z: Number(match[4]),
          type: "Punct LandXML",
        });
    }
    return { points, geometries: [], assets: [] };
  }
  if (format === "geojson" || format === "json") {
    const gj = JSON.parse(file.buffer.toString("utf8")),
      features = gj.type === "FeatureCollection" ? gj.features : [gj];
    const points = [],
      geometries = [];
    for (const f of features) {
      if (f.geometry?.type === "Point")
        points.push({
          ...f.properties,
          x: f.geometry.coordinates[0],
          y: f.geometry.coordinates[1],
        });
      else geometries.push(f);
    }
    return { points, geometries, assets: [] };
  }
  if (format === "kml") {
    const parsed = new XMLParser({ ignoreAttributes: false }).parse(
        file.buffer.toString("utf8"),
      ),
      text = JSON.stringify(parsed),
      coords = [...text.matchAll(/"coordinates":"([^"]+)"/g)];
    const features = coords.map((m, i) => ({
      type: "Feature",
      properties: { name: `KML ${i + 1}` },
      geometry: {
        type: m[1].trim().split(/\s+/).length > 1 ? "LineString" : "Point",
        coordinates: m[1]
          .trim()
          .split(/\s+/)
          .map((c) => c.split(",").slice(0, 2).map(Number)),
      },
    }));
    return { points: [], geometries: features, assets: [] };
  }
  if (format === "dxf") {
    const dxf = new DxfParser().parseSync(file.buffer.toString("utf8")),
      features = [],
      assets = [],
      min = dxf.header?.$EXTMIN,
      max = dxf.header?.$EXTMAX,
      usefulLayer =
        /(canal|apa|drum|topo|axe|san|ptcd|menaj|pluvial|aliniament|gaz|gas|electri|telecom|cablu|fiber|fibre)/i,
      inDrawing = (v) =>
        !min ||
        !max ||
        (v.x >= min.x - 25 &&
          v.x <= max.x + 25 &&
          v.y >= min.y - 25 &&
          v.y <= max.y + 25);
    for (const e of dxf.entities || []) {
      const vertices = (e.vertices || []).filter(inDrawing);
      if (
        ["LINE", "LWPOLYLINE", "POLYLINE"].includes(e.type) &&
        usefulLayer.test(e.layer || "") &&
        vertices.length >= 2
      )
        features.push({
          type: "Feature",
          properties: {
            layer: e.layer || "DXF",
            source: file.originalname,
          },
          geometry: {
            type: "LineString",
            coordinates: vertices.map((v) => [v.x, v.y]),
          },
        });
    }
    const extracted = extractDxfPlan(file.buffer);
    return {
      points: [],
      geometries: features,
      assets: extracted.assets,
      dxfMeta: extracted,
    };
  }
  return { points: [], geometries: [], assets: [] };
}
app.post("/api/topo/import", upload.single("file"), async (req, res, next) => {
  try {
    const projectId = req.body.projectId,
      ext = path.extname(req.file.originalname).slice(1).toLowerCase(),
      sourceCrs = req.body.sourceCrs || "EPSG:3844",
      uploads = path.join(dataDir, "uploads");
    fs.mkdirSync(uploads, { recursive: true });
    const safe = `${Date.now()}-${req.file.originalname.replace(/[^\w.-]+/g, "_")}`,
      saved = path.join(uploads, safe);
    fs.writeFileSync(saved, req.file.buffer);
    const version =
        row(
          "SELECT COALESCE(MAX(version),0)+1 v FROM survey_imports WHERE project_id=? AND name=?",
          projectId,
          req.file.originalname,
        )?.v || 1,
      imp = db
        .prepare(
          "INSERT INTO survey_imports(project_id,name,format,source_crs,version,file_path,created_at) VALUES(?,?,?,?,?,?,?)",
        )
        .run(
          projectId,
          req.file.originalname,
          ext,
          sourceCrs,
          version,
          saved,
          now(),
        );
    let count = 0,
      warnings = 0;
    const parsed = await parseTopoFile(req.file, ext);
    for (const raw of parsed.points) {
      const p = normalizePoint(raw, projectId, imp.lastInsertRowid, sourceCrs);
      if (p.warning) warnings++;
      if (savePoint(p)) count++;
    }
    for (const f of parsed.geometries) {
      let geometry = f.geometry;
      if (sourceCrs === "EPSG:3844" && geometry?.coordinates) {
        const convert = (c) =>
          typeof c[0] === "number"
            ? proj4("EPSG:3844", "EPSG:4326", c)
            : c.map(convert);
        geometry = { ...geometry, coordinates: convert(geometry.coordinates) };
      }
      db.prepare(
        "INSERT INTO survey_geometries(import_id,project_id,name,geometry_type,geojson) VALUES(?,?,?,?,?)",
      ).run(
        imp.lastInsertRowid,
        projectId,
        f.properties?.name || f.properties?.layer || req.file.originalname,
        geometry.type,
        JSON.stringify({ ...f, geometry }),
      );
    }
    persistPlanAssets(imp.lastInsertRowid, projectId, parsed.assets || []);
    const network =
      ext === "dxf"
        ? buildNetworkTopology({
            db,
            proj4,
            projectId,
            importId: imp.lastInsertRowid,
            now,
            pipeNotes: parsed.dxfMeta?.pipeNotes || [],
          })
        : { segments: 0 };
    const alarms =
      ext === "dxf"
        ? { alarms: [], applied: 0 }
        : raiseSlopeAlarms(db, projectId, now);
    const clashes =
      ext === "dxf"
        ? detectUtilityConflicts(db, proj4, projectId, now)
        : { conflicts: [] };
    for (const alarm of alarms.alarms || [])
      notify(db, now, "Alarmă pantă / cotă", alarm.reason, "Issues / Claims");
    for (const clash of clashes.conflicts || [])
      notify(
        db,
        now,
        `Interferență ${clash.type}`,
        `${clash.distance.toFixed(2)} m`,
        "Issues / Claims",
      );
    const labelConflicts = parsed.dxfMeta?.labelConflicts || [];
    for (const conflict of labelConflicts)
      notify(
        db,
        now,
        "Indicativ ambiguu în DXF",
        `${conflict.codes.join(" / ")} — etichete suprapuse pe același cămin în plan; codul nu a fost asignat automat, completează manual.`,
        "Topo & As-Built",
      );
    audit(
      "survey_import",
      imp.lastInsertRowid,
      "imported",
      `${count} puncte, ${parsed.geometries.length} geometrii, ${(parsed.assets || []).length} obiecte DXF, ${network.segments} tronsoane, ${alarms.alarms?.length || 0} alarme`,
    );
    res.status(201).json({
      id: imp.lastInsertRowid,
      importedPoints: count,
      importedGeometries: parsed.geometries.length,
      importedAssets: (parsed.assets || []).length,
      importedSegments: network.segments,
      slopeAlarms: alarms.alarms || [],
      utilityConflicts: clashes.conflicts || [],
      labelConflicts,
      warnings,
      ...topoState(projectId),
    });
  } catch (e) {
    next(e);
  }
});
app.post("/api/topo/points", (req, res, next) => {
  try {
    const p = normalizePoint(
        req.body,
        req.body.projectId,
        null,
        req.body.sourceCrs || "EPSG:4326",
      ),
      id = savePoint(p);
    audit("survey_point", id, "captured_offline", p.code);
    res.status(201).json({ id, ...topoState(req.body.projectId) });
  } catch (e) {
    next(e);
  }
});
// As-built din teren: poziția GPS și cotele măsurate (capac / radier) pe un
// cămin, cu abaterile față de proiect calculate pe loc. Peste toleranță →
// problemă deschisă automat, nu surpriză la recepție.
app.post("/api/topo/asbuilt", (req, res, next) => {
  try {
    const b = req.body || {};
    const asset = row("SELECT * FROM survey_assets WHERE id=?", b.assetId);
    if (!asset) return res.status(404).json({ error: "Obiectul nu există." });
    const cover = Number.isFinite(Number(b.cover)) && b.cover !== "" && b.cover != null ? Number(b.cover) : null;
    const invert = Number.isFinite(Number(b.invert)) && b.invert !== "" && b.invert != null ? Number(b.invert) : null;
    const lat = Number(b.lat),
      lon = Number(b.lon);
    const hasFix = Number.isFinite(lat) && Number.isFinite(lon);
    if (cover == null && invert == null && !hasFix)
      return res.status(400).json({ error: "Introdu cel puțin o cotă măsurată sau o poziție GPS." });
    const rules = row("SELECT * FROM validation_rules WHERE project_id=?", asset.project_id) || {
      tolerance_xy: 0.1,
      tolerance_z: 0.05,
    };
    const deviations = {};
    if (hasFix) {
      const [x, y] = proj4("EPSG:4326", "EPSG:3844", [lon, lat]);
      deviations.xy = Math.round(Math.hypot(x - asset.x, y - asset.y) * 100) / 100;
      deviations.acc = Number(b.acc) || null;
    }
    if (cover != null && asset.cover_elevation != null)
      deviations.cover = Math.round((cover - asset.cover_elevation) * 1000) / 1000;
    if (invert != null && asset.invert_elevation != null)
      deviations.invert = Math.round((invert - asset.invert_elevation) * 1000) / 1000;
    db.prepare(
      `UPDATE survey_assets SET measured_cover=COALESCE(?,measured_cover),measured_invert=COALESCE(?,measured_invert),measured_z=COALESCE(?,measured_z),measured_lat=COALESCE(?,measured_lat),measured_lon=COALESCE(?,measured_lon),measured_acc=COALESCE(?,measured_acc),measured_at=?,measured_by=? WHERE id=?`,
    ).run(
      cover,
      invert,
      invert,
      hasFix ? lat : null,
      hasFix ? lon : null,
      hasFix ? Number(b.acc) || null : null,
      now(),
      req.user?.name || null,
      asset.id,
    );
    if (hasFix) {
      for (const [label, z] of [
        ["capac", cover],
        ["radier", invert],
      ]) {
        if (z == null) continue;
        const p = normalizePoint(
          {
            lon,
            lat,
            z,
            code: asset.code,
            type: `As-built ${label}`,
            notes: `${label} măsurat în teren${req.user?.name ? ` de ${req.user.name}` : ""} · GPS ±${Math.round(Number(b.acc) || 0)} m`,
            design_z: label === "capac" ? asset.cover_elevation : asset.invert_elevation,
          },
          asset.project_id,
          null,
          "EPSG:4326",
        );
        savePoint(p);
      }
    }
    const alarms = [];
    if (deviations.invert != null && Math.abs(deviations.invert) > (rules.tolerance_z ?? 0.05))
      alarms.push(`Radier măsurat ${invert.toFixed(2)} față de ${asset.invert_elevation.toFixed(2)} proiectat (Δ ${deviations.invert > 0 ? "+" : ""}${deviations.invert.toFixed(3)} m) la ${asset.code}`);
    if (deviations.cover != null && Math.abs(deviations.cover) > (rules.tolerance_z ?? 0.05))
      alarms.push(`Capac măsurat ${cover.toFixed(2)} față de ${asset.cover_elevation.toFixed(2)} proiectat (Δ ${deviations.cover > 0 ? "+" : ""}${deviations.cover.toFixed(3)} m) la ${asset.code}`);
    if (deviations.xy != null && deviations.xy > Math.max(rules.tolerance_xy ?? 0.1, (Number(b.acc) || 0) * 1.5, 1))
      alarms.push(`Poziție măsurată la ${deviations.xy.toFixed(2)} m de cea proiectată la ${asset.code} (GPS ±${Math.round(Number(b.acc) || 0)} m)`);
    for (const reason of alarms) {
      if (row("SELECT id FROM issues WHERE project_id=? AND title=? AND status!='Rezolvat'", asset.project_id, reason)) continue;
      const last = row("SELECT code FROM issues WHERE code LIKE 'INC-%' ORDER BY id DESC LIMIT 1");
      const n = last ? Number(String(last.code).replace(/\D/g, "")) + 1 : 50;
      db.prepare(
        "INSERT INTO issues(project_id,code,title,priority,status,asset_code,note,created_at) VALUES(?,?,?,?,?,?,?,?)",
      ).run(asset.project_id, `INC-${String(n).padStart(3, "0")}`, reason, "Critic", "Deschis", asset.code, "Abatere as-built măsurată în teren, peste toleranța proiectului.", now());
      notify(db, now, "Abatere as-built", reason, "Issues / Claims");
    }
    audit("survey_asset", asset.id, "asbuilt", JSON.stringify({ cover, invert, deviations }));
    res.status(201).json({ deviations, alarms, tolerance: rules, ...topoState(asset.project_id) });
  } catch (error) {
    next(error);
  }
});
app.post("/api/topo/points/:id/validate", (req, res) => {
  const p = row("SELECT * FROM survey_points WHERE id=?", req.params.id);
  if (!p) return res.sendStatus(404);
  db.prepare(
    "UPDATE survey_points SET status='validated',validated_at=?,warning='' WHERE id=?",
  ).run(now(), p.id);
  audit(
    "survey_point",
    p.id,
    "validated",
    req.body.reason || "Validat de administrator",
  );
  res.json({ ok: true });
});
app.post("/api/topo/sync", (req, res) => {
  const results = [];
  for (const op of req.body.operations || []) {
    if (row("SELECT id FROM sync_operations WHERE client_id=?", op.clientId)) {
      results.push({ clientId: op.clientId, status: "duplicate" });
      continue;
    }
    try {
      const p = normalizePoint(
          { ...op.payload, client_id: op.clientId },
          op.payload.projectId,
          null,
          op.payload.sourceCrs || "EPSG:4326",
        ),
        id = savePoint(p);
      db.prepare(
        "INSERT INTO sync_operations(client_id,operation,payload,status,created_at) VALUES(?,?,?,?,?)",
      ).run(
        op.clientId,
        "create_point",
        JSON.stringify(op.payload),
        "synced",
        now(),
      );
      results.push({ clientId: op.clientId, id, status: "synced" });
    } catch (e) {
      results.push({
        clientId: op.clientId,
        status: "error",
        error: e.message,
      });
    }
  }
  res.json({ results });
});
async function topoWorkbook(projectId) {
  const wb = new ExcelJS.Workbook(),
    ws = wb.addWorksheet("Registru coordonate"),
    points = all(
      "SELECT * FROM survey_points WHERE project_id=? ORDER BY section,point_code",
      projectId,
    );
  ws.columns = [
    ["Cod", "point_code", 15],
    ["Tip", "object_type", 18],
    ["Tronson", "section", 18],
    ["X Stereo 70", "x", 16],
    ["Y Stereo 70", "y", 16],
    ["Z", "z", 12],
    ["Longitudine", "lon", 16],
    ["Latitudine", "lat", 16],
    ["Abatere XY", "deviation_xy", 14],
    ["Abatere Z", "deviation_z", 14],
    ["Status", "status", 14],
    ["Observații", "warning", 30],
  ].map(([header, key, width]) => ({ header, key, width }));
  ws.addRows(points);
  ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  ws.getRow(1).fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF161F26" },
  };
  return Buffer.from(await wb.xlsx.writeBuffer());
}
function topoPdf(projectId, points) {
  return new Promise((resolve, reject) => {
    const chunks = [],
      doc = new PDFDocument({ size: "A4", margin: 42 });
    doc.font("Helvetica");
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc
      .font("Helvetica-Bold")
      .fontSize(18)
      .text("EXXO CONSTRUCT")
      .fontSize(14)
      .text("Registru As-Built")
      .font("Helvetica")
      .fontSize(9)
      .fillColor("#555")
      .text(`Proiect: ${projectId} · ${points.length} puncte`)
      .moveDown();
    for (const p of points)
      doc
        .fillColor(p.warning ? "#b33" : "#222")
        .fontSize(8)
        .text(
          `${p.point_code} | ${p.object_type} | X ${p.x.toFixed(3)} | Y ${p.y.toFixed(3)} | Z ${p.z?.toFixed(3) || "-"} | ${p.status}${p.warning ? " | " + p.warning : ""}`,
        )
        .moveDown(0.3);
    doc.end();
  });
}
app.get("/api/topo/package/:projectId.zip", async (req, res, next) => {
  try {
    const projectId = req.params.projectId,
      points = all(
        "SELECT * FROM survey_points WHERE project_id=? ORDER BY id",
        projectId,
      ),
      warnings = points.filter(
        (p) => p.warning || p.status !== "validated",
      ).length,
      id = db
        .prepare(
          "INSERT INTO asbuilt_packages(project_id,name,status,point_count,warning_count,created_at,closed_at) VALUES(?,?,?,?,?,?,?)",
        )
        .run(
          projectId,
          `Dosar As-Built ${projectId}`,
          "closed",
          points.length,
          warnings,
          now(),
          now(),
        ).lastInsertRowid,
      geo = {
        type: "FeatureCollection",
        features: points.map((p) => ({
          type: "Feature",
          properties: {
            code: p.point_code,
            type: p.object_type,
            z: p.z,
            status: p.status,
            warning: p.warning,
          },
          geometry: { type: "Point", coordinates: [p.lon, p.lat] },
        })),
      };
    res.set({
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="as-built-${projectId}-v${id}.zip"`,
    });
    const zip = archiver("zip", { zlib: { level: 9 } });
    zip.on("error", next);
    zip.pipe(res);
    zip.append(await topoWorkbook(projectId), {
      name: "01-registru-coordonate.xlsx",
    });
    zip.append(await topoPdf(projectId, points), {
      name: "02-registru-as-built.pdf",
    });
    zip.append(JSON.stringify(geo, null, 2), { name: "03-date-gis.geojson" });
    zip.append(
      JSON.stringify(
        {
          company: "SC Exxo Construct SRL",
          projectId,
          crsOfficial: "EPSG:3844",
          crsMap: "EPSG:4326",
          pointCount: points.length,
          warningCount: warnings,
          generatedAt: now(),
        },
        null,
        2,
      ),
      { name: "00-index-dosar.json" },
    );
    for (const f of all(
      "SELECT * FROM survey_imports WHERE project_id=?",
      projectId,
    ))
      if (f.file_path && fs.existsSync(f.file_path))
        zip.file(f.file_path, { name: `surse/${f.name}` });
    await zip.finalize();
    audit(
      "asbuilt_package",
      id,
      "closed",
      `${points.length} puncte, ${warnings} avertizări`,
    );
  } catch (e) {
    if (res.headersSent) return res.destroy(e);
    next(e);
  }
});
function publicFile(filePath) {
  if (!filePath) return "";
  const rel = path.relative(uploadsRoot, filePath).replaceAll("\\", "/");
  return "/files/" + rel;
}
app.get("/api/files/:kind/:name", (req, res, next) => {
  try {
    const target = path.join(uploadsRoot, req.params.kind, req.params.name);
    if (!target.startsWith(uploadsRoot) || !fs.existsSync(target))
      return res.sendStatus(404);
    res.sendFile(target);
  } catch (error) {
    next(error);
  }
});
app.post("/api/attachments", upload.array("files", 24), (req, res, next) => {
  try {
    const b = req.body;
    const saved = [];
    for (const file of req.files || []) {
      const dest = saveUpload(dataDir, file, "evidence");
      const assetCode =
        detectAssetCode(b.caption || b.assetCode || file.originalname) ||
        b.assetCode ||
        "";
      const id = db
        .prepare(
          `INSERT INTO attachments(project_id,entity_type,entity_id,asset_code,kind,file_path,mime,caption,lon,lat,created_at,step,by_name)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          b.projectId,
          b.entityType || "asset",
          b.entityId || assetCode || "",
          assetCode,
          b.kind || (file.mimetype?.startsWith("image/") ? "photo" : "file"),
          dest,
          file.mimetype || "",
          b.caption || file.originalname,
          Number(b.lon) || null,
          Number(b.lat) || null,
          now(),
          HIDDEN_STEPS[b.step] ? b.step : null,
          req.user?.name || null,
        ).lastInsertRowid;
      saved.push({ id, url: publicFile(dest), assetCode });
      if (assetCode) {
        const checks = row(
          "SELECT * FROM hidden_work_checks WHERE project_id=? AND asset_code=?",
          b.projectId,
          assetCode,
        );
        db.prepare(
          `INSERT INTO hidden_work_checks(project_id,asset_code,excavation,pipe_laid,backfill,photos,updated_at)
           VALUES(?,?,?,?,?,?,?) ON CONFLICT(project_id,asset_code) DO UPDATE SET photos=1,updated_at=excluded.updated_at`,
        ).run(
          b.projectId,
          assetCode,
          checks?.excavation || 0,
          checks?.pipe_laid || 0,
          checks?.backfill || 0,
          1,
          now(),
        );
      }
    }
    audit("attachment", saved[0]?.id || 0, "uploaded", `${saved.length} fișiere`);
    res.status(201).json({ saved, ...state(), ...topoState(b.projectId) });
  } catch (error) {
    next(error);
  }
});
app.post("/api/whatsapp/ingest", upload.array("files", 40), (req, res, next) => {
  try {
    const projectId = req.body.projectId || "corbii";
    const imported = [];
    for (const file of req.files || []) {
      const name = (file.originalname || "").toLowerCase();
      if (name.endsWith(".txt") || file.mimetype === "text/plain") {
        for (const message of parseWhatsAppText(file.buffer.toString("utf8"))) {
          const id = db
            .prepare(
              "INSERT INTO whatsapp_messages(project_id,sender,body,asset_code,created_at) VALUES(?,?,?,?,?)",
            )
            .run(
              projectId,
              message.sender,
              message.body,
              message.assetCode,
              now(),
            ).lastInsertRowid;
          imported.push({ id, ...message });
          if (message.body)
            indexDocument(
              db,
              id,
              projectId,
              `WhatsApp ${message.sender}`,
              message.body,
            );
        }
        continue;
      }
      const dest = saveUpload(dataDir, file, "whatsapp");
      const caption = req.body.caption || file.originalname;
      const assetCode = detectAssetCode(caption);
      const id = db
        .prepare(
          "INSERT INTO whatsapp_messages(project_id,sender,body,asset_code,media_path,created_at) VALUES(?,?,?,?,?,?)",
        )
        .run(
          projectId,
          req.body.sender || "WhatsApp",
          caption,
          assetCode,
          dest,
          now(),
        ).lastInsertRowid;
      db.prepare(
        `INSERT INTO attachments(project_id,entity_type,entity_id,asset_code,kind,file_path,mime,caption,created_at)
         VALUES(?,?,?,?,?,?,?,?,?)`,
      ).run(
        projectId,
        "whatsapp",
        String(id),
        assetCode,
        "photo",
        dest,
        file.mimetype || "",
        caption,
        now(),
      );
      imported.push({ id, assetCode, url: publicFile(dest) });
    }
    notify(
      db,
      now,
      "WhatsApp ingest",
      `${imported.length} mesaje/fișiere asociate.`,
      "Site Live",
    );
    res.status(201).json({ imported, ...state() });
  } catch (error) {
    next(error);
  }
});
app.post("/api/whatsapp/webhook", (req, res, next) => {
  try {
    const change =
      req.body?.entry?.[0]?.changes?.[0]?.value || req.body || {};
    const messages = change.messages || req.body.messages || [];
    const imported = [];
    for (const message of messages) {
      const body =
        message.text?.body || message.caption || message.type || "";
      const assetCode = detectAssetCode(body);
      const id = db
        .prepare(
          "INSERT INTO whatsapp_messages(project_id,sender,body,asset_code,created_at) VALUES(?,?,?,?,?)",
        )
        .run(
          req.body.projectId || "corbii",
          message.from || change.contacts?.[0]?.wa_id || "WhatsApp",
          body,
          assetCode,
          now(),
        ).lastInsertRowid;
      imported.push({ id, assetCode, body });
      if (body)
        indexDocument(
          db,
          id,
          req.body.projectId || "corbii",
          "WhatsApp",
          body,
        );
    }
    res.json({ imported });
  } catch (error) {
    next(error);
  }
});
app.post("/api/issues", (req, res, next) => {
  try {
    const b = req.body;
    const projectId =
      b.projectId || projectById(b.project)?.id || "corbii";
    const code = nextIssueCode(db);
    const id = db
      .prepare(
        "INSERT INTO issues(project_id,code,title,priority,status,asset_code,note,created_at) VALUES(?,?,?,?,?,?,?,?)",
      )
      .run(
        projectId,
        code,
        b.title,
        b.priority || "Ridicat",
        "Deschis",
        b.assetCode || detectAssetCode(b.title + " " + (b.note || "")),
        b.note || "",
        now(),
      ).lastInsertRowid;
    notify(db, now, code, b.title, "Issues / Claims");
    indexDocument(
      db,
      id,
      projectId,
      `${code} ${b.title}`,
      `${b.title} ${b.note || ""} ${b.assetCode || ""}`,
    );
    audit("issue", id, "created", b.title);
    res.status(201).json({ id, code, ...state() });
  } catch (error) {
    next(error);
  }
});
app.post("/api/issues/:id/status", (req, res, next) => {
  try {
    db.prepare("UPDATE issues SET status=? WHERE id=?").run(
      req.body.status || "În lucru",
      req.params.id,
    );
    res.json(state());
  } catch (error) {
    next(error);
  }
});
app.get("/api/issues/:id/note.pdf", (req, res, next) => {
  try {
    const issue = row("SELECT * FROM issues WHERE id=?", req.params.id);
    if (!issue) return res.sendStatus(404);
    writeSimplePdf(res, `${issue.code}.pdf`, "Notă de constatare", [
      `Cod: ${issue.code}`,
      `Proiect: ${projectById(issue.project_id).name}`,
      `Titlu: ${issue.title}`,
      `Prioritate: ${issue.priority}`,
      `Status: ${issue.status}`,
      `Obiect: ${issue.asset_code || "—"}`,
      "",
      "Situație constatată:",
      issue.note,
      "",
      `Generată: ${now()}`,
      "SC Exxo Construct SRL",
    ]);
  } catch (error) {
    next(error);
  }
});
app.post("/api/documents", upload.single("file"), (req, res, next) => {
  try {
    if (!req.file)
      return res.status(400).json({ error: "Încarcă un document." });
    const dest = saveUpload(dataDir, req.file, "docs");
    const id = db
      .prepare(
        "INSERT INTO documents(project_id,name,category,file_path,mime,size,source,created_at) VALUES(?,?,?,?,?,?,?,?)",
      )
      .run(
        req.body.projectId || "corbii",
        req.body.name || req.file.originalname,
        req.body.category || "Proiecte",
        dest,
        req.file.mimetype || "",
        req.file.size || req.file.buffer.length,
        "upload",
        now(),
      ).lastInsertRowid;
    const text =
      (req.file.mimetype || "").includes("text") ||
      req.file.originalname.match(/\.txt$/i)
        ? req.file.buffer.toString("utf8")
        : `${req.body.name || req.file.originalname} ${req.body.category || ""}`;
    indexDocument(
      db,
      id,
      req.body.projectId || "corbii",
      req.body.name || req.file.originalname,
      text,
    );
    audit("document", id, "uploaded", req.file.originalname);
    res.status(201).json({ id, url: publicFile(dest), ...state() });
  } catch (error) {
    next(error);
  }
});
app.get("/api/documents/:id", (req, res) => {
  const doc = row("SELECT * FROM documents WHERE id=?", req.params.id);
  if (!doc || !doc.file_path || !fs.existsSync(doc.file_path))
    return res.sendStatus(404);
  res.download(doc.file_path, doc.name);
});
app.post("/api/stock/nir", (req, res, next) => {
  try {
    const b = req.body;
    for (const item of b.items || []) {
      db.prepare(
        "INSERT INTO material_stock(project_id,item_code,name,unit,quantity,unit_price,movement,nir_number,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
      ).run(
        b.projectId,
        item.code || "",
        item.name,
        item.unit || "buc",
        Number(item.quantity) || 0,
        Number(item.unitPrice) || 0,
        "nir",
        b.nirNumber || `NIR-${Date.now().toString().slice(-5)}`,
        now(),
      );
    }
    res.status(201).json(state());
  } catch (error) {
    next(error);
  }
});
app.post("/api/statements/:id/invoice", (req, res, next) => {
  try {
    const statement = row("SELECT * FROM statements WHERE id=?", req.params.id);
    if (!statement) return res.sendStatus(404);
    if (statement.status !== "approved")
      return res
        .status(400)
        .json({ error: "Situația trebuie aprobată înainte de facturare." });
    const existing = row(
      "SELECT * FROM invoices WHERE statement_id=?",
      statement.id,
    );
    if (existing) return res.json({ id: existing.id, reused: true, ...state() });
    const number = `EXX-${String(statement.id).padStart(3, "0")}`;
    const id = db
      .prepare(
        "INSERT INTO invoices(statement_id,project_id,number,total,status,created_at) VALUES(?,?,?,?,?,?)",
      )
      .run(
        statement.id,
        statement.project_id,
        number,
        statement.total,
        "issued",
        now(),
      ).lastInsertRowid;
    db.prepare("INSERT INTO documents(project_id,name,category,source,created_at) VALUES(?,?,?,?,?)").run(
      statement.project_id,
      `Factura ${number}`,
      "Facturi",
      "invoice",
      now(),
    );
    notify(
      db,
      now,
      `Factură ${number}`,
      `${statement.total.toFixed(2)} lei`,
      "Money Control",
    );
    audit("invoice", id, "issued", number);
    res.status(201).json({ id, number, ...state() });
  } catch (error) {
    next(error);
  }
});
app.get("/api/invoices/:id.pdf", (req, res, next) => {
  try {
    const invoice = row("SELECT * FROM invoices WHERE id=?", req.params.id);
    if (!invoice) return res.sendStatus(404);
    writeSimplePdf(res, `${invoice.number}.pdf`, `Factură ${invoice.number}`, [
      `Proiect: ${projectById(invoice.project_id).name}`,
      `Situație: SL-${String(invoice.statement_id).padStart(3, "0")}`,
      `Total: ${Number(invoice.total).toFixed(2)} lei`,
      `Status: ${invoice.status}`,
      `Emisă: ${invoice.created_at}`,
      "",
      "Document intern EXXO. e-Factura ANAF poate fi conectată ulterior.",
    ]);
  } catch (error) {
    next(error);
  }
});
app.get("/api/topo/assets/:id/qr.svg", async (req, res, next) => {
  try {
    const asset = row("SELECT * FROM survey_assets WHERE id=?", req.params.id);
    if (!asset) return res.sendStatus(404);
    const payload = `EXXO|${asset.project_id}|${asset.code}|${asset.id}|X${Number(asset.x).toFixed(3)}|Y${Number(asset.y).toFixed(3)}`;
    const svg = await QRCode.toString(payload, { type: "svg", margin: 1 });
    res.set("Content-Type", "image/svg+xml");
    res.send(svg);
  } catch (error) {
    next(error);
  }
});
app.get("/api/topo/assets/:id/pv.pdf", (req, res, next) => {
  try {
    const asset = row("SELECT * FROM survey_assets WHERE id=?", req.params.id);
    if (!asset) return res.sendStatus(404);
    const checks = row(
      "SELECT * FROM hidden_work_checks WHERE project_id=? AND asset_code=?",
      asset.project_id,
      asset.code,
    );
    const chain = evidenceChain(asset.project_id, asset.code);
    const when = (iso) => (iso ? new Date(iso).toLocaleString("ro-RO") : "—");
    const stepLines = chain.steps.flatMap((s) => [
      `${s.label}: ${s.checked ? "DA" : "NU"}${s.proof.length ? "" : s.checked ? " · FĂRĂ DOVADĂ FOTO" : ""}`,
      ...s.proof.map(
        (p) =>
          `   dovadă: ${p.file} · ${when(p.at)}${p.by ? ` · ${p.by}` : ""}${p.lat != null ? ` · GPS ${Number(p.lat).toFixed(5)}, ${Number(p.lon).toFixed(5)}` : " · fără GPS"}`,
      ),
    ]);
    const signatureLines = chain.signatures.length
      ? chain.signatures.map((s) => `${s.role || "Semnatar"}: ${s.name || "—"} · ${when(s.created_at)}`)
      : ["Fără semnături."];
    writeSimplePdf(
      res,
      `PV-${asset.code}.pdf`,
      `Proces-verbal lucrări ascunse ${asset.code}`,
      [
        `Proiect: ${projectById(asset.project_id).name}`,
        `Obiect: ${asset.code} · ${asset.asset_type}`,
        `X: ${Number(asset.x).toFixed(3)}  Y: ${Number(asset.y).toFixed(3)}`,
        `Cotă capac: ${asset.cover_elevation ?? "Nespecificată"}`,
        `Cotă radier: ${asset.invert_elevation ?? "Nespecificată"}`,
        `Status: ${asset.status} · generat ${when(now())}`,
        "",
        "== LANȚ DE DOVEZI ==",
        ...stepLines,
        `Alte fotografii: ${chain.photos.filter((p) => !p.step).length}`,
        "",
        "== SEMNĂTURI ==",
        ...signatureLines,
        "",
        "Fiecare dovadă are dată, autor și coordonate GPS din momentul fotografierii. Fișa publică: " +
          `${PUBLIC_URL}/p/${asset.project_id}/${encodeURIComponent(asset.code)}`,
      ],
    );
  } catch (error) {
    next(error);
  }
});
app.get("/api/money/export.xlsx", async (req, res, next) => {
  try {
    const margins = computeMargins(db);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Marjă");
    ws.columns = [
      { header: "Proiect", key: "projectId", width: 16 },
      { header: "Venit jurnale", key: "journalRevenue", width: 18 },
      { header: "Cost jurnale", key: "journalCost", width: 18 },
      { header: "Marjă perioadă", key: "periodMargin", width: 18 },
      { header: "Cost nealocat", key: "unallocatedCost", width: 18 },
    ];
    ws.addRows(margins.projects);
    res.set({
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": 'attachment; filename="exxo-marja.xlsx"',
    });
    await wb.xlsx.write(res);
    res.end();
  } catch (error) {
    next(error);
  }
});
app.get("/api/brain/search", (req, res) => {
  res.json({ hits: searchRag(db, req.query.q || "") });
});
app.post("/api/projects", (req, res, next) => {
  try {
    const b = req.body;
    const id = String(b.id || b.name || "proiect")
      .toLowerCase()
      .replace(/[^\w]+/g, "")
      .slice(0, 24) || `p${Date.now()}`;
    db.prepare(
      "INSERT OR REPLACE INTO site_projects(id,name,type,county,deadline,contract,currency,created_at) VALUES(?,?,?,?,?,?,?,?)",
    ).run(
      id,
      b.name,
      b.type || "Infrastructură",
      b.county || "",
      b.deadline || "",
      Number(b.contract) || 0,
      b.currency === "EUR" ? "EUR" : "RON",
      now(),
    );
    db.prepare("INSERT OR IGNORE INTO validation_rules(project_id) VALUES(?)").run(
      id,
    );
    res.status(201).json({ id, ...state() });
  } catch (error) {
    next(error);
  }
});
app.post("/api/notifications/read", (req, res) => {
  if (req.body.id)
    db.prepare("UPDATE notifications SET read=1 WHERE id=?").run(req.body.id);
  else db.prepare("UPDATE notifications SET read=1").run();
  res.json(state());
});
app.get("/api/push/vapid-key", (_req, res) => {
  res.json({ key: process.env.VAPID_PUBLIC_KEY || "" });
});
app.post("/api/push/subscribe", (req, res, next) => {
  try {
    const sub = req.body.subscription;
    if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth)
      return res.status(400).json({ error: "Abonament invalid." });
    db.prepare(
      `INSERT INTO push_subscriptions(endpoint,p256dh,auth,username,role,created_at) VALUES(?,?,?,?,?,?)
       ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh,auth=excluded.auth,username=excluded.username,role=excluded.role`,
    ).run(
      sub.endpoint,
      sub.keys.p256dh,
      sub.keys.auth,
      req.user?.username || null,
      req.user?.role || null,
      now(),
    );
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});
app.post("/api/push/unsubscribe", (req, res) => {
  if (req.body.endpoint)
    db.prepare("DELETE FROM push_subscriptions WHERE endpoint=?").run(req.body.endpoint);
  res.json({ ok: true });
});
function weekKey(date = new Date()) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
app.get("/api/brief/status", (req, res) => {
  const projectId = req.query.projectId || "corbii";
  const key = weekKey();
  const row = db
    .prepare("SELECT * FROM briefs WHERE project_id=? AND week_key=?")
    .get(projectId, key);
  const monday = new Date().getDay() === 1;
  res.json({
    monday,
    weekKey: key,
    sent: Boolean(row),
    brief: row || null,
  });
});
app.post("/api/brief/send", async (req, res, next) => {
  try {
    const projectId = req.body.projectId || "corbii";
    const key = weekKey();
    const weather = await fetchWeather(projectId).catch(() => null);
    const snapshot = state();
    const topo = topoState(projectId);
    const text = composeBrief({
      project: projectById(projectId),
      weather,
      issues: (snapshot.issues || []).filter((i) => i.project_id === projectId),
      segments: topo.segments || [],
      margins: (snapshot.margins?.projects || []).find(
        (item) => item.projectId === projectId,
      ),
      duplicates: topo.duplicates || [],
      logs: (snapshot.logs || []).filter((item) => item.project_id === projectId),
    });
    const dest = path.join(uploadsRoot, "docs");
    fs.mkdirSync(dest, { recursive: true });
    const filePath = path.join(dest, `brief-${projectId}-${key}.txt`);
    fs.writeFileSync(filePath, text);
    const docId = db
      .prepare(
        "INSERT INTO documents(project_id,name,category,file_path,mime,size,source,created_at) VALUES(?,?,?,?,?,?,?,?)",
      )
      .run(
        projectId,
        `Brief luni ${key}`,
        "Situații",
        filePath,
        "text/plain",
        Buffer.byteLength(text),
        "brief",
        now(),
      ).lastInsertRowid;
    db.prepare(
      "INSERT INTO briefs(project_id,week_key,text,document_id,sent_at) VALUES(?,?,?,?,?)",
    ).run(projectId, key, text, docId, now());
    indexDocument(db, docId, projectId, `Brief luni ${key}`, text);
    notify(db, now, "Brief de luni arhivat", key, "Documente");
    res.json({
      text,
      documentId: docId,
      whatsapp: "https://wa.me/?text=" + encodeURIComponent(text),
      ...state(),
    });
  } catch (error) {
    next(error);
  }
});
app.get("/api/supply", (req, res) => {
  res.json(supplyQueue(db, req.query.projectId || "corbii"));
});
app.get("/api/progress", (req, res) => {
  const projectId = req.query.projectId || "corbii";
  const rows = all(
    `SELECT strftime('%Y-%W', created_at) AS week, MIN(created_at) AS weekStart,
            COALESCE(SUM(length_m), 0) AS ml, COALESCE(SUM(value), 0) AS value
     FROM executed_segments
     WHERE project_id=? AND status IN ('executed','validated') AND created_at IS NOT NULL
     GROUP BY week ORDER BY week`,
    projectId,
  );
  let cumulativeMl = 0;
  const weeks = rows.map((r) => {
    cumulativeMl += r.ml;
    return { ...r, cumulativeMl };
  });
  res.json({ weeks });
});
app.get("/api/fronts", (req, res) => {
  const projectId = req.query.projectId || "corbii";
  const segments = all(
    "SELECT * FROM survey_segments WHERE project_id=? ORDER BY from_code",
    projectId,
  );
  const costs = all(
    `SELECT c.*,l.from_code,l.to_code FROM operational_costs c JOIN daily_logs l ON l.id=c.log_id WHERE c.project_id=?`,
    projectId,
  );
  const qtys = all(
    `SELECT q.*,l.from_code,l.to_code FROM executed_quantities q JOIN daily_logs l ON l.id=q.log_id`,
  );
  const fronts = segments.map((segment) => {
    const relatedCost = costs.filter(
      (row) =>
        row.segment_id === segment.id ||
        (row.from_code === segment.from_code && row.to_code === segment.to_code),
    );
    const relatedQty = qtys.filter(
      (row) =>
        row.segment_id === segment.id ||
        (row.from_code === segment.from_code && row.to_code === segment.to_code),
    );
    const cost = relatedCost.reduce(
      (sum, row) =>
        sum +
        (row.labor_cost || 0) +
        (row.equipment_cost || 0) +
        (row.material_cost || 0) +
        (row.fuel_cost || 0),
      0,
    );
    const revenue = relatedQty.reduce((sum, row) => sum + (row.value || 0), 0);
    return {
      ...segment,
      cost,
      revenue,
      margin: revenue && cost ? revenue - cost : null,
    };
  });
  res.json({ fronts });
});
app.post("/api/projects/:id/clone", (req, res, next) => {
  try {
    const source = req.params.id;
    const name = req.body.name || `${projectById(source).name} copie`;
    const id = String(name)
      .toLowerCase()
      .replace(/[^\w]+/g, "")
      .slice(0, 24) || `p${Date.now()}`;
    db.prepare(
      "INSERT OR REPLACE INTO site_projects(id,name,type,county,deadline,contract,currency,created_at) VALUES(?,?,?,?,?,?,?,?)",
    ).run(
      id,
      name,
      req.body.type || projectById(source).type,
      req.body.county || projectById(source).county,
      req.body.deadline || "",
      0,
      row("SELECT currency FROM site_projects WHERE id=?", source)?.currency || "RON",
      now(),
    );
    db.prepare("INSERT OR IGNORE INTO validation_rules(project_id) VALUES(?)").run(
      id,
    );
    res.status(201).json({ id, ...state() });
  } catch (error) {
    next(error);
  }
});
app.post("/api/signatures", (req, res, next) => {
  try {
    const b = req.body;
    const destDir = path.join(uploadsRoot, "signs");
    fs.mkdirSync(destDir, { recursive: true });
    const dest = path.join(destDir, `${Date.now()}-${b.assetCode || "pv"}.png`);
    const data = String(b.image || "").replace(/^data:image\/\w+;base64,/, "");
    fs.writeFileSync(dest, Buffer.from(data, "base64"));
    const id = db
      .prepare(
        "INSERT INTO signatures(project_id,asset_code,role,name,image_path,created_at) VALUES(?,?,?,?,?,?)",
      )
      .run(
        b.projectId,
        b.assetCode || "",
        b.role || "Șef echipă",
        b.name || "",
        dest,
        now(),
      ).lastInsertRowid;
    res.status(201).json({ id, url: "/files/signs/" + path.basename(dest) });
  } catch (error) {
    next(error);
  }
});
app.post("/api/ocr", (req, res, next) => {
  try {
    const parsed = parsePipeOcr(req.body.text || req.body.caption || "");
    const id = db
      .prepare(
        "INSERT INTO ocr_scans(project_id,segment_id,dn,material,lot,raw,created_at) VALUES(?,?,?,?,?,?,?)",
      )
      .run(
        req.body.projectId || "corbii",
        req.body.segmentId || null,
        parsed.dn,
        parsed.material,
        parsed.lot,
        parsed.raw,
        now(),
      ).lastInsertRowid;
    res.status(201).json({ id, ...parsed });
  } catch (error) {
    next(error);
  }
});
app.get("/api/topo/official.csv", (req, res) => {
  const projectId = req.query.projectId || "corbii";
  const assets = all(
    `SELECT * FROM survey_assets WHERE project_id=? AND import_id=(SELECT MAX(id) FROM survey_imports WHERE project_id=?) ORDER BY code`,
    projectId,
    projectId,
  );
  const lines = [
    "cod;tip;X;Y;Z_capac;Z_radier;Z_capac_masurat;Z_radier_masurat;masurat_la;status;CRS",
    ...assets.map(
      (a) =>
        `${a.code};${a.asset_type};${Number(a.x).toFixed(3)};${Number(a.y).toFixed(3)};${a.cover_elevation ?? ""};${a.invert_elevation ?? ""};${a.measured_cover ?? ""};${a.measured_invert ?? a.measured_z ?? ""};${a.measured_at ?? ""};${a.status};EPSG:3844`,
    ),
  ];
  res.set({
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="exxo-${projectId}-stereo70.csv"`,
  });
  res.send("\uFEFF" + lines.join("\n"));
});
// Neconcordanțele din plan, în forma în care se trimit proiectantului:
// pante din cote care contrazic planul, obiecte fără indicativ, cote lipsă.
function planAnomalies(projectId) {
  const importId = row(
    "SELECT MAX(id) id FROM survey_imports WHERE project_id=?",
    projectId,
  )?.id;
  const assets = importId
    ? all("SELECT * FROM survey_assets WHERE project_id=? AND import_id=? ORDER BY code", projectId, importId)
    : [];
  const segments = importId
    ? all("SELECT * FROM survey_segments WHERE project_id=? AND import_id=? ORDER BY from_code", projectId, importId)
    : [];
  const isGully = (a) => /gur[ăa] de scurgere/i.test(a.asset_type || "");
  const slopes = segments
    .filter((s) => /Pantă din cote/.test(s.warning || ""))
    .map((s) => ({
      kind: "Pantă",
      code: `${s.from_code} → ${s.to_code}`,
      detail: `L=${Number(s.length_m).toFixed(1)} m · CR ${s.invert_from ?? "—"} → ${s.invert_to ?? "—"} · din cote ${s.slope != null ? s.slope.toFixed(2) + "%" : "—"} · plan ${s.design_slope != null ? s.design_slope.toFixed(2) + "%" : "—"}`,
      action: "Verifică CR în plan (probabil o cotă greșită sau lipită de alt cămin).",
    }));
  const unnamed = assets
    .filter((a) => /nedetectat/.test(a.asset_type || "") || /^CĂMIN-DXF/.test(a.code))
    .map((a) => ({
      kind: "Indicativ lipsă",
      code: a.code,
      detail: `X=${Number(a.x).toFixed(2)} Y=${Number(a.y).toFixed(2)} · ${a.source || ""}`,
      action: "Adaugă eticheta în plan sau redenumește din aplicație.",
    }));
  const approx = assets
    .filter((a) => /aproximativ|verifică|apropiere/.test(a.source || ""))
    .map((a) => ({
      kind: "Poziție incertă",
      code: a.code,
      detail: a.source,
      action: "Confirmă poziția blocului / cota în plan.",
    }));
  const noElev = assets
    .filter((a) => !isGully(a) && (a.cover_elevation == null || a.invert_elevation == null))
    .map((a) => ({
      kind: "Cote lipsă",
      code: a.code,
      detail: `CT=${a.cover_elevation ?? "—"} CR=${a.invert_elevation ?? "—"} · ${a.asset_type}`,
      action: "Completează CT/CR în plan sau importă profilul.",
    }));
  const dupes = duplicateCodes(assets).map((d) => ({
    kind: "Indicativ duplicat",
    code: d.code,
    detail: `${d.count} poziții: ${d.positions.map((p) => `(${p.x.toFixed(1)}, ${p.y.toFixed(1)})`).join(" / ")}`,
    action: "Renumerotează în plan.",
  }));
  const lengths = segments
    .filter(
      (s) =>
        s.category !== "racord" &&
        s.design_length != null &&
        Math.abs(s.length_m - s.design_length) > Math.max(3, s.design_length * 0.15),
    )
    .map((s) => ({
      kind: "Lungime",
      code: `${s.from_code} → ${s.to_code}`,
      detail: `din traseu ${Number(s.length_m).toFixed(1)} m · în plan L=${s.design_length} m`,
      action: "Verifică adnotarea sau traseul conductei.",
    }));
  return { items: [...slopes, ...dupes, ...unnamed, ...noElev, ...approx, ...lengths], assets: assets.length, segments: segments.length };
}
app.get("/api/topo/anomalies.pdf", (req, res, next) => {
  try {
    const projectId = req.query.projectId || "corbii";
    const report = planAnomalies(projectId);
    const lines = [
      `Proiect: ${projectById(projectId).name} · ${report.assets} obiecte · ${report.segments} tronsoane`,
      `Generat: ${new Date().toLocaleString("ro-RO")} · ${report.items.length} neconcordanțe`,
      "Nicio valoare nu e inventată: toate vin din DXF-ul importat.",
      "",
    ];
    let lastKind = "";
    for (const item of report.items) {
      if (item.kind !== lastKind) {
        lines.push("", `== ${item.kind.toUpperCase()} ==`);
        lastKind = item.kind;
      }
      lines.push(`${item.code}: ${item.detail}`, `   → ${item.action}`);
    }
    if (!report.items.length) lines.push("Nicio neconcordanță detectată.");
    writeSimplePdf(res, `exxo-${projectId}-neconcordante-dxf.pdf`, `Neconcordanțe plan DXF · ${projectById(projectId).name}`, lines);
  } catch (error) {
    next(error);
  }
});
app.get("/api/topo/anomalies.csv", (req, res, next) => {
  try {
    const projectId = req.query.projectId || "corbii";
    const report = planAnomalies(projectId);
    const csv = [
      "tip;obiect;detalii;actiune",
      ...report.items.map((i) => [i.kind, i.code, i.detail, i.action].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(";")),
    ].join("\r\n");
    res.set("Content-Type", "text/csv; charset=utf-8");
    res.set("Content-Disposition", `attachment; filename="exxo-${projectId}-neconcordante-dxf.csv"`);
    res.send("﻿" + csv);
  } catch (error) {
    next(error);
  }
});
// Plan → deviz: ce cere planul vs ce e în contract, articol cu articol.
function estimateItemsFor(projectId, { includePlan = false } = {}) {
  return all(
    `SELECT i.*,e.name estimate_name,e.source FROM estimate_items i JOIN estimates e ON e.id=i.estimate_id WHERE e.project_id=?${includePlan ? "" : " AND e.source!='plan'"} ORDER BY e.id DESC,i.id`,
    projectId,
  );
}
function planVsContract(projectId) {
  const items = estimateItemsFor(projectId);
  const lines = planBillOfQuantities(db, projectId).map((line) => {
    const match = matchEstimateItem(items, line);
    const item = match?.item || null;
    const deltaQty = item ? Math.round((line.qty - (item.contract_qty || 0)) * 100) / 100 : null;
    return {
      ...line,
      item: item
        ? { id: item.id, code: item.code, description: item.description, unit: item.unit, contract_qty: item.contract_qty, unit_price: item.unit_price }
        : null,
      deltaQty,
      deltaValue: item ? Math.round(deltaQty * (item.unit_price || 0) * 100) / 100 : null,
    };
  });
  const matched = new Set(lines.filter((l) => l.item).map((l) => l.item.id));
  const unmatchedContract = items.filter(
    (i) => !matched.has(i.id) && /conduct|c[ăa]min|gur|racord|separator|tub|teav|țeav|canal/i.test(i.description || ""),
  );
  return {
    lines,
    unmatchedContract: unmatchedContract.map((i) => ({ id: i.id, code: i.code, description: i.description, unit: i.unit, contract_qty: i.contract_qty })),
    contractItems: items.length,
    planValue: lines.reduce((s, l) => s + (l.item ? l.qty * (l.item.unit_price || 0) : 0), 0),
    contractValue: items.reduce((s, i) => s + (i.contract_qty || 0) * (i.unit_price || 0), 0),
  };
}
app.get("/api/topo/boq", (req, res, next) => {
  try {
    res.json(planVsContract(req.query.projectId || "corbii"));
  } catch (error) {
    next(error);
  }
});
app.get("/api/topo/boq.pdf", (req, res, next) => {
  try {
    const projectId = req.query.projectId || "corbii";
    const report = planVsContract(projectId);
    const lines = [
      `Proiect: ${projectById(projectId).name} · generat ${new Date().toLocaleString("ro-RO")}`,
      `Articole contract: ${report.contractItems} · valoare contract ${report.contractValue.toFixed(0)} lei · valoare plan (la prețurile contractului) ${report.planValue.toFixed(0)} lei`,
      "",
      "== DIN PLAN (DXF) ==",
      ...report.lines.map(
        (l) =>
          `${l.description}: ${l.qty} ${l.unit}` +
          (l.item
            ? ` | contract ${l.item.code} ${l.item.contract_qty ?? "—"} ${l.item.unit} | Δ ${l.deltaQty > 0 ? "+" : ""}${l.deltaQty} ${l.unit}${l.deltaValue ? ` (${l.deltaValue > 0 ? "+" : ""}${l.deltaValue.toFixed(0)} lei)` : ""}`
            : " | FĂRĂ ARTICOL ÎN CONTRACT"),
      ),
      "",
      "== ÎN CONTRACT, FĂRĂ CORESPONDENT ÎN PLAN ==",
      ...(report.unmatchedContract.length
        ? report.unmatchedContract.map((i) => `${i.code} ${i.description}: ${i.contract_qty ?? "—"} ${i.unit}`)
        : ["—"]),
    ];
    writeSimplePdf(res, `exxo-${projectId}-plan-vs-contract.pdf`, `Plan vs contract · ${projectById(projectId).name}`, lines);
  } catch (error) {
    next(error);
  }
});
// Devizul teoretic devine un deviz real (prețuri 0) ca jurnalele și tronsoanele
// executate să aibă pe ce articole să se așeze până vine devizul contractat.
app.post("/api/estimates/from-plan", (req, res, next) => {
  try {
    const projectId = req.body.projectId || "corbii";
    const lines = planBillOfQuantities(db, projectId);
    if (!lines.length) return res.status(400).json({ error: "Nu există plan importat pentru proiect." });
    let estimate = row("SELECT * FROM estimates WHERE project_id=? AND source='plan'", projectId);
    if (!estimate) {
      const created = db
        .prepare("INSERT INTO estimates(project_id,name,source,imported_at) VALUES(?,?,?,?)")
        .run(projectId, "Deviz teoretic din plan (DXF)", "plan", now());
      estimate = { id: created.lastInsertRowid };
    }
    const existing = all("SELECT * FROM estimate_items WHERE estimate_id=?", estimate.id);
    const insert = db.prepare(
      "INSERT INTO estimate_items(estimate_id,code,description,unit,contract_qty,unit_price,previous_qty) VALUES(?,?,?,?,?,?,?)",
    );
    const update = db.prepare("UPDATE estimate_items SET contract_qty=?,description=?,unit=? WHERE id=?");
    lines.forEach((line, index) => {
      const code = `PL-${String(index + 1).padStart(2, "0")}`;
      const prev = existing.find((i) => i.description === line.description) || existing.find((i) => i.code === code);
      if (prev) update.run(line.qty, line.description, line.unit, prev.id);
      else insert.run(estimate.id, code, line.description, line.unit, line.qty, 0, 0);
    });
    audit("estimate", estimate.id, "from_plan", `${lines.length} articole din DXF`);
    res.status(201).json({ id: estimate.id, items: lines.length, ...state() });
  } catch (error) {
    next(error);
  }
});
app.get("/api/topo/official.pdf", (req, res, next) => {
  try {
    const projectId = req.query.projectId || "corbii";
    const assets = all(
      `SELECT * FROM survey_assets WHERE project_id=? AND import_id=(SELECT MAX(id) FROM survey_imports WHERE project_id=?) ORDER BY code`,
      projectId,
      projectId,
    );
    writeSimplePdf(
      res,
      `exxo-${projectId}-stereo70.pdf`,
      `Registru oficial Stereo 70 · ${projectById(projectId).name}`,
      [
        "CRS: EPSG:3844 (Stereo 70)",
        "Cotele goale = nespecificate, nu estimate.",
        "",
        ...assets.map(
          (a) =>
            `${a.code}  X=${Number(a.x).toFixed(3)}  Y=${Number(a.y).toFixed(3)}  CT=${a.cover_elevation ?? "—"}  CR=${a.invert_elevation ?? "—"}`,
        ),
      ],
    );
  } catch (error) {
    next(error);
  }
});
app.get("/api/reel/:projectId", (req, res) => {
  const projectId = req.params.projectId;
  const photos = all(
    "SELECT * FROM attachments WHERE project_id=? AND kind='photo' ORDER BY id DESC LIMIT 12",
    projectId,
  );
  const weather = all(
    "SELECT * FROM weather_snapshots WHERE project_id=? ORDER BY id DESC LIMIT 1",
    projectId,
  )[0];
  const ml = row(
    "SELECT COALESCE(SUM(length_m),0) m FROM survey_segments WHERE project_id=? AND status IN ('executed','validated')",
    projectId,
  ).m;
  const topo = topoState(projectId);
  res.type("html").send(
    trailerPage({
      project: projectById(projectId),
      ml,
      weather: weather?.summary,
      photos,
      assets: topo.assets,
      segments: topo.segments,
    }),
  );
});
app.post("/api/voice/transcribe", upload.single("file"), (req, res, next) => {
  try {
    if (!req.file)
      return res.status(400).json({ error: "Încarcă o înregistrare." });
    const tmp = path.join(
      os.tmpdir(),
      `exxo-voice-${Date.now()}.${(req.file.originalname.split(".").pop() || "webm")}`,
    );
    fs.writeFileSync(tmp, req.file.buffer);
    let text = "";
    const attempts = [
      ["whisper", [tmp, "--language", "ro", "--model", "tiny", "--output_format", "txt", "--output_dir", os.tmpdir()]],
      ["whisper-cpp", ["-l", "ro", "-f", tmp]],
    ];
    for (const [bin, args] of attempts) {
      const run = spawnSync(bin, args, { encoding: "utf8", timeout: 120000 });
      if (run.status === 0) {
        const txtFile = tmp.replace(/\.[^.]+$/, ".txt");
        text = (fs.existsSync(txtFile) ? fs.readFileSync(txtFile, "utf8") : run.stdout || "").trim();
        if (text) break;
      }
    }
    const parsed = parseVoiceText(text);
    const projectId = req.body.projectId || "corbii";
    const { asset, checks, segment, journal } = voiceContext(projectId, parsed);
    parsed.journal = journal;
    const speak = speakFromField({ parsed, asset, checks, segment });
    const dest = saveUpload(dataDir, req.file, "voice");
    db.prepare(
      `INSERT INTO attachments(project_id,entity_type,entity_id,asset_code,kind,file_path,mime,caption,created_at)
       VALUES(?,?,?,?,?,?,?,?,?)`,
    ).run(
      req.body.projectId || "corbii",
      "voice",
      "",
      parsed.assetCode || "",
      "audio",
      dest,
      req.file.mimetype || "audio/webm",
      text || req.file.originalname,
      now(),
    );
    fs.unlink(tmp, () => {});
    res.json({
      text,
      ...parsed,
      speak,
      whisper: Boolean(text),
      saved: true,
    });
  } catch (error) {
    next(error);
  }
});
app.post("/api/reception/:assetId/close", (req, res, next) => {
  try {
    const asset = row("SELECT * FROM survey_assets WHERE id=?", req.params.assetId);
    if (!asset) return res.sendStatus(404);
    const checks = row(
      "SELECT * FROM hidden_work_checks WHERE project_id=? AND asset_code=?",
      asset.project_id,
      asset.code,
    );
    const photos = all(
      "SELECT * FROM attachments WHERE project_id=? AND asset_code=?",
      asset.project_id,
      asset.code,
    );
    const chain = evidenceChain(asset.project_id, asset.code);
    const missing = chain.steps.filter(
      (s) => s.key !== "final" && (!s.checked || !s.proof.length),
    );
    const ready =
      !missing.length && (checks?.photos || photos.length);
    if (!ready)
      return res.status(400).json({
        error: missing.length
          ? `Recepția e blocată: lipsește dovada foto pentru ${missing.map((s) => s.label.toLowerCase()).join(", ")}.`
          : "Recepția e blocată: bife + cel puțin o fotografie.",
        missing: missing.map((s) => s.key),
      });
    const id = db
      .prepare(
        "INSERT INTO receptions(project_id,asset_id,asset_code,status,created_at,closed_at) VALUES(?,?,?,?,?,?)",
      )
      .run(
        asset.project_id,
        asset.id,
        asset.code,
        "closed",
        now(),
        now(),
      ).lastInsertRowid;
    db.prepare(
      "UPDATE survey_assets SET status='validated' WHERE id=?",
    ).run(asset.id);
    db.prepare(
      "INSERT INTO documents(project_id,name,category,source,created_at) VALUES(?,?,?,?,?)",
    ).run(
      asset.project_id,
      `Recepție ${asset.code}`,
      "PV-uri",
      "reception",
      now(),
    );
    notify(db, now, `Recepție ${asset.code}`, "Dosar închis", "Topo & As-Built");
    res.status(201).json({ id, ...topoState(asset.project_id) });
  } catch (error) {
    next(error);
  }
});
app.get("/api/reception/:assetId.zip", async (req, res, next) => {
  try {
    const asset = row("SELECT * FROM survey_assets WHERE id=?", req.params.assetId);
    if (!asset) return res.sendStatus(404);
    const checks = row(
      "SELECT * FROM hidden_work_checks WHERE project_id=? AND asset_code=?",
      asset.project_id,
      asset.code,
    );
    const photos = all(
      "SELECT * FROM attachments WHERE project_id=? AND asset_code=?",
      asset.project_id,
      asset.code,
    );
    const zip = archiver("zip", { zlib: { level: 9 } });
    res.set({
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="receptie-${asset.code}.zip"`,
    });
    zip.pipe(res);
    const chain = evidenceChain(asset.project_id, asset.code);
    const stepText = chain.steps
      .map(
        (s) =>
          `${s.label}: ${s.checked ? "DA" : "NU"}\n` +
          s.proof
            .map((p) => `  ${p.file} · ${p.at} · ${p.by || "—"} · ${p.lat != null ? `${p.lat}, ${p.lon}` : "fără GPS"}`)
            .join("\n"),
      )
      .join("\n");
    zip.append(
      `EXXO · Recepție ${asset.code}\nX ${asset.x} Y ${asset.y}\nCT ${asset.cover_elevation ?? "nespecificat"}\nCR ${asset.invert_elevation ?? "nespecificat"}\n\nLANȚ DE DOVEZI\n${stepText}\n\nSemnături: ${chain.signatures.map((s) => `${s.role} ${s.name} ${s.created_at}`).join("; ") || "—"}\nFoto total ${photos.length}\n`,
      { name: "00-index.txt" },
    );
    const order = { excavation: "01-sapatura", pipeLaid: "02-pozare", backfill: "03-compactare", final: "04-final" };
    for (const photo of photos)
      if (photo.file_path && fs.existsSync(photo.file_path))
        zip.file(photo.file_path, {
          name: `dovezi/${order[photo.step] || "99-alte"}-${path.basename(photo.file_path)}`,
        });
    for (const s of chain.signatures)
      if (s.image_path && fs.existsSync(s.image_path))
        zip.file(s.image_path, {
          name: `semnaturi/${(s.role || "semnatar").replace(/\W+/g, "_")}-${path.basename(s.image_path)}`,
        });
    await zip.finalize();
  } catch (error) {
    next(error);
  }
});
app.get("/api/weekly/:projectId.zip", async (req, res, next) => {
  try {
    const projectId = req.params.projectId;
    const project = projectById(projectId);
    const snapshot = state();
    const topo = topoState(projectId);
    const weather = await fetchWeather(projectId).catch(() => null);
    const executed = (topo.segments || []).filter(
      (s) => s.status === "executed" || s.status === "validated",
    );
    const ml = executed.reduce((sum, s) => sum + (s.length_m || 0), 0);
    const photos = (snapshot.attachments || []).filter(
      (a) => a.project_id === projectId && a.kind === "photo",
    );
    const zip = archiver("zip", { zlib: { level: 9 } });
    res.set({
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="exxo-saptamana-${projectId}.zip"`,
    });
    zip.pipe(res);
    zip.append(
      [
        `Pachet săptămânal · ${project.name}`,
        weather?.summary || "Meteo indisponibil",
        `Executat în rețea: ${ml.toFixed(1)} ml · ${executed.length} tronsoane`,
        `Fotografii: ${photos.length}`,
        `Probleme deschise: ${(snapshot.issues || []).filter((i) => i.project_id === projectId && i.status !== "Rezolvat").length}`,
        "Planificat vs executat: vezi harta în aplicație.",
        "Fără cote inventate.",
      ].join("\n"),
      { name: "00-sinteza.txt" },
    );
    for (const photo of photos.slice(0, 40))
      if (photo.file_path && fs.existsSync(photo.file_path))
        zip.file(photo.file_path, {
          name: `poze/${path.basename(photo.file_path)}`,
        });
    await zip.finalize();
  } catch (error) {
    next(error);
  }
});
app.get("/api/topo/hidden-work/:projectId/:code.pdf", (req, res, next) => {
  try {
    const checks = all(
      "SELECT * FROM hidden_work_checks WHERE project_id=?",
      req.params.projectId,
    );
    writeSimplePdf(
      res,
      `lucrari-ascunse-${req.params.projectId}.pdf`,
      "Raport lucrări ascunse",
      checks.map(
        (item) =>
          `${item.asset_code}: săpătură ${item.excavation ? "DA" : "NU"} · țeavă ${item.pipe_laid ? "DA" : "NU"} · compactare ${item.backfill ? "DA" : "NU"} · foto ${item.photos ? "DA" : "NU"}`,
      ),
    );
  } catch (error) {
    next(error);
  }
});
app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return res.destroy(err);
  res
    .status(err.status || 500)
    .json({ error: err.message || "Eroare internă" });
});
const distDir = path.resolve("dist");
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir, { index: false }));
  app.get("*splat", (_req, res) => res.sendFile(path.join(distDir, "index.html")));
}

app.listen(PORT, HOST, () =>
  console.log(`EXXO API: http://${HOST}:${PORT}`),
);
