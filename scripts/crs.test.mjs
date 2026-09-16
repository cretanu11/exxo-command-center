import assert from "node:assert/strict";
import test from "node:test";
import proj4 from "proj4";

import { STEREO70, STEREO70_LEGACY } from "../crs.mjs";

// Fără +towgs84, Stereo 70 → WGS84 sare peste datum și mută tot cu ~148 m.
// Testul există ca definiția să nu fie „simplificată” din greșeală înapoi.
test("Stereo 70 definition carries the Pulkovo 1942(58) → WGS84 datum shift", () => {
  assert.match(STEREO70, /\+towgs84=2\.329,-147\.042,-92\.08/);
  assert.match(STEREO70, /\+ellps=krass/);
});

test("corrected and legacy definitions differ by ~148 m at Corbii Mari", () => {
  const xy = [538554.79, 335247.15];
  const [lon, lat] = proj4(STEREO70, "EPSG:4326", xy);
  const [lonOld, latOld] = proj4(STEREO70_LEGACY, "EPSG:4326", xy);
  const dx = (lon - lonOld) * 111320 * Math.cos((lat * Math.PI) / 180);
  const dy = (lat - latOld) * 110540;
  const shift = Math.hypot(dx, dy);
  assert.ok(shift > 140 && shift < 155, `shift was ${shift.toFixed(1)} m`);
  assert.ok(Math.abs(lon - 25.4831) < 0.001 && Math.abs(lat - 44.5162) < 0.001);
});

test("round trip through the corrected definition is exact to the millimetre", () => {
  const xy = [538554.79, 335247.15];
  const back = proj4("EPSG:4326", STEREO70, proj4(STEREO70, "EPSG:4326", xy));
  assert.ok(Math.hypot(back[0] - xy[0], back[1] - xy[1]) < 0.001);
});
