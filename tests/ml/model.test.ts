import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AvrAssembler } from "../../src/ml/avr-asm.ts";
import { generateAvr } from "../../src/ml/avr-codegen.ts";
import { compileModel, measure } from "../../src/ml/compile.ts";
import { adcByte, fixedPoint, quantForward, quantize, validateModel, type EmbeddedModel } from "../../src/ml/model.ts";
import { AvrUno } from "../../src/mcu/avr.ts";
import { CircuitRuntime } from "../../src/circuit/runtime.ts";
import { emptyCircuit, readCircuit, type CircuitDoc, type PartInst } from "../../src/circuit/model.ts";
import { avrInstruction } from "avr8js";

const avrStep = (uno: AvrUno) => { avrInstruction(uno.cpu); uno.cpu.tick(); };

const root = join(import.meta.dirname, "..", "..");
const joystick = JSON.parse(readFileSync(join(root, "public", "examples", "tinyml", "joystick.model.json"), "utf8")) as EmbeddedModel;

function random(seed: number) { return () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) / (1 << 24) * 2 - 1; }; }
function randomModel(seed: number, widths: number[], calibration?: number[][]): EmbeddedModel {
  const rnd = random(seed), layers = widths.slice(1).map((out, k) => ({
    weights: Array.from({ length: out }, () => Array.from({ length: widths[k] }, rnd)), bias: Array.from({ length: out }, rnd),
    activation: (k === widths.length - 2 ? "linear" : "relu") as "linear" | "relu"
  }));
  return { format: "siliconbench-model", version: 1, name: `random ${seed}`, inputs: Array.from({ length: widths[0] }, (_, i) => ({ pin: `A${i}` })), layers,
    classes: Array.from({ length: widths.at(-1)! }, (_, i) => ({ label: `c${i}`, ...(i < 10 ? { pin: `D${i + 2}` } : {}) })), busyPin: "D13", ...(calibration ? { calibration } : {}) };
}

test("assembler encodings match the AVR instruction set manual", () => {
  const a = new AvrAssembler();
  a.label("top"); a.ldi(16, 0xff); a.mulsu(16, 17); a.mul(20, 25); a.lpmZPlus(20); a.ldXPlus(17); a.stYPlus(16);
  a.sbi(0x04, 5); a.cbi(0x0b, 2); a.sbrc(23, 7); a.sbrs(17, 5); a.out(0x3d, 16); a.lds(16, 0x7a); a.sts(0xc6, 16); a.brne("top"); a.rjmp("top");
  assert.deepEqual(a.words(), [0xef0f, 0x0301, 0x9f49, 0x9145, 0x911d, 0x9309, 0x9a25, 0x985a, 0xfd77, 0xff15, 0xbf0d, 0x9100, 0x007a, 0x9300, 0x00c6, 0xf781, 0xcfef]);
  assert.throws(() => a.ldi(15, 1), /r15/);
  assert.throws(() => a.mulsu(24, 16), /r24/);
});

test("requantisation multipliers are normalised to 16 bits", () => {
  for (const real of [0.75, 1e-3, 3.2e-6, 1.999999]) {
    const { multiplier, shift } = fixedPoint(real);
    assert.ok(multiplier >= 32768 && multiplier < 65536);
    assert.ok(Math.abs(multiplier / 2 ** shift - real) / real < 2 ** -15);
  }
});

test("model validation rejects shared pins, wrong activations and malformed layers", () => {
  const ok = randomModel(1, [2, 4, 3]);
  validateModel(ok);
  assert.throws(() => validateModel({ ...ok, busyPin: "D2" }), /used twice/);
  assert.throws(() => validateModel({ ...ok, inputs: [{ pin: "D2" }, { pin: "A1" }] }), /not available/);
  assert.throws(() => validateModel({ ...ok, layers: [{ ...ok.layers[0], activation: "linear" }, ok.layers[1]] }), /relu/);
  assert.throws(() => validateModel({ ...ok, layers: [ok.layers[0], { ...ok.layers[1], weights: ok.layers[1].weights.map(r => r.slice(1)) }] }), /rows need 4/);
  assert.throws(() => validateModel({ ...ok, classes: ok.classes.slice(1) }), /one entry per output/);
  assert.throws(() => validateModel({ ...ok, classes: ok.classes.map(c => ({ ...c, label: "é" })) }), /ASCII/);
});

test("generated firmware matches the integer reference bit for bit", () => {
  for (const [seed, widths] of [[3, [1, 2, 2]], [5, [3, 8, 6, 3]], [9, [6, 64, 32, 16, 10]], [11, [4, 128, 16]]] as [number, number[]][]) {
    const { report, runs, quant } = compileModel(randomModel(seed, widths), 12);
    assert.equal(report.matches, report.samples, `seed ${seed}`);
    for (const r of runs) assert.deepEqual(r.scores, [...quantForward(quant, r.inputBytes).scores]);
    assert.ok(report.inferenceCycles[0] > 0 && report.inferenceCycles[0] <= report.inferenceCycles[1]);
  }
});

test("activations above the calibrated range saturate at 255 on both sides", () => {
  const low = Array.from({ length: 64 }, (_, i) => [0.05 + i / 640, 0.1]);
  const model = randomModel(21, [2, 6, 3], low), quant = quantize(model), image = generateAvr(quant), uno = new AvrUno(image.hex);
  let saturated = 0;
  for (const v of [[4.9, 4.9], [4.5, 0.2], [0.3, 4.8], [2.5, 2.5]]) {
    const run = measure(image, quant, v, uno), ref = quantForward(quant, v.map(adcByte));
    assert.deepEqual(run.scores, [...ref.scores]);
    saturated += ref.activations[1].filter(x => x === 255).length;
  }
  assert.ok(saturated > 0, "the case exercises the saturation path");
});

