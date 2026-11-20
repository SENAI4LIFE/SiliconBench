import test from "node:test";
import assert from "node:assert/strict";
import { assemblyChecks, assemblyIndex, autoArrange, connectRails, isDip, KIT_COLOURS, KIT_LENGTHS, makeBreadboardJumper, previewSeating, railGroups, sameConnections, snapHole } from "../src/circuit/breadboard.ts";
import { partDef, type PartDef } from "../src/circuit/catalog.ts";
import { emptyCircuit, pinKey, pinWorld, readCircuit, sizeOf, type CircuitDoc, type PartInst } from "../src/circuit/model.ts";
import { buildNets } from "../src/circuit/nets.ts";
import { findCrossings, tidyWires, wireGeometry, wirePath } from "../src/circuit/wire-routing.ts";
import { solveDC } from "../src/circuit/dc.ts";
import { EditorSurface } from "./ui-surface.ts";
import { CircuitView, drawRailVoltages } from "../src/ui/circuit-view.ts";
import { t, translationIn } from "../src/ui/i18n.ts";

const board = (): CircuitDoc => ({ ...emptyCircuit(), parts: [{ id: "bb", type: "breadboard-half", x: 0, y: 0 }] });
const resistor = (id: string, x: number, y: number): PartInst => ({ id, type: "resistor", x, y });
const terminals = (doc: CircuitDoc) => doc.parts.flatMap(p => { const d = partDef(p.type, doc.customParts)!; return d.role === "breadboard" ? [] : d.pins.map(q => pinKey(p.id, q.id)); });

test("seating snaps pins, identifies strips and rejects collisions and off-board pins", () => {
  const doc = board(), def = partDef("resistor")!;
  let seat = previewSeating(assemblyIndex(doc), def, resistor("r", 2.2, 5.1));
  assert.equal(seat.valid, true); assert.equal(seat.part.x, 2); assert.equal(seat.part.y, 5);
  assert.equal(seat.pins[0].hole?.id, "b1"); assert.deepEqual(seat.pins[0].hole?.strip, ["bb:a1", "bb:b1", "bb:c1", "bb:d1", "bb:e1"]);
  doc.parts.push(seat.part);
  assert.ok(previewSeating(assemblyIndex(doc), def, resistor("s", 2, 5)).problems.includes("Occupied hole"));
  assert.ok(previewSeating(assemblyIndex(doc), def, resistor("s", 31, 5)).problems.includes("Pin off board"));
  assert.equal(previewSeating(assemblyIndex(doc, [], new Set(["r"])), def, seat.part).valid, true);
  doc.wires.push({ id: "w", a: "bb:b10", b: "bb:b12" });
  assert.equal(previewSeating(assemblyIndex(doc), def, resistor("s", 11, 5)).valid, false);
});

test("DIP seating requires opposite sides of the channel; rotated boards work", () => {
  const doc = board(), def = partDef("74hc00")!;
  assert.equal(isDip(def), true);
  const good = previewSeating(assemblyIndex(doc), def, { id: "u", type: def.type, x: 2, y: 8 });
  assert.equal(good.valid, true); assert.equal(good.pins[0].hole?.id, "f1");
  const bad = previewSeating(assemblyIndex(doc), def, { id: "u", type: def.type, x: 2, y: 4 });
  assert.ok(bad.problems.includes("DIP must straddle the centre channel"));
  doc.parts[0] = { ...doc.parts[0], x: 50, y: 50, rot: 90 };
  const index = assemblyIndex(doc), f1 = index.holes.get("bb:f1")!.point;
  const local = pinWorld(def, { id: "u", type: def.type, x: 0, y: 0, rot: 90 }, def.pins[0]);
  assert.equal(previewSeating(index, def, { id: "u", type: def.type, rot: 90, x: f1[0] - local[0], y: f1[1] - local[1] }).valid, true);
});

test("perfboards use their actual isolated pads or copper strips", () => {
  for (const type of ["perfboard", "stripboard"]) {
    const doc: CircuitDoc = { ...emptyCircuit(), parts: [{ id: "pcb", type, x: 0, y: 0 }] }, index = assemblyIndex(doc);
    const seat = previewSeating(index, partDef("resistor")!, resistor("r", 1, 1));
    assert.equal(seat.valid, true); assert.equal(seat.pins[0].hole?.strip.length, type === "perfboard" ? 1 : 30);
  }
});

