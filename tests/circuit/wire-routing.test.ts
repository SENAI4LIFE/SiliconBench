import test from "node:test";
import assert from "node:assert/strict";
import { emptyCircuit, readCircuit, pinWorld, CIRCUIT_LIMITS, WIRE_ROUTE_LIMIT, type WireInst } from "../../src/circuit/model.ts";
import { buildNets } from "../../src/circuit/nets.ts";
import { avoidBodies, BODY_CLEARANCE, bridgePath, coloursByNet, crossesBody, findCrossings, haloPath, LANE_SPACING, NET_PALETTE, routeWires, tidyWires, wireGeometry, wirePath, type Body, type Point, type WireGeometry } from "../../src/circuit/wire-routing.ts";
import { CircuitView } from "../../src/ui/circuit-view.ts";
import { normalizeProject } from "../../src/core/project.ts";
import { buildViewer } from "../../src/ui/viewer-export.ts";

const circuit = () => ({ ...emptyCircuit(), parts: [{ id: "r", type: "resistor", x: 0, y: 0 }], wires: [{ id: "w", a: "r:1", b: "r:2", color: "#22c55e" }] as WireInst[] });
const shape = (id: string, points: Point[], z?: number): WireGeometry => ({ wire: { id, a: `${id}:a`, b: `${id}:b`, style: "straight", ...(z === undefined ? {} : { z }) }, points, insertAt: points.slice(1).map(() => 0) });

test("wire metadata validates independently and old wires retain exactly their previous fields", () => {
  const doc = circuit();
  assert.deepEqual(readCircuit(doc).wires, doc.wires);
  for (const style of ["flexible", "straight", "orthogonal"] as const) {
    const wire = { ...doc.wires[0], route: [[-1000, 5000], [2.4, 7]] as Point[], style, z: -2.5 };
    doc.wires = [wire]; assert.deepEqual(readCircuit(JSON.parse(JSON.stringify(doc))).wires, [wire]);
  }
  for (const route of [null, {}, [[NaN, 0]], [[Infinity, 0]], [[0, -1001]], [[5001, 0]], [[0]], [[0, 1, 2]], Array(1), [Array(2)], Array(WIRE_ROUTE_LIMIT + 1).fill([0, 0])]) {
    const raw = { ...doc, wires: [{ ...doc.wires[0], route }] };
    const loaded = readCircuit(raw).wires[0]; assert.equal(loaded.route, undefined); assert.equal(loaded.style, "orthogonal");
  }
  for (const z of [NaN, Infinity, "1", Number.MAX_SAFE_INTEGER + 1]) assert.equal(readCircuit({ ...doc, wires: [{ ...doc.wires[0], z }] }).wires[0].z, undefined);
  assert.equal(readCircuit({ ...doc, wires: [{ ...doc.wires[0], style: "diagonal" }] }).wires[0].style, undefined);
  const raw = { ...doc, wires: [{ ...doc.wires[0], route: [[1, 2]] }] }, loaded = readCircuit(raw);
  raw.wires[0].route[0][0] = 9; assert.deepEqual(loaded.wires[0].route, [[1, 2]]);
  assert.deepEqual(readCircuit({ ...doc, wires: [{ ...doc.wires[0], route: [] }] }).wires[0].route, []);
});

test("straight and orthogonal paths pass through waypoints; flexible paths keep the original sag", () => {
  const w = circuit().wires[0], route: Point[] = [[3, 4], [7, -2]], a: Point = [0, 0], b: Point = [10, 5];
  assert.deepEqual(wireGeometry({ ...w, style: "straight", route }, a, b).points, [a, ...route, b]);
  const g = wireGeometry({ ...w, style: "orthogonal", route }, a, b);
  for (let i = 1; i < g.points.length; i++) assert.ok(g.points[i][0] === g.points[i - 1][0] || g.points[i][1] === g.points[i - 1][1]);
  for (const p of route) assert.ok(g.points.some(q => q[0] === p[0] && q[1] === p[1]));
  const flexible = wireGeometry(w, a, [10, 0]); assert.deepEqual(flexible.points[12], [5, 0.75]);
  assert.deepEqual(flexible.points.at(-1), [10, 0]);
  assert.equal(wirePath(wireGeometry(w, a, a)), "M0 0");
});

