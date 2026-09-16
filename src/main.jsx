import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import * as I from "lucide-react";
import "./styles.css";
import { queueCounts, onQueueChange, flushQueues } from "./offlineQueue.js";
import { pushSupported, getPushSubscription, enablePush, disablePush } from "./push.js";
import InstallPrompt from "./InstallPrompt.jsx";
const Topo = React.lazy(() => import("./Topo.jsx"));
const Field = React.lazy(() => import("./Field.jsx"));

const projects = [
  {
    id: "corbii",
    name: "Corbii Mari",
    type: "Rețea apă și canalizare",
    county: "Dâmbovița",
    deadline: "18 oct. 2026",
    color: "#f9bb36",
  },
  {
    id: "buftea",
    name: "Buftea",
    type: "Extindere rețea canalizare",
    county: "Ilfov",
    deadline: "04 nov. 2026",
    color: "#f06b61",
  },
  {
    id: "corbeanca",
    name: "Corbeanca",
    type: "Infrastructură rutieră și utilități",
    county: "Ilfov",
    deadline: "28 sept. 2026",
    color: "#42d88b",
  },
];
const initialIssues = [];
const docs = [];
const activities = [];
const money = [];
const FIELD_PAGES = ["Șanț", "Site Live"];
function readSession() {
  try {
    return JSON.parse(sessionStorage.getItem("exxo-session") || "null");
  } catch {
    return null;
  }
}
const _fetch = window.fetch.bind(window);
window.fetch = (url, opts = {}) => {
  const headers = new Headers(opts.headers || {});
  return _fetch(url, { ...opts, headers, credentials: "same-origin" });
};
const nav = [
  ["Comandă", I.LayoutDashboard],
  ["Proiecte", I.Building2],
  ["Site Live", I.MapPin],
  ["Șanț", I.Smartphone],
  ["Topo & As-Built", I.Waypoints],
  ["Twin 3D", I.Box],
  ["Situații", I.ClipboardList],
  ["Money Control", I.CircleDollarSign],
  ["Documente", I.FileText],
  ["Issues / Claims", I.TriangleAlert],
  ["Echipă", I.Users],
  ["Istoric", I.History],
  ["EXXO Brain", I.Brain],
];
// Doar pentru gruparea vizuală din sidebar — căutarea (Cmd+K) și
// bottomNav-ul de mobil folosesc lista plată `nav` de mai sus.
const navGroups = [
  { label: "Vizualizare", items: ["Comandă", "Proiecte", "Site Live"] },
  { label: "Teren", items: ["Șanț", "Topo & As-Built", "Twin 3D"] },
  {
    label: "Financiar",
    items: ["Situații", "Money Control", "Documente", "Issues / Claims"],
  },
  { label: "Echipă", items: ["Echipă", "Istoric"] },
  { label: "Asistent", items: ["EXXO Brain"] },
];
const fmt = (n, currency = "RON") =>
  new Intl.NumberFormat("ro-RO").format(Math.round(Number(n) || 0)) +
  (currency === "EUR" ? " €" : " lei");