test("rigid jumpers snap to free holes, reject occupied and off-board endpoints, and retain bent legs", () => {
  const doc = board(), index = assemblyIndex(doc);
  assert.equal(snapHole(index, 2.2, 4.1)?.key, "bb:a1");
  const wire = makeBreadboardJumper(doc, "bb:a1", "bb:a3"); doc.wires.push(wire);
  assert.equal(wire.style, "breadboard"); assert.equal(snapHole(assemblyIndex(doc), 2, 4), undefined);
  assert.throws(() => makeBreadboardJumper(doc, "bb:a1", "bb:a4"), /Occupied/);
  assert.throws(() => makeBreadboardJumper(doc, "bb:a2", "bb:a99"), /same board/);
  assert.throws(() => makeBreadboardJumper(doc, "bb:a2", "bb:b3"), /row or column/);
  doc.parts.push(resistor("r", 3, 5));
  assert.throws(() => makeBreadboardJumper(doc, "bb:b2", "bb:b4"), /Occupied/);
  const g = wireGeometry(wire, [2, 4], [4, 4]); assert.equal(g.points.length, 4); assert.deepEqual(g.points[0], [2, 4]); assert.deepEqual(g.points.at(-1), [4, 4]);
  assert.equal((wirePath(g).match(/L/g) ?? []).length, 3); assert.doesNotMatch(wirePath(g), /Q/);
  assert.deepEqual(tidyWires([wire], new Map([[wire.a, [2, 4]], [wire.b, [4, 4]]])), [wire]);
  assert.deepEqual(readCircuit(doc).wires, doc.wires);
  assert.deepEqual(KIT_LENGTHS, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 30, 40, 50]);
  assert.equal(KIT_COLOURS.length, KIT_LENGTHS.length);
});

test("auto-arrange is deterministic, uses adjacent strips, and preserves every component net", () => {
  const doc = board();
  doc.parts.push(resistor("r2", 20, 5), resistor("r1", 10, 5), { id: "u", type: "74hc00", x: 15, y: 8 }, { id: "supply", type: "arduino-uno-r3", x: 90, y: 0 });
  doc.wires.push({ id: "w1", a: "bb:a9", b: "supply:5V", style: "orthogonal", route: [[60, 5]] }, { id: "w2", a: "bb:a13", b: "bb:a19" });
  const before = JSON.stringify(doc), ids = new Set(["r1", "r2", "u"]), arranged = autoArrange(doc, "bb", ids);
  assert.equal(JSON.stringify(doc), before);
  assert.deepEqual(autoArrange(doc, "bb", new Set(["u", "r2", "r1"])), arranged);
  assert.equal(sameConnections(doc, arranged, terminals(doc)), true);
  const index = assemblyIndex(arranged), nets = buildNets(arranged);
  for (const id of ["r1", "r2"]) {
    const [a, b] = ["1", "2"].map(pin => index.holes.get(nets.seated.get(`${id}:${pin}`)!)!);
    assert.equal(Math.abs(a.point[0] - b.point[0]), 1); assert.notEqual(a.strip[0], b.strip[0]);
  }
  assert.equal(arranged.wires.find(w => w.id === "w1")?.b, "supply:5V");
  const old = buildNets(doc), after = buildNets(arranged);
  assert.equal(old.net("r1:1"), old.net("supply:5V")); assert.equal(after.net("r1:1"), after.net("supply:5V"));
  assert.equal(index.occupied.size, [...index.occupied.values()].filter(v => v.length === 1).length);
  const u = arranged.parts.find(p => p.id === "u")!;
  assert.equal(previewSeating(assemblyIndex(arranged, [], new Set(["u"])), partDef(u.type)!, u).valid, true);
  assert.equal(arranged.parts.find(p => p.id === "r1")!.x < arranged.parts.find(p => p.id === "r2")!.x, true);
  assert.equal(readCircuit(arranged).parts.find(p => p.id === "r1")?.leadSpan, 1);
});

test("auto-arrange retains shared strip connections to unselected parts and fails atomically when full", () => {
  const doc = board(); doc.parts.push(resistor("r", 12, 5), resistor("s", 12, 6));
  const arranged = autoArrange(doc, "bb", new Set(["r"]));
  assert.equal(sameConnections(doc, arranged, terminals(doc)), true);
  assert.deepEqual(arranged.parts.find(p => p.id === "s"), doc.parts[2]);
  assert.ok(arranged.wires.length > 0);
  const full = board(); full.parts.push({ id: "large", type: "arduino-uno-r3", x: 80, y: 0 });
  const before = JSON.stringify(full); assert.throws(() => autoArrange(full, "bb", new Set(["large"])), /No space/); assert.equal(JSON.stringify(full), before);
});