function overlap(a: Point, b: Point, c: Point, d: Point): boolean {
  const axis = a[0] === b[0] ? 1 : 0, fixed = 1 - axis;
  return Math.abs(a[fixed] - c[fixed]) < 1e-8 && Math.abs(a[fixed] - d[fixed]) < 1e-8 && Math.min(Math.max(a[axis], b[axis]), Math.max(c[axis], d[axis])) - Math.max(Math.min(a[axis], b[axis]), Math.min(c[axis], d[axis])) > 1e-8;
}

test("tidying preserves endpoints and allocates non-overlapping corridors and terminal legs deterministically", () => {
  const endpoints = new Map<string, Point>(), wires: WireInst[] = [];
  for (let i = 0; i < 40; i++) {
    endpoints.set(`a${i}`, [i % 5, Math.floor(i / 5)]); endpoints.set(`b${i}`, [12 + i % 5, Math.floor(i / 5)]);
    wires.push({ id: `w${i}`, a: `a${i}`, b: `b${i}`, color: "#123456", z: i });
  }
  const before = JSON.stringify(wires), tidied = tidyWires(wires, endpoints);
  assert.equal(JSON.stringify(wires), before); assert.deepEqual(tidyWires(tidied, endpoints), tidied);
  assert.deepEqual(tidyWires([...wires].reverse(), endpoints).reverse(), tidied);
  const geometry = tidied.map((w, i) => { assert.equal(w.a, wires[i].a); assert.equal(w.b, wires[i].b); assert.equal(w.z, i); assert.equal(w.color, wires[i].color); return wireGeometry(w, endpoints.get(w.a)!, endpoints.get(w.b)!); });
  for (let i = 0; i < geometry.length; i++) for (let j = i + 1; j < geometry.length; j++) {
    const a = geometry[i].points, b = geometry[j].points;
    for (let k = 1; k < a.length; k++) for (let l = 1; l < b.length; l++) assert.equal(overlap(a[k - 1], a[k], b[l - 1], b[l]), false, `${i}/${j}`);
  }
  const lanes = tidied.map(w => w.route![3][1]).sort((a, b) => a - b);
  for (let i = 1; i < lanes.length; i++) assert.ok(lanes[i] - lanes[i - 1] >= LANE_SPACING - 1e-8);
});

test("tidying stays bounded at the wire limit and document edges", () => {
  const endpoints = new Map<string, Point>(), wires: WireInst[] = [];
  for (let i = 0; i < CIRCUIT_LIMITS.wires; i++) { endpoints.set(`a${i}`, [-1000, -1000]); endpoints.set(`b${i}`, [5000, 5000]); wires.push({ id: `w${i}`, a: `a${i}`, b: `b${i}` }); }
  const start = performance.now(), tidied = tidyWires(wires, endpoints);
  assert.equal(tidied.length, CIRCUIT_LIMITS.wires);
  for (const w of tidied) for (const p of w.route!) for (const n of p) assert.ok(Number.isFinite(n) && n >= CIRCUIT_LIMITS.min && n <= CIRCUIT_LIMITS.max);
  assert.ok(performance.now() - start < 3000);
  const outside = new Map<string, Point>([["a", [5050, 5050]], ["b", [5001, 5010]]]);
  for (const p of tidyWires([{ id: "edge", a: "a", b: "b" }], outside)[0].route!) for (const n of p) assert.ok(n <= 5000 && n >= -1000);
});

test("up to four jumpers at one pin fan out through distinct orthogonal exits", () => {
  const endpoints = new Map<string, Point>([["pin", [10, 10]], ["b0", [0, 0]], ["b1", [0, 20]], ["b2", [20, 0]], ["b3", [20, 20]]]);
  const wires = Array.from({ length: 4 }, (_, i) => ({ id: `w${i}`, a: "pin", b: `b${i}` }));
  const geometry = tidyWires(wires, endpoints).map(w => wireGeometry(w, endpoints.get(w.a)!, endpoints.get(w.b)!));
  for (let i = 0; i < geometry.length; i++) for (let j = i + 1; j < geometry.length; j++) {
    const a = geometry[i].points, b = geometry[j].points;
    for (let k = 1; k < a.length; k++) for (let l = 1; l < b.length; l++) assert.equal(overlap(a[k - 1], a[k], b[l - 1], b[l]), false, `${i}/${j}`);
  }
});

