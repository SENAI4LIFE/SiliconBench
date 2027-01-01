import { CircuitRuntime } from "../../src/circuit/runtime.ts";
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { CATALOG } from "../../src/circuit/catalog.ts";
import { emptyCircuit, readCircuit, snapOrigin, pinWorld, validEndpoint, type CircuitDoc } from "../../src/circuit/model.ts";
import { buildNets } from "../../src/circuit/nets.ts";
import { evaluate } from "../../src/circuit/sim.ts";
import { resistanceBands } from "../../src/circuit/resistance.ts";
import { AvrUno, parseHex, UNO_HZ } from "../../src/mcu/avr.ts";
import { Esp32Link } from "../../src/mcu/esp32-link.ts";
import { CircuitView } from "../../src/ui/circuit-view.ts";
import { Notebook } from "../../src/ui/notebook.ts";
import { TestsView } from "../../src/ui/tests-view.ts";
import { TestRunner, Cancelled, runnerBusy } from "../../src/ui/test-runner.ts";
import { fingerprint, projectIdentity } from "../../src/ui/identity.ts";
import { storage } from "../../src/ui/dom.ts";
import { bindMomentary, bindPaneFocus, inputAccessibility, supportsImageExport, toggleRun } from "../../src/ui/interaction.ts";
import { setLang, t, translateDocument } from "../../src/ui/i18n.ts";
import type { Workbench } from "../../src/ui/workbench.ts";
import type { ProjectPackage } from "../../src/core/project.ts";

const record = (addr: number, type: number, data: number[]) => {
  const b = [data.length, addr >> 8, addr & 255, type, ...data];
  return ":" + [...b, (-b.reduce((a, n) => a + n, 0)) & 255].map(n => n.toString(16).padStart(2, "0")).join("");
};
const firmware = (words = [0xcfff]) => record(0, 0, words.flatMap(w => [w & 255, w >> 8])) + "\n:00000001FF";
const part = (id: string, type: string, x = 100, y = 100) => ({ id, type, x, y });
const circuit = (parts: CircuitDoc["parts"], pairs: [string, string][]): CircuitDoc => ({ ...emptyCircuit(), parts, wires: pairs.map(([a, b], i) => ({ id: `w${i}`, a, b })) });
const state = (doc: CircuitDoc) => evaluate(doc, buildNets(doc));

test("B1/B3/B6/B7: mixed rails and unsupported networks never give definitive LED states", () => {
  let d = circuit([part("u", "arduino-uno-r3"), part("led", "led")], [["u:3V3", "u:5V"], ["u:5V", "led:A"], ["u:GND_6", "led:K"]]);
  let s = state(d);
  assert.ok(s.warnings.some(w => w.startsWith("supply-conflict:")));
  assert.equal(s.level("led:A"), null); assert.equal(s.voltage("led:A"), null); assert.equal(s.leds.get("led"), null);
  d = circuit([part("u", "arduino-uno-r3"), part("r1", "resistor"), part("r2", "resistor")], [["u:5V", "r1:1"], ["r1:2", "r2:1"], ["r2:2", "u:GND_6"]]);
  s = state(d); assert.equal(s.level("r1:2"), null); assert.ok(s.warnings.some(w => w.startsWith("not-modelled:divider:")));
  d = circuit([part("u", "arduino-uno-r3"), part("r", "resistor"), part("a", "led"), part("b", "led")], [["u:5V", "r:1"], ["r:2", "a:A"], ["a:K", "b:A"], ["b:K", "u:GND_6"]]);
  s = state(d); assert.equal(s.leds.get("a"), null); assert.equal(s.leds.get("b"), null); assert.ok(s.warnings.some(w => w.startsWith("not-modelled:diodes:")));
  for (const common of ["anode", "cathode"]) {
    d = circuit([part("u", "arduino-uno-r3"), { ...part("seg", "seg7"), props: { common } }], [["u:5V", common === "anode" ? "seg:COM" : "seg:a"], ["u:GND_6", common === "anode" ? "seg:a" : "seg:COM"]]);
    s = state(d); assert.equal(s.segments.get("seg")?.a, true); assert.ok(s.warnings.includes("no-resistor:seg.a")); assert.ok(!s.warnings.some(w => w.startsWith("not-modelled:")));
  }
});