test("rail helpers connect matching polarities, skip existing links and honour split definitions", () => {
  const doc = board(), connected = connectRails(doc, "bb", "top-bottom"), nets = buildNets(connected);
  assert.equal(doc.wires.length, 0); assert.equal(connected.wires.length, 2);
  assert.equal(nets.net("bb:tp1"), nets.net("bb:bp1")); assert.equal(nets.net("bb:tn1"), nets.net("bb:bn1")); assert.notEqual(nets.net("bb:tp1"), nets.net("bb:tn1"));
  assert.deepEqual(connectRails(connected, "bb", "top-bottom"), connected);
  assert.deepEqual(connectRails(doc, "bb", "split"), doc);
  const def: PartDef = structuredClone(partDef("breadboard-half")!); def.type = "split-board";
  def.groups = def.groups!.flatMap(g => /^(tp|tn|bp|bn)/.test(g[0]) ? [g.slice(0, 12), g.slice(12)] : [g]);
  const split: CircuitDoc = { ...emptyCircuit(), parts: [{ id: "bb", type: def.type, x: 0, y: 0 }] };
  assert.equal(railGroups(assemblyIndex(split, [def]), "bb").length, 8);
  const joined = connectRails(split, "bb", "split", [def]), n = buildNets(joined, [def]);
  assert.equal(joined.wires.length, 4); assert.equal(n.net("bb:tp1"), n.net("bb:tp29")); assert.notEqual(n.net("bb:tp1"), n.net("bb:bp1"));
  const vertical = connectRails(split, "bb", "top-bottom", [def]), vn = buildNets(vertical, [def]);
  assert.equal(vertical.wires.length, 4); assert.equal(vn.net("bb:tp1"), vn.net("bb:bp1")); assert.equal(vn.net("bb:tp29"), vn.net("bb:bp29"));
  assert.notEqual(vn.net("bb:tp1"), vn.net("bb:tp29"));
  assert.ok(joined.wires.every(w => w.style === "breadboard" && w.color === (/^.p/.test(w.a.split(":")[1]) ? "#d93636" : "#1f2937")));
});

test("assembly checks identify supply shorts, same-strip leads, floating pins, unused wires, collisions and crossings", () => {
  const doc = board(); doc.parts.push({ id: "u", type: "arduino-uno-r3", x: 90, y: 0 }, { id: "r", type: "resistor", x: 2, y: 4, rot: 90 }, resistor("f", 30, 30), { id: "led", type: "led", x: 4, y: 3 });
  doc.wires.push({ id: "s1", a: "u:5V", b: "bb:a10" }, { id: "s2", a: "u:3V3", b: "bb:b10" }, { id: "unused", a: "bb:c2", b: "bb:d2", style: "breadboard" }, { id: "over", a: "bb:b1", b: "bb:b5", style: "breadboard" }, { id: "cross", a: "bb:tp3", b: "bb:bn3", style: "straight" });
  const checks = assemblyChecks(doc), kinds = new Set(checks.map(c => c.kind));
  for (const kind of ["Shorted supplies", "Both leads in one strip", "Unused jumper", "Jumper over occupied holes", "Crossings"]) assert.ok(kinds.has(kind), kind);
  doc.wires.push({ id: "collision", a: "bb:a1", b: "bb:a2" });
  assert.ok(assemblyChecks(doc).some(c => c.kind === "Occupied hole"));
  assert.ok(checks.every(c => doc.parts.some(p => p.id === c.item) || doc.wires.some(w => w.id === c.item)));
});

test("hole indexing is cached for previews and supports migrated seating", () => {
  const doc = board(); doc.parts.push(resistor("r", 50, 50)); doc.legacySeating = { "r:1": "bb:a1", "r:2": null };
  const index = assemblyIndex(doc); assert.deepEqual(index.occupied.get("bb:a1"), ["r:1"]);
  const start = performance.now(); for (let i = 0; i < 10000; i++) previewSeating(index, partDef("74hc00")!, { id: "u", type: "74hc00", x: 2, y: 8 });
  assert.ok(performance.now() - start < 3000);
});

test("toolbar auto-arrange and rail helpers each create one undo step", () => {
  class Node {
    hidden = true; value = "bb"; textContent = ""; nodes = new Map<string, Node>(); onclick?: () => void;
    querySelector(s: string) { if (!this.nodes.has(s)) this.nodes.set(s, new Node()); return this.nodes.get(s)!; }
    querySelectorAll() { return []; } setAttribute() {} addEventListener() {} dataset = {}; innerHTML = "";
  }
  const root = new Node(), doc = board(); doc.parts.push(resistor("r", 10, 5));
  const view = Object.assign(Object.create(CircuitView.prototype), { root, doc, extra: [], selected: "r", selectedParts: new Set(["r"]), selectedWires: new Set(), undo: [], redo: ["stale"], tool: "select", overlay: root, bench: {}, wireLibrary() {}, cancelGesture() {}, changed() {}, wireEndpoints() { return new Map(); } });
  const observer = globalThis.ResizeObserver; globalThis.ResizeObserver = class { observe() {} } as unknown as typeof ResizeObserver;
  try { view.wire(); } finally { globalThis.ResizeObserver = observer; }
  root.querySelector("[data-act=arrange]").onclick!(); assert.equal(view.undo.length, 1); assert.equal(view.redo.length, 0); assert.equal(view.doc.parts[1].leadSpan, 1);
  root.querySelector("[data-rail-mode]").value = "top-bottom"; root.querySelector("[data-act=rails]").onclick!(); assert.equal(view.undo.length, 2); assert.equal(view.doc.wires.length, 2);
});

