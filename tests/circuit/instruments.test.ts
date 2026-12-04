import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyCircuit, type CircuitDoc } from "../../src/circuit/model.ts";
import { buildNets } from "../../src/circuit/nets.ts";
import { evaluate, type SimInput } from "../../src/circuit/sim.ts";
import type { PartDef } from "../../src/circuit/catalog.ts";
import { inspectNet } from "../../src/ui/instruments/probe.ts";
import { parseSerialLine, plotRange, SerialPlot } from "../../src/ui/instruments/serial.ts";
import { drawPlot } from "../../src/ui/instruments/canvas.ts";
import { InstrumentPanel, type InstrumentSnapshot } from "../../src/ui/instruments/panel.ts";
import { getLang, setLang, t } from "../../src/ui/i18n.ts";

const board: PartDef = { type: "probe-board", name: "Board", category: "boards", role: "fpga", w: 8, h: 4,
  pins: ["3V3", "5V", "GND", "VIN", "IO", "RESET"].map((id, x) => ({ id, x, y: 0, ...(id === "GND" ? { power: 0 as const } : ["3V3", "5V", "VIN"].includes(id) ? { power: 1 as const } : {}) })) };
function fixture(wires: [string, string][] = [], input: SimInput = {}) {
  const doc: CircuitDoc = { ...emptyCircuit(), parts: [{ id: "b", type: board.type, x: 0, y: 0 }, { id: "r", type: "resistor", x: 20, y: 0 }],
    wires: wires.map(([a, b], i) => ({ id: `w${i}`, a, b })) };
  const nets = buildNets(doc, [board]), state = evaluate(doc, nets, input);
  return { doc, nets, state, probe: (key: string) => inspectNet(doc, nets, state, key, input)! };
}

test("probe uses simulator supply domains, ground and unknown VIN without guessing", () => {
  const f = fixture();
  assert.equal(f.probe("b:3V3").voltage, 3.3); assert.equal(f.probe("b:5V").voltage, 5);
  assert.equal(f.probe("b:GND").voltage, 0); assert.equal(f.probe("b:GND").level, 0);
  assert.equal(f.probe("b:VIN").voltage, null); assert.equal(f.probe("b:VIN").level, null);
  assert.deepEqual(f.probe("b:5V").drivers, [{ key: "b:5V", kind: "Supply" }]);
  assert.equal(f.probe("b:IO").level, null); assert.deepEqual(f.probe("b:IO").drivers, []);
  assert.equal(inspectNet(f.doc, f.nets, f.state, "missing:pin"), null);
  assert.equal(inspectNet(f.doc, f.nets, null, "b:IO")!.voltage, null);
});

test("probe lists conflicting drivers and follows resistor sources without computing voltage", () => {
  const conflict = fixture([["b:3V3", "b:5V"]]);
  assert.equal(conflict.probe("b:3V3").level, null); assert.equal(conflict.probe("b:3V3").voltage, null);
  assert.equal(conflict.probe("b:3V3").drivers.length, 2);
  const resistor = fixture([["b:3V3", "r:1"]]);
  assert.equal(resistor.probe("r:2").voltage, 3.3);
  assert.deepEqual(resistor.probe("r:2").drivers, [{ key: "b:3V3", kind: "Supply" }]);
  const divider = fixture([["b:5V", "r:1"], ["b:GND", "r:2"]]);
  assert.deepEqual(divider.probe("r:1").drivers, [{ key: "b:5V", kind: "Supply" }]);
});

test("probe distinguishes outputs, weak pull-ups, unpowered supplies and opaque worker pins", () => {
  const f = fixture([], { drive: new Map([["b:IO", 1]]), weak: new Map([["b:RESET", 1]]), voltages: new Map([["b:IO", 3.3]]) });
  assert.equal(f.probe("b:IO").voltage, 3.3); assert.deepEqual(f.probe("b:IO").drivers, [{ key: "b:IO", kind: "Output" }]);
  assert.deepEqual(f.probe("b:RESET").drivers, [{ key: "b:RESET", kind: "Pull-up" }]);
  assert.equal(inspectNet(f.doc, f.nets, f.state, "b:IO", {}, new Set(["b:IO"]))!.driversKnown, false);
  const off = fixture([], { unpowered: new Set(["b"]) });
  assert.equal(off.probe("b:5V").voltage, null); assert.deepEqual(off.probe("b:5V").drivers, []);
  const dominated = fixture([["b:RESET", "b:5V"]], { weak: new Map([["b:RESET", 1]]) });
  assert.deepEqual(dominated.probe("b:RESET").drivers, [{ key: "b:5V", kind: "Supply" }]);
});

test("serial parser accepts mixed separators, labels, signs, decimals and exponents", () => {
  assert.deepEqual(parseSerialLine(" 1, -2.5\tload:+3e2 .25 temp:-.5 "), [
    { name: "1", value: 1 }, { name: "2", value: -2.5 }, { name: "load", value: 300 }, { name: "4", value: .25 }, { name: "temp", value: -.5 }
  ]);
  assert.deepEqual(parseSerialLine("hello NaN Infinity 0x10 1junk :2 a: b:2:3 1e999"), []);
  assert.deepEqual(parseSerialLine("x:1,x:2"), [{ name: "x", value: 2 }]);
});