test("B4: weak pull-up is shared across inputs and loses to a strong low", () => {
  const d = circuit([part("u", "arduino-uno-r3")], [["u:D2", "u:D3"]]), n = buildNets(d);
  let s = evaluate(d, n, { weak: new Map([["u:D2", 1]]) });
  assert.equal(s.level("u:D3"), 1); assert.equal(s.voltage("u:D3"), 5);
  s = evaluate(d, n, { weak: new Map([["u:D2", 1]]), drive: new Map([["u:D3", 0]]) });
  assert.equal(s.level("u:D2"), 0); assert.deepEqual(s.warnings, []);
});

test("B2: GPIO changes resolve before the very next dependent instruction and preserve pulses", () => {
  // sbi DDRB,5; sbi PORTB,5; in r16,PIND; cbi PORTB,5; in r17,PIND; loop
  const uno = new AvrUno(firmware([0x9a25, 0x9a2d, 0xb109, 0x982d, 0xb119, 0xcfff]));
  const levels: string[] = [];
  uno.onGPIOChange = () => { levels.push(uno.pin("D13")!); uno.setInput("D2", uno.pin("D13") === "high"); };
  uno.run(0.01, 1e9);
  assert.equal(uno.cpu.data[16] & 4, 4); assert.equal(uno.cpu.data[17] & 4, 0);
  assert.ok(levels.includes("high") && levels.includes("low"));
});

test("B2/B4/B10: Circuit view exchanges actual AVR nets, shares pull-ups and samples RESET", () => {
  const d = circuit([part("u", "arduino-uno-r3")], [["u:D13", "u:D2"]]);
  d.firmware = { u: firmware([0x9a25, 0x9a2d, 0xb109, 0x982d, 0xb119, 0xcfff]) };
  const runtime = new CircuitRuntime(); runtime.configure(d);
  const uno = runtime.mcus.get("u")!.mcu as AvrUno;
  uno.run(0.01, 1e9); assert.equal(uno.cpu.data[16] & 4, 4); assert.equal(uno.cpu.data[17] & 4, 0);
  d.wires = [{ id: "w", a: "u:D2", b: "u:D3" }]; runtime.configure(d);
  uno.cpu.writeData(0x2b, 4); runtime.resolve();
  const level = (key: string) => new Map(runtime.packet().levels).get(buildNets(d).net(key));
  assert.equal(uno.cpu.data[0x29] & 12, 12); assert.equal(level("u:RESET"), 1);
  d.wires.push({ id: "reset", a: "u:RESET", b: "u:GND_6" }); runtime.configure(d);
  assert.equal(uno.resetHeld, true); assert.equal(uno.pin("D13"), "input"); assert.equal(level("u:D2"), null);
  d.wires.pop(); runtime.configure(d); assert.equal(uno.resetHeld, false);
});

test("B5: 3.3 V ADC samples use AVCC and internal reference", () => {
  const d = circuit([part("u", "arduino-uno-r3")], [["u:3V3", "u:A0"]]);
  const volts = state(d).voltage("u:A0")!;
  assert.equal(volts, 3.3);
  for (const [ref, expected] of [[0x40, 675], [0xc0, 1023]]) {
    const uno = new AvrUno(firmware()); uno.setReferences(5, 3.3); uno.setInput("A0", true, volts);
    uno.cpu.writeData(0x7c, ref); uno.cpu.writeData(0x7a, 0xc7); uno.run(1, 1e9);
    assert.equal(uno.cpu.data[0x78] | (uno.cpu.data[0x79] << 8), expected);
  }
});

test("B8/B9/B10: ATmega328P map, EEPROM completion and retained data, held reset", () => {
  const uno = new AvrUno(firmware([0x9a25, 0x9a2d, 0xcfff]));
  assert.equal(uno.cpu.data.length, 0x900); assert.equal(uno.cpu.SP, 0x8ff); assert.equal(uno.eeprom.memory.length, 1024);
  uno.cpu.writeData(0x41, 7); uno.cpu.writeData(0x40, 0x42); uno.cpu.writeData(0x3f, 4); uno.cpu.writeData(0x3f, 2);
  assert.equal(uno.cpu.data[0x3f] & 2, 2);
  uno.run(10, 1e9); assert.equal(uno.cpu.data[0x3f] & 2, 0);
  assert.equal(uno.pin("D13"), "high");
  uno.setReset(true); assert.equal(uno.pin("D13"), "input"); const cycles = uno.cpu.cycles; uno.run(1000, 1e9); assert.equal(uno.cpu.cycles, cycles);
  uno.setReset(false); uno.cpu.writeData(0x41, 7); uno.cpu.writeData(0x3f, 1); assert.equal(uno.cpu.data[0x40], 0x42);
  uno.run(0.1, 1e9); assert.equal(uno.pin("D13"), "high");
});

