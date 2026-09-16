import assert from "node:assert/strict";
import test from "node:test";

import { cameraHeadingFromEvent } from "../src/geo.js";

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