test("plot consumes complete lines exactly once and accepts CRLF split across snapshots", () => {
  const p = new SerialPlot();
  assert.equal(p.update("x:1"), false); assert.equal(p.rows.length, 0);
  p.update("x:1\r"); p.update("x:1\r\nx:2\n"); p.update("x:1\r\nx:2\n");
  assert.deepEqual(p.rows.map(r => r.get("x")), [1, 2]);
});

test("plot bounds series and samples, keeps identities, and leaves gaps for missing values", () => {
  const p = new SerialPlot();
  p.update(Array.from({ length: 350 }, (_, i) => Array.from({ length: 10 }, (_, j) => `s${j}:${i + j}`).join(",")).join("\n") + "\n");
  assert.equal(p.names.length, 8); assert.equal(p.rows.length, 300); assert.equal(p.rows[0].get("s0"), 50);
  assert.equal(p.rows[0].has("s8"), false);
  const gap = new SerialPlot(); gap.update("a:1,b:2\nb:3\na:4\n");
  assert.deepEqual(gap.names, ["a", "b"]); assert.equal(gap.rows[1].has("a"), false);
});

test("pause discards samples and partial lines until a fresh line resumes", () => {
  const p = new SerialPlot(); p.update("1\n2"); p.paused = true;
  p.update("1\n2\n3\n4"); p.paused = false; p.update("1\n2\n3\n45\n6\n");
  assert.deepEqual(p.rows.map(r => r.get("1")), [1, 6]);
});

test("plot detects monitor reset and rolling truncation", () => {
  const p = new SerialPlot(); p.update("x:1\nx:2\n"); p.update("x:2\nx:3\n");
  assert.deepEqual(p.rows.map(r => r.get("x")), [1, 2, 3]);
  p.update("y:9\n"); assert.deepEqual(p.names, ["y"]); assert.equal(p.rows.length, 1);
  p.update(""); assert.equal(p.rows.length, 0);
});

test("paused plot retains its displayed history across a serial monitor reset", () => {
  const p = new SerialPlot(); p.update("a:1\n"); p.paused = true; p.update(""); p.update("b:2\n");
  assert.deepEqual(p.names, ["a"]); assert.deepEqual(p.rows.map(r => r.get("a")), [1]);
  p.paused = false; p.update("b:2\nb:3\n"); assert.equal(p.rows.at(-1)!.get("b"), 3);
});

test("pause clears the interrupted-line flag when the line finishes while paused", () => {
  const p = new SerialPlot(); p.update("a:1\na:2"); p.paused = true;
  p.update("a:1\na:2\n"); p.paused = false; p.update("a:1\na:2\na:3\n");
  assert.deepEqual(p.rows.map(r => r.get("a")), [1, 3]);
});

test("serial offsets discard unknown leading fragments after non-overlapping truncation", () => {
  const p = new SerialPlot(); p.update("a:1\na:2", 0, true);
  p.update("999\nb:3\nb:4", 100, false);
  p.update("999\nb:3\nb:45\nb:6\n", 100, false);
  assert.deepEqual(p.names, ["a", "b"]);
  assert.deepEqual(p.rows.map(r => [...r]), [[["a", 1]], [["b", 3]], [["b", 45]], [["b", 6]]]);
  p.update("c:7\n", 200, true); assert.equal(p.rows.at(-1)!.get("c"), 7);
  const first = new SerialPlot(); first.update("12\nx:2\n", 100, false);
  assert.deepEqual(first.names, ["x"]);
});

test("serial offsets distinguish repeated snapshots and overlapping retained buffers", () => {
  const p = new SerialPlot(); p.update("a:1\n", 0, true); p.update("a:1\n", 4, true);
  assert.equal(p.rows.length, 2);
  p.update("1\na:2\n", 6, false); assert.deepEqual(p.rows.map(r => r.get("a")), [1, 1, 2]);
  p.update("b:3\n", 0, true); assert.deepEqual(p.names, ["b"]);
  p.update("c:4\n", 0, true); assert.deepEqual(p.names, ["c"]);
});

test("legacy monitor snapshots discard the leading record after a full-buffer gap", () => {
  const p = new SerialPlot(); p.update("x:1\n");
  p.update("123\n" + " ".repeat(7992) + "y:2\n");
  assert.deepEqual(p.names, ["y"]); assert.deepEqual(p.rows.map(r => r.get("y")), [2]);
});

test("autoscale handles no data, constants, negative values and extreme finite values", () => {
  assert.deepEqual(plotRange([]), [0, 1]); assert.deepEqual(plotRange([new Map([["x", 0]])]), [-1, 1]);
  const [lo, hi] = plotRange([new Map([["a", -10], ["b", 20]])]); assert.ok(lo < -10 && hi > 20);
  const extreme = plotRange([new Map([["a", -Number.MAX_VALUE], ["b", Number.MAX_VALUE]])]); assert.ok(extreme.every(Number.isFinite));
});