test("B11: long wall intervals and exhausted budgets retain all timing debt", () => {
  const uno = new AvrUno(firmware()); uno.run(250, -1);
  assert.ok(uno.pendingCycles > UNO_HZ * 0.2); assert.ok(uno.speedRatio < 0.1);
  uno.run(0, 1e9); assert.ok(uno.cpu.cycles >= UNO_HZ * 0.25); assert.equal(uno.pendingCycles, 0); assert.equal(uno.speedRatio, 1);
});

test("B12/B14: fractional header anchors seat and survive persistence, document limits reject explicitly", () => {
  const pico = CATALOG.find(d => d.type === "raspberry-pi-pico")!;
  const [x, y] = snapOrigin(pico, 3.4, 3.4);
  const d = readCircuit(circuit([part("bb", "breadboard-full", 0, 0), part("p", pico.type, x, y)], []));
  const pin = pinWorld(pico, d.parts[1], pico.pins[0]);
  assert.ok(Math.abs(pin[0] - Math.round(pin[0])) < 1e-9); assert.ok(Math.abs(pin[1] - Math.round(pin[1])) < 1e-9);
  assert.ok(buildNets(d).seated.size > 0);
  assert.deepEqual(snapOrigin(CATALOG.find(d => d.type === "led")!, -99999, 99999), [-1000, 5000]);
  for (const [key, count] of [["parts", 2001], ["wires", 5001], ["joints", 20001]] as const) assert.throws(() => readCircuit({ [key]: Array(count).fill({}) }), /limits/);
  assert.equal(validEndpoint(d, "p:P1"), true); assert.equal(validEndpoint(d, "deleted:A"), false);
});

test("B13/B23: DevKitC antenna-end numbering and exactly 830 breadboard contacts", () => {
  const esp = CATALOG.find(d => d.type === "esp32-devkitc-v4")!;
  assert.ok(esp.pins.find(p => p.id === "J2_1")!.x > esp.pins.find(p => p.id === "J2_19")!.x);
  assert.ok(esp.pins.find(p => p.label === "CLK")!.x < esp.pins.find(p => p.id === "J3_1")!.x);
  const bb = CATALOG.find(d => d.type === "breadboard-full")!;
  assert.equal(bb.pins.length, 830); for (const rail of ["tp", "tn", "bp", "bn"]) assert.equal(bb.pins.filter(p => p.id.startsWith(rail)).length, 50);
});

test("B22: wire-only perfboard terminations appear in pending joints", () => {
  const d = circuit([part("pb", "perfboard")], [["pb:h0_0", "pb:h0_1"]]);
  const n = buildNets(d); assert.deepEqual(n.unsoldered.sort(), ["pb:h0_0", "pb:h0_1"]); assert.notEqual(n.net("pb:h0_0"), n.net("pb:h0_1"));
});

test("B24: record payloads, addresses, types and EOF are validated", () => {
  for (const r of [record(0, 4, []), record(1, 4, [0, 0]), record(0, 2, [0]), record(0, 1, [0]), record(0, 3, [0, 0]), record(0, 6, []), record(65535, 0, [1, 2])]) assert.throws(() => parseHex(r + "\n:00000001FF"), /structure/);
  assert.throws(() => parseHex(record(0, 0, [1])), /EOF/);
  assert.throws(() => parseHex(":00000001FF\n" + record(0, 0, [1])), /after EOF/);
  assert.equal(parseHex(record(0, 4, [0, 0]) + "\n" + firmware())[0], 255);
});

test("C12: resistor bands handle fractional multipliers, rollover and invalid values", () => {
  assert.deepEqual(resistanceBands("4.7 Ω"), [4, 7, -1]); assert.deepEqual(resistanceBands("0.47 Ω"), [4, 7, -2]); assert.deepEqual(resistanceBands("999 Ω"), [1, 0, 2]);
  for (const value of ["0 Ω", "0.01 Ω", "Infinity", "220 nonsense", "-5 Ω"]) assert.equal(resistanceBands(value), null);
});

