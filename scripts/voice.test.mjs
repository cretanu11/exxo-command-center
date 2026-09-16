import assert from "node:assert/strict";
import test from "node:test";

import { parseVoiceText } from "../ops.mjs";

test("a dictated sentence becomes a journal draft", () => {
  const { journal } = parseVoiceText(
    "azi am pozat CP7 CP8, 28 de metri, 4 oameni, excavator 6 ore, 30 de tuburi",
  );
  assert.equal(journal.fromCode, "CP7");
  assert.equal(journal.toCode, "CP8");
  assert.equal(journal.quantity, 28);
  assert.equal(journal.people, 4);
  assert.equal(journal.equipment, "excavator");
  assert.equal(journal.equipmentHours, 6);
  assert.deepEqual(journal.materials, [
    { quantity: 30, unit: "buc", name: "tuburi" },
  ]);
  assert.equal(journal.activity, "pozare conductă");
});

test("codes spoken with spaces or commas, 'ieri' and plain C manholes", () => {
  const { journal } = parseVoiceText(
    "ieri săpătură între CP 12 și CP 13,1, 15 metri, 3 muncitori",
  );
  assert.equal(journal.fromCode, "CP12");
  assert.equal(journal.toCode, "CP13.1");
  assert.equal(journal.people, 3);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  assert.equal(journal.workDate, yesterday);
  assert.equal(parseVoiceText("cămin C22 compactare").journal.fromCode, "C22");
});

test("nothing actionable → no draft", () => {
  assert.equal(parseVoiceText("bună ziua").journal, null);
});
