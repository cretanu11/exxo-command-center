export function toRad(d) {
  return (d * Math.PI) / 180;
}
export function toDeg(r) {
  return (r * 180) / Math.PI;
}
export function haversine(a, b) {
  if (!a || !b || a.lat == null || b.lat == null) return Infinity;
  const R = 6371000,
    dLat = toRad(b.lat - a.lat),
    dLon = toRad(b.lon - a.lon),
    la1 = toRad(a.lat),
    la2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
export function bearing(from, to) {
  if (!from || !to) return 0;
  const y = Math.sin(toRad(to.lon - from.lon)) * Math.cos(toRad(to.lat)),
    x =
      Math.cos(toRad(from.lat)) * Math.sin(toRad(to.lat)) -
      Math.sin(toRad(from.lat)) *
        Math.cos(toRad(to.lat)) *
        Math.cos(toRad(to.lon - from.lon));
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}
export function wrapDelta(a, b) {
  let d = b - a;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}
export function nearestAsset(assets, pos) {
  let best = null,
    dist = Infinity;
  for (const asset of assets || []) {
    if (asset.lat == null || asset.lon == null) continue;
    const d = haversine(pos, { lat: asset.lat, lon: asset.lon });
    if (d < dist) {
      dist = d;
      best = asset;
    }
  }
  return best ? { asset: best, dist } : null;
}
export function nextAlong(asset, assets, segments, fix) {
  if (!asset) return null;
  const candidates = (segments || [])
    .map((s) => {
      const forward =
        s.from_asset_id === asset.id || s.from_code === asset.code;
      const backward =
        !forward && (s.to_asset_id === asset.id || s.to_code === asset.code);
      if (!forward && !backward) return null;
      const target = (assets || []).find(
        (a) =>
          a.id === (forward ? s.to_asset_id : s.from_asset_id) ||
          a.code === (forward ? s.to_code : s.from_code),
      );
      return target ? { segment: s, asset: target } : null;
    })
    .filter(Boolean);
  if (!candidates.length) return null;
  const pending = candidates.filter(
    (c) => c.segment.status !== "executed" && c.segment.status !== "validated",
  );
  const pool = pending.length ? pending : candidates;
  if (pool.length === 1 || !fix) return pool[0];
  return pool.reduce((best, c) =>
    haversine(fix, { lat: c.asset.lat, lon: c.asset.lon }) <
    haversine(fix, { lat: best.asset.lat, lon: best.asset.lon })
      ? c
      : best,
  );
}
export function crossTrack(pos, a, b) {
  if (!pos || !a || !b) return null;
  const d13 = haversine(a, pos);
  const br13 = toRad(bearing(a, pos));
  const br12 = toRad(bearing(a, b));
  return Math.asin(Math.sin(d13 / 6371000) * Math.sin(br13 - br12)) * 6371000;
}
// Distanța (m) de la poziție până la traseul real al tronsonului (polilinie
// lon/lat din DXF), nu până la linia dreaptă cămin–cămin.
export function distanceToPath(pos, coords) {
  if (!pos || !Array.isArray(coords) || coords.length < 2) return null;
  const kx = 111320 * Math.cos(toRad(pos.lat)),
    ky = 110540;
  const pts = coords
    .filter((c) => Array.isArray(c) && Number.isFinite(c[0]))
    .map((c) => [(c[0] - pos.lon) * kx, (c[1] - pos.lat) * ky]);
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1],
      [bx, by] = pts[i];
    const dx = bx - ax,
      dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return Number.isFinite(best) ? best : null;
}
// Primele fix-uri de pe telefon vin de la rețea (sute de metri). Nu lăsăm
// un fix slab să înlocuiască unul bun decât dacă cel bun s-a învechit.
export function acceptFix(prev, next, now = Date.now()) {
  if (!next || !Number.isFinite(next.lat) || !Number.isFinite(next.lon))
    return false;
  if (!prev || next.acc == null) return true;
  if (next.acc <= 60) return true;
  if (prev.acc != null && next.acc <= prev.acc * 1.5) return true;
  return now - (prev.at || 0) > 15000;
}
export function headingFromEvent(e) {
  if (e?.webkitCompassHeading != null) return e.webkitCompassHeading;
  if (e?.alpha == null) return null;
  return (360 - e.alpha) % 360;
}

// Direcția în care privește camera din spate. Spre deosebire de simplul
// 360 - alpha (corect doar cu telefonul culcat), formula folosește toate cele
// trei axe și rămâne corectă când telefonul este ținut vertical sau landscape.
export function cameraHeadingFromEvent(e) {
  if (!e) return null;
  let alpha = e.alpha;
  if (e.webkitCompassHeading != null && e.webkitCompassHeading >= 0)
    alpha = 360 - e.webkitCompassHeading;
  if (alpha == null || e.beta == null || e.gamma == null)
    return headingFromEvent(e);

  const rad = Math.PI / 180,
    x = e.beta * rad,
    y = e.gamma * rad,
    z = alpha * rad,
    cX = Math.cos(x),
    cY = Math.cos(y),
    cZ = Math.cos(z),
    sX = Math.sin(x),
    sY = Math.sin(y),
    sZ = Math.sin(z),
    cameraEast = -cZ * sY - sZ * sX * cY,
    cameraNorth = -sZ * sY + cZ * sX * cY;

  if (Math.abs(cameraEast) + Math.abs(cameraNorth) < 1e-8)
    return headingFromEvent(e);
  return (toDeg(Math.atan2(cameraEast, cameraNorth)) + 360) % 360;
}