test("new assembly labels have Portuguese translations", () => {
  for (const text of ["Breadboard jumper", "Auto-arrange on breadboard", "Connect rails", "Assembly checks", "Occupied hole", "DIP must straddle the centre channel", "Strip", "Inserted", "Breadboard assembly", "Hole ID", "Inspect hole", "Jumper end hole", "Place breadboard jumper", "Hole not found", "Floating inputs", "Floating pins", "{part}: {count} floating inputs ({pins})", "{part}: {count} floating pins ({pins})", "Error", "Warning", "Information"]) assert.notEqual(translationIn(text, "pt"), text, text);
});

test("arrangement follows board rotation and preserves connections to physical power rails", () => {
  for (const rot of [0, 90, 180, 270] as const) {
    const doc = board(); Object.assign(doc.parts[0], { x: 45.25, y: 50.5, rot });
    doc.parts.push(resistor("r", 100, 80), { id: "u", type: "74hc00", x: 100, y: 100 });
    doc.wires.push({ id: "rail", a: "r:1", b: "bb:tp1" }, { id: "link", a: "bb:tp2", b: "bb:bp2", style: "breadboard" });
    const arranged = autoArrange(doc, "bb", new Set(["u", "r"])), before = buildNets(doc), after = buildNets(arranged);
    const keys = [...terminals(doc), "bb:tp1", "bb:tn1", "bb:bp1", "bb:bn1"];
    assert.equal(sameConnections(doc, arranged, keys), true);
    assert.equal(after.net("r:1"), after.net("bb:tp1")); assert.equal(before.net("r:1"), before.net("bb:tp1"));
    assert.equal(arranged.wires.find(w => w.id === "link")!.a, "bb:tp2");
    for (const id of ["r", "u"]) {
      const part = arranged.parts.find(p => p.id === id)!;
      assert.equal(previewSeating(assemblyIndex(arranged, [], new Set([id])), partDef(part.type)!, part).valid, true);
    }
    assert.ok(!assemblyChecks(arranged).some(c => c.kind === "Occupied hole"));
  }
});

test("arranging seated parts retains a rail jumper and its supply connection", () => {
  const doc = board(); doc.parts.push(resistor("r", 12, 5));
  doc.wires.push(makeBreadboardJumper(doc, "bb:tp11", "bb:a11"));
  const result = autoArrange(doc, "bb", new Set(["r"])), nets = buildNets(result);
  assert.equal(nets.net("r:1"), nets.net("bb:tp1"));
  assert.equal(result.wires[0].a, "bb:tp11");
  assert.equal(sameConnections(doc, result, [...terminals(doc), "bb:tp1", "bb:tn1"]), true);
});

test("checks select colliding wires and distinguish dangling jumpers from useful rail links", () => {
  const doc = board(); doc.parts.push(resistor("r", 12, 5));
  doc.wires.push({ id: "dangling", a: "bb:a11", b: "bb:a20" }, { id: "collision", a: "bb:a11", b: "bb:a21" });
  let checks = assemblyChecks(doc);
  assert.ok(checks.some(c => c.kind === "Occupied hole" && c.item === "dangling"));
  assert.ok(checks.some(c => c.kind === "Unused jumper" && c.item === "dangling"));
  const connected = connectRails(board(), "bb", "top-bottom");
  checks = assemblyChecks(connected); assert.ok(!checks.some(c => c.kind === "Unused jumper"));
});

test("rail helpers fail atomically when no aligned pair is free", () => {
  const doc = board(), index = assemblyIndex(doc);
  for (const group of railGroups(index, "bb")) for (const hole of group) doc.parts.push(resistor(`r${doc.parts.length}`, ...hole.point));
  const before = JSON.stringify(doc); assert.throws(() => connectRails(doc, "bb", "top-bottom"), /No free holes/); assert.equal(JSON.stringify(doc), before);
});

class AssemblySurface extends EditorSurface {
  value = ""; nodes = new Map<string, AssemblySurface>();
  onclick?: () => void;
  children: AssemblySurface[] = [];
  attributes = new Map<string, string>();
  querySelector(selector: string): AssemblySurface { if (!this.nodes.has(selector)) this.nodes.set(selector, new AssemblySurface()); return this.nodes.get(selector)!; }
  setAttribute(key = "", value = "") { this.attributes.set(key, value); }
  appendChild(child: AssemblySurface) { this.children.push(child); }
}

