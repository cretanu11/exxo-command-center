// Verifică din capăt în capăt exact fluxurile care s-au rupt silențios
// în trecut: import topo (bug-ul normalizePoint), generare PDF/zip
// (fonturi macOS hardcodate → conexiuni agățate), login teren, backup.
// Pornește serverul real ca proces separat, într-un DATA_DIR temporar —
// nu atinge baza de date de dezvoltare sau de producție.
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const PORT = 8700 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = mkdtempSync(path.join(tmpdir(), "exxo-smoke-"));
const secret = crypto.randomBytes(32).toString("hex");

const results = [];
function check(name, condition, detail = "") {
  results.push({ name, ok: !!condition, detail });
  console.log(`${condition ? "✓" : "✗"} ${name}${detail ? " — " + detail : ""}`);
}

async function waitReady(timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${BASE}/health`);
      if (r.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

function officeSession() {
  const db = new DatabaseSync(path.join(dataDir, "exxo.sqlite"));
  const token = crypto.randomBytes(24).toString("hex");
  db.prepare(
    "INSERT INTO sessions(token,role,name,title,username,created_at) VALUES(?,?,?,?,?,?)",
  ).run(token, "office", "Smoke Test", "Administrator", null, new Date().toISOString());
  db.close();
  return token;
}

async function main() {
  const child = spawn(
    process.execPath,
    [path.resolve("server.mjs")],
    {
      env: {
        ...process.env,
        PORT: String(PORT),
        HOST: "127.0.0.1",
        DATA_DIR: dataDir,
        EXXO_SSO_SECRET: secret,
        PUBLIC_URL: BASE,
        DEVISTIQ_URL: "https://devistiq.ro",
        ADMIN_EMAIL: "office@exxo.ro",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));

  try {
    const ready = await waitReady();
    check("serverul pornește și /health răspunde", ready);
    if (!ready) throw new Error("serverul nu a pornit");

    const token = officeSession();
    const auth = { Authorization: `Bearer ${token}` };

    const state = await fetch(`${BASE}/api/state`, { headers: auth });
    check("GET /api/state autentificat", state.ok, `HTTP ${state.status}`);

    // Regresie pentru bug-ul normalizePoint: import CSV → punctul
    // trebuie să persiste cu coordonate corect transformate, nu să
    // arunce "lon is not defined".
    const csv = "code,x,y,z\nSMOKE-1,538550.5,335240.2,101.5\n";
    const form = new FormData();
    form.append("projectId", "corbii");
    form.append(
      "file",
      new Blob([csv], { type: "text/csv" }),
      "smoke.csv",
    );
    const imp = await fetch(`${BASE}/api/topo/import`, {
      method: "POST",
      headers: auth,
      body: form,
    });
    const impBody = imp.ok ? await imp.json() : null;
    const point = impBody?.points?.find((p) => p.point_code === "SMOKE-1");
    check(
      "import CSV persistă punctul cu coordonate valide",
      imp.ok && point && Number.isFinite(point.lon) && Number.isFinite(point.lat),
      imp.ok ? `lon=${point?.lon} lat=${point?.lat}` : `HTTP ${imp.status}`,
    );

    // Regresie pentru bug-ul fonturilor macOS: PDF-ul trebuie să
    // răspundă efectiv, nu să agațe conexiunea.
    const pdf = await fetch(`${BASE}/api/topo/official.pdf?projectId=corbii`, {
      headers: auth,
      signal: AbortSignal.timeout(10000),
    });
    const pdfBuf = pdf.ok ? Buffer.from(await pdf.arrayBuffer()) : null;
    check(
      "generare PDF oficial răspunde cu un PDF valid",
      pdf.ok && pdfBuf?.subarray(0, 4).toString() === "%PDF",
      pdf.ok ? `${pdfBuf.length} octeți` : `HTTP ${pdf.status}`,
    );

    // Regresie pentru 502 la dosarul As-Built.
    const zip = await fetch(`${BASE}/api/topo/package/corbii.zip`, {
      headers: auth,
      signal: AbortSignal.timeout(10000),
    });
    const zipBuf = zip.ok ? Buffer.from(await zip.arrayBuffer()) : null;
    check(
      "generare dosar As-Built (zip) răspunde valid",
      zip.ok && zipBuf?.subarray(0, 2).toString() === "PK",
      zip.ok ? `${zipBuf.length} octeți` : `HTTP ${zip.status}`,
    );

    const headers = { ...auth, "Content-Type": "application/json" };
    const list = await fetch(`${BASE}/api/crew/accounts`, { headers });
    check("fără conturi implicite", list.ok && (await list.json()).accounts.length === 0);
    const username = "smoke-" + crypto.randomBytes(6).toString("hex");
    const password = crypto.randomBytes(24).toString("hex");
    const created = await fetch(`${BASE}/api/crew/accounts`, {
      method: "POST", headers,
      body: JSON.stringify({ username, password, name: "Smoke Test" }),
    });
    check("creare cont temporar", created.status === 201, `HTTP ${created.status}`);
    const fieldLogin = await fetch(`${BASE}/api/auth/field-login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    check("login teren cu cont temporar", fieldLogin.ok, `HTTP ${fieldLogin.status}`);

    const badLogin = await fetch(`${BASE}/api/auth/field-login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password: crypto.randomBytes(24).toString("hex") }),
    });
    check("login teren respinge parola greșită", badLogin.status === 401, `HTTP ${badLogin.status}`);

    const backups = await fetch(`${BASE}/api/backups`, { headers: auth });
    const backupsBody = backups.ok ? await backups.json() : null;
    check(
      "backup automat la pornire există",
      backups.ok && (backupsBody?.backups?.length || 0) >= 1,
      backups.ok ? `${backupsBody.backups.length} backup(uri)` : `HTTP ${backups.status}`,
    );
  } catch (error) {
    check("execuție smoke test fără excepție", false, error.message);
  } finally {
    await new Promise((resolve) => {
      child.once("exit", resolve);
      child.kill();
      setTimeout(resolve, 3000);
    });
    // Pe Windows, handle-ul fișierului sqlite mai rămâne blocat o
    // clipă după ce procesul copil moare — reîncercăm o dată.
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {
      await new Promise((r) => setTimeout(r, 700));
      try {
        rmSync(dataDir, { recursive: true, force: true });
      } catch (error) {
        console.error(`Nu am putut curăța ${dataDir}: ${error.message}`);
      }
    }
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} teste trecute.`);
  if (failed.length) {
    console.log("\n--- output server (pentru diagnosticare) ---");
    console.log(log.slice(-4000));
    process.exitCode = 1;
  }
}

main();
