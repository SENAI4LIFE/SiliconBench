import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DC_MODEL, parseResistance, solveDC, wiperFraction, type DCResult } from "../../src/circuit/dc.ts";
import { FailureTracker, RATINGS, replacePart, stresses } from "../../src/circuit/ratings.ts";
import { emptyCircuit, readCircuit, type CircuitDoc, type Damage, type PartInst } from "../../src/circuit/model.ts";
import { buildNets } from "../../src/circuit/nets.ts";
import { createEvaluator } from "../../src/circuit/incremental.ts";
import { CircuitRuntime } from "../../src/circuit/runtime.ts";
import { solderAt, timeTo } from "../../src/circuit/solder.ts";
import { inspectNet } from "../../src/ui/instruments/probe.ts";
import { CircuitView } from "../../src/ui/circuit-view.ts";
import { getLang, setLang, t } from "../../src/ui/i18n.ts";
import { CATALOG, fpgaTemplate } from "../../src/circuit/catalog.ts";

const p = (id: string, type: string, props?: Record<string, string>): PartInst => ({ id, type, x: 100, y: 100, props });
function circuit(parts: PartInst[], wires: [string, string][]): CircuitDoc {
  return { ...emptyCircuit(), parts: [p("u", "arduino-uno-r3"), ...parts], wires: wires.map(([a, b], i) => ({ id: `w${i}`, a, b })) };
}
const near = (value: number | null | undefined, expected: number, tolerance = 1e-8) => { assert.ok(value != null && Math.abs(value - expected) < tolerance, `${value} != ${expected}`); };
function ledCircuit(value = "220 Ω", two = false) {
  return circuit([p("r", "resistor", { value }), p("d", "led"), ...(two ? [p("d2", "led")] : [])], [
    ["u:5V", "r:1"], ["r:2", "d:A"], ...(two ? [["d:K", "d2:A"], ["d2:K", "u:GND_5"]] as [string, string][] : [["d:K", "u:GND_5"]] as [string, string][])
  ]);
}
const ledDamage: Damage = { kind: "open", cause: "led", measured: 48, limit: 30, unit: "mA" };

test("DC parses resistor values and matches divider voltage, current, power and KCL", () => {
  for (const [s, r] of [["220 Ω", 220], ["4.7k", 4700], ["1M", 1e6], ["0 ohms", 0]] as const) assert.equal(parseResistance(s), r);
  for (const s of ["", "-1", "NaN", "Infinity", "4k7", "10 rubbish"]) assert.equal(parseResistance(s), null);
  const doc = circuit([p("r1", "resistor", { value: "1k" }), p("r2", "resistor", { value: "1k" })], [["u:5V", "r1:1"], ["r1:2", "r2:1"], ["r2:2", "u:GND_5"]]);
  const nets = buildNets(doc), dc = solveDC(doc, nets), i = 5 / 2000.5;
  near(dc.nodeVoltages[nets.net("r1:2")], i * 1000); near(dc.branchCurrents.r1, i); near(dc.branchCurrents.r2, i);
  near(dc.branchCurrents["u:5V"], -i); near(dc.parts.r1.power, i * i * 1000);
  const st = createEvaluator(doc, nets).update().state;
  near(st.voltage("r1:2"), i * 1000); assert.equal(st.level("r1:2"), null); // Preserve digital levels.
  assert.ok(!st.warnings.some(w => w.startsWith("not-modelled:divider:")));
  const probe = inspectNet(doc, nets, st, "r1:2")!; near(probe.current, i); near(probe.power, i * i * 1000);
});

test("DC red LED plus 220 ohms and two series LEDs match the stated piecewise-linear circuit", () => {
  for (const two of [false, true]) {
    const doc = ledCircuit("220 Ω", two), nets = buildNets(doc), dc = solveDC(doc, nets);
    const expected = two ? (5 - 4) / (220 + 30 + .5) : (5 - 2) / (220 + 15 + .5);
    assert.equal(dc.converged, true); near(dc.branchCurrents.d, expected); near(dc.parts.d.voltage, 2 + 15 * expected);
    near(dc.parts.d.power, (2 + 15 * expected) * expected); near(dc.branchCurrents.r, expected);
    if (two) near(dc.branchCurrents.d2, expected);
    else near(expected, .0136, .001); // About 13.6 mA; exact model includes LED slope and rail resistance.
    const st = createEvaluator(doc, nets).update().state; assert.equal(st.leds.get("d"), true);
    assert.ok(!st.warnings.some(w => w.startsWith("not-modelled:diodes:")));
  }
});