function assemblyEditor(doc: CircuitDoc) {
  const root = new AssemblySurface(), canvas = root.querySelector(".cv-canvas"), overlay = new AssemblySurface(), world = new AssemblySurface();
  const view = Object.assign(Object.create(CircuitView.prototype), { root, doc, extra: [], assembly: assemblyIndex(doc), overlay, world, svgEl: canvas,
    selected: null, selectedParts: new Set(), selectedWires: new Set(), undo: [], redo: ["stale"], tool: "select", wireStyle: "breadboard", wireColor: "#123456", kitColours: [...KIT_COLOURS],
    view: { x: 0, y: 0, k: 1 }, pins: [], tip: "", touchReleases: new Map(), bench: { interact() {} },
    wireLibrary() {}, render() {}, simulate() {}, persist() {}, showTip(_event: unknown, text: string) { this.tip = text; }, highlightNet() {},
    changed() { this.assembly = assemblyIndex(this.doc); }, rebuild() { this.assembly = assemblyIndex(this.doc); },
    queueMovement() {},
  });
  const refreshPins = () => { view.pins = view.doc.parts.flatMap((part: PartInst) => { const def = partDef(part.type)!; return def.pins.map(pin => { const [x, y] = pinWorld(def, part, pin); return { key: pinKey(part.id, pin.id), x, y, host: ["breadboard", "perfboard"].includes(def.role), label: pin.id }; }); }); };
  refreshPins(); root.querySelector("[data-assembly-board]").value = "bb";
  const previous = globalThis.ResizeObserver; globalThis.ResizeObserver = class { observe() {} } as unknown as typeof ResizeObserver;
  try { view.wire(); } finally { globalThis.ResizeObserver = previous; }
  return { view, root, canvas, overlay, refreshPins };
}

test("keyboard assembly controls inspect holes, honour picked kit colours and reject collisions without undo", () => {
  const doc = board(); doc.parts.push(resistor("r", 2, 5));
  const { view, root } = assemblyEditor(doc);
  root.querySelector("[data-hole-id]").value = "B1"; root.querySelector("[data-act=inspect-hole]").onclick!();
  assert.match(root.querySelector("[data-assembly-message]").textContent, /B1.*A1, B1, C1, D1, E1.*r:1/);
  root.querySelector("[data-hole-id]").value = "A2"; root.querySelector("[data-hole-end]").value = " A4 "; view.kitColours[KIT_LENGTHS.indexOf(2)] = "#abcdef";
  root.querySelector("[data-act=hole-jumper]").onclick!();
  assert.equal(doc.wires[0].color, "#abcdef"); assert.equal(doc.wires[0].style, "breadboard"); assert.equal(view.undo.length, 1); assert.equal(view.redo.length, 0);
  root.querySelector("[data-act=hole-jumper]").onclick!(); assert.equal(view.undo.length, 1); assert.equal(doc.wires.length, 1);
  assert.equal(root.querySelector("[data-assembly-message]").textContent, t("Occupied hole"));
  root.querySelector("[data-hole-id]").value = "A999"; root.querySelector("[data-act=inspect-hole]").onclick!();
  assert.equal(root.querySelector("[data-assembly-message]").textContent, t("Hole not found"));
});

test("hovering an occupied hole includes its strip and the inserted component", () => {
  const doc = board(); doc.parts.push(resistor("r", 2, 5));
  const { view, canvas } = assemblyEditor(doc);
  canvas.emit("pointermove", { pointerId: 1, clientX: 20, clientY: 50 });
  assert.match(view.tip, /B1.*A1, B1, C1, D1, E1.*r:1/);
});

test("native library drag previews strips and rejects an occupied drop without an undo step", context => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElementNS: () => new AssemblySurface() } });
  context.after(() => { if (previous) Object.defineProperty(globalThis, "document", previous); else Reflect.deleteProperty(globalThis, "document"); });
  const doc = board(); doc.parts.push(resistor("r", 2, 5));
  const { view, canvas, overlay } = assemblyEditor(doc), before = JSON.stringify(doc);
  view.draggingType = "resistor";
  const dataTransfer = { types: ["text/x-siliconbench-part"], getData: () => "resistor" };
  canvas.emit("dragover", { clientX: 21, clientY: 51, dataTransfer });
  assert.equal(view.seatingPreview.valid, false); assert.ok(overlay.children.length >= 10);
  assert.equal(view.seatingPreview.pins[0].hole.id, "b1");
  canvas.emit("drop", { clientX: 21, clientY: 51, dataTransfer });
  assert.equal(JSON.stringify(view.doc), before); assert.equal(view.undo.length, 0);
});

