// Coadă offline comună pentru Topo (puncte GPS/import) și Șanț
// (bife șantier). Scrisă ca modul separat ca butonul din Header să
// poată citi/goli aceleași chei fără să depindă de componentele care
// le scriu.
const TOPO_KEY = "exxo-topo-queue";
const FIELD_KEY = "exxo-field-queue";
const EVENT = "exxo-queue-changed";

function readQueue(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || "[]");
  } catch {
    return [];
  }
}
function writeQueue(key, items) {
  localStorage.setItem(key, JSON.stringify(items));
  dispatchEvent(new Event(EVENT));
}

export function queuePush(key, item) {
  const q = readQueue(key);
  q.push(item);
  writeQueue(key, q);
}
export function queueTopoPush(item) {
  queuePush(TOPO_KEY, item);
}
export function queueFieldPush(item) {
  queuePush(FIELD_KEY, item);
}
export function queueCounts() {
  const topo = readQueue(TOPO_KEY).length;
  const field = readQueue(FIELD_KEY).length;
  return { topo, field, total: topo + field };
}
export function onQueueChange(handler) {
  addEventListener(EVENT, handler);
  addEventListener("online", handler);
  addEventListener("focus", handler);
  return () => {
    removeEventListener(EVENT, handler);
    removeEventListener("online", handler);
    removeEventListener("focus", handler);
  };
}

export async function flushQueues() {
  const results = { topoSynced: 0, fieldSynced: 0, failed: false };
  const topoQueue = readQueue(TOPO_KEY);
  if (topoQueue.length) {
    try {
      const r = await fetch("/api/topo/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operations: topoQueue }),
      });
      if (r.ok) {
        results.topoSynced = topoQueue.length;
        writeQueue(TOPO_KEY, []);
      } else results.failed = true;
    } catch {
      results.failed = true;
    }
  }
  const fieldQueue = readQueue(FIELD_KEY);
  if (fieldQueue.length) {
    const remaining = [];
    for (const op of fieldQueue) {
      try {
        const r =
          op.type === "hidden"
            ? await fetch("/api/topo/hidden-work", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(op.body),
              })
            : null;
        if (r?.ok) results.fieldSynced++;
        else remaining.push(op);
      } catch {
        remaining.push(op);
      }
    }
    writeQueue(FIELD_KEY, remaining);
    if (remaining.length) results.failed = true;
  }
  return results;
}