// Minimal event surface for exercising editor handlers without a browser dependency.
class Surface extends EventTarget {
  dataset: Record<string, string> = {}; hidden = false; innerHTML = ""; textContent = "";
  attrs = new Map<string, string>(); children: Surface[] = []; tagName = "DIV"; nodeType = 1;
  classList = { add() {}, remove() {}, toggle() {} };
  style: Record<string, string> = {};
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  querySelectorAll() { return []; }
  focus() {} setPointerCapture() {} closest() { return null; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 500, height: 400 }; }
  emit(type: string, data: Record<string, unknown> = {}) { const e = new Event(type, { cancelable: true }); Object.assign(e, data); this.dispatchEvent(e); }
}
const asElement = (s: Surface) => s as unknown as HTMLElement;
type Internals = Record<string, any>;
function editor() {
  const root = new Surface(), canvas = new Surface(), selectors = new Map<string, Surface>();
  const select = (s: string) => s === ".cv-canvas" ? canvas : selectors.get(s) ?? (selectors.set(s, new Surface()), selectors.get(s)!);
  Object.assign(root, { querySelector: select });
  const view = Object.assign(Object.create(CircuitView.prototype), {
    root, bench: { interact() {} }, doc: emptyCircuit(), extra: [], undo: [], overlay: new Surface(), world: new Surface(), svgEl: canvas,
    tool: "select", placing: null, wireFrom: null, pins: [], uploadGeneration: new Map(), touchReleases: new Map(), view: { x: 0, y: 0, k: 1 },
    render() {}, simulate() {}, rebuild() {}, persist() {}, changed() {}, fit() {}, applyView() {}, showTip() {}, highlightNet() {},
  }) as Internals;
  const old = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class { observe() {} } as unknown as typeof ResizeObserver;
  try { view.wire(); } finally { globalThis.ResizeObserver = old; }
  return { view, canvas };
}

test("B16/B17/B18/C18: editor cancels stale gestures, validates wire ends, defers touch and permits keyboard placement", () => {
  const { view, canvas } = editor();
  view.doc.parts.push(part("d", "led"));
  const target = new Surface(); Object.assign(target, { closest: (selector: string) => selector === "[data-part]" ? { dataset: { part: "d" } } : null });
  // A real pointer starts dragging, then deletion cancels it before further motion.
  Object.assign(canvas, { closest: (selector: string) => selector === "[data-part]" ? { dataset: { part: "d" } } : null });
  canvas.emit("pointerdown", { pointerId: 1, clientX: 1000, clientY: 1000 });
  view.selected = "d"; view.remove(target); assert.equal(view.doc.parts.length, 0);
  Object.assign(canvas, { closest: () => null });
  canvas.emit("pointermove", { pointerId: 1, clientX: 1010, clientY: 1010 }); canvas.emit("pointerup", { pointerId: 1 });
  view.wireFrom = { key: "gone:A" }; view.undo.push(JSON.stringify(emptyCircuit())); view.undoLast(); assert.equal(view.wireFrom, null);
  view.tool = "wire"; view.wireFrom = { key: "gone:A" }; view.pinAt = () => ({ key: "alsoGone:K" });
  canvas.emit("pointerdown", { pointerId: 3, clientX: 1, clientY: 1 }); assert.equal(view.doc.wires.length, 0); canvas.emit("pointerup", { pointerId: 3 });
  view.placing = "led";
  const touch = { pointerType: "touch", clientX: 20, clientY: 30 };
  canvas.emit("pointerdown", { ...touch, pointerId: 10 }); assert.equal(view.doc.parts.length, 0);
  canvas.emit("pointerdown", { ...touch, pointerId: 11, clientX: 50 });
  canvas.emit("pointerup", { ...touch, pointerId: 10 }); canvas.emit("pointerup", { ...touch, pointerId: 11 }); assert.equal(view.doc.parts.length, 0);
  canvas.emit("pointerdown", { ...touch, pointerId: 12 }); canvas.emit("pointerup", { ...touch, pointerId: 12 }); assert.equal(view.doc.parts.length, 1);
  view.placing = "resistor"; canvas.emit("keydown", { key: "Enter" }); assert.equal(view.doc.parts.length, 2);
});