test("crossings use stack order, count each intersection once and put the semicircle on the top wire", () => {
  const a = shape("a", [[0, 0], [10, 0]]), b = shape("b", [[5, -5], [5, 5]]);
  let crossings = findCrossings([a, b]); assert.equal(crossings.length, 1); assert.equal(crossings[0].over, "b"); assert.equal(crossings[0].under, "a");
  const arc = /A([\d.]+) ([\d.]+) 0 0 1/.exec(wirePath(b, crossings)); assert.ok(arc); assert.ok(Math.abs(Number(arc[1]) - 4.5) < 1e-8); assert.doesNotMatch(wirePath(a), /A/);
  a.wire.z = 2; crossings = findCrossings([a, b]); assert.equal(crossings[0].over, "a");
  b.wire.z = 2; assert.equal(findCrossings([a, b])[0].over, "b");
  const triple = [a, b, shape("diagonal", [[0, -5], [10, 5]], 3)], threeCrossings = findCrossings(triple);
  assert.equal(threeCrossings.length, 3); assert.equal((wirePath(triple[2], threeCrossings.filter(c => c.over === "diagonal")).match(/A/g) ?? []).length, 1);
  assert.equal(findCrossings([shape("vertex", [[0, 0], [5, 0], [10, 0]]), b]).length, 1);
  assert.equal(findCrossings([shape("corner", [[0, -5], [5, 0], [10, -5]]), a]).length, 0);
  assert.equal(findCrossings([shape("same", a.points), a]).length, 0);
  assert.equal(findCrossings([a, shape("terminal", [[5, 0], [5, 5]])]).length, 0);
  assert.equal(findCrossings([a, shape("parallel", [[0, 1], [10, 1]])]).length, 0);
  assert.equal(findCrossings([shape("grid-a", [[-8, -8], [8, 8]]), shape("grid-b", [[-8, 8], [8, -8]])]).length, 1);
});

test("sampled curves and crossings on the same electrical net still receive hops", () => {
  const w = circuit().wires[0], a = wireGeometry(w, [0, 0], [10, 0]), b = wireGeometry({ ...w, id: "other", style: "straight" }, [5, -2], [5, 2]);
  const c = findCrossings([a, b]); assert.equal(c.length, 1); assert.deepEqual(c[0].point, [5, 0.75]); assert.equal(c[0].over, "other");
  assert.match(wirePath(b, c), /A/);
  const close = [shape("a", [[0, 0], [10, 0]]), shape("b", [[5, -1], [5, 1]]), shape("c", [[5.1, -1], [5.1, 1]])];
  close[0].wire.z = 1; assert.doesNotMatch(wirePath(close[0], findCrossings(close)), /NaN|Infinity/);
});

test("spatial grid handles thousands of sparse wires without all-pairs work", () => {
  const geometry = Array.from({ length: CIRCUIT_LIMITS.wires }, (_, i) => { const x = i % 100 * 40, y = Math.floor(i / 100) * 40; return shape(`w${i}`, [[x, y], [x + 10, y + 10]]); });
  const start = performance.now(); assert.equal(findCrossings(geometry).length, 0); assert.ok(performance.now() - start < 2000);
});

test("spatial grid agrees with direct intersections for long diagonal segments", () => {
  let seed = 42;
  const random = () => { seed = Math.imul(seed, 1664525) + 1013904223 | 0; return (seed >>> 0) / 4294967296 * 200 - 100; };
  const geometry = Array.from({ length: 100 }, (_, i) => shape(`w${i}`, [[random(), random()], [random(), random()]]));
  let expected = 0;
  for (let i = 0; i < geometry.length; i++) for (let j = i + 1; j < geometry.length; j++) {
    const [a, b] = geometry[i].points, [c, d] = geometry[j].points;
    const side = (p: Point, q: Point, r: Point) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) expected++;
  }
  assert.equal(findCrossings(geometry).length, expected);
});