test("DC colours, reverse bias and an unpowered circuit have appropriate conduction", () => {
  for (const color of Object.keys(DC_MODEL.vf)) {
    const doc = ledCircuit(); doc.parts.find(p => p.id === "d")!.props = { color };
    near(solveDC(doc, buildNets(doc)).branchCurrents.d, (5 - DC_MODEL.vf[color]) / 235.5);
  }
  const doc = ledCircuit(); doc.wires[1].b = "d:K"; doc.wires[2].a = "d:A";
  const nets = buildNets(doc), dc = solveDC(doc, nets);
  near(dc.branchCurrents.d, 0); assert.equal(createEvaluator(doc, nets).update().state.leds.get("d"), false);
  const off = solveDC(doc, nets, { unpowered: new Set(["u"]) });
  near(off.branchCurrents.d, 0); assert.equal(off.nodeVoltages[nets.net("u:5V")], 0);
});

test("DC shorts are limited by source resistance, including a zero-ohm component", () => {
  const doc = circuit([], [["u:5V", "u:GND_5"]]), dc = solveDC(doc, buildNets(doc));
  near(dc.branchCurrents["u:5V"], -10); assert.equal(dc.converged, true);
  const zero = circuit([p("r", "resistor", { value: "0" })], [["u:5V", "r:1"], ["r:2", "u:GND_5"]]);
  near(solveDC(zero, buildNets(zero)).branchCurrents.r, 5 / (.5 + 1e-6));
});

test("DC MCU and FPGA outputs use loaded Thevenin voltages and disabled damaged pins", () => {
  const doc = circuit([p("r", "resistor", { value: "100" })], [["u:D2", "r:1"], ["r:2", "u:GND_5"]]), nets = buildNets(doc);
  const drive = new Map<string, 0 | 1>([["u:D2", 1]]), dc = solveDC(doc, nets, { drive });
  near(dc.branchCurrents.r, 5 / 125); near(dc.nodeVoltages[nets.net("u:D2")], 4);
  doc.damage = { "u:D2": { kind: "pin", cause: "pin", measured: 50, limit: 40, unit: "mA" } };
  const broken = createEvaluator(doc, nets).update({ drive }).state;
  near(broken.voltage("u:D2"), 0); assert.equal(broken.level("u:D2"), 0); assert.equal(broken.dc?.branchCurrents["u:D2"], undefined);
  const fpga = fpgaTemplate("FPGA", {}), fdoc = { ...doc, damage: {}, parts: [p("f", "fpga-board"), p("r", "resistor", { value: "100" })], wires: [{ id: "w1", a: "f:P1", b: "r:1" }, { id: "w2", a: "r:2", b: "f:P12" }] };
  near(solveDC(fdoc, buildNets(fdoc, [fpga]), { drive: new Map([["f:P1", 1]]) }).branchCurrents.r, 3.3 / 150);
});

test("DC handles floating islands, bad resistance, non-convergence, singular numerical systems and island budgets", () => {
  const floating = circuit([p("r", "resistor")], []), n = buildNets(floating), dc = solveDC(floating, n);
  assert.equal(dc.nodeVoltages[n.net("r:1")], null); assert.equal(dc.branchCurrents.r, null); assert.ok(dc.warnings.some(w => w.startsWith("dc:floating:")));
  floating.parts[1].props = { value: "bad" }; assert.ok(solveDC(floating, n).warnings.includes("dc:resistance:r"));
  const led = ledCircuit(), ln = buildNets(led), failed = solveDC(led, ln, {}, 1);
  // One iteration suffices for this all-forward network; zero deliberately exercises failure reporting.
  assert.equal(failed.converged, true);
  const stopped = solveDC(led, ln, {}, 0); assert.equal(stopped.converged, false); assert.equal(stopped.branchCurrents.d, null);
  assert.ok(stopped.warnings.some(w => /^dc:(singular|non-convergence):/.test(w)));
  const singular = solveDC(circuit([], []), buildNets(circuit([], [])), { drive: new Map([["u:D2", 1]]), voltages: new Map([["u:D2", Number.NaN]]) });
  assert.ok(singular.warnings.some(w => w.startsWith("dc:singular:")));
  const huge = circuit(Array.from({ length: 260 }, (_, i) => p(`r${i}`, "resistor", { value: "1k" })), [["u:5V", "r0:1"]]);
  for (let i = 1; i < 260; i++) huge.wires.push({ id: `w${i}`, a: `r${i - 1}:2`, b: `r${i}:1` });
  const budget = solveDC(huge, buildNets(huge)); assert.equal(budget.converged, false); assert.ok(budget.warnings.some(w => w.startsWith("dc:budget:")));
});