test("B18: a resolved touch button tap remains visible to firmware before release", async () => {
  const { view, canvas } = editor(); view.doc.parts.push(part("button", "button"));
  Object.assign(canvas, { closest: (selector: string) => selector === "[data-part]" ? { dataset: { part: "button" } } : null });
  canvas.emit("pointerdown", { pointerId: 1, pointerType: "touch", clientX: 1000, clientY: 1000 });
  assert.equal(view.doc.parts[0].pressed, undefined);
  canvas.emit("pointerup", { pointerId: 1, pointerType: "touch", clientX: 1000, clientY: 1000 });
  assert.equal(view.doc.parts[0].pressed, true);
  await delay(120); assert.equal(view.doc.parts[0].pressed, false);
});

function fakeBench(hz = 100_000) {
  let cycles = 0; const commands: any[] = [], external = { PIN: 1 as number | null };
  const b: Internals = {
    board: { def: { inputs: [] } }, project: { clockHz: hz }, info: { pins: { PIN: {} } }, frame: { running: true }, litState: {}, testExecution: false,
    speed: () => 1, redraw() {}, pinState: () => cycles,
    circuit: { resumeAfterTest() { external.PIN = 1; } },
    settled: async () => {}, host: { send(c: any) { commands.push(c); if (c.type === "run") cycles += c.cycles; if (c.type === "reset") cycles = 0; if (c.type === "external") Object.assign(external, c.levels); } },
  };
  return { b, commands, external, cycles: () => cycles, runner: new TestRunner(b as Workbench) };
}

test("C2/C5: browser replay visits exact fractional boundaries, samples before drive, and isolates circuit", async () => {
  const { b, runner, commands, external, cycles } = fakeBench();
  const checks: number[] = [];
  const suite = { name: "fractional", stimulus: [[0.25, "sw", "1"] as [number, string, string]], scenarios: [] };
  b.board.def.inputs = [{ id: "sw", pins: ["PIN"], active: 1, mode: "toggle" }];
  await runner.runReplay(suite, { name: "fractional", from: 0, to: 0.75, checks: [{ at: 0.25, label: "before", expect: [] }, { at: 0.5, label: "after", expect: [] }] }, false, () => {
    assert.equal(external.PIN, null); assert.equal(b.testExecution, true); checks.push(cycles());
    if (checks.length === 1) assert.equal(commands.filter(c => c.type === "input" && c.value === 1).length, 0);
  });
  assert.deepEqual(checks, [25, 50]); assert.equal(cycles(), 75); assert.equal(external.PIN, 1); assert.equal(b.testExecution, false); assert.equal(runnerBusy(), false);
});

test("C7: cancellation after the final awaited settlement cannot record a successful step", async () => {
  const { b, runner } = fakeBench(); let waits = 0, recorded = 0;
  b.settled = async () => { if (++waits === 2) runner.cancel(); };
  await assert.rejects(runner.runSteps([{ label: "last", expect: [] }], () => recorded++), Cancelled);
  assert.equal(recorded, 0); assert.equal(runnerBusy(), false);
});

test("C13: real-time step runs wait according to cycles and selected speed", async () => {
  const { b, runner, cycles } = fakeBench(1000); b.speed = () => 2;
  const start = performance.now(); await runner.runSteps([{ label: "paced", run: 60 }], () => {}, true, true);
  assert.ok(performance.now() - start >= 20); assert.equal(cycles(), 60);
});

test("B15/C10: project and original-document fingerprints distinguish same-name packages", () => {
  const p = { board: "x", name: "same", clockHz: 1000, netlist: "a", constraints: { name: "x", text: "a" } } as ProjectPackage;
  assert.notEqual(projectIdentity(p), projectIdentity({ ...p, netlist: "b" }));
  assert.notEqual(fingerprint([{ title: "old" }]), fingerprint([{ title: "updated" }]));
  assert.equal(projectIdentity(p), projectIdentity(structuredClone(p)));
});

test("C9: storage failure remains visible and refresh preserves unsaved documentation", () => {
  const set = mock.method(storage, "set", () => false);
  try {
    assert.equal(storage.set("x", "x"), false);
    let rendered = 0, message = "";
    const n = Object.assign(Object.create(Notebook.prototype), { pages: [{ title: "unsaved" }], key: "x", render() { rendered++; }, error(m: string) { message = m; } }) as Internals;
    n.save(); n.refresh(); assert.match(message, /could not be saved/); assert.equal(n.pages[0].title, "unsaved"); assert.equal(rendered, 1);
  } finally { set.mock.restore(); }
});

