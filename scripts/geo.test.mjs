import assert from "node:assert/strict";
import test from "node:test";

import { acceptFix, cameraHeadingFromEvent } from "../src/geo.js";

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