function stressResult(current: number): DCResult {
  return { nodeVoltages: {}, branchCurrents: { d: current }, parts: { d: { current, voltage: 2, power: 2 * current } }, warnings: [], converged: true };
}
test("LED rating boundaries, continuous dwell, safe interruption and immediate multiple are exact", () => {
  const doc = circuit([p("d", "led")], []), n = buildNets(doc), f = new FailureTracker();
  assert.equal(f.update(doc, n, stressResult(.030), 100), false); // Equal is allowed; recommendation alone never damages.
  assert.equal(f.update(doc, n, stressResult(.0201), 100), false);
  assert.equal(f.update(doc, n, stressResult(.048), 1.5), false);
  f.update(doc, n, stressResult(.030), 0); // A safe observed interval clears the continuous timer.
  assert.equal(f.update(doc, n, stressResult(.048), 1.5), false);
  assert.equal(f.update(doc, n, stressResult(.048), .5), true); assert.equal(doc.damage?.d.measured, 48);
  f.replace(doc, "d"); assert.equal(doc.damage, undefined);
  assert.equal(f.update(doc, n, stressResult(.060), 0), false);
  assert.equal(f.update(doc, n, stressResult(.060001), 0), true);
});

test("resistor power, capacitor polarity and MCU per-pin/aggregate ratings damage only the affected parts", () => {
  const doc = circuit([p("r", "resistor", { value: "10" }), p("c", "capacitor")], [["u:5V", "r:1"], ["r:2", "u:GND_5"], ["c:-", "u:5V"], ["c:+", "u:GND_5"]]);
  let nets = buildNets(doc), dc = solveDC(doc, nets); const f = new FailureTracker();
  assert.ok(dc.parts.r.power! > RATINGS.resistorWatts * 2); near(dc.parts.c.voltage, -(5 - .5 * (5 / 10.5)));
  f.update(doc, nets, dc, 0); assert.equal(doc.damage?.r.kind, "open"); assert.equal(doc.damage?.c.kind, "vented");
  dc = solveDC(doc, nets); near(dc.parts.r.current, 0);
  const pins = circuit([], []), pn = buildNets(pins);
  const state: DCResult = { nodeVoltages: {}, branchCurrents: { "u:D2": -.05 }, parts: {}, warnings: [], converged: true };
  const pf = new FailureTracker(); assert.equal(pf.update(pins, pn, state, 1.99), false); assert.equal(pf.update(pins, pn, state, .01), true);
  assert.equal(pins.damage?.["u:D2"].kind, "pin"); assert.equal(pins.damage?.u, undefined);
  const total = circuit([], []); nets = buildNets(total);
  state.branchCurrents = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`u:D${i + 2}`, -.036]));
  assert.ok(stresses(total, nets, state).find(s => s.key === "u")!.ratio > 1);
  new FailureTracker().update(total, nets, state, 2); assert.equal(total.damage?.u.cause, "mcu");
  assert.equal(Object.values(total.damage ?? {}).filter(d => d.kind === "pin").length, 0);
  const dead = solveDC(total, nets, { drive: new Map([["u:D2", 1]]) });
  near(dead.nodeVoltages[nets.net("u:5V")], 5); assert.equal(dead.branchCurrents["u:D2"], undefined);
});

test("UNO polyfuse removes 5 V, stays tripped under a short and resets only after safe-load delay", () => {
  const doc = circuit([], [["u:5V", "u:GND_5"]]), f = new FailureTracker(); let nets = buildNets(doc);
  f.update(doc, nets, solveDC(doc, nets), 0); assert.equal(doc.damage?.["u:polyfuse"].kind, "polyfuse");
  let off = solveDC(doc, nets); assert.equal(off.branchCurrents["u:5V"], undefined);
  f.update(doc, nets, off, 100); assert.ok(doc.damage?.["u:polyfuse"]);
  doc.wires = []; nets = buildNets(doc); off = solveDC(doc, nets);
  assert.equal(f.update(doc, nets, off, 4.99), false); assert.ok(doc.damage?.["u:polyfuse"]);
  assert.equal(f.update(doc, nets, off, .01), true); assert.equal(doc.damage?.["u:polyfuse"], undefined);
  near(solveDC(doc, nets).nodeVoltages[nets.net("u:5V")], 5);
});