test("C6: scenario errors make an aggregate run unsuccessful even with no failed assertions", async () => {
  const { b } = fakeBench(); let waits = 0;
  b.settled = async () => { if (++waits === 1) throw new Error("Scenario error"); };
  const elements = new Map<string, Surface>();
  const select = (selector: string): Surface => {
    if (!elements.has(selector)) { const el = new Surface(); Object.assign(el, { querySelector: select }); elements.set(selector, el); }
    return elements.get(selector)!;
  };
  const root = Object.assign(new Surface(), { querySelector: select });
  const view = Object.assign(Object.create(TestsView.prototype), { root, bench: b, realTime: false, suites: [{ scenarios: [{ steps: [] }, { steps: [] }] }] }) as Internals;
  await view.run([[0, 0], [0, 1]]);
  assert.match(select("[data-summary]").textContent, /1 of 2 scenarios completed/);
  assert.match(select("[data-summary]").textContent, /Unsuccessful test run/);
});

test("C8/C10: documentation retains its cancellable runner, restores run state and separates updated originals", async () => {
  const { b, commands } = fakeBench(); const interactions: (() => void)[] = [];
  b.onInteract = (f: () => void) => interactions.push(f);
  const root = asElement(new Surface());
  const proto = Notebook.prototype as unknown as Internals;
  const render = mock.method(proto, "render", () => {});
  const keys: string[] = [];
  const get = mock.method(storage, "get", (key: string) => { keys.push(key); return null; });
  const oldDocument = globalThis.document;
  globalThis.document = { querySelectorAll: () => [] } as unknown as Document;
  try {
    const pages = [{ id: "one", title: "original", blocks: [] }];
    const n = new Notebook(root, "identity", pages, () => b as Workbench) as unknown as Internals;
    new Notebook(root, "identity", [{ ...pages[0], title: "updated" }], () => b as Workbench);
    assert.notEqual(keys[0], keys[1]);
    const summary = new Surface(), el = Object.assign(new Surface(), { querySelector: () => summary });
    await n.runScenario(el, [{ label: "complete" }]);
    assert.ok(commands.some(c => c.type === "running" && c.value === true));
    commands.length = 0;
    const pending = n.runScenario(el, [{ label: "cancelled" }]);
    assert.ok(n.runner); interactions[0](); await pending;
    assert.equal(n.runner, null); assert.equal(commands.some(c => c.type === "running" && c.value === true), false);
  } finally { render.mock.restore(); get.mock.restore(); globalThis.document = oldDocument; }
});

test("C3/C14/C17/C19/C20: interaction parity, keyboard momentary release, pane focus and export eligibility", () => {
  let cancelled = false, sent: unknown;
  toggleRun({ frame: { running: false }, interact() { cancelled = true; }, host: { send(command) { assert.equal(cancelled, true); sent = command; } } });
  assert.deepEqual(sent, { type: "running", value: true });
  const button = new Surface(), values: number[] = [];
  bindMomentary(asElement(button), v => values.push(v));
  button.emit("keydown", { key: "Enter" }); button.emit("keydown", { key: "Enter", repeat: true }); button.emit("keyup", { key: "Enter" });
  button.emit("keydown", { key: " " }); button.emit("blur"); button.emit("pointerdown"); button.emit("pointercancel");
  assert.deepEqual(values, [1, 0, 1, 0, 1, 0]);
  let focus = 0; bindPaneFocus(asElement(button), () => focus++); button.emit("focusin"); assert.equal(focus, 1);
  inputAccessibility(asElement(button), "toggle", 1); assert.equal(button.getAttribute("aria-checked"), "true");
  inputAccessibility(asElement(button), "toggle", 0); assert.equal(button.getAttribute("aria-checked"), "false");
  for (const view of ["notes", "tests", "components"]) assert.equal(supportsImageExport(view, "png"), false);
  for (const view of ["circuit", "schematic"]) for (const type of ["png", "svg", "pdf"] as const) assert.equal(supportsImageExport(view, type), true);
  assert.equal(supportsImageExport("analyser", "png"), true); assert.equal(supportsImageExport("3d", "svg"), false);
});

