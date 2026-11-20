import { test } from "node:test";
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { CATALOG, fpgaTemplate, partDef, type PartDef } from "../src/circuit/catalog.ts";
import { emptyCircuit, pinWorld, readCircuit, snapOrigin, validEndpoint, type CircuitDoc } from "../src/circuit/model.ts";
import { buildNets } from "../src/circuit/nets.ts";
import { evaluate, type Level } from "../src/circuit/sim.ts";
import { solveDC } from "../src/circuit/dc.ts";
import { createEvaluator } from "../src/circuit/incremental.ts";
import { CircuitRuntime } from "../src/circuit/runtime.ts";
import { chipTable, type ChipState } from "../src/circuit/parts/logic.ts";
import { CUSTOM_LIMITS, exportPartLibrary, importPartLibrary, readCustomParts } from "../src/circuit/parts/custom.ts";
import { PROFESSIONAL_PARTS } from "../src/circuit/parts/library.ts";
import { fromMM, generatePart, parsePinTable, toMM, type Generator } from "../src/ui/designer/generators.ts";
import { CircuitView, drawPart, boardThumbnail } from "../src/ui/circuit-view.ts";
import { getLang, setLang, t } from "../src/ui/i18n.ts";
import { normalizeProject, type ProjectPackage } from "../src/core/project.ts";
import type { BoardPackage } from "../src/core/board.ts";
import { buildViewer } from "../src/ui/viewer-export.ts";