test("damage validates, round-trips, migrates old documents, persists open LEDs and Replace restores only its part", () => {
  const doc = ledCircuit(); doc.damage = { d: ledDamage, r: { kind: "open", cause: "resistor", measured: .3, limit: .25, unit: "W" } };
  const restored = readCircuit(JSON.parse(JSON.stringify(doc))); assert.deepEqual(restored.damage, doc.damage);
  const old = ledCircuit(); assert.equal(readCircuit(old).damage, undefined); assert.equal(readCircuit({ ...old, version: 1 }).damage, undefined);
  const bad = readCircuit({ ...doc, damage: { ...doc.damage, "u:missing": { ...ledDamage, kind: "pin" }, "u:5V": { ...ledDamage, kind: "pad", cause: "pad", unit: "s" }, c: { ...ledDamage, measured: Number.NaN }, u: ledDamage, d: { ...ledDamage, unit: "oops" } } });
  assert.deepEqual(Object.keys(bad.damage ?? {}), ["r"]);
  const st = createEvaluator(restored, buildNets(restored)).update().state; assert.equal(st.leds.get("d"), false); near(st.dc?.parts.d.current, 0);
  replacePart(restored, "d"); assert.equal(restored.damage?.d, undefined); assert.ok(restored.damage?.r);
  replacePart(restored, "r"); assert.equal(restored.damage, undefined);
  assert.equal(createEvaluator(restored, buildNets(restored)).update().state.leds.get("d"), true);
});

test("pad lift requires strictly more than five seconds above 400 C and disconnects seating, strips, wires and bridges", () => {
  const crossing = timeTo(400, 450);
  assert.equal(solderAt(crossing + 5, 450, "Sn63Pb37").lifted, false);
  assert.equal(solderAt(crossing + 5.01, 450, "Sn63Pb37").lifted, true);
  assert.equal(solderAt(100, 400, "Sn63Pb37").lifted, false);
  const board = p("pb", "stripboard"), host = CATALOG.find(d => d.type === board.type)!, pad = host.pins[0];
  const doc = circuit([board, { ...p("r", "resistor"), x: board.x + pad.x, y: board.y + pad.y }], [["u:5V", `pb:${pad.id}`]]);
  doc.joints = [{ at: `pb:${pad.id}`, quality: "bridge", bridge: "pb:h0_1" }];
  const before = buildNets(doc); assert.equal(before.net("r:1"), before.net("u:5V"));
  doc.damage = { [`pb:${pad.id}`]: { kind: "pad", cause: "pad", measured: 5.1, limit: 5, unit: "s" } };
  const saved = readCircuit(JSON.parse(JSON.stringify(doc))), after = buildNets(saved);
  assert.notEqual(after.net("r:1"), after.net("u:5V")); assert.notEqual(after.net(`pb:${pad.id}`), after.net("pb:h0_1"));
  assert.notEqual(after.net("pb:h0_1"), after.net("u:5V"));
  replacePart(saved, "pb"); const fixed = buildNets(saved); assert.equal(fixed.net("r:1"), fixed.net("u:5V"));
});

test("worker runtime records static failures without MCU firmware, sends DC and resets a cleared fuse", () => {
  const doc = circuit([], [["u:5V", "u:GND_5"]]), runtime = new CircuitRuntime(); runtime.configure(doc);
  assert.equal(runtime.mcus.size, 0); assert.equal(runtime.packet().damage?.["u:polyfuse"].kind, "polyfuse"); assert.ok(runtime.packet().dc);
  runtime.advance(10000); assert.ok(runtime.packet().damage?.["u:polyfuse"]);
  doc.wires = []; runtime.configure(doc); runtime.advance(4999); assert.ok(runtime.packet().damage?.["u:polyfuse"]);
  runtime.advance(1); assert.equal(runtime.packet().damage?.["u:polyfuse"], undefined);
  near(new Map(runtime.packet().voltages).get(buildNets(doc).net("u:5V")), 5);
});