// Sumă listă de proiecte pe valută — lei și euro nu se adună direct,
// deci afișăm fiecare monedă separat în loc de un total fals.
const fmtMixed = (list, amountKey = "contract") => {
  const totals = {};
  for (const p of list) {
    const c = p.currency === "EUR" ? "EUR" : "RON";
    totals[c] = (totals[c] || 0) + Number(p[amountKey] || 0);
  }
  const parts = Object.entries(totals)
    .filter(([, v]) => v)
    .sort(([a], [b]) => (a === "RON" ? -1 : b === "RON" ? 1 : 0))
    .map(([c, v]) => fmt(v, c));
  return parts.length ? parts.join(" + ") : fmt(0);
};
const fmtWhen = (iso) => {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("ro-RO", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
};
function useLive() {
  const [live, setLive] = useState(null);
  const load = () =>
    fetch("/api/state")
      .then((r) => r.json())
      .then(setLive)
      .catch(() => {});
  useEffect(() => {
    load();
    const timer = setInterval(load, 12000);
    return () => clearInterval(timer);
  }, []);
  return [live, load];
}
function catalog(live) {
  const extra = (live?.siteProjects || []).map((item) => ({
    id: item.id,
    name: item.name,
    type: item.type || "Infrastructură",
    county: item.county || "",
    status: "În desfășurare",
    physical: 0,
    financial: 0,
    contract: item.contract || 0,
    currency: item.currency || "RON",
    executed: 0,
    invoice: 0,
    paid: 0,
    deadline: item.deadline || "—",
    pipe: "—",
    manholes: "—",
    team: 0,
    equipment: 0,
    issues: 0,
    color: "#74b6ff",
  }));
  return [...projects, ...extra].map((project) => {
    const margin = (live?.margins?.projects || []).find(
      (item) => item.projectId === project.id,
    );
    const openIssues = (live?.issues || []).filter(
      (item) =>
        item.project_id === project.id && item.status !== "Rezolvat",
    ).length;
    const executed = margin?.executedValue || 0;
    const contract = margin?.contract || 0;
    return {
      ...project,
      executed,
      contract,
      invoice: Math.max(
        0,
        (margin?.journalRevenue || 0) -
          (live?.invoices || [])
            .filter((row) => row.project_id === project.id)
            .reduce((sum, row) => sum + (row.total || 0), 0),
      ),
      paid: (live?.invoices || [])
        .filter((row) => row.project_id === project.id)
        .reduce((sum, row) => sum + (row.total || 0), 0),
      physical: contract
        ? Math.min(100, Math.round((executed / contract) * 100))
        : 0,
      financial: contract
        ? Math.min(100, Math.round((executed / contract) * 100))
        : 0,
      status: openIssues
        ? "Necesită atenție"
        : contract && executed >= contract * 0.75
          ? "În grafic"
          : "În desfășurare",
      pipe: "—",
      manholes: "—",
      team: 0,
      equipment: 0,
      issues: openIssues,
    };
  });
}

function Logo() {
  return (
    <div className="logo">
      <strong>
        E<span>XX</span>O
      </strong>
      <small>CONSTRUCT</small>
    </div>
  );
}
function Progress({ value, color = "#f9bb36" }) {
  return (
    <div className="progress">
      <i style={{ width: value + "%", background: color }} />
    </div>
  );
}
function Status({ children }) {
  let c = children.includes("grafic")
    ? "green"
    : children.includes("atenție")
      ? "red"
      : "amber";
  return <span className={"status " + c}>{children}</span>;
}
function Stat({ icon: Icon, label, value, tone }) {
  return (
    <div className="stat">
      <Icon className={tone || ""} />
      <div>
        <small>{label}</small>
        <strong>{value}</strong>
      </div>
    </div>
  );
}
function LockScreen() {
  const [tab, setTab] = useState("field"),
    [username, setUsername] = useState(""),
    [password, setPassword] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/auth/field-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      const d = await r.json();
      if (!r.ok) {
        setError(d.error || "Autentificare eșuată.");
        setBusy(false);
        return;
      }
      window.location.reload();
    } catch {
      setError("Conexiune eșuată. Încearcă din nou.");
      setBusy(false);
    }
  }
  return (
    <div className="lockScreen">
      <Logo />
      <h1>EXXO</h1>
      <div className="lockTabs">
        <button
          type="button"
          className={tab === "field" ? "active" : ""}
          onClick={() => setTab("field")}
        >
          Echipă teren
        </button>
        <button
          type="button"
          className={tab === "office" ? "active" : ""}
          onClick={() => setTab("office")}
        >
          Administrator
        </button>
      </div>
      {tab === "field" ? (
        <form className="lockForm" onSubmit={submit}>
          <label>
            Utilizator
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoCapitalize="none"
              autoComplete="username"
              required
            />
          </label>
          <label>
            Parolă
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
          </label>
          {error ? <p className="lockErr">{error}</p> : null}
          <button className="primary" type="submit" disabled={busy}>
            <I.LogIn /> {busy ? "Se conectează…" : "Conectare"}
          </button>
        </form>
      ) : (
        <>
          <p>Acces securizat prin contul de administrator DEVISTIQ.</p>
          <div className="lockRoles">
            <span>
              <I.ShieldCheck /> Exclusiv administrator
            </span>
          </div>
          <a className="primary" href="/api/auth/login">
            <I.LogIn /> Conectare prin DEVISTIQ
          </a>
        </>
      )}
    </div>
  );
}
function SyncBadge() {
  const [counts, setCounts] = useState(() => queueCounts());
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const busyRef = React.useRef(false);
  async function sync() {
    if (busyRef.current || !navigator.onLine) return;
    busyRef.current = true;
    setBusy(true);
    setNote("");
    const r = await flushQueues();
    setCounts(queueCounts());
    busyRef.current = false;
    setBusy(false);
    if (r.failed) setNote("Unele operații nu s-au putut trimite încă.");
    else if (r.topoSynced || r.fieldSynced)
      setNote(`Sincronizat: ${r.topoSynced + r.fieldSynced} operații.`);
    else setNote("Nimic de sincronizat.");
  }
  useEffect(() => {
    const onChange = () => {
      setCounts(queueCounts());
      sync();
    };
    if (queueCounts().total) sync();
    return onQueueChange(onChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!counts.total && !open) return null;
  return (
    <div className="notifyWrap">
      <button
        className="iconButton"
        onClick={() => setOpen((v) => !v)}
        aria-label="Sincronizare offline"
        title="Operații nesincronizate"
      >
        <I.CloudOff />
        {counts.total ? <b>{counts.total}</b> : null}
      </button>
      {open ? (
        <div className="notifyPanel syncPanel">
          <div className="notifyHead">
            <strong>Sincronizare offline</strong>
          </div>
          <div className="syncBody">
            <p>
              {counts.total
                ? `${counts.total} operații salvate local (${counts.topo} puncte topo, ${counts.field} bife șantier), în așteptare de semnal.`
                : "Totul e sincronizat."}
            </p>
            {note ? <p className="lockErr">{note}</p> : null}
            <button className="primary" onClick={sync} disabled={busy || !counts.total}>
              <I.RefreshCw /> {busy ? "Se sincronizează…" : "Sincronizează acum"}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
function PushToggle() {
  const [subscribed, setSubscribed] = useState(false),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState("");
  useEffect(() => {
    if (!pushSupported()) return;
    getPushSubscription().then((sub) => setSubscribed(!!sub));
  }, []);
  if (!pushSupported()) return null;
  async function toggle() {
    setBusy(true);
    setErr("");
    try {
      if (subscribed) {
        await disablePush();
        setSubscribed(false);
      } else {
        await enablePush();
        setSubscribed(true);
      }
    } catch (e) {
      setErr(e.message || "A apărut o eroare.");
    }
    setBusy(false);
  }
  return (
    <button
      className="iconButton"
      onClick={toggle}
      disabled={busy}
      title={
        err ||
        (subscribed
          ? "Dezactivează notificările push"
          : "Activează notificările push pe acest dispozitiv")
      }
    >
      {subscribed ? <I.Bell /> : <I.BellOff />}
    </button>
  );
}
function Header({
  onCommand,
  onMenu,
  live,
  go,
  reload,
  session,
  onLock,
  theme,
  onTheme,
}) {
  const [open, setOpen] = useState(false);
  const notes = live?.notifications || [];
  const unread = notes.filter((item) => !item.read).length;
  return (
    <header>
      <button className="menu" onClick={onMenu} aria-label="Meniu">
        <I.Menu />
      </button>
      <button className="command" onClick={onCommand}>
        <I.Search />
        <span>Caută proiecte, documente sau întreabă EXXO Brain…</span>
        <kbd>⌘ K</kbd>
      </button>
      <SyncBadge />
      <PushToggle />
      <div className="notifyWrap">
        <button
          className="iconButton"
          onClick={() => setOpen((value) => !value)}
          aria-label="Notificări"
        >
          <I.Bell />
          {unread ? <b>{unread}</b> : null}
        </button>
        {open ? (
          <div className="notifyPanel">
            <div className="notifyHead">
              <strong>Notificări</strong>
              <button
                onClick={() =>
                  fetch("/api/notifications/read", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: "{}",
                  }).then(() => {
                    reload?.();
                    setOpen(false);
                  })
                }
              >
                Marchează citite
              </button>
            </div>
            {notes.slice(0, 8).map((note) => (
              <button
                key={note.id}
                className={note.read ? "read" : ""}
                onClick={() => {
                  if (note.href) go(note.href);
                  setOpen(false);
                }}
              >
                <strong>{note.title}</strong>
                <small>{note.body}</small>
              </button>
            ))}
            {!notes.length ? <p>Nicio notificare.</p> : null}
          </div>
        ) : null}
      </div>
      <button
        className="iconButton"
        title={theme === "day" ? "Mod noapte" : "Mod zi"}
        onClick={onTheme}
      >
        {theme === "day" ? <I.Moon /> : <I.Sun />}
      </button>
      <div className="profile">
        <span>
          {(session?.name || "EX").slice(0, 2).toUpperCase()}
        </span>
        <div>
          <strong>{session?.name || "EXXO"}</strong>
          <small>{session?.title || ""}</small>
        </div>
        <button className="iconButton" title="Ieșire" onClick={onLock}>
          <I.Lock />
        </button>
      </div>
    </header>
  );
}
function Sidebar({ page, setPage, open, setOpen, session }) {
  const isField = session?.role === "field";
  const items = isField
    ? nav.filter(([name]) => FIELD_PAGES.includes(name))
    : nav;
  const navButton = ([name, Icon]) => (
    <button
      key={name}
      className={page === name ? "active" : ""}
      onClick={() => {
        setPage(name);
        setOpen(false);
      }}
    >
      <Icon />
      {name}
    </button>
  );
  return (
    <aside className={open ? "open" : ""}>
      <Logo />
      <button className="close" onClick={() => setOpen(false)}>
        <I.X />
      </button>
      <div className="product">
        EXXO Command Center
        <small>{isField ? "Mod teren" : "SC Exxo Construct SRL"}</small>
      </div>
      {isField ? (
        <nav>{items.map(navButton)}</nav>
      ) : (
        <nav className="navGrouped">
          {navGroups.map((group) => (
            <div className="navGroup" key={group.label}>
              <small>{group.label}</small>
              {group.items
                .map((name) => items.find((item) => item[0] === name))
                .filter(Boolean)
                .map(navButton)}
            </div>
          ))}
        </nav>
      )}
      <div className="asideFoot">
        <i />
        <p>
          Construim infrastructura
          <br />
          de mâine.
        </p>
        <small>v3.0.0</small>
      </div>
    </aside>
  );
}
function PageHead({ title, sub, action }) {
  return (
    <div className="pageHead">
      <div>
        <h1>{title}</h1>
        <p>{sub}</p>
      </div>
      {action}
    </div>
  );
}
function ProgressChart({ projects }) {
  const [projectId, setProjectId] = useState(projects[0]?.id || "corbii"),
    [weeks, setWeeks] = useState(null),
    [table, setTable] = useState(false),
    [hover, setHover] = useState(null);
  useEffect(() => {
    fetch(`/api/progress?projectId=${projectId}`)
      .then((r) => r.json())
      .then((d) => setWeeks(d.weeks || []))
      .catch(() => setWeeks([]));
  }, [projectId]);
  const total = (weeks || []).reduce((s, w) => s + w.ml, 0);
  const maxMl = Math.max(1, ...(weeks || []).map((w) => w.ml));
  const W = 640,
    H = 160,
    padL = 8,
    padR = 8,
    padB = 22,
    padT = 10;
  const plotW = W - padL - padR,
    plotH = H - padT - padB;
  const gap = 3;
  const barW = weeks?.length ? plotW / weeks.length - gap : 0;
  return (
    <section className="panel progressChart">
      <div className="panelTitle">
        <div>
          <h2>Progres executat</h2>
          <small>{total.toFixed(0)} ml total · metri liniari pe săptămână</small>
        </div>
        <div className="progressControls">
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button className="secondary" onClick={() => setTable((v) => !v)}>
            {table ? "Grafic" : "Tabel"}
          </button>
        </div>
      </div>
      {weeks === null ? (
        <p className="empty">Se încarcă…</p>
      ) : !weeks.length ? (
        <p className="empty">Fără execuții înregistrate încă pentru acest proiect.</p>
      ) : table ? (
        <table className="progressTable">
          <thead>
            <tr>
              <th>Săptămână</th>
              <th>Ml executați</th>
              <th>Cumulat</th>
            </tr>
          </thead>
          <tbody>
            {weeks.map((w) => (
              <tr key={w.week}>
                <td>{fmtWhen(w.weekStart)}</td>
                <td>{w.ml.toFixed(1)}</td>
                <td>{w.cumulativeMl.toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="progressSvgWrap">
          <svg viewBox={`0 0 ${W} ${H}`} className="progressSvg" role="img">
            <line
              x1={padL}
              y1={H - padB}
              x2={W - padR}
              y2={H - padB}
              className="progressBaseline"
            />
            {weeks.map((w, i) => {
              const h = (w.ml / maxMl) * plotH;
              const x = padL + i * (barW + gap);
              const y = H - padB - h;
              return (
                <rect
                  key={w.week}
                  x={x}
                  y={y}
                  width={Math.max(1, barW)}
                  height={Math.max(1, h)}
                  rx={Math.min(4, barW / 2)}
                  className={"progressBar" + (hover === i ? " hover" : "")}
                  onMouseEnter={() => setHover(i)}
                  onMouseLeave={() => setHover(null)}
                >
                  <title>{`${fmtWhen(w.weekStart)}: ${w.ml.toFixed(1)} ml`}</title>
                </rect>
              );
            })}
          </svg>
          {hover != null ? (
            <div className="progressTip">
              {fmtWhen(weeks[hover].weekStart)} · {weeks[hover].ml.toFixed(1)} ml
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
function Dashboard({ go, live, weather, reload, session }) {
  const list = catalog(live);
  const openIssues = (live?.issues || []).filter(
    (item) => item.status !== "Rezolvat",
  ).length;
  const todayQty = (live?.quantities || [])
    .filter((item) => item.work_date === new Date().toISOString().slice(0, 10))
    .reduce((sum, item) => sum + (item.quantity || 0), 0);
  const executed = (live?.margins?.projects || []).reduce(
    (sum, item) => sum + (item.executedValue || 0),
    0,
  );
  const toInvoice = (live?.margins?.projects || []).reduce(
    (sum, item) =>
      sum + Math.max(0, (item.journalRevenue || 0) - (item.pairedCost ? 0 : 0)),
    0,
  );
  const invoiced = (live?.invoices || []).reduce(
    (sum, item) => sum + (item.total || 0),
    0,
  );
  return (
    <>
      <PageHead
        title={`Bună${session?.name ? ", " + session.name.split(" ")[0] : " dimineața"}`}
        sub="Date live din jurnale, topologie, costuri și probleme."
        action={
          <div className="date">
            <I.CalendarDays />{" "}
            {new Date().toLocaleDateString("ro-RO", {
              weekday: "long",
              day: "numeric",
              month: "long",
              year: "numeric",
            })}
            <br />
            <I.CloudSun /> {weather?.summary || "Meteo în curs de încărcare"}
          </div>
        }
      />
      <div className="quickActions">
        <button
          className="quickAction"
          onClick={async () => {
            const brief = await fetch("/api/brief/send", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ projectId: "corbii" }),
            }).then((r) => r.json());
            await navigator.clipboard?.writeText(brief.text);
            open(brief.whatsapp, "_blank");
            reload?.();
          }}
        >
          <I.Send />
          <span>
            Brief de luni
            <small>Trimite pe WhatsApp</small>
          </span>
        </button>
        <a className="quickAction" href="/api/weekly/corbii.zip">
          <I.Package />
          <span>
            Pachet săptămânal
            <small>Descarcă pentru beneficiar</small>
          </span>
        </a>
        <a className="quickAction" href="/api/reel/corbii" target="_blank" rel="noreferrer">
          <I.Clapperboard />
          <span>
            Trailer 12s
            <small>Vezi videoclipul șantierului</small>
          </span>
        </a>
        <button
          className="quickAction"
          onClick={async () => {
            await fetch("/api/projects/corbii/clone", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ name: "Șantier nou din Corbii" }),
            });
            reload?.();
          }}
        >
          <I.CopyPlus />
          <span>
            Clonează șantier
            <small>Pornește un proiect nou similar</small>
          </span>
        </button>
      </div>
      <div className="stats">
        <Stat
          icon={I.Building2}
          label="Șantiere active"
          value={String(list.length)}
          tone="amber"
        />
        <Stat
          icon={I.Users}
          label="Jurnale"
          value={String((live?.logs || []).length)}
        />
        <Stat
          icon={I.Tractor}
          label="Ore utilaj"
          value={String(
            Math.round(
              (live?.equipmentHours || []).reduce(
                (sum, item) => sum + (item.hours || 0),
                0,
              ),
            ),
          )}
        />
        <Stat
          icon={I.Ruler}
          label="Executat azi"
          value={`${todayQty.toFixed(0)} u`}
        />
        <Stat
          icon={I.TriangleAlert}
          label="Probleme deschise"
          value={String(openIssues)}
          tone="red"
        />
        <Stat
          icon={I.Database}
          label="Valoare executată"
          value={fmt(executed)}
        />
        <Stat
          icon={I.ReceiptText}
          label="Venit jurnale"
          value={fmt(toInvoice)}
        />
        <Stat icon={I.Wallet} label="Facturat" value={fmt(invoiced)} />
      </div>
      <ProgressChart projects={list} />
      <div className="dashSplit">
        <section className="panel brief">
          <div className="panelTitle">
            <div>
              <I.Sun />
              <h2>
                Morning Brief
                <small>
                  {(live?.issues || []).filter((i) => i.status !== "Rezolvat")
                    .length || "Nicio"}{" "}
                  alerte din date reale
                </small>
              </h2>
            </div>
            <button onClick={() => go("Issues / Claims")}>
              Vezi toate <I.ArrowRight />
            </button>
          </div>
          {(live?.issues || [])
            .filter((i) => i.status !== "Rezolvat")
            .slice(0, 5)
            .map((item, i) => (
              <div className="briefRow" key={item.id}>
                <b className={item.priority === "Critic" ? "red" : "amber"}>
                  {i + 1}
                </b>
                <div>
                  <strong>
                    {item.code} · {item.title}
                  </strong>
                  <small>{item.note}</small>
                </div>
                <Status>{item.priority}</Status>
              </div>
            ))}
          {!(live?.issues || []).filter((i) => i.status !== "Rezolvat").length ? (
            <div className="empty">Nicio problemă deschisă. Platforma e curată.</div>
          ) : null}
        </section>
        <section className="panel activity">
          <div className="panelTitle">
            <h2>Activitate în teren</h2>
            <button onClick={() => go("Site Live")}>
              Site Live <I.ArrowRight />
            </button>
          </div>
          <div className="map">
            <div className="roads" />
            <span className="pin p1">Corbeanca</span>
            <span className="pin p2">Buftea</span>
            <span className="pin p3">Corbii Mari</span>
          </div>
          <div className="mapStats">
            <Stat
              icon={I.MapPin}
              label="șantiere în lucru"
              value={String(catalog(live).length || "—")}
            />
            <Stat
              icon={I.ClipboardList}
              label="jurnale azi"
              value={String(
                (live?.logs || []).filter(
                  (l) =>
                    String(l.work_date || l.created_at || "").slice(0, 10) ===
                    new Date().toISOString().slice(0, 10),
                ).length,
              )}
            />
          </div>
        </section>
      </div>
      <ProjectTable compact go={go} live={live} />
    </>
  );
}
function ProjectTable({ compact = false, go, live }) {
  const [filter, setFilter] = useState("all");
  const list = catalog(live).filter((project) => {
    if (filter === "attention") return project.status.includes("atenție");
    if (filter === "running") return project.status.includes("desfășurare");
    return true;
  });
  return (
    <section className={"panel projectTable " + (compact ? "compact" : "")}>
      <div className="panelTitle">
        <h2>
          {compact
            ? "Proiecte — operațiuni în desfășurare"
            : "Portofoliu proiecte"}
          <small>
            {list.length} șantiere · {fmtMixed(list)} contractat
          </small>
        </h2>
        <div className="filters">
          <button
            className={filter === "all" ? "chosen" : ""}
            onClick={() => setFilter("all")}
          >
            Toate ({catalog(live).length})
          </button>
          <button
            className={filter === "running" ? "chosen" : ""}
            onClick={() => setFilter("running")}
          >
            În desfășurare
          </button>
          <button
            className={filter === "attention" ? "chosen" : ""}
            onClick={() => setFilter("attention")}
          >
            În atenție
          </button>
        </div>
      </div>
      <div className="tableHead">
        <span>Proiect</span>
        <span>Progres fizic</span>
        <span>Executat / total</span>
        <span>Financiar</span>
        <span>De facturat</span>
        <span>Status</span>
      </div>
      {list.map((p) => (
        <button
          className="projectRow"
          key={p.id}
          onClick={() => go("Proiecte", p.id)}
        >
          <span>
            <strong>{p.name}</strong>
            <small>
              {p.type} · {p.county}
            </small>
          </span>
          <span>
            <Progress value={p.physical} color={p.color} />
            <b style={{ color: p.color }}>{p.physical}%</b>
          </span>
          <span>
            <strong>{p.pipe}</strong>
            <small>{p.manholes} cămine</small>
          </span>
          <span>
            <strong>{fmt(p.executed)}</strong>
            <small>{p.financial}% financiar</small>
          </span>
          <span>
            <strong>{fmt(p.invoice)}</strong>
          </span>
          <span>
            <Status>{p.status}</Status>
            <I.ChevronRight />
          </span>
        </button>
      ))}
    </section>
  );
}
function Projects({ selected, setSelected, live, go }) {
  const [modal, setModal] = useState(false);
  let p = catalog(live).find((x) => x.id === selected);
  if (p)
    return (
      <>
        <button className="back" onClick={() => setSelected(null)}>
          <I.ArrowLeft /> Înapoi la proiecte
        </button>
        <PageHead
          title={p.name}
          sub={`${p.type} · ${p.county}`}
          action={<Status>{p.status}</Status>}
        />
        <div className="projectHero panel">
          <div>
            <small>PROGRES FIZIC</small>
            <strong>{p.physical}%</strong>
            <Progress value={p.physical} color={p.color} />
          </div>
          <div>
            <small>PROGRES FINANCIAR</small>
            <strong>{p.financial}%</strong>
            <Progress value={p.financial} color="#58a6ff" />
          </div>
          <div>
            <small>VALOARE CONTRACT</small>
            <strong>{fmt(p.contract, p.currency)}</strong>
            <span>Termen: {p.deadline}</span>
          </div>
        </div>
        <div className="infoGrid">
          {[
            ["Conductă montată", p.pipe, I.Ruler],
            ["Cămine montate", p.manholes, I.CircleDot],
            ["Echipă mobilizată", p.team + " oameni", I.Users],
            ["Utilaje alocate", p.equipment, I.Tractor],
            ["Probleme deschise", p.issues, I.TriangleAlert],
            [
              "Documente",
              String(
                (live?.documents || []).filter((d) => d.project_id === p.id)
                  .length,
              ) + " fișiere",
              I.FolderOpen,
            ],
          ].map(([a, b, Icon, target]) => (
            <div className="panel info" key={a}>
              <Icon />
              <small>{a}</small>
              <strong>{b}</strong>
              <button
                onClick={() =>
                  go(
                    target ||
                      (a.includes("Problem")
                        ? "Issues / Claims"
                        : a.includes("Document")
                          ? "Documente"
                          : a.includes("Utilaj") || a.includes("Echip")
                            ? "Site Live"
                            : "Topo & As-Built"),
                  )
                }
              >
                Deschide <I.ArrowUpRight />
              </button>
            </div>
          ))}
        </div>
        <section className="panel timeline">
          <div className="panelTitle">
            <h2>Ultimele actualizări</h2>
            <button onClick={() => go("Site Live")}>Vezi jurnalul</button>
          </div>
          {activities
            .filter((a) => a.project === p.name || p.name === "Corbii Mari")
            .slice(0, 3)
            .map((a) => (
              <div className="timelineRow" key={a.time + a.title}>
                <time>{a.time}</time>
                <i className={a.tone} />
                <div>
                  <strong>{a.title}</strong>
                  <small>{a.detail}</small>
                </div>
              </div>
            ))}
        </section>
      </>
    );
  return (
    <>
      <PageHead
        title="Proiecte"
        sub="Control fizic, financiar și operațional pentru fiecare șantier."
        action={
          <button className="primary" onClick={() => setModal(true)}>
            <I.Plus /> Proiect nou
          </button>
        }
      />
      <ProjectTable go={(x, id) => setSelected(id)} live={live} />
      {modal ? (
        <div className="modalWrap" onMouseDown={() => setModal(false)}>
          <form
            className="modal"
            onMouseDown={(e) => e.stopPropagation()}
            onSubmit={async (e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              await fetch("/api/projects", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  name: f.get("name"),
                  type: f.get("type"),
                  county: f.get("county"),
                  deadline: f.get("deadline"),
                  contract: Number(f.get("contract")) || 0,
                  currency: f.get("currency"),
                }),
              });
              setModal(false);
              location.reload();
            }}
          >
            <button
              type="button"
              className="modalClose"
              onClick={() => setModal(false)}
            >
              <I.X />
            </button>
            <h2>Proiect nou</h2>
            <label>
              Nume
              <input name="name" required placeholder="Ex. Crevedia" />
            </label>
            <label>
              Tip
              <input name="type" defaultValue="Rețea apă și canalizare" />
            </label>
            <label>
              Județ
              <input name="county" defaultValue="Dâmbovița" />
            </label>
            <label>
              Termen
              <input name="deadline" type="date" defaultValue="2026-12-15" required />
            </label>
            <label>
              Valoare contract
              <div className="contractValueRow">
                <input name="contract" type="number" min="0" step="0.01" defaultValue="0" />
                <select name="currency" defaultValue="RON">
                  <option value="RON">Lei (RON)</option>
                  <option value="EUR">Euro (EUR)</option>
                </select>
              </div>
            </label>
            <button className="primary">Salvează proiectul</button>
          </form>
        </div>
      ) : null}
    </>
  );
}
function SiteLive({ live, reload, list }) {
  const [saved, setSaved] = useState(false),
    [busy, setBusy] = useState(false),
    [projectId, setProjectId] = useState("corbii"),
    [items, setItems] = useState([]),
    [segments, setSegments] = useState([]),
    [assets, setAssets] = useState([]),
    [segmentId, setSegmentId] = useState(""),
    [fromCode, setFromCode] = useState(""),
    [toCode, setToCode] = useState(""),
    [itemId, setItemId] = useState(""),
    [quantity, setQuantity] = useState(""),
    [weather, setWeather] = useState(null),
    [photoFiles, setPhotoFiles] = useState([]),
    [listening, setListening] = useState(false),
    [transcript, setTranscript] = useState("");
  useEffect(() => {
    fetch("/api/state")
      .then((r) => r.json())
      .then((d) => {
        const next = d.items || [];
        setItems(next);
        const first = next.find((item) => item.project_id === projectId);
        if (first) setItemId(String(first.id));
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    fetch(`/api/topo?projectId=${projectId}`)
      .then((r) => r.json())
      .then((d) => {
        setSegments(d.segments || []);
        setAssets(d.assets || []);
        setSegmentId("");
      })
      .catch(() => setSegments([]));
    fetch(`/api/weather?projectId=${projectId}`)
      .then((r) => r.json())
      .then(setWeather)
      .catch(() => {});
    const first = items.find((item) => item.project_id === projectId);
    if (first) setItemId(String(first.id));
  }, [projectId]);
  const available = items.filter((i) => i.project_id === projectId);
  const selectedSegment = segments.find(
    (segment) => String(segment.id) === String(segmentId),
  );
  function listen() {
    const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Rec) {
      (async () => {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: true,
          });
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
            setTranscript(
              parsed.text ||
                "Audio salvat. Instalează whisper local pentru transcriere automată.",
            );
            if (parsed.fromCode) setFromCode(parsed.fromCode);
            if (parsed.toCode) setToCode(parsed.toCode);
            if (parsed.quantity) setQuantity(String(parsed.quantity));
            setListening(false);
          };
          rec.start();
          setListening(true);
          setTimeout(() => rec.stop(), 8000);
        } catch {
          setTranscript("Microfonul nu e disponibil.");
        }
      })();
      return;
    }
    const rec = new Rec();
    rec.lang = "ro-RO";
    rec.onstart = () => setListening(true);
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    rec.onresult = async (event) => {
      const text = event.results[0][0].transcript;
      setTranscript(text);
      const parsed = await fetch("/api/voice/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, projectId }),
      }).then((r) => r.json());
      if (parsed.fromCode) setFromCode(parsed.fromCode);
      if (parsed.toCode) setToCode(parsed.toCode);
      if (parsed.fromCode && parsed.toCode) {
        const hit = segments.find(
          (s) =>
            (s.from_code === parsed.fromCode && s.to_code === parsed.toCode) ||
            (s.from_code === parsed.toCode && s.to_code === parsed.fromCode),
        );
        if (hit) chooseSegment(String(hit.id));
      }
      if (parsed.quantity) setQuantity(String(parsed.quantity));
    };
    rec.start();
  }
  function chooseSegment(id) {
    setSegmentId(id);
    const segment = segments.find((item) => String(item.id) === String(id));
    if (!segment) return;
    if (segment.length_m) setQuantity(segment.length_m.toFixed(2));
    const suggested = segment.suggestedItem;
    if (suggested) setItemId(String(suggested.id));
  }
  async function save(e) {
    e.preventDefault();
    const f = new FormData(e.currentTarget),
      item = available.find((i) => String(i.id) === (itemId || f.get("itemId")));
    setBusy(true);
    try {
      const r = await fetch("/api/logs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          workDate: f.get("workDate") || "2026-09-10",
          team: f.get("team"),
          equipment: f.get("equipment"),
          notes: f.get("notes"),
          segmentId: segmentId ? Number(segmentId) : null,
          fromCode: selectedSegment?.from_code || fromCode,
          toCode: selectedSegment?.to_code || toCode,
          weather,
          crew: String(f.get("crew") || "")
            .split(/\n|,/)
            .map((line) => line.trim())
            .filter(Boolean)
            .map((line) => {
              const match = line.match(/(.+?)[\s:]+(\d+(?:[.,]\d+)?)/);
              return match
                ? { person: match[1].trim(), hours: Number(match[2].replace(",", ".")) }
                : { person: line, hours: 8 };
            }),
          equipmentHours: [
            {
              name: f.get("equipment"),
              hours: Number(f.get("equipHours")) || 0,
              rate: Number(f.get("equipRate")) || 0,
            },
          ].filter((row) => row.hours),
          materials: [
            {
              code: f.get("matCode"),
              name: f.get("matName"),
              unit: f.get("matUnit") || "mc",
              quantity: Number(f.get("matQty")) || 0,
              unitPrice: Number(f.get("matPrice")) || 0,
            },
          ].filter((row) => row.quantity),
          costs: {
            labor: Number(f.get("laborCost")),
            equipment:
              Number(f.get("equipmentCost")) ||
              (Number(f.get("equipHours")) || 0) *
                (Number(f.get("equipRate")) || 0),
            materials: Number(f.get("materialCost")),
            fuel: Number(f.get("fuelCost")),
          },
          quantities: [
            {
              itemId: item?.id || null,
              description: item?.description || f.get("activity"),
              quantity: Number(f.get("quantity")),
              unit: item?.unit || "ml",
            },
          ],
        }),
      });
      if (!r.ok) throw Error();
      const created = await r.json();
      if (photoFiles.length) {
        const body = new FormData();
        body.append("projectId", projectId);
        body.append("entityType", "log");
        body.append("entityId", String(created.id));
        body.append(
          "assetCode",
          selectedSegment?.from_code || fromCode || "",
        );
        body.append("kind", "photo");
        for (const file of photoFiles) body.append("files", file);
        await fetch("/api/attachments", { method: "POST", body });
      }
      if (!segmentId && fromCode && toCode) {
        await fetch("/api/topo/executed", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            fromCode,
            toCode,
            estimateItemId: item?.id,
            quantity: Number(f.get("quantity")),
            unit: item?.unit || "ml",
          }),
        });
      }
      setSaved(true);
      setPhotoFiles([]);
      reload?.();
      setTimeout(() => setSaved(false), 2400);
    } catch {
      alert(
        "Serviciul local EXXO nu răspunde. Pornește aplicația cu npm run dev.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHead
        title="Site Live"
        sub={
          weather?.summary
            ? `Jurnal de teren · ${weather.summary}`
            : "Jurnalul de teren al zilei"
        }
      />
      <div className="liveGrid">
        <form className="panel daily" onSubmit={save}>
          <div className="panelTitle">
            <h2>Raport zilnic</h2>
            <Status>În lucru</Status>
          </div>
          <label>
            Șantier
            <select
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            >
              {(list || catalog(live)).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <div className="form2">
            <label>
              Data lucrării
              <input
                name="workDate"
                type="date"
                defaultValue={new Date().toISOString().slice(0, 10)}
              />
            </label>
            <label>
              Echipă
              <input name="team" placeholder="Echipă" />
            </label>
            <label>
              Pontaj (Nume ore)
              <textarea
                name="crew"
                placeholder={"Nume ore\nNume ore"}
              />
            </label>
            <label>
              Utilaje
              <input
                name="equipment"
                placeholder="Utilaje"
              />
            </label>
            <label>
              Tronson executat
              <select
                value={segmentId}
                onChange={(e) => chooseSegment(e.target.value)}
              >
                <option value="">Selectează cămin amonte → aval</option>
                {segments.map((segment) => (
                  <option key={segment.id} value={segment.id}>
                    {segment.from_code} → {segment.to_code} ·{" "}
                    {segment.length_m.toFixed(1)} m
                    {segment.status === "executed" ? " · deja executat" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Poziție de deviz
              <select
                name="itemId"
                value={itemId}
                onChange={(e) => setItemId(e.target.value)}
              >
                {available.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.code} · {i.description}
                  </option>
                ))}
                <option value="">Lucrare suplimentară / fără poziție</option>
              </select>
            </label>
            <label>
              Cantitate executată
              <input
                name="quantity"
                type="number"
                step="0.01"
                min="0"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
              />
            </label>
          </div>
          <div className="form2">
            <label>
              Amonte (desen)
              <select
                value={fromCode}
                onChange={(e) => setFromCode(e.target.value)}
              >
                <option value="">Cămin amonte</option>
                {assets.map((asset) => (
                  <option key={asset.id} value={asset.code}>
                    {asset.code}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Aval (desen)
              <select
                value={toCode}
                onChange={(e) => setToCode(e.target.value)}
              >
                <option value="">Cămin aval</option>
                {assets.map((asset) => (
                  <option key={asset.id} value={asset.code}>
                    {asset.code}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {selectedSegment ? (
            <p className="segmentHint">
              {selectedSegment.from_code} (amonte) → {selectedSegment.to_code}{" "}
              (aval) · {selectedSegment.length_m.toFixed(1)} m
              {selectedSegment.slope != null
                ? ` · pantă ${selectedSegment.slope.toFixed(2)}%`
                : " · pantă nedeterminată fără cote de radier"}
            </p>
          ) : fromCode && toCode ? (
            <p className="segmentHint">
              Tronson desenat din teren: {fromCode} → {toCode}
            </p>
          ) : null}
          <label>
            Activitate
            <input name="activity" placeholder="Montaj conductă…" />
          </label>
          <label>
            Observații
            <textarea name="notes" placeholder="Note de teren…" />
          </label>
          <div className="costBlock">
            <div className="costTitle">
              <I.Calculator />
              <strong>Cost real al zilei</strong>
              <small>folosit la marja proiectului</small>
            </div>
            <div className="form2">
              <label>
                Manoperă
                <input
                  name="laborCost"
                  type="number"
                  min="0"
                  defaultValue="0"
                />
                <span>lei</span>
              </label>
              <label>
                Utilaje
                <input
                  name="equipmentCost"
                  type="number"
                  min="0"
                  defaultValue="0"
                />
                <span>lei</span>
              </label>
              <label>
                Materiale
                <input
                  name="materialCost"
                  type="number"
                  min="0"
                  defaultValue="0"
                />
                <span>lei</span>
              </label>
              <label>
                Combustibil
                <input
                  name="fuelCost"
                  type="number"
                  min="0"
                  defaultValue="0"
                />
                <span>lei</span>
              </label>
            </div>
          </div>
          <div className="form2">
            <label>
              Ore utilaj
              <input name="equipHours" type="number" min="0" step="0.5" defaultValue="0" />
            </label>
            <label>
              Tarif utilaj
              <input name="equipRate" type="number" min="0" defaultValue="0" />
              <span>lei/h</span>
            </label>
            <label>
              Material (cod)
              <input name="matCode" placeholder="Cod material" />
            </label>
            <label>
              Consum material
              <input name="matQty" type="number" min="0" step="0.01" defaultValue="0" />
            </label>
          </div>
          <input type="hidden" name="matName" value="Nisip de pat" />
          <input type="hidden" name="matUnit" value="mc" />
          <input type="hidden" name="matPrice" value="95" />
          <label className="upload photoUpload">
            <I.Camera />
            <strong>Fotografii jurnal</strong>
            <small>
              {photoFiles.length
                ? `${photoFiles.length} fișiere gata de salvat`
                : "Se salvează cu GPS dacă e disponibil"}
            </small>
            <input
              type="file"
              hidden
              accept="image/*"
              multiple
              capture="environment"
              onChange={(e) => setPhotoFiles([...e.target.files])}
            />
          </label>
          <label className="upload">
            <I.MessageCircle />
            <strong>Ingest WhatsApp</strong>
            <small>Poze sau export chat (.txt) — asociază CM/CP din legendă</small>
            <input
              type="file"
              hidden
              multiple
              accept="image/*,.txt"
              onChange={async (e) => {
                if (!e.target.files?.length) return;
                const body = new FormData();
                body.append("projectId", projectId);
                body.append("sender", "WhatsApp teren");
                for (const file of e.target.files) body.append("files", file);
                await fetch("/api/whatsapp/ingest", { method: "POST", body });
                reload?.();
                e.target.value = "";
                setSaved(true);
                setTimeout(() => setSaved(false), 2000);
              }}
            />
          </label>
          <button
            type="button"
            className={"secondary " + (listening ? "liveMic" : "")}
            onClick={listen}
          >
            <I.Mic /> {listening ? "Ascult…" : "Dictează jurnalul"}
          </button>
          {transcript ? <p className="segmentHint">„{transcript}”</p> : null}
          <button className="primary submitLog" disabled={busy}>
            <I.Check /> {busy ? "Se salvează…" : "Închide și transmite ziua"}
          </button>
          {saved ? (
            <div className="toast">
              <I.CheckCircle /> Jurnal salvat și cantități centralizate.
            </div>
          ) : null}
        </form>
        <section className="panel feed">
          <div className="panelTitle">
            <h2>Flux operațional</h2>
            <small>{weather?.summary || ""}</small>
          </div>
          {(live?.logs || [])
            .filter((log) => log.project_id === projectId)
            .slice(0, 12)
            .map((log) => (
              <div className="timelineRow" key={log.id}>
                <time>{log.work_date?.slice(5) || fmtWhen(log.created_at)}</time>
                <i className="green" />
                <div>
                  <strong>
                    {log.from_code
                      ? `${log.from_code} → ${log.to_code}`
                      : log.team}
                  </strong>
                  <small>{log.notes}</small>
                </div>
              </div>
            ))}
          {(live?.whatsapp || [])
            .filter((item) => item.project_id === projectId)
            .slice(0, 6)
            .map((item) => (
              <div className="timelineRow" key={`wa-${item.id}`}>
                <time>WA</time>
                <i className="amber" />
                <div>
                  <strong>
                    {item.sender} {item.asset_code ? `· ${item.asset_code}` : ""}
                  </strong>
                  <small>{item.body}</small>
                </div>
              </div>
            ))}
        </section>
      </div>
    </>
  );
}
function Statements() {
  const [data, setData] = useState({
      estimates: [],
      items: [],
      statements: [],
      claims: [],
    }),
    [projectId, setProjectId] = useState("corbii"),
    [period, setPeriod] = useState("2026-09"),
    [selected, setSelected] = useState(null),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const load = () =>
    fetch("/api/state")
      .then((r) => r.json())
      .then(setData);
  useEffect(() => {
    load().catch(() => setNotice("Serviciul local EXXO nu răspunde."));
  }, []);
  async function draft() {
    setBusy(true);
    const r = await fetch("/api/statements/draft", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, period }),
    });
    const d = await r.json();
    await load();
    setSelected(d.id);
    setNotice(
      d.reused
        ? "Am deschis situația existentă."
        : "Situația a fost generată din jurnalele validate.",
    );
    setBusy(false);
  }
  async function approve(id) {
    await fetch(`/api/statements/${id}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        justification: "Verificat și aprobat de administrator",
      }),
    });
    await load();
    setNotice("Situația a fost aprobată și este pregătită pentru export.");
  }
  async function importExcel(e) {
    const file = e.target.files[0];
    if (!file) return;
    const body = new FormData();
    body.append("file", file);
    body.append("projectId", projectId);
    body.append("name", file.name);
    const r = await fetch("/api/import/excel", { method: "POST", body });
    const d = await r.json();
    if (!r.ok) {
      setNotice(d.error);
      return;
    }
    await load();
    setNotice(`Deviz importat: ${d.items} poziții validate.`);
  }
  async function importDevistiq() {
    const sample = [
      {
        code: "RAC-DN160",
        description: "Racord canalizare DN160",
        unit: "buc",
        contractQty: 84,
        unitPrice: 1280,
        previousQty: 22,
      },
      {
        code: "REF-ASFLT",
        description: "Refacere strat asfaltic",
        unit: "mp",
        contractQty: 1250,
        unitPrice: 185,
        previousQty: 310,
      },
    ];
    await fetch("/api/import/devistiq", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        name: "Sincronizare Devistiq · demo",
        items: sample,
      }),
    });
    await load();
    setNotice("Exportul Devistiq a fost sincronizat și validat.");
  }
  const statement =
      data.statements.find((s) => s.id === selected) || data.statements[0],
    project = projects.find((p) => p.id === projectId);
  return (
    <>
      <PageHead
        title="Situații de lucrări"
        sub="Din jurnalul de teren în documente gata de aprobare și facturare."
        action={
          <button className="primary" onClick={draft} disabled={busy}>
            <I.Sparkles /> {busy ? "Se calculează…" : "Generează situație"}
          </button>
        }
      />
      {notice ? (
        <div className="notice">
          <I.Info />
          {notice}
        </div>
      ) : null}
      <div className="statementToolbar panel">
        <label>
          Proiect
          <select
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Perioadă
          <input
            type="month"
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
          />
        </label>
        <div className="importActions">
          <label className="secondary">
            <I.FileSpreadsheet /> Import Excel
            <input type="file" accept=".xlsx" hidden onChange={importExcel} />
          </label>
          <button className="secondary" onClick={importDevistiq}>
            <I.RefreshCw /> Sincronizează Devistiq
          </button>
        </div>
      </div>
      <div className="statementGrid">
        <section className="panel">
          <div className="panelTitle">
            <h2>
              Devize contractuale
              <small>{project?.name} · surse centralizate</small>
            </h2>
          </div>
          {data.estimates
            .filter((e) => e.project_id === projectId)
            .map((e) => (
              <div className="estimateRow" key={e.id}>
                <div>
                  <strong>{e.name}</strong>
                  <small>
                    {e.item_count} poziții · import {e.source}
                  </small>
                </div>
                <span>{fmt(e.contract_total)}</span>
                <Status>
                  {e.source === "devistiq" ? "Devistiq" : "Validat"}
                </Status>
              </div>
            ))}
          {!data.estimates.some((e) => e.project_id === projectId) ? (
            <div className="empty">Nu există deviz pentru proiect.</div>
          ) : null}
        </section>
        <section className="panel">
          <div className="panelTitle">
            <h2>
              Claims excluse<small>Nu intră în situația contractuală</small>
            </h2>
            <span className="claimCount">
              {data.claims.filter((c) => c.project_id === projectId).length}
            </span>
          </div>
          {data.claims
            .filter((c) => c.project_id === projectId)
            .map((c) => (
              <div className="claimRow" key={c.id}>
                <I.ShieldAlert />
                <div>
                  <strong>{c.title}</strong>
                  <small>
                    {c.reason} · {c.quantity} {c.unit}
                  </small>
                </div>
                <Status>Separat</Status>
              </div>
            ))}
          {!data.claims.some((c) => c.project_id === projectId) ? (
            <div className="empty">
              Nicio depășire sau lucrare suplimentară.
            </div>
          ) : null}
        </section>
      </div>
      <section className="panel statementList">
        <div className="panelTitle">
          <h2>
            Situații generate<small>Control și trasabilitate financiară</small>
          </h2>
        </div>
        {data.statements.length ? (
          <div className="statementHead">
            <span>Nr.</span>
            <span>Proiect / perioadă</span>
            <span>Valoare</span>
            <span>Status</span>
            <span>Acțiuni</span>
          </div>
        ) : null}
        {data.statements.map((s) => (
          <div className="statementRow" key={s.id}>
            <b>SL-{String(s.id).padStart(3, "0")}</b>
            <span>
              <strong>
                {projects.find((p) => p.id === s.project_id)?.name ||
                  s.project_id}
              </strong>
              <small>{s.period}</small>
            </span>
            <strong>{fmt(s.total)}</strong>
            <Status>
              {s.status === "approved" ? "Aprobat" : "De aprobat"}
            </Status>
            <div>
              {s.status !== "approved" ? (
                <button className="approve" onClick={() => approve(s.id)}>
                  <I.CheckCircle /> Aprobă
                </button>
              ) : (
                <>
                  <a href={`/api/statements/${s.id}/export.xlsx`}>
                    <I.FileSpreadsheet /> Excel
                  </a>
                  <a href={`/api/statements/${s.id}/export.pdf`}>
                    <I.FileText /> PDF
                  </a>
                  <a href={`/api/statements/${s.id}/appendix.pdf`}>
                    <I.Paperclip /> Anexă
                  </a>
                  <button
                    className="approve"
                    onClick={async () => {
                      const r = await fetch(
                        `/api/statements/${s.id}/invoice`,
                        { method: "POST" },
                      );
                      const d = await r.json();
                      await load();
                      setNotice(
                        d.reused
                          ? "Factura există deja."
                          : `Factură ${d.number} emisă.`,
                      );
                    }}
                  >
                    <I.Receipt /> Factură
                  </button>
                </>
              )}
            </div>
          </div>
        ))}
        {!data.statements.length ? (
          <div className="empty large">
            <I.ClipboardList />
            <strong>Nicio situație generată</strong>
            <small>
              Salvează un jurnal în Site Live, apoi generează situația lunii.
            </small>
          </div>
        ) : null}
      </section>
    </>
  );
}
function Money() {
  const [state, setState] = useState({
    costs: [],
    margins: { projects: [], byLog: [], byItem: [], bySegment: [] },
    statements: [],
  });
  useEffect(() => {
    fetch("/api/state")
      .then((response) => response.json())
      .then(setState)
      .catch(() => {});
  }, []);
  const margins = state.margins || { projects: [], byLog: [], byItem: [] };
  const totalCost = (margins.projects || []).reduce(
    (sum, item) => sum + (item.journalCost || 0),
    0,
  );
  const journalRevenue = (margins.projects || []).reduce(
    (sum, item) => sum + (item.journalRevenue || 0),
    0,
  );
  const executedValue = (margins.projects || []).reduce(
    (sum, item) => sum + (item.executedValue || 0),
    0,
  );
  const periodMargin = (margins.projects || []).reduce(
    (sum, item) => sum + (item.periodMargin || 0),
    0,
  );
  const unallocated = (margins.projects || []).reduce(
    (sum, item) => sum + (item.unallocatedCost || 0),
    0,
  );
  const invoiced = (state.statements || [])
    .filter((item) => item.status === "approved")
    .reduce((sum, item) => sum + (item.total || 0), 0);
  return (
    <>
      <PageHead
        title="Money Control"
        sub="Venit și cost pe aceeași poziție de deviz, proiect și perioadă"
        action={
          <a className="secondary" href="/api/money/export.xlsx">
            <I.Download /> Exportă raport
          </a>
        }
      />
      <section className="moneyHero">
        <div>
          <small>MARJĂ PE JURNALE COMPLETE</small>
          <strong>{fmt(periodMargin)}</strong>
          <p>
            Venit din cantități mapate pe deviz minus costul real din aceleași
            jurnale. {unallocated ? `${fmt(unallocated)} cost fără poziție de deviz.` : "Toate costurile au poziție asociată."}
          </p>
        </div>
        <I.Banknote />
      </section>
      <section className="flow">
        {[
          ["Contractat", (margins.projects || []).reduce((s, p) => s + p.contract, 0), "Valoare contractuală din devize"],
          ["Executat cumulat", executedValue, "Anterior situaționat + jurnale mapate"],
          ["Venit jurnale", journalRevenue, "Cantitate × preț, doar poziții mapate"],
          ["Cost jurnale", totalCost, "Manoperă, utilaje, materiale, combustibil"],
          ["Marjă perioadă", periodMargin, "Doar unde există venit și cost pe același jurnal"],
        ].map((m, i, arr) => (
          <React.Fragment key={m[0]}>
            <div className="panel flowStep">
              <span>0{i + 1}</span>
              <small>{m[0]}</small>
              <strong>{fmt(m[1])}</strong>
              <p>{m[2]}</p>
            </div>
            {i < arr.length - 1 ? <I.ChevronRight /> : null}
          </React.Fragment>
        ))}
      </section>
      <section className="costSummary">
        <div className="panel">
          <I.HardHat />
          <small>Cost real din jurnale</small>
          <strong>{fmt(totalCost)}</strong>
        </div>
        <div className="panel">
          <I.TrendingUp />
          <small>Venit din jurnale mapate</small>
          <strong>{fmt(journalRevenue)}</strong>
        </div>
        <div className="panel">
          <I.Gauge />
          <small>Cost / venit jurnal</small>
          <strong>
            {journalRevenue
              ? `${((totalCost / journalRevenue) * 100).toFixed(1)}%`
              : "—"}
          </strong>
        </div>
      </section>
      <p className="moneyNote">
        Marja nu este profit contabil complet. Intră doar jurnalele în care
        cantitatea este legată de o poziție de deviz și costul este înregistrat
        pe același jurnal, proiect și perioadă. Situații aprobate: {fmt(invoiced)}.
      </p>
      <section className="panel">
        <div className="panelTitle">
          <h2>Marjă pe proiect</h2>
        </div>
        {projects.map((p) => {
          const row = (margins.projects || []).find(
            (item) => item.projectId === p.id,
          );
          return (
            <div className="moneyRow" key={p.id}>
              <strong>{p.name}</strong>
              <div>
                <small>Venit jurnale</small>
                {fmt(row?.journalRevenue || 0)}
              </div>
              <div>
                <small>Cost jurnale</small>
                {fmt(row?.journalCost || 0)}
              </div>
              <div>
                <small>Marjă</small>
                {fmt(row?.periodMargin || 0)}
              </div>
              <Progress
                value={
                  row?.journalRevenue
                    ? Math.max(
                        0,
                        Math.min(
                          100,
                          Math.round(
                            (row.periodMargin / row.journalRevenue) * 100,
                          ),
                        ),
                      )
                    : 0
                }
                color={p.color}
              />
            </div>
          );
        })}
      </section>
      <section className="panel">
        <div className="panelTitle">
          <h2>Poziții de deviz</h2>
        </div>
        {(margins.byItem || [])
          .filter((item) => item.journalQty || item.cost)
          .map((item) => (
            <div className="moneyRow" key={item.itemId}>
              <strong>
                {item.code}
                <small style={{ display: "block", color: "#8b9aa4" }}>
                  {item.description}
                </small>
              </strong>
              <div>
                <small>Cantitate jurnal</small>
                {item.journalQty} {item.unit}
              </div>
              <div>
                <small>Venit</small>
                {fmt(item.revenue || 0)}
              </div>
              <div>
                <small>Marjă</small>
                {item.margin == null ? "incomplet" : fmt(item.margin)}
              </div>
            </div>
          ))}
      </section>
      <section className="panel">
        <div className="panelTitle">
          <h2>Stoc materiale</h2>
        </div>
        {(state.stockBalance || []).map((row) => (
          <div className="moneyRow" key={row.item_code + row.project_id}>
            <strong>
              {row.name}
              <small style={{ display: "block", color: "#8b9aa4" }}>
                {row.item_code} · {row.project_id}
              </small>
            </strong>
            <div>
              <small>Stoc</small>
              {row.qty} {row.unit}
            </div>
            <div>
              <small>Preț</small>
              {fmt(row.unit_price || 0)}
            </div>
          </div>
        ))}
        <form
          className="form2"
          onSubmit={async (e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            await fetch("/api/stock/nir", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                projectId: f.get("projectId"),
                nirNumber: f.get("nir"),
                items: [
                  {
                    code: f.get("code"),
                    name: f.get("name"),
                    unit: f.get("unit"),
                    quantity: Number(f.get("qty")),
                    unitPrice: Number(f.get("price")),
                  },
                ],
              }),
            });
            const next = await fetch("/api/state").then((r) => r.json());
            setState(next);
            e.currentTarget.reset();
          }}
        >
          <label>
            Proiect
            <select name="projectId" defaultValue="corbii">
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            NIR
            <input name="nir" defaultValue="NIR-015" required />
          </label>
          <label>
            Cod
            <input name="code" defaultValue="PVC-DN250" required />
          </label>
          <label>
            Denumire
            <input name="name" defaultValue="Conductă PVC DN250" required />
          </label>
          <label>
            Cantitate
            <input name="qty" type="number" min="0.01" step="0.01" required />
          </label>
          <label>
            UM / preț
            <input name="unit" defaultValue="ml" />
            <input name="price" type="number" min="0" defaultValue="86" />
          </label>
          <button className="primary">Înregistrează NIR</button>
        </form>
      </section>
    </>
  );
}
function Issues({ live, reload, list }) {
  const items = live?.issues?.length
    ? live.issues.map((item) => ({
        id: item.code,
        dbId: item.id,
        title: item.title,
        project: (list || projects).find((p) => p.id === item.project_id)?.name ||
          item.project_id,
        priority: item.priority,
        status: item.status,
        date: fmtWhen(item.created_at),
        note: item.note,
        asset: item.asset_code,
      }))
    : [];
  const [modal, setModal] = useState(false);
  async function add(e) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const projectName = f.get("project");
    const projectId =
      (list || projects).find((p) => p.name === projectName)?.id || "corbii";
    await fetch("/api/issues", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        title: f.get("title"),
        note: f.get("note"),
        priority: "Ridicat",
      }),
    });
    setModal(false);
    reload?.();
  }
  return (
    <>
      <PageHead
        title="Issues / Claims"
        sub="Probleme documentate, revendicări și note de constatare."
        action={
          <button className="primary" onClick={() => setModal(true)}>
            <I.Plus /> Problemă nouă
          </button>
        }
      />
      <div className="issueStats">
        <Stat
          icon={I.CircleAlert}
          label="Deschise"
          value={items.filter((x) => x.status === "Deschis").length}
        />
        <Stat
          icon={I.Clock3}
          label="În analiză"
          value={items.filter((x) => x.status === "În analiză").length}
        />
        <Stat
          icon={I.CheckCircle2}
          label="Rezolvate"
          value={items.filter((x) => x.status === "Rezolvat").length}
        />
      </div>
      <section className="panel issueList">
        <div className="tableHead">
          <span>ID / Problemă</span>
          <span>Proiect</span>
          <span>Prioritate</span>
          <span>Status</span>
          <span>Actualizat</span>
        </div>
        {items.map((x) => (
          <div className="issueRow" key={x.id}>
            <div>
              <small>{x.id}</small>
              <strong>{x.title}</strong>
              <p>{x.note}</p>
            </div>
            <strong>{x.project}</strong>
            <Status>{x.priority}</Status>
            <Status>{x.status}</Status>
            <span>
              {x.date}
              <a href={x.dbId ? `/api/issues/${x.dbId}/note.pdf` : "#"}>
                <I.FileSignature /> Generează notă
              </a>
            </span>
          </div>
        ))}
      </section>
      {modal ? (
        <div className="modalWrap" onMouseDown={() => setModal(false)}>
          <form
            className="modal"
            onSubmit={add}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="modalClose"
              onClick={() => setModal(false)}
            >
              <I.X />
            </button>
            <h2>Problemă nouă</h2>
            <p>Documentează situația din teren.</p>
            <label>
              Titlu
              <input
                name="title"
                required
                placeholder="Ex. Conductă existentă necartată"
              />
            </label>
            <label>
              Proiect
              <select name="project">
                {projects.map((p) => (
                  <option key={p.id}>{p.name}</option>
                ))}
              </select>
            </label>
            <label>
              Observații
              <textarea
                name="note"
                required
                placeholder="Descrie situația și impactul…"
              />
            </label>
            <button className="primary">Salvează problema</button>
          </form>
        </div>
      ) : null}
    </>
  );
}
function Documents({ live, reload, list }) {
  const [q, setQ] = useState("");
  const [uploading, setUploading] = useState(false);
  const rows = (live?.documents || []).map((doc) => [
    doc.name,
    doc.category,
    (list || projects).find((p) => p.id === doc.project_id)?.name ||
      doc.project_id,
    (doc.mime || "FILE").split("/").pop().toUpperCase(),
    fmtWhen(doc.created_at),
    doc.id,
  ]);
  const source = rows;
  let filtered = source.filter((d) =>
    d.join(" ").toLowerCase().includes(q.toLowerCase()),
  );
  return (
    <>
      <PageHead
        title="Document Vault"
        sub="Documente persistate în SQLite, cu căutare și descărcare."
        action={
          <label className="primary">
            <I.Upload /> {uploading ? "Se încarcă…" : "Încarcă document"}
            <input
              type="file"
              hidden
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                setUploading(true);
                const body = new FormData();
                body.append("file", file);
                body.append("projectId", "corbii");
                body.append("name", file.name);
                body.append("category", "Proiecte");
                await fetch("/api/documents", { method: "POST", body });
                setUploading(false);
                reload?.();
                e.target.value = "";
              }}
            />
          </label>
        }
      />
      <div className="docSearch">
        <I.Search />
        <input
          placeholder="Caută după nume, proiect, tip sau conținut…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <span>{filtered.length} rezultate</span>
      </div>
      <div className="docCats">
        {[
          ["Contracte", I.Handshake],
          ["Proiecte", I.Map],
          ["Avize", I.BadgeCheck],
          ["PV-uri", I.ClipboardCheck],
          ["Facturi", I.Receipt],
          ["Situații", I.ChartNoAxesCombined],
        ].map(([a, Icon]) => (
          <div className="panel docCat" key={a}>
            <Icon />
            <strong>{a}</strong>
            <small>
              {source.filter((row) => row[1] === a).length} documente
            </small>
          </div>
        ))}
      </div>
      <section className="panel docList">
        <div className="tableHead">
          <span>Document</span>
          <span>Categorie</span>
          <span>Proiect</span>
          <span>Tip</span>
          <span>Actualizat</span>
        </div>
        {filtered.map((d) => (
          <a
            className="docRow"
            key={d[5] || d[0]}
            href={d[5] ? `/api/documents/${d[5]}` : "#"}
          >
            <span>
              <I.FileText />
              <strong>{d[0]}</strong>
            </span>
            <span>{d[1]}</span>
            <span>{d[2]}</span>
            <b>{d[3]}</b>
            <span>
              {d[4]} <I.MoreVertical />
            </span>
          </a>
        ))}
      </section>
    </>
  );
}
const aiContext = {
  company: "SC Exxo Construct SRL",
  date: "10 septembrie 2026",
  kpis: {
    sites: 3,
    teams: 12,
    equipment: 7,
    executedToday: "84 ml",
    openIssues: 4,
    executedValue: 2102400,
    toInvoice: 312400,
    toCollect: 642000,
  },
  projects,
  issues: initialIssues,
  documents: docs.map((d) => ({
    name: d[0],
    category: d[1],
    project: d[2],
    type: d[3],
    updated: d[4],
  })),
};
const aiSystem = `Ești EXXO Brain, asistentul operațional intern al SC Exxo Construct SRL, firmă de execuție apă-canal și infrastructură. Răspunzi exclusiv în limba română, clar, concis și orientat spre decizie. Folosește numai datele din context; nu inventa valori. Dacă informația lipsește, spune exact acest lucru. Evidențiază riscurile, banii blocați și următoarea acțiune recomandată. Context curent:\n${JSON.stringify(aiContext)}`;
function Crew() {
  const [accounts, setAccounts] = useState([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [form, setForm] = useState({ username: "", password: "", name: "" }),
    [busy, setBusy] = useState(false),
    [resetFor, setResetFor] = useState(null),
    [resetPassword, setResetPassword] = useState("");
  function load() {
    setLoading(true);
    fetch("/api/crew/accounts")
      .then((r) => r.json())
      .then((d) => setAccounts(d.accounts || []))
      .finally(() => setLoading(false));
  }
  useEffect(load, []);
  async function createAccount(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const r = await fetch("/api/crew/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(form),
    });
    const d = await r.json();
    setBusy(false);
    if (!r.ok) return setError(d.error || "Nu am putut crea contul.");
    setAccounts(d.accounts);
    setForm({ username: "", password: "", name: "" });
  }
  async function toggleActive(username, active) {
    const r = await fetch(`/api/crew/accounts/${encodeURIComponent(username)}/active`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active }),
    });
    if (r.ok) setAccounts((await r.json()).accounts);
  }
  async function submitReset(e) {
    e.preventDefault();
    const r = await fetch(
      `/api/crew/accounts/${encodeURIComponent(resetFor)}/password`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: resetPassword }),
      },
    );
    const d = await r.json();
    if (!r.ok) return setError(d.error || "Nu am putut reseta parola.");
    setResetFor(null);
    setResetPassword("");
  }
  return (
    <>
      <PageHead
        title="Echipă"
        sub="Conturi de teren (utilizator + parolă) pentru muncitorii care nu au SSO DEVISTIQ."
      />
      <div className="statementGrid">
        <section className="panel">
          <div className="panelTitle">
            <h2>Cont nou</h2>
          </div>
          <form className="lockForm crewForm" onSubmit={createAccount}>
            <label>
              Nume afișat
              <input
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="Ex. Ion Balan"
                required
              />
            </label>
            <label>
              Utilizator
              <input
                value={form.username}
                onChange={(e) =>
                  setForm((f) => ({ ...f, username: e.target.value.toLowerCase() }))
                }
                placeholder="ex. balan2"
                autoCapitalize="none"
                required
              />
            </label>
            <label>
              Parolă
              <input
                type="text"
                value={form.password}
                onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
                required
              />
            </label>
            {error ? <p className="lockErr">{error}</p> : null}
            <button className="primary" type="submit" disabled={busy}>
              <I.UserPlus /> {busy ? "Se creează…" : "Creează cont"}
            </button>
          </form>
        </section>
        <section className="panel">
          <div className="panelTitle">
            <h2>Conturi existente</h2>
          </div>
          {loading ? (
            <p className="empty">Se încarcă…</p>
          ) : !accounts.length ? (
            <p className="empty">Niciun cont de teren încă.</p>
          ) : (
            <div className="crewList">
              {accounts.map((a) => (
                <div className="crewRow" key={a.username}>
                  <div>
                    <strong>{a.name}</strong>
                    <small>@{a.username}</small>
                  </div>
                  <span className={a.active ? "safeText" : "danger"}>
                    {a.active ? "Activ" : "Dezactivat"}
                  </span>
                  <div className="crewRowActions">
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        setResetFor(a.username);
                        setResetPassword("");
                        setError("");
                      }}
                    >
                      Resetează parola
                    </button>
                    <button
                      type="button"
                      className={a.active ? "secondary danger" : "secondary"}
                      onClick={() => toggleActive(a.username, a.active ? 0 : 1)}
                    >
                      {a.active ? "Dezactivează" : "Activează"}
                    </button>
                  </div>
                  {resetFor === a.username ? (
                    <form className="crewReset" onSubmit={submitReset}>
                      <input
                        type="text"
                        placeholder="Parolă nouă"
                        value={resetPassword}
                        onChange={(e) => setResetPassword(e.target.value)}
                        required
                        autoFocus
                      />
                      <button className="primary" type="submit">
                        Salvează
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => setResetFor(null)}
                      >
                        Renunță
                      </button>
                    </form>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
const AUDIT_LABELS = {
  survey_point: "Punct topo",
  survey_asset: "Cămin",
  asbuilt_package: "Dosar As-Built",
  statement: "Situație",
  issue: "Incident/Claim",
  attachment: "Atașament",
  crew_account: "Cont echipă",
  backup: "Backup",
};
function AuditLog() {
  const [events, setEvents] = useState([]),
    [q, setQ] = useState(""),
    [loading, setLoading] = useState(true),
    [hasMore, setHasMore] = useState(true);
  function load(reset) {
    setLoading(true);
    const beforeId = reset || !events.length ? "" : `&beforeId=${events.at(-1).id}`;
    fetch(`/api/audit?limit=60${beforeId}${q ? `&q=${encodeURIComponent(q)}` : ""}`)
      .then((r) => r.json())
      .then((d) => {
        setEvents((current) => (reset ? d.events : [...current, ...d.events]));
        setHasMore((d.events || []).length === 60);
      })
      .finally(() => setLoading(false));
  }
  useEffect(() => {
    load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  return (
    <>
      <PageHead
        title="Istoric"
        sub="Jurnal de audit: cine a modificat ce, când — puncte topo, situații, conturi de echipă, backup-uri."
      />
      <div className="docSearch">
        <I.Search />
        <input
          placeholder="Caută după tip, acțiune sau detalii…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      <section className="panel auditList">
        {events.map((e) => (
          <div className="auditRow" key={e.id}>
            <span className="auditType">{AUDIT_LABELS[e.entity_type] || e.entity_type}</span>
            <div>
              <strong>{e.action}</strong>
              <small>{e.details || "—"}</small>
            </div>
            <time>{fmtWhen(e.created_at)}</time>
          </div>
        ))}
        {!events.length && !loading ? <p className="empty">Niciun eveniment încă.</p> : null}
        {hasMore ? (
          <button className="secondary auditMore" onClick={() => load(false)} disabled={loading}>
            {loading ? "Se încarcă…" : "Încarcă mai vechi"}
          </button>
        ) : null}
      </section>
    </>
  );
}
function Brain() {
  const [msgs, setMsgs] = useState(
    () =>
      JSON.parse(localStorage.getItem("exxo-brain-messages") || "null") || [
        {
          role: "assistant",
          text: "Bună, Alexandru. Sunt EXXO Brain. Pot analiza proiectele, banii, problemele și documentele din Command Center.",
        },
      ],
  );
  const [input, setInput] = useState(""),
    [loading, setLoading] = useState(false),
    [online, setOnline] = useState(null);
  const model = "qwen3:4b";
  useEffect(() => {
    fetch("/api/ollama/tags")
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((d) =>
        setOnline(
          d.models?.some((m) => m.name.startsWith(model)) ? "ready" : "missing",
        ),
      )
      .catch(() => setOnline("offline"));
  }, [model]);
  useEffect(() => {
    localStorage.setItem(
      "exxo-brain-messages",
      JSON.stringify(msgs.slice(-40)),
    );
  }, [msgs]);
  async function send(text = input) {
    if (!text.trim() || loading) return;
    const next = [...msgs, { role: "user", text: text.trim() }];
    setMsgs(next);
    setInput("");
    setLoading(true);
    try {
      const [operations, topo, rag] = await Promise.all([
        fetch("/api/state").then((response) => response.json()),
        fetch("/api/topo?projectId=corbii").then((response) => response.json()),
        fetch(`/api/brain/search?q=${encodeURIComponent(text.trim())}`).then(
          (response) => response.json(),
        ),
      ]);
      const liveContext = {
        dailyLogs: operations.logs,
        executedItems: operations.items,
        statements: operations.statements,
        claims: operations.claims,
        operationalCosts: operations.costs,
        issues: operations.issues,
        documents: operations.documents,
        whatsapp: operations.whatsapp,
        stock: operations.stockBalance,
        invoices: operations.invoices,
        weather: operations.weather,
        topoAssets: topo.assets,
        topoSegments: topo.segments,
        executedSegments: topo.executedSegments,
        duplicateCodes: topo.duplicates,
        hiddenWorkChecks: topo.hiddenWorkChecks,
        documentHits: rag.hits,
      };
      const response = await fetch("/api/ollama/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          stream: false,
          think: false,
          messages: [
            {
              role: "system",
              content: `${aiSystem}\nDate operaționale live:\n${JSON.stringify(liveContext)}`,
            },
            ...next.map((m) => ({ role: m.role, content: m.text })),
          ],
          options: { temperature: 0.2, num_ctx: 8192 },
        }),
      });
      if (!response.ok) throw Error();
      const data = await response.json();
      setMsgs((m) => [
        ...m,
        {
          role: "assistant",
          text: data.message?.content || "Nu am primit un răspuns.",
        },
      ]);
      setOnline("ready");
    } catch {
      setMsgs((m) => [
        ...m,
        {
          role: "assistant",
          error: true,
          text: "Motorul AI local nu este pornit. Pornește Ollama, descarcă modelul qwen3:4b și repornește aplicația. Datele EXXO nu au fost trimise în exterior.",
        },
      ]);
      setOnline("offline");
    } finally {
      setLoading(false);
    }
  }
  function reset() {
    setMsgs([
      {
        role: "assistant",
        text: "Conversație nouă. Cu ce te ajut în operațiunile EXXO?",
      },
    ]);
  }
  return (
    <div className="brainPage">
      <PageHead
        title="EXXO Brain"
        sub="AI local, privat și fără cost per mesaj."
      />
      <div className="brainLayout">
        <aside className="panel brainAside">
          <button className="primary" onClick={reset}>
            <I.Plus /> Conversație nouă
          </button>
          <div className={"aiStatus " + online}>
            <i />
            {online === "ready"
              ? "Qwen 3 conectat"
              : online === "missing"
                ? "Modelul trebuie descărcat"
                : "Ollama nu rulează"}
          </div>
          <small>ÎNTREBĂRI RAPIDE</small>
          {[
            "Ce avem de facturat?",
            "Care sunt problemele critice?",
            "Rezumat progres proiecte",
            "Ce încasări sunt restante?",
          ].map((q) => (
            <button key={q} onClick={() => send(q)}>
              {q}
            </button>
          ))}
        </aside>
        <section className="panel chat">
          <div className="chatTop">
            <span>
              <I.Brain /> EXXO Brain
            </span>
            <small>
              <i className={online === "ready" ? "on" : ""} />{" "}
              {online === "ready" ? "AI local conectat" : "Mod configurare"}
            </small>
          </div>
          <div className="messages">
            {msgs.map((m, i) => (
              <div
                className={
                  "message " +
                  (m.role === "assistant" ? "bot" : "user") +
                  (m.error ? " error" : "")
                }
                key={i}
              >
                {m.role === "assistant" ? <I.Brain /> : <span>AS</span>}
                <p>{m.text}</p>
              </div>
            ))}
            {loading ? (
              <div className="message bot">
                <I.Brain />
                <p className="thinking">
                  <i />
                  <i />
                  <i /> Analizez datele EXXO…
                </p>
              </div>
            ) : null}
          </div>
          <div className="chatInput">
            <input
              value={input}
              disabled={loading}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && send()}
              placeholder="Întreabă despre proiecte, bani sau probleme…"
            />
            <button disabled={loading} onClick={() => send()}>
              <I.ArrowUp />
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
function Command({ close, go, session }) {
  const [q, setQ] = useState("");
  const pages =
    session?.role === "field"
      ? nav.filter(([name]) => FIELD_PAGES.includes(name))
      : nav;
  let items = [
    ...pages.map((x) => ({ name: x[0], type: "Navigare" })),
    ...projects.map((x) => ({ name: x.name, type: "Proiect" })),
    ...docs.map((x) => ({ name: x[0], type: "Document" })),
  ]
    .filter((x) => x.name.toLowerCase().includes(q.toLowerCase()))
    .slice(0, 7);
  return (
    <div className="commandWrap" onMouseDown={close}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()}>
        <div>
          <I.Search />
          <input
            autoFocus
            placeholder="Caută sau scrie o comandă…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <kbd>ESC</kbd>
        </div>
        {items.map((x) => (
          <button
            key={x.type + x.name}
            onClick={() => {
              if (x.type === "Navigare") go(x.name);
              else if (x.type === "Proiect")
                go("Proiecte", projects.find((p) => p.name === x.name)?.id);
              else go("Documente");
              close();
            }}
          >
            <span>
              {x.name}
              <small>{x.type}</small>
            </span>
            <I.CornerDownLeft />
          </button>
        ))}
      </div>
    </div>
  );
}
function App() {
  const [session, setSession] = useState(undefined),
    [live, reload] = useLive(),
    [weather, setWeather] = useState(null),
    [page, setPage] = useState(() =>
      readSession()?.role === "field" ||
      (typeof window !== "undefined" && window.innerWidth < 760)
        ? "Șanț"
        : "Comandă",
    ),
    [monday, setMonday] = useState(null),
    [selected, setSelected] = useState(null),
    [command, setCommand] = useState(false),
    [menu, setMenu] = useState(false),
    [brainMini, setBrainMini] = useState(false),
    [theme, setTheme] = useState(
      () => localStorage.getItem("exxo-theme") || "night",
    );
  const list = catalog(live);
  useEffect(() => {
    fetch("/api/auth/me")
      .then((response) => response.ok ? response.json() : null)
      .then((user) => setSession(user))
      .catch(() => setSession(null));
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.classList.toggle("day", theme === "day");
    document.documentElement.classList.toggle("night", theme === "night");
    localStorage.setItem("exxo-theme", theme);
  }, [theme]);
  useEffect(() => {
    fetch("/api/weather?projectId=corbii")
      .then((r) => r.json())
      .then(setWeather)
      .catch(() => {});
    fetch("/api/brief/status?projectId=corbii")
      .then((r) => r.json())
      .then(setMonday)
      .catch(() => {});
  }, []);
  useEffect(() => {
    let f = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setCommand(true);
      }
      if (e.key === "Escape") setCommand(false);
    };
    addEventListener("keydown", f);
    return () => removeEventListener("keydown", f);
  }, []);
  function go(p, id) {
    if (session?.role === "field" && !FIELD_PAGES.includes(p)) p = "Șanț";
    setPage(p);
    setSelected(id || null);
    scrollTo(0, 0);
  }
  async function lock() {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    sessionStorage.removeItem("exxo-session");
    window.location.assign("/api/auth/login");
  }
  if (session === undefined) return <div className="lockScreen"><Logo /><p>Se verifică accesul…</p></div>;
  if (!session) return <LockScreen />;
  let C =
    page === "Comandă" ? (
      <Dashboard go={go} live={live} weather={weather} reload={reload} session={session} />
    ) : page === "Proiecte" ? (
      <Projects
        selected={selected}
        setSelected={setSelected}
        live={live}
        go={go}
      />
    ) : page === "Site Live" ? (
      <SiteLive live={live} reload={reload} list={list} />
    ) : page === "Situații" ? (
      <Statements />
    ) : page === "Topo & As-Built" || page === "Twin 3D" ? (
      <React.Suspense
        fallback={
          <div className="panel empty large">Se încarcă harta GIS…</div>
        }
      >
        <Topo
          projects={list}
          initialView={page === "Twin 3D" ? "twin" : "map"}
          theme={theme}
          weather={weather}
        />
      </React.Suspense>
    ) : page === "Șanț" ? (
      <React.Suspense
        fallback={<div className="panel empty large">Se încarcă modul șanț…</div>}
      >
        <Field
          live={live}
          reload={reload}
          list={list}
          weather={weather}
          go={go}
        />
      </React.Suspense>
    ) : page === "Money Control" ? (
      <Money />
    ) : page === "Issues / Claims" ? (
      <Issues live={live} reload={reload} list={list} />
    ) : page === "Documente" ? (
      <Documents live={live} reload={reload} list={list} />
    ) : page === "Echipă" ? (
      <Crew />
    ) : page === "Istoric" ? (
      <AuditLog />
    ) : (
      <Brain />
    );
  return (
    <div className="app">
      <Sidebar
        page={page}
        setPage={go}
        open={menu}
        setOpen={setMenu}
        session={session}
      />
      <Header
        onCommand={() => setCommand(true)}
        onMenu={() => setMenu(true)}
        live={live}
        go={go}
        reload={reload}
        session={session}
        onLock={lock}
        theme={theme}
        onTheme={() =>
          setTheme((current) => (current === "day" ? "night" : "day"))
        }
      />
      <main>
        <InstallPrompt />
        {weather?.halt ? (
          <div className="mondayBanner">
            {weather.haltReason || "Oprire din cauza vremii."}
          </div>
        ) : null}
        {session.role === "office" && monday?.monday && !monday.sent ? (
          <div className="mondayBanner">
            E luni și brief-ul încă nu a fost trimis.
            <button
              onClick={async () => {
                const brief = await fetch("/api/brief/send", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ projectId: "corbii" }),
                }).then((r) => r.json());
                await navigator.clipboard?.writeText(brief.text);
                open(brief.whatsapp, "_blank");
                setMonday({ ...monday, sent: true });
                reload();
              }}
            >
              Trimite acum
            </button>
          </div>
        ) : null}
        {C}
      </main>
      {session.role === "office" && page !== "EXXO Brain" ? (
        <button className="brainFab" onClick={() => setBrainMini(!brainMini)}>
          <I.Brain />
          <span>EXXO Brain</span>
          <I.ChevronUp />
        </button>
      ) : null}
      {brainMini ? (
        <div className="miniBrain">
          <div>
            <strong>
              <I.Brain /> EXXO Brain
            </strong>
            <button onClick={() => setBrainMini(false)}>
              <I.X />
            </button>
          </div>
          <p>
            {live?.notifications?.[0]?.body ||
              "Deschide Money Control pentru marja pe jurnale mapate."}
          </p>
          <button
            onClick={() => {
              go("Money Control");
              setBrainMini(false);
            }}
          >
            Deschide Money Control
          </button>
        </div>
      ) : null}
      {command ? (
        <Command close={() => setCommand(false)} go={go} session={session} />
      ) : null}
      <nav className="bottomNav">
        {(session.role === "field"
          ? [
              ["Șanț", I.Smartphone],
              ["Site Live", I.MapPin],
            ]
          : [
              ["Comandă", I.LayoutDashboard],
              ["Site Live", I.MapPin],
              ["Șanț", I.Smartphone],
              ["Topo & As-Built", I.Waypoints],
              ["Twin 3D", I.Box],
            ]
        ).map(([n, Icon]) => (
          <button
            key={n}
            className={page === n ? "active" : ""}
            onClick={() => go(n)}
          >
            <Icon />
            <small>
              {n === "Topo & As-Built" ? "Topo" : n === "Twin 3D" ? "3D" : n}
            </small>
          </button>
        ))}
      </nav>
    </div>
  );
}
createRoot(document.getElementById("root")).render(<App />);
if ("serviceWorker" in navigator)
  addEventListener("load", () =>
    navigator.serviceWorker.register("/sw.js").catch(() => {}),
  );