class Surface extends EventTarget {
  dataset: Record<string, string> = {}; innerHTML = ""; hidden = false; textContent = ""; style = {}; value = "";
  nodes = new Map<string, Surface>();
  classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } };
  querySelector(s: string): Surface { if (!this.nodes.has(s)) this.nodes.set(s, new Surface()); return this.nodes.get(s)!; }
  querySelectorAll(_selector: string): Surface[] { return []; }
  closest(_selector: string): Surface | null { return null; }
  setAttribute() {} focus() {} setPointerCapture() {} appendChild() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 500, height: 400 }; }
  emit(type: string, data: Record<string, unknown>) { const e = new Event(type, { cancelable: true }); Object.assign(e, data); this.dispatchEvent(e); }
}

function editor(root = new Surface()) {
  const canvas = root.querySelector(".cv-canvas"), doc = circuit();
  doc.parts.push({ id: "s", type: "resistor", x: 10, y: 0 });
  doc.wires = [{ id: "w", a: "r:1", b: "s:1", color: "#123456" }, { id: "other", a: "r:2", b: "s:2", color: "#123456" }];
  const pins = [{ key: "r:1", x: 0, y: 0 }, { key: "r:2", x: 4, y: 0 }, { key: "s:1", x: 10, y: 0 }, { key: "s:2", x: 14, y: 0 }];
  const view = Object.assign(Object.create(CircuitView.prototype), { root, doc, pins, nets: buildNets(doc), extra: [], undo: [], redo: [], selectedWires: new Set<string>(), selected: "w", wireCacheKey: "", wireGeometryCache: [], wireCrossings: [],
    bench: { interact() {} }, overlay: new Surface(), world: new Surface(), svgEl: canvas, tool: "select", placing: null, wireFrom: null, view: { x: 0, y: 0, k: 1 }, touchReleases: new Map(),
    render() {}, simulate() {}, changed() {}, rebuild() {}, fit() {}, persist() {}, previewWire() {}, applyView() {}, showTip() {}, highlightNet() {} });
  const previous = globalThis.ResizeObserver; globalThis.ResizeObserver = class { observe() {} } as unknown as typeof ResizeObserver;
  try { view.wire(); } finally { globalThis.ResizeObserver = previous; }
  view.prepareWires(); return { view, root, canvas };
}

test("toolbar actions target selected wires, are atomic undo steps and invalidate redo", () => {
  const { view, root } = editor();
  view.redo.push("stale"); Reflect.get(root.querySelector("[data-act=tidy]"), "onclick")();
  assert.equal(view.undo.length, 1); assert.equal(view.redo.length, 0); assert.equal(view.doc.wires[0].style, "orthogonal"); assert.equal(view.doc.wires[1].route, undefined);
  const previous = JSON.parse(view.undo[0]); assert.equal(previous.wires[0].route, undefined);
  Reflect.get(root.querySelector("[data-act=net-colours]"), "onclick")();
  assert.equal(view.undo.length, 2); assert.ok(view.doc.wires.every((w: WireInst) => w.color !== "#123456"));
  view.selected = null; Reflect.get(root.querySelector("[data-act=tidy]"), "onclick")(); assert.ok(view.doc.wires.every((w: WireInst) => w.style === "orthogonal"));
});

test("two clicks with the Wire tool join two pins", () => {
  const root = new Surface(), canvas = root.querySelector(".cv-canvas"), button = new Surface();
  button.dataset.tool = "wire";
  // As in a browser, the bare attribute selector also matches the canvas, which carries the tool name for its cursor.
  root.querySelectorAll = selector => selector === "button[data-tool]" ? [button] : selector === "[data-tool]" ? [button, canvas] : [];
  const { view } = editor(root), before = view.doc.wires.length;
  const click = (target: Surface, x = 0) => { target.emit("pointerdown", { pointerId: 1, clientX: x, clientY: 0 }); target.emit("pointerup", { pointerId: 1, clientX: x, clientY: 0 }); Reflect.get(target, "onclick")?.(); };
  click(button); assert.equal(view.tool, "wire");
  click(canvas, 0); assert.equal(view.wireFrom.key, "r:1");
  click(canvas, 140); assert.equal(view.wireFrom, null);
  assert.equal(view.doc.wires.length, before + 1);
  assert.deepEqual([view.doc.wires.at(-1).a, view.doc.wires.at(-1).b], ["r:1", "s:2"]);
});

