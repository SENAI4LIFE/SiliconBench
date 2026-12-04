import { test } from "node:test";
import assert from "node:assert/strict";
import { geometryToBoard, parseKicadPcb } from "../../src/importers/kicad-pcb.ts";
import { summariseGltf } from "../../src/importers/gltf.ts";
import { importerFor, importers, NotImplementedImporter } from "../../src/importers/index.ts";
import { parseSExpr } from "../../src/importers/sexpr.ts";
import { validateBoard } from "../../src/core/board.ts";

const PCB = `(kicad_pcb (version 20240108) (generator "pcbnew")
  (general (thickness 1.2))
  (net 0 "") (net 1 "GND") (net 2 "LED_A")
  (gr_rect (start 100 50) (end 140 80) (layer "Edge.Cuts") (stroke (width 0.1)))
  (gr_text "BLINKY \\"v1\\"" (at 120 52) (layer "F.SilkS") (effects (font (size 1.5 1.5))))
  (footprint "LED_SMD:LED_0603" (layer "F.Cu") (at 110 60 90)
    (property "Reference" "D1") (property "Value" "red")
    (fp_rect (start -1 -0.5) (end 1 0.5) (layer "F.CrtYd"))
    (pad "1" smd roundrect (at -0.8 0 90) (size 0.8 0.8) (layers "F.Cu") (net 1 "GND"))
    (pad "2" smd roundrect (at 0.8 0 90) (size 0.8 0.8) (layers "F.Cu") (net 2 "LED_A")))
  (footprint "Resistor_SMD:R_0603" (layer "B.Cu") (at 130 70)
    (fp_text reference "R1" (at 0 -1) (layer "B.SilkS"))
    (fp_text value "330" (at 0 1) (layer "B.Fab"))
    (pad "1" smd rect (at -0.8 0) (size 0.8 0.9) (layers "B.Cu") (net 2))
    (pad "2" smd rect (at 0.8 0) (size 0.8 0.9) (layers "B.Cu") (net 1)))
  (segment (start 110 60.8) (end 129.2 70) (width 0.25) (layer "F.Cu") (net 2))
)`;

test("S-expression parser handles strings, escapes and nesting", () => {
  assert.deepEqual(parseSExpr('(a "b \\"c\\"" (d 1.5))'), [["a", 'b "c"', ["d", "1.5"]]]);
  assert.throws(() => parseSExpr("(a (b)"), /missing/);
  assert.throws(() => parseSExpr("(a))"), /Unbalanced/);
});

test("KiCad PCB: outline, footprints, pads, nets and tracks", () => {
  const g = parseKicadPcb(PCB);
  assert.equal(g.thickness, 1.2);
  assert.deepEqual(g.bbox, [100, 50, 40, 30]);
  assert.deepEqual(g.nets, ["GND", "LED_A"]);
  const [d1, r1] = g.footprints;
  assert.equal(d1.reference, "D1");
  assert.equal(d1.value, "red");
  assert.equal(d1.side, "front");
  assert.ok(Math.abs(d1.pads[0].x - 110) < 1e-9 && Math.abs(d1.pads[0].y - 60.8) < 1e-9, `pad rotated: ${d1.pads[0].x},${d1.pads[0].y}`);
  assert.equal(d1.pads[1].net, "LED_A");
  assert.equal(r1.reference, "R1");
  assert.equal(r1.value, "330");
  assert.equal(r1.side, "back");
  assert.equal(r1.pads[0].net, "LED_A");
  assert.equal(g.tracks.length, 1);
  assert.equal(g.tracks[0].net, "LED_A");
  assert.equal(g.silk[0].text, 'BLINKY "v1"');
});

test("KiCad PCB arcs follow the mid point", () => {
  const g = parseKicadPcb('(kicad_pcb (gr_arc (start 0 -10) (mid 10 0) (end 0 10) (layer "Edge.Cuts")))');
  const xs = g.outline[0].map((p) => p[0]);
  assert.ok(Math.max(...xs) > 9.9 && Math.min(...xs) > -1e-9, "arc bulges towards +x");
});

test("KiCad geometry becomes a draft board package", () => {
  const b = geometryToBoard(parseKicadPcb(PCB), { id: "blinky", name: "Blinky" });
  assert.equal(b.def.units.width, 440);
  assert.deepEqual(b.def.components.map((c) => [c.id, c.category]), [["d1", "led"]]);
  assert.deepEqual(b.def.componentsBack!.map((c) => [c.id, c.category]), [["r1", "passive"]]);
  assert.match(b.front, /^<svg[^>]+viewBox="0 0 440 340"/);
  assert.ok(b.back && /scale\(-1 1\)/.test(b.back));
  assert.deepEqual(validateBoard(b.def), ["clock.pin is not set"]);
  assert.match(b.front, /BLINKY &quot;v1&quot;/);
});

test("back art is kept when only back layers have content", () => {
  const b = geometryToBoard(parseKicadPcb('(kicad_pcb (gr_rect (start 0 0) (end 10 10) (layer "Edge.Cuts")) (gr_text "BACK" (at 5 5) (layer "B.SilkS")))'), { id: "x", name: "x" });
  assert.match(b.back ?? "", /BACK/);
});

function glb(json: object): ArrayBuffer {
  let text = JSON.stringify(json);
  while (text.length % 4) text += " ";
  const body = new TextEncoder().encode(text);
  const buf = new ArrayBuffer(20 + body.length);
  const v = new DataView(buf);
  v.setUint32(0, 0x46546c67, true); v.setUint32(4, 2, true); v.setUint32(8, buf.byteLength, true);
  v.setUint32(12, body.length, true); v.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(buf, 20).set(body);
  return buf;
}

test("glTF: GLB header and transformed bounding box", () => {
  const json = {
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ translation: [10, 0, 0], children: [1] }, { mesh: 0, scale: [2, 2, 2], rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ min: [0, 0, 0], max: [1, 2, 3] }]
  };
  const m = summariseGltf(glb(json));
  assert.equal(m.format, "glb");
  assert.equal(m.meshes, 1);
  const r = (a: number[]) => a.map((x) => Math.round(x * 1e6) / 1e6 + 0);
  assert.deepEqual(r(m.bbox!.min), [6, 0, 0]);
  assert.deepEqual(r(m.bbox!.max), [10, 2, 6]);
  const text = summariseGltf(new TextEncoder().encode(JSON.stringify({ asset: { version: "2.0" } })).buffer as ArrayBuffer);
  assert.equal(text.format, "gltf");
  assert.equal(text.bbox, null);
  assert.throws(() => summariseGltf(new TextEncoder().encode('{"asset":{"version":"1.0"}}').buffer as ArrayBuffer), /glTF 2.0/);
  assert.throws(() => summariseGltf(new TextEncoder().encode("not gltf").buffer as ArrayBuffer), /glTF 2.0/);
});

test("importer registry picks by extension and stubs say so", async () => {
  assert.equal(importerFor("board.KICAD_PCB")?.id, "kicad-pcb");
  assert.equal(importerFor("part.glb")?.id, "gltf");
  const step = importerFor("case.step")!;
  assert.equal(step.status, "planned");
  await assert.rejects(step.import({ name: "case.step", data: new ArrayBuffer(0) }), NotImplementedImporter);
  assert.ok(importers.every((i) => i.extensions.every((e) => e.startsWith("."))));
});