test("invalid part dragging restores the exact document and valid keyboard seating is undoable", context => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document"), css = Object.getOwnPropertyDescriptor(globalThis, "CSS");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElementNS: () => new AssemblySurface() } });
  Object.defineProperty(globalThis, "CSS", { configurable: true, value: { escape: (s: string) => s } });
  context.after(() => {
    if (previous) Object.defineProperty(globalThis, "document", previous); else Reflect.deleteProperty(globalThis, "document");
    if (css) Object.defineProperty(globalThis, "CSS", css); else Reflect.deleteProperty(globalThis, "CSS");
  });
  const doc = board(); doc.parts.push(resistor("r", 12, 5), resistor("s", 2, 5));
  const { view, canvas } = assemblyEditor(doc), part = new AssemblySurface(), before = JSON.stringify(doc); part.dataset.part = "r";
  canvas.closest = selector => selector === "[data-part]" ? part : null;
  canvas.emit("pointerdown", { pointerId: 1, clientX: 120, clientY: 50 });
  canvas.emit("pointermove", { pointerId: 1, clientX: 20, clientY: 50 });
  assert.equal(view.seatingPreview.valid, false);
  canvas.emit("pointerup", { pointerId: 1, clientX: 20, clientY: 50 });
  assert.equal(JSON.stringify(view.doc), before); assert.equal(view.undo.length, 0);
  canvas.emit("keydown", { key: "ArrowRight" });
  assert.equal(view.doc.parts[1].x, 13); assert.equal(view.undo.length, 1); assert.equal(view.redo.length, 0);
});

test("rail voltages are available from the DC solution on each connected segment", () => {
  const doc = connectRails(board(), "bb", "top-bottom"); doc.parts.push({ id: "s", type: "arduino-uno-r3", x: 100, y: 50 });
  doc.wires.push({ id: "positive", a: "s:5V", b: "bb:tp3" }, { id: "negative", a: "s:GND_5", b: "bb:tn4" });
  const nets = buildNets(doc), dc = solveDC(doc, nets);
  assert.ok(Math.abs(dc.nodeVoltages[nets.net("bb:bp1")]! - 5) < .001);
  assert.equal(dc.nodeVoltages[nets.net("bb:bn1")], 0);
});

test("floating checks ignore unused boards, modules and disconnected parts and group relevant pins", () => {
  const doc = board();
  doc.parts.push({ id: "U1", type: "arduino-uno-r3", x: 90, y: 0 }, { id: "IC1", type: "74hc08", x: 90, y: 40 },
    { id: "D1", type: "led", x: 90, y: 60 }, resistor("loose", 90, 70), { id: "looseIC", type: "74hc08", x: 90, y: 80 },
    { id: "module", type: "relay-module", x: 90, y: 90 });
  doc.wires.push({ id: "supply", a: "U1:5V", b: "IC1:14" }, { id: "input", a: "U1:GND_5", b: "IC1:1" },
    { id: "led", a: "U1:GND_5", b: "D1:K" }, { id: "module", a: "U1:D2", b: "module:3" });
  const checks = assemblyChecks(doc).filter(c => c.kind.startsWith("Floating"));
  assert.deepEqual(checks, [
    { kind: "Floating inputs", item: "IC1", detail: "2, 4, 5, 9, 10, 12, 13", pins: ["2", "4", "5", "9", "10", "12", "13"] },
    { kind: "Floating pins", item: "D1", detail: "A", pins: ["A"] },
  ]);
  for (const role of ["avr", "board", "esp32-devkitc", "fpga"] as const) {
    const def: PartDef = { ...partDef("arduino-uno-r3")!, type: `test-${role}`, role, category: "components" };
    const changed = structuredClone(doc); changed.customParts = [def]; changed.parts[1].type = def.type;
    assert.ok(!assemblyChecks(changed).some(c => c.item === "U1" && c.kind.startsWith("Floating")));
  }
});

test("floating inputs follow each supported logic table and custom truth tables", () => {
  const inputs: Record<string, string[]> = {
    "74hc08": ["1", "2", "4", "5", "9", "10", "12", "13"],
    "74hc04": ["1", "3", "5", "9", "11", "13"],
    "74hc02": ["2", "3", "5", "6", "8", "9", "11", "12"],
    "74hc74": ["1", "2", "3", "4", "10", "11", "12", "13"],
    "74hc138": ["1", "2", "3", "4", "5", "6"],
    "74hc161": ["1", "2", "3", "4", "5", "6", "7", "9", "10"],
    "74hc165": ["1", "2", "3", "4", "5", "6", "10", "11", "12", "13", "14", "15"],
    "74hc595": ["10", "11", "12", "13", "14"],
    "cd4511": ["1", "2", "3", "4", "5", "6", "7"],
  };
  for (const [type, pins] of Object.entries(inputs)) {
    const def = partDef(type)!, doc = emptyCircuit(); doc.parts.push({ id: "IC", type, x: 0, y: 0 }, { id: "u", type: "arduino-uno-r3", x: 90, y: 0 });
    doc.wires.push({ id: "power", a: "u:5V", b: `IC:${def.supply![0]}` });
    assert.deepEqual(assemblyChecks(doc).find(c => c.kind === "Floating inputs")?.pins, pins, type);
  }
  const def: PartDef = { type: "truth", name: "Truth", category: "components", role: "custom", w: 3, h: 2,
    pins: [{ id: "A", x: 0, y: 0 }, { id: "B", x: 1, y: 0 }, { id: "Y", x: 2, y: 0 }], truthTable: { inputs: ["A", "B"], outputs: ["Y"], rows: [] } };
  const doc = emptyCircuit(); doc.customParts = [def]; doc.parts.push({ id: "IC", type: "truth", x: 0, y: 0 }, { id: "u", type: "arduino-uno-r3", x: 90, y: 0 });
  doc.wires.push({ id: "in", a: "u:D2", b: "IC:A" });
  assert.deepEqual(assemblyChecks(doc).find(c => c.kind === "Floating inputs")?.pins, ["B"]);
});