test("dragging a selected segment creates one snapped bend and one undo step; handles move and delete", context => {
  const css = Object.getOwnPropertyDescriptor(globalThis, "CSS");
  if (!css) { Object.defineProperty(globalThis, "CSS", { configurable: true, value: { escape: (value: string) => value } }); context.after(() => { Reflect.deleteProperty(globalThis, "CSS"); }); }
  const document = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElementNS: () => new Surface() } });
  context.after(() => { if (document) Object.defineProperty(globalThis, "document", document); else Reflect.deleteProperty(globalThis, "document"); });
  const { view, canvas } = editor(), wireNode = new Surface(), handle = new Surface(); wireNode.dataset.wire = "w"; handle.dataset.bend = "0";
  let isHandle = false;
  canvas.closest = s => s === "[data-wire]" ? wireNode : s === "[data-bend]" && isHandle ? handle : null;
  canvas.emit("pointerdown", { pointerId: 1, clientX: 50, clientY: 0 });
  canvas.emit("pointermove", { pointerId: 1, clientX: 61, clientY: 32 });
  canvas.emit("pointermove", { pointerId: 1, clientX: 72, clientY: 42 });
  canvas.emit("pointerup", { pointerId: 1, clientX: 72, clientY: 42 });
  assert.deepEqual(view.doc.wires[0].route, [[7, 4]]); assert.equal(view.undo.length, 1);
  isHandle = true;
  canvas.emit("pointerdown", { pointerId: 2, clientX: 70, clientY: 40 });
  canvas.emit("pointermove", { pointerId: 2, clientX: 83, clientY: 40 });
  canvas.emit("pointerup", { pointerId: 2, clientX: 83, clientY: 40 });
  assert.deepEqual(view.doc.wires[0].route, [[8, 4]]); assert.equal(view.undo.length, 2);
  canvas.emit("dblclick", {}); assert.deepEqual(view.doc.wires[0].route, []); assert.equal(view.undo.length, 3);
});

test("colours follow electrical roles throughout existing nets and ordinary nets use a stable palette", () => {
  const doc = { ...emptyCircuit(), parts: [{ id: "u", type: "arduino-uno-r3", x: 0, y: 0 }, { id: "bb", type: "breadboard-half", x: 0, y: 40 }], wires: [
    { id: "supply", a: "u:5V", b: "bb:a1" }, { id: "rail", a: "bb:e1", b: "bb:a2" }, { id: "low", a: "u:3V3", b: "bb:a3" },
    { id: "ground", a: "u:GND_5", b: "bb:a4" }, { id: "vin", a: "u:VIN", b: "bb:a5" }, { id: "signal", a: "u:D2", b: "bb:a6" }
  ] };
  const colours = coloursByNet(doc, buildNets(doc));
  assert.equal(colours.get("supply"), "#ef4444"); assert.equal(colours.get("rail"), "#ef4444"); assert.equal(colours.get("low"), "#f97316"); assert.equal(colours.get("ground"), "#000000"); assert.equal(colours.get("vin"), "#ef4444"); assert.ok(NET_PALETTE.includes(colours.get("signal")!));
  const reversed = { ...doc, wires: [...doc.wires].reverse() }; assert.deepEqual(coloursByNet(reversed, buildNets(reversed)), colours);
});