const bit = (n: number, i = 0): Level => (n >> i & 1) as Level;
const inputs = (names: string[], n: number) => Object.fromEntries(names.map((name, i) => [name, bit(n, i)]));
const gateFns: Record<string, (a: number, b: number) => number> = { "74hc00": (a, b) => 1 - (a & b), "74hc02": (a, b) => 1 - (a | b), "74hc04": a => 1 - a, "74hc08": (a, b) => a & b, "74hc32": (a, b) => a | b, "74hc86": (a, b) => a ^ b };
for (const [type, fn] of Object.entries(gateFns)) test(`${type}: every gate's complete binary function table`, () => {
  for (let gate = 1; gate <= (type === "74hc04" ? 6 : 4); gate++) for (const a of [0, 1]) for (const b of [0, 1]) {
    const table = chipTable(type, { [`${gate}A`]: a as Level, [`${gate}B`]: b as Level });
    assert.equal(table.outputs[`${gate}Y`], fn(a, b));
  }
  assert.equal(chipTable(type, { "1A": null, "1B": null }).outputs["1Y"], null);
});
test("74hc74: both flip-flops, asynchronous controls, illegal preset/clear and rising edges", () => {
  for (const channel of [1, 2]) for (const clear of [0, 1]) for (const preset of [0, 1]) for (const d of [0, 1]) for (const old of [0, 1]) {
    const q = [0, 1, 0, 1] as Level[]; q[(channel - 1) * 2] = old as Level; q[(channel - 1) * 2 + 1] = (1 - old) as Level;
    const input = { [`/${channel}CLR`]: clear as Level, [`/${channel}PRE`]: preset as Level, [`${channel}D`]: d as Level, [`${channel}CLK`]: 1 as Level };
    const result = chipTable("74hc74", input, { bits: q, previous: { [`${channel}CLK`]: 0 } }).outputs;
    assert.equal(result[`${channel}Q`], preset === 0 ? 1 : clear === 0 ? 0 : d);
    assert.equal(result[`/${channel}Q`], clear === 0 ? 1 : preset === 0 ? 0 : 1 - d);
    const hold = chipTable("74hc74", { ...input, [`/${channel}CLR`]: 1, [`/${channel}PRE`]: 1, [`${channel}CLK`]: 0 }, { bits: q, previous: { [`${channel}CLK`]: 1 } });
    assert.equal(hold.outputs[`${channel}Q`], old);
  }
  assert.equal(chipTable("74hc74", { "/1CLR": 1, "/1PRE": 1, "1CLK": 1 }, { bits: [1, 1, 0, 1], previous: { "1CLK": 1 } }).outputs["1Q"], null);
});
test("74hc138: every address and enable combination, active-low outputs", () => {
  for (let address = 0; address < 8; address++) for (let enables = 0; enables < 8; enables++) {
    const result = chipTable("74hc138", { ...inputs(["A", "B", "C"], address), ...inputs(["G1", "/G2A", "/G2B"], enables) }).outputs;
    for (let y = 0; y < 8; y++) assert.equal(result[`/Y${y}`], enables === 1 && y === address ? 0 : 1);
  }
});
test("74hc161: asynchronous clear, synchronous load, enable/hold/count, rollover and RCO", () => {
  for (let n = 0; n < 16; n++) for (let controls = 0; controls < 16; controls++) {
    const input: Record<string, Level> = { ...inputs(["/CLR", "/LOAD", "ENP", "ENT"], controls), ...inputs(["A", "B", "C", "D"], 9), CLK: 1 };
    const before = { bits: Array.from({ length: 4 }, (_, i) => bit(n, i)), previous: { CLK: 0 as Level } };
    const result = chipTable("74hc161", input, before).outputs;
    const expected = input["/CLR"] === 0 ? 0 : input["/LOAD"] === 0 ? 9 : input.ENP && input.ENT ? (n + 1) % 16 : n;
    ["QA", "QB", "QC", "QD"].forEach((pin, i) => assert.equal(result[pin], bit(expected, i)));
    assert.equal(result.RCO, input.ENT && expected === 15 ? 1 : 0);
    const falling = chipTable("74hc161", { ...input, CLK: 0 }, { ...before, previous: { CLK: 1 } }).outputs;
    ["QA", "QB", "QC", "QD"].forEach((pin, i) => assert.equal(falling[pin], input["/CLR"] === 0 ? 0 : bit(n, i)));
  }
});
test("74hc165: all parallel words, serial order, clock inhibit and CE clock edge", () => {
  for (let word = 0; word < 256; word++) {
    let state: ChipState = chipTable("74hc165", { "/PL": 0, CP: 0, CE: 0, ...inputs(Array.from({ length: 8 }, (_, i) => `D${i}`), word) }).state;
    for (let i = 7; i >= 0; i--) {
      let result = chipTable("74hc165", { "/PL": 1, CP: 0, CE: 0, DS: 0 }, state); state = result.state;
      assert.equal(result.outputs.Q7, bit(word, i)); assert.equal(result.outputs["/Q7"], 1 - bit(word, i)!);
      result = chipTable("74hc165", { "/PL": 1, CP: 1, CE: 0, DS: 0 }, state); state = result.state;
    }
  }
  const before: ChipState = { bits: [1, 0, 1, 0, 1, 0, 1, 0], previous: { CP: 0, CE: 0 } };
  assert.deepEqual(chipTable("74hc165", { "/PL": 1, CP: 1, CE: 1, DS: 0 }, before).state.bits, before.bits);
  assert.deepEqual(chipTable("74hc165", { "/PL": 1, CP: 0, CE: 1, DS: 0 }, before).state.bits, [0, 1, 0, 1, 0, 1, 0, 1]);
});
test("74hc595: every serial word, separate latch, OE tri-state and shift-only reset", () => {
  for (let word = 0; word < 256; word++) {
    let state: ChipState = { bits: Array(8).fill(0), latch: Array(8).fill(1), previous: { SRCLK: 0, RCLK: 0 } };
    const defaults = { "/SRCLR": 1 as Level, "/OE": 0 as Level, RCLK: 0 as Level };
    for (let i = 7; i >= 0; i--) {
      state = chipTable("74hc595", { ...defaults, SRCLK: 0, SER: bit(word, i) }, state).state;
      const result = chipTable("74hc595", { ...defaults, SRCLK: 1, SER: bit(word, i) }, state); state = result.state;
      assert.equal(result.outputs.QA, 1);
    }
    const latched = chipTable("74hc595", { ...defaults, SRCLK: 1, RCLK: 1 }, state); state = latched.state;
    "ABCDEFGH".split("").forEach((pin, i) => assert.equal(latched.outputs[`Q${pin}`], bit(word, i)));
    const reset = chipTable("74hc595", { ...defaults, "/SRCLR": 0, SRCLK: 0, RCLK: 1 }, state);
    assert.equal(reset.outputs["QH'"], 0); assert.equal(reset.outputs.QA, bit(word));
    assert.equal(chipTable("74hc595", { ...defaults, "/OE": 1 }, reset.state).outputs.QA, null);
  }
  const simultaneous = chipTable("74hc595", { "/SRCLR": 1, "/OE": 0, SRCLK: 1, RCLK: 1, SER: 1 }, { bits: Array(8).fill(0), previous: { SRCLK: 0, RCLK: 0 } });
  assert.equal(simultaneous.outputs.QA, 0); assert.equal(simultaneous.state.bits![0], 1);
});
test("cd4511: BCD 0–15, lamp test, blanking precedence, transparent and held latch", () => {
  const expected = ["1111110", "0110000", "1101101", "1111001", "0110011", "1011011", "1011111", "1110000", "1111111", "1111011", ...Array(6).fill("0000000")];
  for (let n = 0; n < 16; n++) for (let control = 0; control < 8; control++) {
    const input = { ...inputs(["A", "B", "C", "D"], n), ...inputs(["/LT", "/BI", "LE"], control) };
    const result = chipTable("cd4511", input, { bits: [1, 0, 0, 0] }).outputs;
    assert.equal("abcdefg".split("").map(s => result[s]).join(""), input["/LT"] === 0 ? "1111111" : input["/BI"] === 0 ? "0000000" : expected[input.LE === 1 ? 1 : n]);
  }
});

