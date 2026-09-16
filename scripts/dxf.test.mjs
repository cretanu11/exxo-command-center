import assert from "node:assert/strict";
import test from "node:test";

import {
  cleanDxfText,
  extractDxfPlan,
  parseLabel,
  parsePipeDesign,
  parsePipeMaterial,
} from "../network.mjs";

// DXF minimal, în forma în care apar planurile reale: bloc anonim de cămin
// (cercuri + hașură), etichete MTEXT, cote MULTILEADER cu săgeată și
// adnotări de țeavă.
function pairs(list) {
  return list.map(([c, v]) => `${c}\n${v}`).join("\n") + "\n";
}
function block(name, entities) {
  return pairs([
    ["0", "BLOCK"],
    ["2", name],
    ...entities.flatMap((t) => [["0", t]]),
    ["0", "ENDBLK"],
  ]);
}
function insert(name, layer, x, y) {
  return pairs([
    ["0", "INSERT"],
    ["8", layer],
    ["2", name],
    ["10", x],
    ["20", y],
  ]);
}
function mtext(layer, x, y, text, dir) {
  return pairs([
    ["0", "MTEXT"],
    ["8", layer],
    ["10", x],
    ["20", y],
    ...(dir
      ? [
          ["11", dir[0]],
          ["21", dir[1]],
        ]
      : []),
    ["1", text],
  ]);
}
function leader(textX, textY, tipX, tipY, ct, cr) {
  return pairs([
    ["0", "MULTILEADER"],
    ["8", "SAN- TEXT"],
    ["300", "CONTEXT_DATA{"],
    ["10", textX],
    ["20", textY],
    ["304", `CT={\\fArial|b1;${ct}}\\PCR={\\fArial|b1;${cr}}`],
    ["302", "LEADER{"],
    ["304", "LEADER_LINE{"],
    ["10", tipX],
    ["20", tipY],
    ["303", "}"],
    ["301", "}"],
  ]);
}
function dxf({ blocks, entities }) {
  return (
    pairs([
      ["0", "SECTION"],
      ["2", "BLOCKS"],
    ]) +
    blocks +
    pairs([
      ["0", "ENDSEC"],
      ["0", "SECTION"],
      ["2", "ENTITIES"],
    ]) +
    entities +
    pairs([
      ["0", "ENDSEC"],
      ["0", "EOF"],
    ])
  );
}
const manholeBlock = block("*U76", [
  "HATCH",
  "CIRCLE",
  "CIRCLE",
  "CIRCLE",
  "LINE",
]);
const hugeBlock = block("plan", ["HATCH", ...Array(300).fill("CIRCLE")]);
const gullyBlock = block("A$C1", ["INSERT"]);

test("labels: CM/CP/C/GS/SH prefixes, capacity notes, no false positives", () => {
  assert.deepEqual(parseLabel("CP 14"), {
    code: "CP14",
    prefix: "CP",
    type: "Cămin pluvial",
    note: "",
  });
  assert.equal(parseLabel("C22").type, "Cămin");
  assert.equal(parseLabel("GS7").type, "Gură de scurgere");
  assert.deepEqual(parseLabel("SH2 15-75 l/s").note, "15-75 l/s");
  assert.equal(parseLabel("CT=139.60"), null);
  assert.equal(parseLabel("CP12.3.4"), null);
});

test("pipe annotations: material/DN and design length/slope", () => {
  assert.deepEqual(parsePipeMaterial("PVC-KG 250"), {
    material: "PVC-KG",
    dn: 250,
  });
  assert.deepEqual(parsePipeMaterial("PEHD32"), { material: "PEHD", dn: 32 });
  assert.deepEqual(parsePipeMaterial("DN 315"), { material: null, dn: 315 });
  assert.equal(parsePipeMaterial("L=28,0m"), null);
  assert.deepEqual(parsePipeDesign("L=28,0m;i=0,0055"), {
    length: 28,
    slope: 0.55,
  });
  assert.deepEqual(parsePipeDesign("i=0.5%"), { length: null, slope: 0.5 });
  assert.deepEqual(parsePipeDesign("i=5‰"), { length: null, slope: 0.5 });
});

test("formatting codes are stripped without eating the CR value", () => {
  assert.equal(
    cleanDxfText("CT={\\fArial|b1;139.35}\\P\\pxql;CR={\\fArial;137.28}"),
    "CT=139.35\nCR=137.28",
  );
});

test("extraction: stale label copies, block signature, leader tips, gullies, pipe notes", () => {
  const file = dxf({
    blocks: manholeBlock + hugeBlock + gullyBlock,
    entities:
      insert("*U76", "IS-canalizare", 538500, 335200) +
      insert("*U76", "IS-canalizare", 538530, 335200) +
      insert("plan", "0", 538600, 335300) +
      insert("A$C1", "MID_CANALIZARE PLUVIALA", 538510, 335210) +
      // CP12 renumerotat CP14, eticheta veche lăsată peste cea nouă
      mtext("G-ANNO-TEXT", 538503, 335204, "CP12") +
      mtext("G-ANNO-TEXT", 538503, 335204, "CP14") +
      mtext("G-ANNO-TEXT", 538533, 335204, "CP12") +
      mtext("G-ANNO-TEXT", 538512, 335213, "GS1") +
      // cota e scrisă la 9 m de cămin, dar săgeata îl atinge
      leader(538509, 335209, 538500.3, 335200.2, "139.60", "138.45") +
      leader(538521, 335209, 538530.2, 335199.8, "139.20", "138.10") +
      mtext("G-ANNO-TEXT", 538515, 335201, "PVC-KG 250", [1, 0]) +
      mtext("G-ANNO-TEXT", 538515, 335199, "L=30,00m;i=0,005", [1, 0]),
  });
  const plan = extractDxfPlan(Buffer.from(file, "utf8"));
  const byCode = Object.fromEntries(plan.assets.map((a) => [a.code, a]));
  assert.equal(
    plan.symbols,
    2,
    "the 300-circle block is a drawing, not a manhole symbol",
  );
  assert.deepEqual(plan.labelConflicts, []);
  assert.equal(byCode.CP14.x, 538500);
  assert.match(byCode.CP14.note, /CP12/);
  assert.equal(byCode.CP12.x, 538530);
  assert.equal(byCode.CP14.cover, 139.6);
  assert.equal(byCode.CP14.invert, 138.45);
  assert.equal(byCode.CP12.invert, 138.1);
  assert.equal(byCode.GS1.type, "Gură de scurgere");
  assert.equal(byCode.GS1.x, 538510);
  assert.equal(
    byCode.GS1.cover,
    null,
    "gullies never receive manhole elevations",
  );
  assert.equal(plan.pipeNotes.length, 2);
  assert.equal(plan.pipeNotes.find((n) => n.dn).dn, 250);
  assert.equal(plan.pipeNotes.find((n) => n.designSlope).designSlope, 0.5);
});