test("project normalization, viewer payload and undo/redo preserve routing metadata", async () => {
  const doc = circuit(); doc.wires[0] = { ...doc.wires[0], style: "orthogonal", route: [[2, 3]], z: 12 };
  const project = normalizeProject({ format: "siliconbench-project", formatVersion: 1, name: "Routing", board: "c5g", clockHz: 1000, netlist: "{}", constraints: { name: "c.qsf", text: "" }, circuit: doc });
  assert.deepEqual(readCircuit(project.circuit).wires, doc.wires);
  const template = '<html><title>x</title><script type="application/gzip+base64" id="siliconbench-data"></script><script id="siliconbench-app"></script></html>';
  const html = await buildViewer(template, { def: { id: "c5g" } } as never, project);
  const encoded = /id="siliconbench-data">([^<]+)</.exec(html)![1], bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
  const payload = JSON.parse(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text());
  assert.deepEqual(readCircuit(payload.project.circuit).wires, doc.wires);
  const view = Object.assign(Object.create(CircuitView.prototype), { doc, extra: [], undo: [JSON.stringify(circuit())], redo: [], overlay: { innerHTML: "" }, cancelGesture() {}, changed() {}, mounted: false });
  view.undoLast(); assert.equal(view.doc.wires[0].route, undefined); view.redoLast(); assert.deepEqual(view.doc.wires, doc.wires);
});

test("flexible jumpers leave a body by its nearest edge and go around raised parts", () => {
  const board: Body = { x: 0, y: 0, w: 20, h: 10 }, module: Body = { x: 30, y: -6, w: 6, h: 20 };
  const a: Point = [12, 0.6], b: Point = [45, 4];
  const via = avoidBodies(a, b, [board, module]);
  assert.ok(via.length >= 2);
  assert.equal(via[0][0], 12); assert.ok(via[0][1] < -BODY_CLEARANCE + 1e-6);
  const path = [a, ...via, b];
  for (let i = 1; i < path.length; i++) for (const body of [board, module]) if (i > 1 || body !== board) assert.ok(!crossesBody(path[i - 1], path[i], body), `segment ${i} crosses a body`);
  const wire: WireInst = { id: "w", a: "u:1", b: "m:1" }, g = wireGeometry(wire, a, b, [board, module]);
  assert.equal(g.auto, true); assert.deepEqual(g.points[0], a); assert.deepEqual(g.points.at(-1), b);
  for (let i = 2; i < g.points.length; i++) assert.ok(!crossesBody(g.points[i - 1], g.points[i], module));
  assert.ok(!wirePath(g).includes("Q"));
  assert.deepEqual(wireGeometry(wire, [40, 20], [50, 20], [board, module]), wireGeometry(wire, [40, 20], [50, 20]));
  const routed = { ...wire, route: [[25, 3]] as Point[] };
  assert.deepEqual(wireGeometry(routed, a, b, [board, module]), wireGeometry(routed, a, b));
  for (const style of ["straight", "orthogonal"] as const) assert.deepEqual(wireGeometry({ ...wire, style }, a, b, [board, module]), wireGeometry({ ...wire, style }, a, b));
});