function assertDisjointAssembly(doc: CircuitDoc) {
  const index = assemblyIndex(doc), parts = doc.parts.filter(p => !["breadboard", "perfboard"].includes(partDef(p.type)!.role));
  const box = (p: PartInst) => { const [w, h] = sizeOf(partDef(p.type)!, p.rot); return [p.x - .5, p.y - .5, p.x + w - .5, p.y + h - .5]; };
  const inside = (x: number, y: number, b: number[]) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];
  for (const [i, a] of parts.entries()) {
    const ab = box(a);
    for (const b of parts.slice(i + 1)) {
      const bb = box(b);
      assert.ok(ab[2] < bb[0] || bb[2] < ab[0] || ab[3] < bb[1] || bb[3] < ab[1], `${a.id}/${b.id} bodies`);
      for (const pin of partDef(b.type)!.pins) assert.ok(!inside(...pinWorld(partDef(b.type)!, b, pin), ab), `${a.id}/${b.id} leads`);
      for (const pin of partDef(a.type)!.pins) assert.ok(!inside(...pinWorld(partDef(a.type)!, a, pin), bb), `${b.id}/${a.id} leads`);
    }
    for (const wire of doc.wires) for (const end of [wire.a, wire.b]) {
      const hole = index.holes.get(end); if (hole) assert.ok(!inside(...hole.point, ab), `${a.id}/${end} wire end`);
    }
  }
  assert.ok([...index.occupied.values()].every(items => items.length === 1), "lead holes are disjoint");
}

test("screenshot arrangement keeps bodies, leads and existing wire ends disjoint", () => {
  for (const rot of [0, 90, 180, 270] as const) {
    const doc = board(); Object.assign(doc.parts[0], { x: 32, y: 32, rot });
    doc.parts.push({ id: "U1", type: "arduino-uno-r3", x: 0, y: 0 }, { id: "IC1", type: "74hc08", x: 100, y: 60 },
      { id: "D1", type: "led", x: 100, y: 70 }, resistor("R1", 100, 80), { id: "SW1", type: "button", x: 100, y: 90 });
    const index = assemblyIndex(doc), fixed = index.holes.get("bb:b15")!.point;
    doc.parts.push({ ...resistor("fixed", ...fixed), rot });
    doc.wires.push({ id: "power", a: "U1:5V", b: "R1:1" }, { id: "ground", a: "U1:GND_5", b: "D1:K" }, { id: "existing", a: "U1:D2", b: "bb:b20" });
    const ids = new Set(["IC1", "D1", "R1", "SW1"]), arranged = autoArrange(doc, "bb", ids);
    assertDisjointAssembly(arranged);
    assert.deepEqual(autoArrange(doc, "bb", ids), arranged);
    assert.equal(sameConnections(doc, arranged, terminals(doc)), true);
  }
});

test("rail links clear occupied intermediate holes, bodies and wires in separate columns", () => {
  for (const rot of [0, 90, 180, 270] as const) {
    const doc = board(); Object.assign(doc.parts[0], { x: 32, y: 32, rot });
    const index = assemblyIndex(doc), point = index.holes.get("bb:b1")!.point;
    doc.parts.push({ id: "SW", type: "button", x: point[0], y: point[1], rot });
    doc.wires.push({ id: "existing", a: "bb:c5", b: "bb:e8", style: "straight" });
    const connected = connectRails(doc, "bb", "top-bottom"), after = assemblyIndex(connected), links = connected.wires.slice(1);
    assert.equal(links.length, 2); assertDisjointAssembly(connected);
    const endpoints = new Map([...after.holes].map(([key, hole]) => [key, hole.point]));
    const geometry = connected.wires.map(w => wireGeometry(w, endpoints.get(w.a)!, endpoints.get(w.b)!));
    assert.deepEqual(findCrossings(geometry), []);
    for (const w of links) {
      assert.equal(w.style, "breadboard"); assert.equal(w.route, undefined);
      assert.equal(w.a.split(":")[1][1], w.b.split(":")[1][1]);
      assert.equal(w.color, w.a.split(":")[1][1] === "p" ? "#d93636" : "#1f2937");
      const a = after.holes.get(w.a)!, b = after.holes.get(w.b)!;
      assert.ok(a.rail && b.rail);
      assert.ok(Math.abs(a.point[0] - b.point[0]) < 1e-6 || Math.abs(a.point[1] - b.point[1]) < 1e-6);
    }
    assert.ok(!assemblyChecks(connected).some(c => c.kind === "Jumper over occupied holes" || c.kind === "Occupied hole"));
    assert.deepEqual(connectRails(connected, "bb", "top-bottom"), connected);
  }
});