test("flash and SRAM limits are enforced", () => {
  assert.throws(() => compileModel(randomModel(2, [6, 128, 128, 128, 128, 2])), /flash/);
});

const unoCircuit = (hex: string, x: number, y: number): CircuitDoc => {
  const parts: PartInst[] = [{ id: "u", type: "arduino-uno-r3", x: 2, y: 8 }, { id: "px", type: "potentiometer", x: 40, y: 2, props: { position: String(x) } }, { id: "py", type: "potentiometer", x: 45, y: 2, props: { position: String(y) } }];
  const wires = [["px:1", "u:GND_5"], ["px:3", "u:5V"], ["px:2", "u:A0"], ["py:1", "u:GND_5"], ["py:3", "u:5V"], ["py:2", "u:A1"]];
  return { ...emptyCircuit(), parts, wires: wires.map(([a, b], i) => ({ id: `w${i}`, a, b })), firmware: { u: hex } };
};

test("the joystick example classifies potentiometer positions on the emulated UNO", () => {
  const { image, report } = compileModel(joystick);
  assert.equal(report.matches, report.samples);
  assert.ok(report.agreement > 0.95, `agreement ${report.agreement}`);
  assert.ok(report.flashBytes < 1024 && report.sramBytes < 64);
  for (const [x, y, label, pin] of [[50, 50, "center", "D2"], [50, 95, "up", "D3"], [50, 5, "down", "D4"], [5, 50, "left", "D5"], [95, 50, "right", "D6"]] as const) {
    const runtime = new CircuitRuntime();
    runtime.configure(unoCircuit(image.hex, x, y)); runtime.update({ powered: true, running: true, testing: false, pins: {} });
    for (let i = 0; i < 4; i++) runtime.advance(1, 1e9);
    const p = runtime.packet(), levels = new Map(p.levels);
    assert.match(p.mcus[0][1].serial, new RegExp(`(^|\\n)${label}\\r\\n`), `${x},${y}`);
    assert.equal(levels.get(`u:${pin}`), 1, `${label} pin`);
    for (const other of ["D2", "D3", "D4", "D5", "D6"].filter(q => q !== pin)) assert.equal(levels.get(`u:${other}`), 0);
  }
});

test("a potentiometer divides its supply at the wiper position", () => {
  for (const position of ["0", "25", "100"]) {
    const runtime = new CircuitRuntime();
    runtime.configure({ ...unoCircuit("", Number(position), 50), firmware: {} }); runtime.update({ powered: true, running: false, testing: false, pins: {} });
    const v = new Map(runtime.packet().voltages).get("u:A0")!;
    assert.ok(Math.abs(v - 5 * Number(position) / 100) < 0.01, `${position}%: ${v}`);
  }
});

test("quantisation rejects accumulator overflow, vanishing scales and out-of-range calibration", () => {
  const base = randomModel(4, [2, 3, 2]);
  assert.throws(() => quantize({ ...base, layers: [base.layers[0], { ...base.layers[1], bias: [1e9, 2e9] }] }), /overflow the int32 accumulator/);
  assert.throws(() => quantize({ ...base, layers: [{ ...base.layers[0], weights: base.layers[0].weights.map(r => r.map(() => 5e-324)) }, base.layers[1]] }), /too small/);
  assert.throws(() => quantize({ ...base, calibration: [[1, 6]] }), /0 to 5 V/);
  assert.throws(() => compileModel(base, 0), /samples/);
});

test("the flash limit is the UNO application area below the boot section", () => {
  const fill = (n: number) => { const m = randomModel(8, [6, 120, 120, 2], [[1, 1, 1, 1, 1, 1]]); m.layers[1].weights = m.layers[1].weights.slice(0, n); m.layers[1].bias = m.layers[1].bias.slice(0, n); m.layers[2].weights = m.layers[2].weights.map(r => r.slice(0, n)); return m; };
  const ok = compileModel(fill(110), 2);
  assert.ok(ok.report.flashBytes <= 0x7800);
  assert.throws(() => compileModel(randomModel(8, [6, 128, 128, 128, 2], [[1, 1, 1, 1, 1, 1]]), 2), /0x7800|30720/);
});

test("the example project carries the compiled joystick firmware", () => {
  const project = JSON.parse(readFileSync(join(root, "public", "examples", "tinyml", "joystick.sbproj"), "utf8"));
  assert.equal(project.circuit.firmware.u, compileModel(joystick).image.hex);
});

test("the class pin holds its level between inferences and a single sample still reports steady ADC timing", () => {
  const quant = quantize(joystick), image = generateAvr(quant), uno = new AvrUno(image.hex);
  uno.setAnalog(0, 2.5); uno.setAnalog(1, 4.9);
  let low = 0, seen = 0;
  for (let i = 0; i < 400_000; i++) { avrStep(uno); if (uno.cpu.cycles > 40_000) { seen++; if (uno.pin("D3") !== "high") low++; } }
  assert.ok(seen > 0); assert.equal(low, 0, "D3 never drops while the class stays up");
  const one = compileModel(joystick, 1).report;
  assert.ok(one.adcCycles < one.adcFirstCycles, `${one.adcCycles} vs ${one.adcFirstCycles}`);
});

test("potentiometer burnout survives a save and reload", () => {
  const doc = { ...unoCircuit("", 50, 50), firmware: {}, damage: { px: { kind: "open", cause: "device", measured: 0.9, limit: 0.5, unit: "W" } } };
  assert.deepEqual(readCircuit(JSON.parse(JSON.stringify(doc))).damage, doc.damage);
});