test("static worker LED overcurrent uses elapsed dwell and stays dark after saved-document reload", () => {
  const doc = ledCircuit("47 Ω"), runtime = new CircuitRuntime(); runtime.configure(doc);
  near(runtime.packet().dc?.branchCurrents.d, .048); assert.equal(doc.damage?.d, undefined);
  runtime.advance(1999); assert.equal(doc.damage?.d, undefined);
  runtime.advance(1); assert.equal(runtime.packet().damage?.d.kind, "open"); assert.equal(new Map(runtime.packet().leds).get("d"), false);
  const saved = readCircuit(JSON.parse(JSON.stringify(doc))); runtime.configure(saved); runtime.advance(10000);
  assert.equal(saved.damage?.d.measured, 48); assert.equal(new Map(runtime.packet().leds).get("d"), false);
  replacePart(saved, "d"); runtime.configure(saved); assert.equal(new Map(runtime.packet().leds).get("d"), true);
});

test("contacts and rail conflicts use the connected DC nets", () => {
  const doc = circuit([p("j", "jumper"), p("r", "resistor", { value: "1k" })], [["u:5V", "j:1"], ["j:2", "r:1"], ["r:2", "u:GND_5"]]);
  near(solveDC(doc, buildNets(doc)).branchCurrents.r, 5 / 1000.5);
  doc.parts[1].props = { state: "open" }; near(solveDC(doc, buildNets(doc)).branchCurrents.r, 0);
  const conflict = circuit([], [["u:5V", "u:3V3"]]), nets = buildNets(conflict), dc = solveDC(conflict, nets);
  near(dc.nodeVoltages[nets.net("u:5V")], 4.15); near(dc.branchCurrents["u:5V"], -1.7); near(dc.branchCurrents["u:3V3"], 1.7);
});

test("an unsolved prospective load prevents polyfuse reset", () => {
  const doc = circuit(Array.from({ length: 260 }, (_, i) => p(`r${i}`, "resistor", { value: "1k" })), [["u:5V", "r0:1"]]);
  for (let i = 1; i < 260; i++) doc.wires.push({ id: `w${i}`, a: `r${i - 1}:2`, b: `r${i}:1` });
  doc.damage = { "u:polyfuse": { kind: "polyfuse", cause: "polyfuse", measured: 2000, limit: 500, unit: "mA" } };
  const nets = buildNets(doc), f = new FailureTracker(); f.update(doc, nets, solveDC(doc, nets), 100);
  assert.ok(doc.damage?.["u:polyfuse"]);
});

test("Replace UI invokes replacement and damage survives undoing older wiring", () => {
  const doc = ledCircuit(); doc.damage = { d: ledDamage };
  const nodes = new Map<string, { innerHTML: string; dataset: Record<string, string>; onclick?: () => void; querySelector: (s: string) => unknown; querySelectorAll: () => unknown[]; addEventListener: () => void }>();
  const node = (s: string): any => { if (!nodes.has(s)) nodes.set(s, { innerHTML: "", dataset: {}, querySelector: node, querySelectorAll: () => [], addEventListener() {} }); return nodes.get(s); };
  const view: any = Object.assign(Object.create(CircuitView.prototype), { root: { querySelector: node }, doc, selected: "d", extra: [], failures: new FailureTracker(), animatedFailures: new Set(["d"]), mcus: new Map(), snapshot() {}, changed() {} });
  view.renderProps(); assert.match(node("[data-props]").innerHTML, /data-replace/); assert.match(node("[data-props]").innerHTML, /48/);
  node("[data-replace]").onclick(); assert.equal(doc.damage, undefined);
  doc.damage = { d: ledDamage };
  Object.assign(view, { undo: [JSON.stringify(ledCircuit())], overlay: { innerHTML: "" }, cancelGesture() {} }); view.undoLast();
  assert.equal(view.doc.damage.d.kind, "open");
});

test("worker failures persist before the editor mounts without touching its properties DOM", () => {
  const doc = ledCircuit(), runtime = new CircuitRuntime(); runtime.configure(doc);
  const packet = { ...runtime.packet(), damage: { d: ledDamage } }; let saves = 0;
  const view: any = Object.assign(Object.create(CircuitView.prototype), { doc, nets: buildNets(doc), disposed: false, mounted: false, selected: null, root: { offsetParent: null },
    persist() { saves++; }, renderProps() { throw new Error("Editor is not mounted"); }, sendExternal() {} });
  view.receiveCircuit(packet); assert.equal(doc.damage?.d.kind, "open"); assert.equal(saves, 1); assert.equal(view.state.dc, packet.dc);
  view.receiveCircuit(packet); assert.equal(saves, 1);
});