const circuit = (type: string): CircuitDoc => ({ ...emptyCircuit(), parts: [{ id: "u", type, x: 100, y: 100 }] });
const keyFor = (d: PartDef, label: string) => `u:${d.pins.find(p => p.label === label)!.id}`;
for (const d of PROFESSIONAL_PARTS.filter(d => d.logic)) test(`${d.type}: real package pin numbers, VCC/GND required and unpowered outputs float`, () => {
  const doc = circuit(d.type), nets = buildNets(doc), input = new Map<string, 0 | 1>(d.pins.filter(p => !["VCC", "GND"].includes(p.label!)).map(p => [`u:${p.id}`, 0]));
  const outputNames = Object.keys(chipTable(d.logic!, Object.fromEntries(d.pins.map(p => [p.label!, 0]))).outputs);
  for (const name of outputNames) input.delete(keyFor(d, name));
  for (const name of outputNames) assert.equal(evaluate(doc, nets, { drive: input }).level(keyFor(d, name)), null);
  input.set(keyFor(d, "VCC"), 1); input.set(keyFor(d, "GND"), 0);
  const result = evaluate(doc, nets, { drive: input });
  assert.ok(outputNames.some(name => result.level(keyFor(d, name)) !== null), d.type);
  input.delete(keyFor(d, "GND"));
  for (const name of outputNames) assert.equal(evaluate(doc, nets, { drive: input }).level(keyFor(d, name)), null);
  assert.ok(d.source?.url.includes(".pdf")); assert.equal(d.pins.at(-1)!.label, "VCC");
});