test("canvas draws finite coordinates and breaks paths at missing samples", () => {
  const oldStyle = globalThis.getComputedStyle, oldWindow = globalThis.window;
  const points: number[][] = [], operations: string[] = [];
  const ctx = { scale: () => {}, fillText: () => {}, beginPath: () => {}, stroke: () => {}, fillRect: () => {},
    moveTo: (...p: number[]) => { points.push(p); operations.push("move"); }, lineTo: (...p: number[]) => { points.push(p); operations.push("line"); } };
  try {
    globalThis.getComputedStyle = (() => ({ getPropertyValue: () => "#000" })) as unknown as typeof getComputedStyle;
    globalThis.window = { devicePixelRatio: 2 } as Window & typeof globalThis;
    const p = new SerialPlot(); p.update("a:1e308\nb:0\na:-1e308\na:0\n");
    const canvas = { clientWidth: 280, getContext: () => ctx, width: 0, height: 0 } as unknown as HTMLCanvasElement;
    drawPlot(canvas, p); assert.equal(canvas.width, 560); assert.equal(canvas.height, 300);
    assert.ok(points.flat().every(Number.isFinite)); assert.ok(operations.filter(o => o === "move").length >= 3);
    assert.doesNotThrow(() => drawPlot({ getContext: () => null } as unknown as HTMLCanvasElement, p));
  } finally { globalThis.getComputedStyle = oldStyle; globalThis.window = oldWindow; }
});

test("instrument UI strings have Portuguese translations", () => {
  const old = getLang();
  try { setLang("pt"); for (const key of ["Probe", "Serial plotter", "Drivers", "Nominal voltage", "not modelled", "Pause plot", "Resume plot", "Choose a pin"]) assert.notEqual(t(key), key); }
  finally { setLang(old); }
});

test("panel supports keyboard pin selection, escaped labels, independent boards and removal", () => {
  class Element {
    value = ""; hidden = false; disabled = false; textContent = ""; private html = "";
    onchange?: () => void; onclick?: () => void;
    readonly attributes = new Map<string, string>();
    get innerHTML() { return this.html; }
    set innerHTML(value: string) { this.html = value; this.value = /<option value="([^"]*)"/.exec(value)?.[1] ?? ""; }
    setAttribute(key: string, value: string) { this.attributes.set(key, value); }
    getContext() { return null; }
  }
  const nodes = new Map<string, Element>();
  const node = (selector: string) => { if (!nodes.has(selector)) nodes.set(selector, new Element()); return nodes.get(selector)!; };
  const root = Object.assign(new Element(), { querySelector: node });
  const f = fixture();
  f.doc.parts.push({ id: "u1", type: "arduino-uno-r3", x: 50, y: 0 }, { id: "u2", type: "arduino-nano", x: 100, y: 0 });
  const nets = buildNets(f.doc, [board]), serial = new Map([["u1", "x<img>:1\n"], ["u2", "y:2\n"]]);
  const snapshot: InstrumentSnapshot = { doc: f.doc, nets, state: evaluate(f.doc, nets), input: {}, opaquePins: new Set(), serial };
  const highlighted: string[] = [], oldObserver = globalThis.ResizeObserver;
  let disconnected = false;
  globalThis.ResizeObserver = class { observe() {} disconnect() { disconnected = true; } } as unknown as typeof ResizeObserver;
  try {
    const panel = new InstrumentPanel(root as unknown as HTMLElement, () => snapshot, key => highlighted.push(key));
    panel.update();
    node("[data-probe-pin]").value = "b:5V"; node("[data-probe-pin]").onchange!();
    assert.equal(node("[data-probe-voltage]").textContent, "5 V"); assert.deepEqual(highlighted, ["b:5V"]);
    assert.match(node("[data-plot-legend]").innerHTML, /x&lt;img&gt;/); assert.doesNotMatch(node("[data-plot-legend]").innerHTML, /<img>/);
    node("[data-plot-pause]").onclick!(); serial.set("u1", "x<img>:1\nx<img>:9\n"); panel.update();
    assert.equal(node("[data-plot-values]").textContent, "x<img>: 1");
    node("[data-plot-board]").value = "u2"; node("[data-plot-board]").onchange!();
    assert.equal(node("[data-plot-values]").textContent, "y: 2"); assert.equal(node("[data-plot-pause]").attributes.get("aria-pressed"), "false");
    node("[data-plot-board]").value = "u1"; node("[data-plot-board]").onchange!();
    assert.equal(node("[data-plot-values]").textContent, "x<img>: 1"); assert.equal(node("[data-plot-pause]").attributes.get("aria-pressed"), "true");
    snapshot.doc = emptyCircuit(); snapshot.nets = buildNets(snapshot.doc); panel.update();
    assert.equal(node("[data-probe-pin]").value, ""); assert.equal(node("[data-probe-voltage]").textContent, t("not modelled"));
    assert.equal(node("[data-plot-pause]").disabled, true);
    root.hidden = true; assert.doesNotThrow(() => panel.update()); panel.dispose(); assert.equal(disconnected, true);
  } finally { globalThis.ResizeObserver = oldObserver; }
});