test("warm glow and damage effects update only their local layer and animate a failure once", () => {
  const doc = circuit([p("d", "led")], []), nets = buildNets(doc), styles = new Map<string, string>();
  let markup = "", writes = 0;
  const layer = { dataset: {} as Record<string, string>, style: { setProperty(k: string, v: string) { styles.set(k, v); } },
    get innerHTML() { return markup; }, set innerHTML(value: string) { markup = value; writes++; } };
  const under = { innerHTML: "" }, group = { dataset: { part: "d" }, querySelector(s: string) { return s === "[data-dc-effects]" ? layer : under; } };
  const view: any = Object.assign(Object.create(CircuitView.prototype), { doc, nets, extra: [], world: { querySelectorAll() { return [group]; } }, animatedFailures: new Set(), render() { throw new Error("Unexpected scene render"); } });
  const state = { dc: stressResult(.027), level: () => null, voltage: () => null, leds: new Map(), segments: new Map(), warnings: [] };
  view.paintElectrical(state); near(Number(styles.get("--dc-warm")), .175); assert.equal(writes, 1);
  view.paintElectrical(state); assert.equal(writes, 1);
  doc.damage = { d: ledDamage }; view.paintElectrical(state); assert.equal(writes, 2); assert.match(markup, /cv-dc-smoke/); assert.match(markup, /48 mA/);
  view.paintElectrical(state); assert.equal(writes, 2);
  layer.dataset = {}; view.paintElectrical(state); assert.doesNotMatch(markup, /cv-dc-smoke/); // A structural redraw keeps the crack but does not replay smoke.
});

test("DC UI strings and computed failure labels translate to Brazilian Portuguese; effects use local layers and reduced motion", () => {
  const old = getLang();
  try {
    setLang("pt");
    for (const key of ["Replace", "Electrolytic capacitor", "State", "closed", "open", "DC voltage", "Branch current", "Part power", "Circuit model sources", "Failures", "LED absolute maximum (WP7113ID)", "reverse voltage (heuristic)"]) assert.notEqual(t(key), key);
    assert.match(t("{part}: {value} {unit} > {limit} {unit} {cause}", { part: "D1", value: 48, unit: "mA", limit: 30, cause: t("LED absolute maximum (WP7113ID)") }), /48 mA > 30 mA.*absoluto/);
  } finally { setLang(old); }
  const source = readFileSync(new URL("../../src/ui/circuit-view.ts", import.meta.url), "utf8");
  assert.match(source, /prefers-reduced-motion:reduce/); assert.match(source, /layer\.innerHTML = html/); assert.match(source, /data-dc-effects/);
});

test("repeated pin states reuse their DC solution until damage changes", () => {
  const doc = circuit([p("r", "resistor", { value: "100" })], [["u:D2", "r:1"], ["r:2", "u:GND_5"]]), ev = createEvaluator(doc, buildNets(doc));
  const high = { drive: new Map<string, 0 | 1>([["u:D2", 1]]) }, low = { drive: new Map<string, 0 | 1>([["u:D2", 0]]) };
  const first = ev.update(high).state.dc; near(first?.branchCurrents.r, 5 / 125);
  near(ev.update(low).state.dc?.branchCurrents.r, 0);
  assert.equal(ev.update(high).state.dc, first);
  ev.update(low); doc.damage = { "u:D2": { kind: "pin", cause: "pin", measured: 50, limit: 40, unit: "mA" } };
  const broken = ev.update(high).state.dc; assert.notEqual(broken, first); assert.equal(broken?.branchCurrents["u:D2"], undefined);
});

test("the wiper slider starts at the position the solver uses and stays within the range", () => {
  const wiper = CATALOG.find(d => d.type === "potentiometer")!.props!.position;
  const shown = (position?: string) => /type="range"[^>]*value="([^"]*)"/.exec(Reflect.get(CircuitView.prototype, "rangeFields").call({}, "position", wiper, p("rv", "potentiometer", position === undefined ? {} : { position })))![1];
  for (const position of [undefined, "0", "37.5", "100", "-5", "250", "25%", "abc"]) assert.equal(Number(shown(position)) / 100, wiperFraction(position, 0), String(position));
});