test("net edges clock chips through wires and rebuilds; DC includes logic drive and supply voltage", () => {
  const doc = circuit("74hc74"), d = partDef("74hc74")!, clk = keyFor(d, "1CLK"), q = keyFor(d, "1Q");
  const drive = new Map<string, 0 | 1>([[keyFor(d, "VCC"), 1], [keyFor(d, "GND"), 0], [keyFor(d, "/1CLR"), 0], [keyFor(d, "/1PRE"), 1], [keyFor(d, "1D"), 1], [clk, 0]]);
  let evaluator = createEvaluator(doc, buildNets(doc));
  assert.equal(evaluator.update({ drive }).state.level(q), 0);
  drive.set(keyFor(d, "/1CLR"), 1); evaluator.update({ drive }); drive.set(clk, 1);
  const input = { drive, voltages: new Map([[keyFor(d, "VCC"), 3.3]]) };
  assert.equal(evaluator.update(input).state.level(q), 1);
  assert.ok(Math.abs(evaluator.state.dc!.nodeVoltages[buildNets(doc).net(q)]! - 3.3) < 1e-6);
  drive.set(keyFor(d, "1D"), 0);
  evaluator = createEvaluator(doc, buildNets(doc)); assert.equal(evaluator.update(input).state.level(q), 1);
  drive.set(clk, 0); evaluator.update(input); drive.set(clk, 1); assert.equal(evaluator.update(input).state.level(q), 0);
  const runtime = new CircuitRuntime(); runtime.configure(doc); assert.ok(runtime.packet().levels.some(([key]) => key === q));
});
test("runtime clocks a wired counter on FPGA net edges and preserves it across contact reconfiguration", () => {
  const fpga = fpgaTemplate("Test", { GPIO0: "clock", GPIO1: "clear" });
  const doc: CircuitDoc = { ...emptyCircuit(), parts: [{ id: "board", type: "fpga-board", x: 0, y: 0 }, { id: "u", type: "74hc161", x: 100, y: 0 }] };
  const pairs = [["board:P11", "u:16"], ["board:P12", "u:8"], ["board:P1", "u:2"], ["board:P2", "u:1"], ...["7", "9", "10"].map(p => ["board:P11", `u:${p}`])];
  doc.wires = pairs.map(([a, b], i) => ({ id: `w${i}`, a, b }));
  const runtime = new CircuitRuntime(); runtime.configure(doc, [fpga]);
  const update = (clock: number, clear: number) => runtime.update({ powered: true, running: false, testing: false, pins: { clock, clear } });
  const counter = () => { const packet = runtime.packet(), levels = new Map(packet.levels), nets = buildNets(doc, [fpga]); return ["14", "13", "12", "11"].reduce((n, pin, i) => n + (levels.get(nets.net(`u:${pin}`))! << i), 0); };
  update(0, 0); assert.equal(counter(), 0); update(0, 1); update(1, 1); assert.equal(counter(), 1);
  runtime.configure(structuredClone(doc), [fpga]); assert.equal(counter(), 1);
  update(1, 1); assert.equal(counter(), 1); update(0, 1); update(1, 1); assert.equal(counter(), 2);
  update(0, 0); assert.equal(counter(), 0);
});

test("DIP banks, shunts, keypad and encoder join only selected contacts", () => {
  const check = (type: string, props: Record<string, string>, pairs: [string, string][], separate: [string, string][]) => { const doc = circuit(type); doc.parts[0].props = props; const nets = buildNets(doc); for (const [a, b] of pairs) assert.equal(nets.net(`u:${a}`), nets.net(`u:${b}`)); for (const [a, b] of separate) assert.notEqual(nets.net(`u:${a}`), nets.net(`u:${b}`)); };
  check("dip-switch-4", { switches: "1001" }, [["1", "8"], ["4", "5"]], [["2", "7"], ["3", "6"]]);
  check("dip-switch-8", { switches: "01000000" }, [["2", "15"]], [["1", "16"]]);
  check("jumper-3", { shunt: "2-3" }, [["2", "3"]], [["1", "2"]]); check("jumper-2", { shunt: "removed" }, [], [["1", "2"]]);
  check("keypad-4x4", { key: "7" }, [["2", "7"]], [["1", "5"]]);
  const expected = [[false, false], [false, true], [true, true], [true, false]];
  expected.forEach(([a, b], phase) => check("rotary-encoder", { phase: String(phase), push: "pressed" }, [...(a ? [["1", "2"] as [string, string]] : []), ...(b ? [["3", "2"] as [string, string]] : []), ["4", "5"]], [...(!a ? [["1", "2"] as [string, string]] : []), ...(!b ? [["3", "2"] as [string, string]] : [])]));
});

test("every indicator branch participates in digital and DC models with correct polarity", () => {
  for (const d of PROFESSIONAL_PARTS.filter(d => d.diodes)) {
    const doc = circuit(d.type), nets = buildNets(doc), branch = d.diodes![0];
    const drive = new Map<string, 0 | 1>([[`u:${branch.a}`, 1], [`u:${branch.k}`, 0]]);
    assert.equal(evaluate(doc, nets, { drive }).segments.get("u")![branch.key], true);
    const dc = solveDC(doc, nets, { drive });
    assert.ok(dc.branchCurrents[`u.${branch.key}`]! > 0, d.type);
    assert.equal(d.diodes!.length, Object.keys(dc.branchCurrents).filter(k => k.startsWith("u.")).length);
  }
});