test("rail voltage labels show only finite voltages outside the hole rows at a legible size", () => {
  for (const rot of [0, 90, 180, 270] as const) {
    const doc = board(); Object.assign(doc.parts[0], { x: 32, y: 32, rot });
    const index = assemblyIndex(doc);
    assert.equal(drawRailVoltages(index, () => null), "");
    assert.equal(drawRailVoltages(index, () => NaN), "");
    const markup = drawRailVoltages(index, key => key.includes(":tp") ? 5 : key.includes(":tn") ? 0 : undefined);
    assert.equal((markup.match(/<text /g) ?? []).length, 2);
    assert.match(markup, />\+ 5 V<\/text>/); assert.match(markup, />− 0 V<\/text>/);
    assert.match(markup, /font-size="11"/); assert.doesNotMatch(markup, /not modelled/);
    const [w, h] = sizeOf(partDef("breadboard-half")!, rot);
    for (const match of markup.matchAll(/translate\(([-\d.]+) ([-\d.]+)\)/g)) {
      const x = Number(match[1]) / 10, y = Number(match[2]) / 10;
      assert.ok(x < 31.5 || x > 32 + w - .5 || y < 31.5 || y > 32 + h - .5);
    }
  }
});

test("the complete screenshot sequence makes rigid rail links without collisions or duplicate undo steps", () => {
  const doc = board(); Object.assign(doc.parts[0], { x: 32, y: 2 });
  doc.parts.push({ id: "U1", type: "arduino-uno-r3", x: 0, y: 0 }, { id: "IC1", type: "74hc08", x: 100, y: 60 },
    { id: "D1", type: "led", x: 100, y: 70 }, resistor("R1", 100, 80), { id: "SW1", type: "button", x: 100, y: 90 });
  doc.wires.push({ id: "power", a: "U1:5V", b: "R1:1" }, { id: "ground", a: "U1:GND_5", b: "D1:K" });
  const { view, root } = assemblyEditor(doc);
  view.selectedParts = new Set(["IC1", "D1", "R1", "SW1"]);
  root.querySelector("[data-act=arrange]").onclick!(); assert.equal(view.undo.length, 1);
  assertDisjointAssembly(view.doc);
  root.querySelector("[data-rail-mode]").value = "top-bottom";
  root.querySelector("[data-act=rails]").onclick!(); assert.equal(view.undo.length, 2);
  assertDisjointAssembly(view.doc);
  assert.ok(view.doc.wires.slice(2).every((w: { style: string }) => w.style === "breadboard"));
  assert.ok(!assemblyChecks(view.doc).some(c => c.item === "U1" || c.kind === "Jumper over occupied holes"));
  const after = JSON.stringify(view.doc);
  root.querySelector("[data-act=rails]").onclick!(); assert.equal(view.undo.length, 2); assert.equal(JSON.stringify(view.doc), after);
});

test("assembly checks expose a count while collapsed, accessible rows, and Escape dismissal", () => {
  const doc = board(); doc.parts.push({ id: "U1", type: "arduino-uno-r3", x: 90, y: 0 }, { id: "D1", type: "led", x: 90, y: 40 });
  doc.wires.push({ id: "wire", a: "U1:GND_5", b: "D1:K" });
  const { view, root } = assemblyEditor(doc), panel = root.querySelector("[data-assembly-checks]"), button = root.querySelector("[data-act=checks]");
  panel.hidden = true; view.showAssemblyChecks();
  assert.equal(root.querySelector("[data-check-count]").textContent, "1"); assert.equal(panel.innerHTML, "");
  (button.onclick as unknown as (event: { currentTarget: AssemblySurface }) => void)({ currentTarget: button });
  assert.equal(panel.hidden, false); assert.equal(button.attributes.get("aria-expanded"), "true");
  assert.match(panel.innerHTML, /<ul/); assert.match(panel.innerHTML, /<li><button/); assert.match(panel.innerHTML, /role="img" aria-label=/);
  assert.ok(panel.innerHTML.includes(t("{part}: {count} floating pins ({pins})", { part: "D1", count: 1, pins: "A" })));
  const row = new AssemblySurface(); row.dataset.checkItem = "D1";
  Reflect.set(panel, "querySelectorAll", () => [row]); view.showAssemblyChecks(); row.onclick!();
  assert.equal(view.selected, "D1"); assert.equal(view.undo.length, 0);
  panel.emit("keydown", { key: "Escape" });
  assert.equal(panel.hidden, true); assert.equal(button.attributes.get("aria-expanded"), "false");
  const markup = view.template();
  assert.match(markup, /aria-controls="cv-assembly-checks"/);
  assert.match(markup, /data-assembly-checks[^>]*hidden[^>]*position:absolute[^>]*max-height:15rem;overflow:auto/);
});