test("jumpers render above boards and breadboards but below raised parts, with visible ends on their pins", context => {
  const document = Object.getOwnPropertyDescriptor(globalThis, "document"), fragment = { innerHTML: "", children: [] as unknown[] };
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElementNS: () => fragment } });
  context.after(() => { if (document) Object.defineProperty(globalThis, "document", document); else Reflect.deleteProperty(globalThis, "document"); });
  const doc = { ...emptyCircuit(), parts: [{ id: "oled", type: "oled-ssd1306", x: 60, y: 4 }, { id: "D1", type: "led", x: 44, y: 9 }, { id: "U1", type: "arduino-uno-r3", x: 2, y: 2 }, { id: "bb", type: "breadboard-half", x: 34, y: 3 }],
    wires: [{ id: "w1", a: "U1:D13", b: "bb:b5" }, { id: "w2", a: "bb:c10", b: "oled:3" }] as WireInst[] };
  const view = Object.assign(Object.create(CircuitView.prototype), { doc, extra: [], selectedWires: new Set<string>(), selected: null, wireCacheKey: "", wireGeometryCache: [], wireCrossings: [], showCrossings: false, mounted: true, partMarkup: new Map(),
    world: { classList: { add() {}, remove() {} }, children: [], replaceChildren() {} }, root: { querySelector: () => ({ textContent: "" }) }, applyView() {}, renderProps() {}, renderText() {} });
  view.pins = doc.parts.flatMap(p => { const d = view.def(p); return d.pins.map((q: never) => { const [x, y] = pinWorld(d, p, q); return { key: `${p.id}:${(q as { id: string }).id}`, x, y }; }); });
  view.nets = buildNets(doc, view.definitions);
  view.render();
  const html = fragment.innerHTML, at = (s: string) => { const i = html.indexOf(s); assert.ok(i >= 0, s); return i; };
  for (const carrier of ['data-part="U1"', 'data-part="bb"']) assert.ok(at(carrier) < at('data-wire="w1"'));
  for (const raised of ['data-part="D1"', 'data-part="oled"']) assert.ok(at('data-wire="w2"') < at(raised) && at(raised) < at('data-cap="w2"'));
  assert.ok(!html.includes('data-cap="w1"'));
  const g = view.wireGeometryCache.find((g: WireGeometry) => g.wire.id === "w1"), uno = view.wireBodies()[2];
  assert.equal(g.auto, true);
  const out = g.points.findIndex((p: Point) => p[1] < uno.y);
  assert.ok(out > 0 && g.points.slice(0, out).every((p: Point) => p[0] === g.points[0][0]), "the jumper leaves the UNO straight up from its header");
  for (let i = out + 1; i < g.points.length; i++) assert.ok(!crossesBody(g.points[i - 1], g.points[i], uno), "jumper crosses the UNO");
});

test("jumpers around a display keep separate parallel lanes in a narrow gap and never run behind it", () => {
  const board: Body = { x: 0, y: 19.5, w: 27, h: 21 }, display: Body = { x: 10.85, y: 2, w: 31.5, h: 14.2 };
  const runs = [0, 1, 2, 3, 4].map(i => ({ wire: { id: `w${i}`, a: `u:${i}`, b: `l:${i}` } as WireInst, a: [13 + 2 * i, 20.5] as Point, b: [17 + 2 * i, 3] as Point }));
  const { geometry, lanes } = routeWires(runs, [board, display]);
  assert.equal(new Set(lanes.values()).size, runs.length);
  for (const g of geometry) {
    assert.equal(g.auto, true);
    const first = g.points.findIndex(p => p[1] < board.y), last = g.points.length - 3;
    for (let i = first + 1; i <= last; i++) for (const body of [board, display]) assert.ok(!crossesBody(g.points[i - 1], g.points[i], body), `${g.wire.id} runs behind a body`);
  }
  for (let i = 0; i < geometry.length; i++) for (let j = i + 1; j < geometry.length; j++) {
    const p = geometry[i].points, q = geometry[j].points;
    for (let k = 1; k < p.length; k++) for (let l = 1; l < q.length; l++) if ([0, 1].some(axis => [p[k - 1], p[k], q[l - 1], q[l]].every(v => v[axis] === p[k][axis])))
      assert.equal(overlap(p[k - 1], p[k], q[l - 1], q[l]), false, `${i}/${j}`);
  }
  assert.deepEqual(routeWires(runs, [board, display]), { geometry, lanes });
});

test("lane search stays bounded for large circuits", () => {
  const board: Body = { x: 0, y: 0, w: 60, h: 10 }, module: Body = { x: 0, y: 14, w: 60, h: 10 };
  for (const count of [48, 2000]) {
    const runs = Array.from({ length: count }, (_, i) => ({ wire: { id: `w${i}`, a: `a${i}`, b: `b${i}` } as WireInst, a: [1 + i % 58, 1] as Point, b: [1 + i * 7 % 58, 23] as Point }));
    const start = performance.now(); assert.equal(routeWires(runs, [board, module]).geometry.length, count);
    assert.ok(performance.now() - start < 3000, `${count} jumpers`);
  }
});