test("1088AS row cathodes light only when a column anode is positive", () => {
  const doc = circuit("led-matrix-8x8"), nets = buildNets(doc);
  // Package pin 13 is C1 (anode); pin 9 is R1 (cathode).
  const forward = new Map<string, 0 | 1>([["u:13", 1], ["u:9", 0]]);
  assert.equal(evaluate(doc, nets, { drive: forward }).segments.get("u")!["1.1"], true);
  assert.ok(solveDC(doc, nets, { drive: forward }).branchCurrents["u.1.1"]! > 0);
  const reverse = new Map<string, 0 | 1>([["u:13", 0], ["u:9", 1]]);
  assert.equal(evaluate(doc, nets, { drive: reverse }).segments.get("u")!["1.1"], false);
});

test("SRD Form C relay and named driver boards retain separate physical terminal groups", () => {
  const relay = partDef("relay-srd")!, pin = (d: PartDef, label: string) => d.pins.find(p => p.label === label)!;
  assert.match(relay.name, /SRD-05VDC-SL-C/);
  const physical = (label: string) => relay.physical!.pins.find(p => p.id === pin(relay,label).id)!;
  assert.equal(physical("COIL2").y - physical("COIL1").y, 12);
  assert.ok(Math.abs(physical("NC").x - physical("COIL1").x - 12.2) < 1e-9);
  assert.ok(pin(relay,"COM").y > pin(relay,"COIL1").y && pin(relay,"COM").y < pin(relay,"COIL2").y);
  const l298 = partDef("l298n-module")!;
  assert.match(l298.name, /MDU-1049/);
  assert.ok(pin(l298,"OUT1").y < pin(l298,"IN1").y);
  assert.ok(pin(l298,"OUT3").y > pin(l298,"IN4").y);
  assert.ok(pin(l298,"GND").x < pin(l298,"OUT1").x);
  assert.deepEqual(new Set(l298.pins.map(p=>p.number!.split(".")[0])), new Set(["PWR","CTRL","MOTOR_A","MOTOR_B"]));
  const uln = partDef("uln2003-board")!;
  assert.match(uln.name, /M513/);
  assert.ok(pin(uln,"GND").y > pin(uln,"IN4").y);
  assert.ok(pin(uln,"COM").y < pin(uln,"IN1").y);
  assert.deepEqual(new Set(uln.pins.map(p=>p.number!.split(".")[0])), new Set(["IN","PWR","MOTOR"]));
  for(const d of [l298,uln])assert.match(d.note!,/module variants may differ/i);
});

test("display and RTC module headers follow the cited module variants", () => {
  const lcd=partDef("lcd-16x2")!, oled=partDef("oled-ssd1306")!, rtc=partDef("ds3231-module")!;
  assert.deepEqual(lcd.pins.filter(p=>["1","2","15","16"].includes(p.number!)).map(p=>p.label),["VSS","VDD","A","K"]);
  assert.deepEqual(oled.pins.map(p=>p.label),["GND","VCC","SCL","SDA"]);
  assert.deepEqual(rtc.pins.map(p=>p.label),["VIN","GND","SCL","SDA","VBAT","32K","SQW","RST"]);
  assert.equal(rtc.pins.find(p=>p.label==="32K")!.id,"1");
  for(const d of [lcd,oled,rtc])assert.match(d.note!,/module variants may differ/i);
});
test("bussed SIP networks provide eight resistive branches without becoming ideal wires", () => {
  const doc = circuit("resistor-network-up"), nets = buildNets(doc), drive = new Map<string, 0 | 1>([["u:1", 1], ["u:2", 0]]);
  assert.notEqual(nets.net("u:1"), nets.net("u:2")); assert.equal(evaluate(doc, nets, { drive }).level("u:3"), 1);
  const dc = solveDC(doc, nets, { drive }); assert.ok(Math.abs(dc.branchCurrents["u.R1"]! - 5 / 10050) < 1e-10);
});

