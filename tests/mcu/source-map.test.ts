import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AvrUno } from "../../src/mcu/avr.ts";
import { jsonErrorLine, jsonRanges, modelSourceMap, parseDecodedLines, parseDiagnostics, rowAt, summarise } from "../../src/mcu/source-map.ts";
import { readCircuit } from "../../src/circuit/model.ts";
import { CircuitRuntime } from "../../src/circuit/runtime.ts";
import { compileModel } from "../../src/ml/compile.ts";

const dir = join(import.meta.dirname, "..", "..", "public", "examples", "tinyml");
const modelText = readFileSync(join(dir, "joystick.model.json"), "utf8");

const DECODED = `
sketch.ino.elf:     file format elf32-avr

Contents of the .debug_line section:

CU: /tmp/arduino/sketches/ABC/sketch/sketch.ino.cpp:
File name                            Line number    Starting address    View    Stmt
sketch.ino                                     1               0x2a6               x
sketch.ino                                     2               0x2a8               x
sketch.ino                                     2               0x2aa       1
sketch.ino                                     7               0x2b0               x
sketch.ino                                     -               0x2c0

/home/u/.arduino15/packages/arduino/hardware/avr/1.8.6/cores/arduino/wiring.c:
wiring.c                                     106               0x300               x
wiring.c                                       -               0x320
`;

test("objdump line tables map byte addresses to sketch lines and end at sequence ends", () => {
  const rows = parseDecodedLines(DECODED), map = { file: "sketch.ino", rows };
  assert.equal(rows.length, 7);
  assert.equal(rowAt(map, 0x2a6)?.start, 1);
  assert.equal(rowAt(map, 0x2ab)?.start, 2);
  assert.equal(rowAt(map, 0x2bf)?.start, 7);
  assert.equal(rowAt(map, 0x2c4), null);
  assert.equal(rowAt(map, 0x310)?.file, "wiring.c");
  assert.equal(rowAt(map, 0x100), null);
  const heat = summarise(map, [[0x2b0 / 2, 6], [0x308 / 2, 3], [0x2c4 / 2, 1]]);
  assert.deepEqual(heat.ranges, [{ start: 7, end: 7, share: 0.6 }]);
  assert.deepEqual(heat.outside, [{ file: "wiring.c", share: 0.3 }]);
  assert.equal(heat.unmapped, 0.1);
});

test("compiler messages for the sketch become line diagnostics", () => {
  const log = [
    "/tmp/x/sketch/sketch.ino: In function 'void loop()':",
    "/tmp/x/sketch/sketch.ino:8:3: error: 'digitalWrit' was not declared in this scope",
    "C:\\Temp\\x\\sketch\\sketch.ino:3:10: warning: unused variable 'n' [-Wunused-variable]",
    "/tmp/x/sketch/other.cpp:4:1: error: elsewhere",
    "sketch.ino:12: undefined reference to `foo()'"
  ].join("\n");
  assert.deepEqual(parseDiagnostics(log, "sketch.ino"), [
    { line: 8, column: 3, severity: "error", message: "'digitalWrit' was not declared in this scope" },
    { line: 3, column: 10, severity: "warning", message: "unused variable 'n' [-Wunused-variable]" },
    { line: 12, column: 1, severity: "error", message: "undefined reference to `foo()'" }
  ]);
});

test("JSON values are located by path and syntax errors by line", () => {
  const r = jsonRanges('{\n  "a": 1,\n  "b": [\n    {"x": "}"},\n    [2,\n     3]\n  ]\n}');
  assert.deepEqual(r.get("a"), { start: 2, end: 2 });
  assert.deepEqual(r.get("b"), { start: 3, end: 7 });
  assert.deepEqual(r.get("b.1"), { start: 5, end: 6 });
  assert.equal(r.has("b.0.x"), false);
  assert.throws(() => jsonRanges('{\n"a" 1}'), /line 2/);
  const text = '{\n  "a": 1,\n  "b": ]\n}';
  let error: unknown;
  try { JSON.parse(text); } catch (e) { error = e; }
  assert.equal(jsonErrorLine(text, error), 3);
});

test("sampling the program counter attributes model firmware time to layers", () => {
  const { image } = compileModel(JSON.parse(modelText), 1), map = modelSourceMap(modelText, image.regions, "model.json");
  const ranges = jsonRanges(modelText), uno = new AvrUno(image.hex);
  uno.run(20, 1e9);
  assert.equal(uno.profile, null);
  uno.profile = new Map();
  uno.run(50, 1e9);
  const total = [...uno.profile.values()].reduce((a, b) => a + b, 0);
  assert.ok(total > 300, `samples ${total}`);
  const heat = summarise(map, uno.profile);
  assert.equal(heat.unmapped, 0);
  assert.equal(heat.outside.length, 0);
  assert.ok(Math.abs(heat.ranges.reduce((s, r) => s + r.share, 0) - 1) < 1e-9);
  const layers = [0, 1].map(k => ranges.get(`layers.${k}`)!), inLayers = heat.ranges.filter(r => layers.some(l => l.start === r.start)).reduce((s, r) => s + r.share, 0);
  const inputs = heat.ranges.find(r => r.start === ranges.get("inputs")!.start)?.share ?? 0;
  assert.ok(inLayers > 0 && inputs > 0, JSON.stringify(heat.ranges));
});

test("the circuit runtime returns samples only for profiled MCUs and drains them", () => {
  const project = JSON.parse(readFileSync(join(dir, "joystick.sbproj"), "utf8")), runtime = new CircuitRuntime();
  runtime.configure(readCircuit(project.circuit)); runtime.update({ powered: true, running: true, testing: false, pins: {} });
  runtime.advance(5, 1e9);
  assert.deepEqual(runtime.takeSamples(), []);
  runtime.profile("u", true);
  runtime.advance(5, 1e9);
  const [[id, samples]] = runtime.takeSamples();
  assert.equal(id, "u");
  assert.ok(samples.length > 0);
  assert.deepEqual(runtime.takeSamples(), []);
  runtime.profile("u", false);
  runtime.advance(5, 1e9);
  assert.deepEqual(runtime.takeSamples(), []);
});