test("C11/C21/C22: language changes translate existing names and model limits without reloading", () => {
  const oldDocument = globalThis.document;
  const text = { nodeType: 3, nodeValue: "Export" };
  const root = Object.assign(new Surface(), { childNodes: [text] }); root.setAttribute("aria-label", "Export");
  globalThis.document = { documentElement: { lang: "en" }, body: root } as unknown as Document;
  try {
    setLang("pt"); assert.equal(text.nodeValue, "Exportar"); assert.equal(root.getAttribute("aria-label"), "Exportar");
    assert.match(t("Not modelled: divider, diode network or unknown analog voltage. Do not rely on displayed states."), /modelado/);
    setLang("en"); translateDocument(asElement(root)); assert.equal(text.nodeValue, "Export");
  } finally { globalThis.document = oldDocument; }
});

test("B21: startup socket closure and timeout terminate and clean up the ESP32 link", async () => {
  const old = globalThis.WebSocket;
  const sockets: FakeSocket[] = [];
  class FakeSocket {
    static OPEN = 1; readyState = 0; closed = false;
    onopen: (() => void) | null = null; onmessage: ((event: any) => void) | null = null; onerror: (() => void) | null = null; onclose: (() => void) | null = null;
    constructor() { sockets.push(this); } send() {} close() { this.closed = true; }
  }
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
  const link = new Esp32Link();
  try {
    link.start("ws://localhost:8765", new ArrayBuffer(1), 1000); sockets[0].onclose!(); assert.equal(link.state, "error"); assert.ok(sockets[0].closed);
    link.start("ws://localhost:8765", new ArrayBuffer(1), 1); await delay(10); assert.equal(link.state, "error"); assert.match(link.message, /timed out/); assert.ok(sockets[1].closed);
  } finally { link.stop(); globalThis.WebSocket = old; }
});

test("HTML viewer export fills the data slot of the template and keeps the app", async () => {
  const { buildViewer } = await import("../../src/ui/viewer-export.ts");
  const template = `<html><head><title>x</title></head><body><script type="application/gzip+base64" id="siliconbench-data"></script><script id="siliconbench-app">APP</script></body></html>`;
  const html = await buildViewer(template, { def: { id: "b" } } as never, { name: "p" } as never, { title: "P <1>" });
  const data = /id="siliconbench-data">([^<]+)</.exec(html)?.[1] ?? "";
  const bin = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  const json = JSON.parse(await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream("gzip"))).text());
  assert.equal(json.project.name, "p");
  assert.match(html, /<title>P &lt;1><\/title>/);
  assert.match(html, /APP/);
  await assert.rejects(buildViewer("<html></html>", {} as never, {} as never), /no data slot/);
});

test("Test pace: a pause after each step or check, and step-by-step waits for Next or Stop", async () => {
  const { b, runner } = fakeBench();
  b.board.def.inputs = [{ id: "sw", pins: ["PIN"], active: 1, mode: "toggle" }];
  const waits: number[] = [];
  Object.assign(runner, { wait: async (ms: number) => { waits.push(ms); } });
  runner.pace = { ms: 750, step: false };
  const scenario = { name: "paced", from: 0, to: 1, checks: [{ at: 0.25, label: "a", expect: [] }, { at: 0.5, label: "b", expect: [] }, { at: 0.75, label: "c", expect: [] }] };
  await runner.runReplay({ name: "s", stimulus: [], scenarios: [] }, scenario, false, () => {});
  assert.equal(waits.filter((w) => w === 750).length, 2, "no pause after the last check");
  const stepper = fakeBench().runner, seen: string[] = [];
  stepper.pace = { ms: 0, step: true };
  stepper.onWaiting = (w) => { seen.push(w ? "wait" : "go"); if (w) setTimeout(() => stepper.next(), 0); };
  let steps = 0;
  await stepper.runSteps([{ label: "1" }, { label: "2" }, { label: "3" }], () => { steps++; }, false, false);
  assert.equal(steps, 3);
  assert.deepEqual(seen, ["wait", "go", "wait", "go"]);
  const stopped = fakeBench().runner;
  stopped.pace = { ms: 0, step: true };
  stopped.onWaiting = (w) => { if (w) setTimeout(() => stopped.cancel(), 0); };
  await assert.rejects(stopped.runSteps([{ label: "1" }, { label: "2" }], () => {}, false, false), Cancelled);
  assert.equal(runnerBusy(), false);
});