const custom = () => generatePart({ type: "custom-test", name: "Test gate", generator: "DIP", pins: 4, rows: 2, pitch: 2.54, spacing: 7.62, body: [5, 7.62], pad: [1.5, 1.5] });
test("designer units, every generator, exact off-grid pitch and pin table CSV/TSV", () => {
  assert.equal(toMM(300, "mil"), 7.62); assert.equal(toMM(1, "inch"), 25.4); assert.equal(fromMM(25.4, "inch"), 1);
  for (const generator of ["DIP", "SOIC", "QFP", "QFN", "Header", "Connector", "Through-hole passive", "SMD passive"] as Generator[]) {
    const part = generatePart({ type: "custom-package", name: generator, generator, pins: 16, rows: 2, pitch: generator === "DIP" ? 2.54 : .5, spacing: 7.62, body: [10, 10], pad: [.3, .7] });
    assert.equal(part.pins.length, generator.includes("passive") ? 2 : 16); assert.equal(part.physical!.unit, "mm");
    assert.ok(Math.abs(part.pins[1].x * 2.54 - part.physical!.pins[1].x) < 1e-12);
  }
  assert.deepEqual(parsePinTable('number,name,type\n1,"A, B",input\n2,"say ""Hi""",output'), [{ number: "1", name: "A, B", kind: "input" }, { number: "2", name: 'say "Hi"', kind: "output" }]);
  assert.deepEqual(parsePinTable("número\tnome\ttipo\n1\tSinal\tentrada"), [{ number: "1", name: "Sinal", kind: "input" }]);
  assert.throws(() => parsePinTable('1,"unclosed')); assert.throws(() => parsePinTable("1,A,invalid"));
  for (const rot of [0, 90, 180, 270] as const) { const d = custom(), [x, y] = snapOrigin(d, 4.2, 7.8, rot), [px, py] = pinWorld(d, { id: "p", type: d.type, x, y, rot }, d.pins[0]); assert.ok(Math.abs(px - Math.round(px)) < 1e-12); assert.ok(Math.abs(py - Math.round(py)) < 1e-12); }
});
test("custom geometry and truth tables validate, simulate, wire and survive project/library/viewer round trips", async () => {
  const def = custom(); def.pins[0].kind = "input"; def.pins[1].kind = "output";
  def.truthTable = { inputs: ["1"], outputs: ["2"], rows: [{ in: "0", out: "1" }, { in: "1", out: "0" }] };
  const parts = readCustomParts([def]), doc = readCircuit({ ...circuit(def.type), customParts: parts });
  assert.equal(validEndpoint(doc, "u:2"), true); assert.equal(doc.parts.length, 1);
  const nets = buildNets(doc); assert.equal(evaluate(doc, nets, { drive: new Map([["u:1", 0]]) }).level("u:2"), 1);
  assert.equal(evaluate(doc, nets, { drive: new Map([["u:1", 1]]) }).level("u:2"), 0);
  assert.equal(evaluate(doc, nets).level("u:2"), null);
  assert.deepEqual(importPartLibrary(exportPartLibrary(parts)), parts);
  assert.deepEqual(readCircuit(JSON.parse(JSON.stringify(doc))), doc);
  const project = normalizeProject({ format: "siliconbench-project", formatVersion: 1, name: "parts", board: "c5g", clockHz: 1, netlist: "module top; endmodule", constraints: { name: "pins.qsf", text: "" }, circuit: doc });
  const html = await buildViewer('<script type="application/gzip+base64" id="siliconbench-data"></script>', { def: {}, svg: "" } as unknown as BoardPackage, project);
  const packed = /id="siliconbench-data">([^<]+)</.exec(html)![1], data = JSON.parse(gunzipSync(Buffer.from(packed, "base64")).toString());
  assert.deepEqual(readCircuit(data.project.circuit), doc);
  assert.equal((normalizeProject(JSON.parse(JSON.stringify(project))) as ProjectPackage).circuit !== undefined, true);
});
test("custom imports reject oversized, conflicting, executable and malformed definitions and truth tables", () => {
  const good = custom(), clone = () => structuredClone(good);
  const invalid: PartDef[] = [];
  { const d = clone(); d.type = "resistor"; invalid.push(d); }
  { const d = clone(); d.physical!.pins[0].x = Infinity; invalid.push(d); }
  { const d = clone(); d.pins[1].number = d.pins[0].number; invalid.push(d); }
  { const d = clone(); d.physical!.pad = [0, 1]; invalid.push(d); }
  { const d = clone(); d.physical!.color = "url(javascript:bad)"; invalid.push(d); }
  { const d = clone(); d.truthTable = { inputs: ["1"], outputs: ["2"], rows: [{ in: "0", out: "1" }] }; invalid.push(d); }
  for (const d of invalid) { assert.throws(() => readCustomParts([d])); assert.throws(() => readCircuit({ ...emptyCircuit(), customParts: [d] })); }
  assert.throws(() => readCustomParts([good, good])); assert.throws(() => readCustomParts(Array(CUSTOM_LIMITS.parts + 1).fill(good)));
  assert.throws(() => importPartLibrary(" ".repeat(CUSTOM_LIMITS.bytes + 1)));
  const raw = { ...good, logic: "74hc00", groups: [["1", "2"]], source: { url: "javascript:bad", label: "bad" } };
  assert.equal(readCustomParts([raw])[0].logic, undefined); assert.equal(readCustomParts([raw])[0].source, undefined);
});
test("catalog coverage, bilingual collapsible library, simulation flags, footprints and raster cache", async () => {
  const types = new Set(CATALOG.map(p => p.type)); assert.equal(types.size, CATALOG.length);
  for (const d of PROFESSIONAL_PARTS) { assert.ok(d.source?.url); assert.ok(d.note?.includes("approximate")); assert.ok(d.simulation); for (const pin of d.pins) { assert.equal(Number.isInteger(pin.x), true); assert.equal(Number.isInteger(pin.y), true); } }
  const old = getLang(); setLang("pt");
  try {
    for (const d of PROFESSIONAL_PARTS.filter(d => !d.logic)) assert.ok(t(d.name));
    assert.equal(t("Design part"), "Desenhar componente"); assert.equal(t("simulated"), "simulado");
    const template = Reflect.get(CircuitView.prototype, "template").call({ fpga: CATALOG[0], tool: "select", alloy: "Sn63Pb37", tipTemp: 350 }) as string;
    assert.ok(template.includes('<details class="cv-cat"')); assert.ok(template.includes('type="search"')); assert.ok(template.includes("Potentiometer Potenciômetro"));
  } finally { setLang(old); }
  const d = { ...custom(), type: "custom-raster-test" }; let calls = 0;
  const rasterize = async () => { calls++; return "data:image/png;base64,AA=="; };
  assert.equal(await boardThumbnail(d, rasterize), await boardThumbnail(d, rasterize)); assert.equal(calls, 1);
  assert.ok(drawPart(d, { id: "p", type: d.type, x: 0, y: 0 }).includes("#dcb56b"));
});