test("crowded crossings stay flat, and halos cover isolated crossings only", () => {
  const over = shape("over", [[0, 0], [20, 0]], 1), at = (x: number) => shape(`v${x}`, [[x, -5], [x, 5]]);
  const crossings = findCrossings([over, at(4), at(10), at(10.35), at(16)]);
  assert.equal(crossings.filter(c => c.crowded).length, 2);
  assert.equal((wirePath(over, crossings).match(/A/g) ?? []).length, 2);
  assert.deepEqual([...haloPath(over, crossings).matchAll(/M([\d.]+)/g)].map(m => Number(m[1])), [33, 153]);
  const bend = shape("bend", [[0, 0], [5, 0], [5, 5]], 1), near = findCrossings([bend, shape("v", [[4.8, -5], [4.8, 5]])]);
  assert.equal(near.length, 1); assert.doesNotMatch(wirePath(bend, near), /A/);
});

test("the LCD obstructs jumpers with its drawn outline in every rotation", () => {
  for (const [rot, w, h] of [[0, 31.5, 14.17], [90, 14.17, 31.5], [180, 31.5, 14.17]] as const) {
    const doc = { ...emptyCircuit(), parts: [{ id: "l", type: "lcd-16x2", x: 20, y: 20, rot }] };
    const view = Object.assign(Object.create(CircuitView.prototype), { doc, extra: [] }), [box] = view.wireBodies();
    assert.ok(Math.abs(box.w - w) < 0.01 && Math.abs(box.h - h) < 0.01, `${rot}`);
    const def = view.def(doc.parts[0]);
    for (const pin of def.pins) { const [x, y] = pinWorld(def, doc.parts[0], pin); assert.ok(x > box.x && x < box.x + box.w && y > box.y && y < box.y + box.h); }
    assert.equal(view.routeObstacles()[0].w, box.w);
  }
});

test("jumpers that go around parts use right angles only", () => {
  const bodies: Body[] = [{ x: 0, y: 19.5, w: 27, h: 21 }, { x: 10.85, y: 2, w: 31.5, h: 14.2 }, { x: 37.5, y: 21.5, w: 3, h: 3 }];
  const pins: [Point, Point][] = [[[17, 39.5], [14, 3]], [[39, 23], [16, 3]], [[17, 39.5], [29, 3]], [[16, 39.5], [40, 23]], [[42, 28], [28, 3]], [[24, 20.5], [27, 3]]];
  for (const [a, b] of pins) for (const clearance of [0.6, 1.3, 2.7]) {
    const path = [a, ...avoidBodies(a, b, bodies, clearance), b];
    for (let i = 1; i < path.length; i++) {
      const dx = Math.abs(path[i][0] - path[i - 1][0]), dy = Math.abs(path[i][1] - path[i - 1][1]);
      assert.ok(Math.min(dx, dy) < 0.05, `${a} to ${b} at ${clearance}: ${path[i - 1]} to ${path[i]}`);
      if (i > 1 && i < path.length - 1) for (const body of bodies) assert.ok(!crossesBody(path[i - 1], path[i], body));
    }
  }
});

test("a wire that crosses a tight row passes over the whole row, and the stack order still wins", () => {
  const row = [0, 1, 2, 3].map(i => shape(`r${i}`, [[0, i * 0.35], [20, i * 0.35]])), single = shape("single", [[10, -5], [10, 6]]);
  for (const geometry of [[single, ...row], [...row, single]]) {
    const crossings = findCrossings(geometry); assert.equal(crossings.length, 4);
    assert.ok(crossings.every(c => c.over === "single" && c.crowded));
    assert.equal((bridgePath(single, crossings).match(/M/g) ?? []).length, 1); assert.equal(haloPath(single, crossings), "");
  }
  const pair = [shape("p0", [[10, -5], [10, 6]]), shape("p1", [[10.35, -5], [10.35, 6]])];
  assert.ok(findCrossings([...pair, ...row]).every(c => c.over.startsWith("p")));
  row[1].wire.z = 1;
  assert.deepEqual(findCrossings([single, ...row]).filter(c => c.over !== "single").map(c => c.over), ["r1"]);
  const beside = shape("beside", [[0, 0.4], [9, 0.4]]);
  assert.doesNotMatch(wirePath(single, findCrossings([shape("r", [[0, 0], [20, 0]]), beside, shape("single", [[8.8, -5], [8.8, 0.2], [8.8, 0.3]])]).filter(c => c.over === "single")), /A/);
});
