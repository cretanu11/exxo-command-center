import assert from "node:assert/strict";
import test from "node:test";

import {
  acceptFix,
  cameraHeadingFromEvent,
  distanceToPath,
} from "../src/geo.js";

test("offset is measured against the bent DXF route, not the straight chord", () => {
  // Traseu în L: 100 m spre est, apoi 100 m spre nord (la ~44.5°N, 1° lon ≈ 79.4 km).
  const dLon = 100 / (111320 * Math.cos((44.5 * Math.PI) / 180));
  const dLat = 100 / 110540;
  const route = [
    [25.4, 44.5],
    [25.4 + dLon, 44.5],
    [25.4 + dLon, 44.5 + dLat],
  ];
  const onCorner = { lat: 44.5, lon: 25.4 + dLon };
  assert.ok(distanceToPath(onCorner, route) < 0.5);
  const midChord = { lat: 44.5 + dLat / 2, lon: 25.4 + dLon / 2 };
  assert.ok(Math.abs(distanceToPath(midChord, route) - 50) < 1);
  assert.equal(distanceToPath(onCorner, [[25.4, 44.5]]), null);
});

test("a coarse network fix does not replace a fresh precise GPS fix", () => {
  const good = { lat: 44.5, lon: 25.4, acc: 6, at: 1000 };
  assert.equal(acceptFix(null, { lat: 44.5, lon: 25.4, acc: 900 }), true);
  assert.equal(
    acceptFix(good, { lat: 44.5, lon: 25.4, acc: 900 }, 5000),
    false,
  );
  assert.equal(acceptFix(good, { lat: 44.5, lon: 25.4, acc: 8 }, 5000), true);
  assert.equal(
    acceptFix(good, { lat: 44.5, lon: 25.4, acc: 900 }, 30000),
    true,
  );
});

test("camera heading follows the rear camera while the phone is upright", () => {
  assert.equal(cameraHeadingFromEvent({ alpha: 0, beta: 90, gamma: 0 }), 0);
  assert.equal(cameraHeadingFromEvent({ alpha: 270, beta: 90, gamma: 0 }), 90);
});

test("camera heading uses all axes when the phone is held in landscape", () => {
  assert.equal(cameraHeadingFromEvent({ alpha: 270, beta: 0, gamma: 90 }), 0);
  assert.equal(cameraHeadingFromEvent({ alpha: 180, beta: 0, gamma: 90 }), 90);
});

test("iOS compass heading replaces its relative alpha value", () => {
  assert.equal(
    cameraHeadingFromEvent({
      alpha: 13,
      beta: 90,
      gamma: 0,
      webkitCompassHeading: 90,
    }),
    90,
  );
});