class EditorSurface extends EventTarget {
  dataset: Record<string, string> = {}; hidden = false; innerHTML = ""; textContent = "";
  style = {}; classList = { add() {}, remove() {}, toggle() {} };
  setAttribute() {} focus() {} setPointerCapture() {} closest(_selector: string): unknown { return null; }
  querySelectorAll() { return []; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 500, height: 400 }; }
  emit(type: string, data: Record<string, unknown>) { const event = new Event(type, { cancelable: true }); Object.assign(event, data); this.dispatchEvent(event); }
}
test("library search matches both languages without accents, restores collapsed groups and imports transactionally", async () => {
  const buttons = ["Potentiometer Potenciômetro", "Female socket Conector fêmea"].map(searchText => ({ dataset: { searchText, place: "test" }, hidden: false, addEventListener() {} }));
  const groups = buttons.map(button => ({ dataset: {} as Record<string, string>, open: false, hidden: false, querySelectorAll: () => [button] }));
  const nodes: Record<string, any> = { "[data-search]": { value: "" }, "[data-design]": {}, "[data-library-export]": {}, "[data-library-import]": {}, "[data-library-message]": {} };
  const library = { querySelector: (s: string) => nodes[s], querySelectorAll: (s: string) => s === "details" ? groups : buttons };
  let changes = 0;
  const view = { root: { querySelector: (s: string) => s === ".cv-lib" ? library : nodes[s] }, doc: emptyCircuit(), snapshot() {}, changed() { changes++; }, refreshLibrary() {} };
  Reflect.get(CircuitView.prototype, "wireLibrary").call(view);
  const query = nodes["[data-search]"];
  for (const term of ["potentiometer", "potenciometro"]) { query.value = term; query.oninput(); assert.equal(buttons[0].hidden, false); assert.equal(buttons[1].hidden, true); assert.equal(groups[0].open, true); }
  query.value = "femea"; query.oninput(); assert.equal(buttons[0].hidden, true); assert.equal(buttons[1].hidden, false);
  query.value = ""; query.oninput(); assert.ok(groups.every(g => !g.open && !g.hidden));
  const file = { size: 1000, text: async () => exportPartLibrary([custom()]) };
  await nodes["[data-library-import]"].onchange({ target: { files: [file] } }); assert.equal(view.doc.customParts!.length, 1); assert.equal(changes, 1);
  await nodes["[data-library-import]"].onchange({ target: { files: [file] } }); assert.equal(view.doc.customParts!.length, 1); assert.equal(changes, 1);
  assert.equal(nodes["[data-library-message]"].textContent, t("Part library could not be imported."));
});
test("editor clicks toggle DIP/keypad/shunts; encoder clicks and drags emit every Gray-code phase", () => {
  const root = new EditorSurface(), canvas = new EditorSurface(), selectors = new Map<string, EditorSurface>(), phases: string[] = [];
  Object.assign(root, { querySelector: (s: string) => s === ".cv-canvas" ? canvas : selectors.get(s) ?? (selectors.set(s, new EditorSurface()), selectors.get(s)!) });
  const doc = circuit("dip-switch-4");
  const view: any = Object.assign(Object.create(CircuitView.prototype), { root, bench: { interact() {} }, doc, extra: [], undo: [] as string[], overlay: new EditorSurface(), world: new EditorSurface(), svgEl: canvas, tool: "select", placing: null, wireFrom: null, pins: [], touchReleases: new Map(), view: { x: 0, y: 0, k: 1 }, render() {}, simulate() {}, persist() {}, fit() {}, applyView() {}, showTip() {}, highlightNet() {}, snapshot() { this.undo.push(JSON.stringify(doc)); }, rebuild() { if (doc.parts[0].props?.phase) phases.push(doc.parts[0].props.phase); }, changed() { this.rebuild(); } });
  const old = globalThis.ResizeObserver; globalThis.ResizeObserver = class { observe() {} } as unknown as typeof ResizeObserver;
  try { view.wire(); } finally { globalThis.ResizeObserver = old; }
  const target = (control: Record<string, string> | null) => Object.assign(canvas, { closest: (s: string) => s === "[data-part]" ? { dataset: { part: "u" } } : s === "[data-contact],[data-encoder]" && control ? { dataset: control } : null });
  const down = () => canvas.emit("pointerdown", { pointerId: 1, clientX: 0, clientY: 0 });
  const up = () => canvas.emit("pointerup", { pointerId: 1, clientX: 0, clientY: 0 });
  target({ contact: "2" }); down(); up(); assert.equal(doc.parts[0].props!.switches, "0010"); down(); up(); assert.equal(doc.parts[0].props!.switches, "0000");
  doc.parts[0].type = "keypad-4x4"; target({ contact: "6" }); down(); up(); assert.equal(doc.parts[0].props!.key, "7"); down(); up(); assert.equal(doc.parts[0].props!.key, "released");
  doc.parts[0].type = "jumper-3"; target(null); down(); up(); assert.equal(doc.parts[0].props!.shunt, "2-3"); down(); up(); assert.equal(doc.parts[0].props!.shunt, "removed");
  doc.parts[0].type = "rotary-encoder"; target({ encoder: "forward" }); down(); up(); assert.equal(doc.parts[0].props!.phase, "1");
  target({ encoder: "push" }); down(); up(); assert.equal(doc.parts[0].props!.push, "pressed");
  target({ encoder: "dial" }); down(); phases.length = 0; canvas.emit("pointermove", { pointerId: 1, clientX: 36, clientY: 0 }); assert.deepEqual(phases, ["2", "3", "0"]); up(); assert.equal(doc.parts[0].x, 100);
});
