import { test } from "node:test";
import assert from "node:assert/strict";
import { applyGroup, copyParts, pasteParts, previewGroup, removeParts } from "../../src/circuit/group.ts";
import { assemblyIndex } from "../../src/circuit/breadboard.ts";
import { partDef, type PartDef } from "../../src/circuit/catalog.ts";
import { CIRCUIT_LIMITS, emptyCircuit, pinWorld, readCircuit, sizeOf, type CircuitDoc, type PartInst } from "../../src/circuit/model.ts";
import { buildNets } from "../../src/circuit/nets.ts";
import { CircuitView } from "../../src/ui/circuit-view.ts";

const box = (p: PartInst, d: PartDef) => { const [w, h] = sizeOf(d, p.rot); return { x: p.x - .5, y: p.y - .5, w, h }; };
const doc = (value: Partial<CircuitDoc>): CircuitDoc => ({ ...emptyCircuit(), ...value });
const part = (d: CircuitDoc, id: string) => d.parts.find(p => p.id === id)!;

/** Two resistors seated on a half breadboard, with a wire between their free strips. */
function bench(): CircuitDoc {
  const d = doc({ parts: [{ id: "bb1", type: "breadboard-half", x: 0, y: 0 }] });
  const hole = (id: string) => pinWorld(partDef("breadboard-half")!, part(d, "bb1"), partDef("breadboard-half")!.pins.find(p => p.id === id)!);
  const def = partDef("resistor")!;
  for (const [id, at] of [["R1", "b3"], ["R2", "c15"]] as const) {
    const [x, y] = hole(at), [px, py] = pinWorld(def, { id, type: "resistor", x: 0, y: 0 }, def.pins[0]);
    d.parts.push({ id, type: "resistor", x: x - px, y: y - py });
  }
  return d;
}

test("a group moves by one offset, with the bends of the wires inside it", () => {
  const d = doc({
    parts: [{ id: "R1", type: "resistor", x: 0, y: 0 }, { id: "R2", type: "resistor", x: 0, y: 5 }, { id: "D1", type: "led", x: 20, y: 0 }],
    wires: [{ id: "w1", a: "R1:2", b: "R2:1", route: [[8, 3]] }, { id: "w2", a: "R2:2", b: "D1:A", route: [[15, 3]] }],
  });
  const move = previewGroup(d, new Set(["R1", "R2"]), 4, -2);
  assert.deepEqual(part(d, "R1"), { id: "R1", type: "resistor", x: 0, y: 0 }, "the preview changes nothing");
  applyGroup(d, move);
  assert.deepEqual(d.parts.map(p => [p.x, p.y]), [[4, -2], [4, 3], [20, 0]]);
  assert.deepEqual(d.wires.map(w => w.route), [[[12, 1]], [[15, 3]]]);
});

test("a group stops at the document limit as a whole", () => {
  const d = doc({ parts: [{ id: "R1", type: "resistor", x: CIRCUIT_LIMITS.max - 3, y: 0 }, { id: "R2", type: "resistor", x: 0, y: 0 }] });
  applyGroup(d, previewGroup(d, new Set(["R1", "R2"]), 10, 0));
  assert.deepEqual(d.parts.map(p => p.x), [CIRCUIT_LIMITS.max, 3]);
  assert.equal(readCircuit(d).parts.length, 2);
});

test("a breadboard moved with its parts keeps every contact", () => {
  const d = bench(), seated = () => [...buildNets(d).seated].sort();
  const before = seated();
  assert.equal(before.length, 4);
  const move = previewGroup(d, new Set(["bb1", "R1", "R2"]), 7, 9);
  assert.ok(move.valid); applyGroup(d, move);
  assert.deepEqual(seated(), before);
});

test("a group move is refused when any member reaches an occupied hole", () => {
  const d = bench();
  d.parts.push({ ...part(d, "R1"), id: "R3", x: part(d, "R1").x + 1, y: part(d, "R1").y + 2 });
  const move = previewGroup(d, new Set(["R1", "R2"]), 1, 2);
  assert.equal(move.valid, false);
  assert.ok(move.problems.includes("Occupied hole"));
});

test("retained contacts of migrated boards survive only when part and board move together", () => {
  const make = () => ({ ...bench(), legacySeating: { "R1:1": "bb1:a1" } as Record<string, string | null> });
  const together = make(); applyGroup(together, previewGroup(together, new Set(["bb1", "R1"]), 2, 0));
  assert.deepEqual(together.legacySeating, { "R1:1": "bb1:a1" });
  const apart: CircuitDoc = make(); applyGroup(apart, previewGroup(apart, new Set(["R1", "R2"]), 2, 0));
  assert.equal(apart.legacySeating, undefined);
});

test("a copy takes new ids, inner wires, joints and sketches, but no damage or pressed state", () => {
  const d = doc({
    parts: [{ id: "U1", type: "arduino-uno-r3", x: 0, y: 0 }, { id: "SW1", type: "button", x: 40, y: 0, pressed: true }, { id: "pcb1", type: "perfboard", x: 0, y: 40 }],
    firmware: { U1: ":00000001FF" }, code: { U1: { lang: "ino", text: "void setup(){}" } },
  });
  d.joints.push({ at: `pcb1:${partDef("perfboard")!.pins[0].id}`, quality: "good" });
  const [a, b] = partDef("arduino-uno-r3")!.pins;
  d.parts.push({ id: "R1", type: "resistor", x: 50, y: 20 });
  d.wires.push({ id: "w1", a: `U1:${a.id}`, b: "R1:1" }, { id: "w2", a: `U1:${b.id}`, b: "R1:2" });
  d.damage = { R1: { kind: "open", cause: "resistor", measured: 1, limit: .25, unit: "W" } };
  const original = structuredClone(d), ids = pasteParts(d, copyParts(d, new Set(d.parts.map(p => p.id))), [], box);
  assert.equal(ids.length, original.parts.length);
  assert.ok(ids.includes("U2") && ids.includes("R2"));
  assert.deepEqual(d.wires.slice(2).map(w => [w.id, w.a, w.b]), [["w3", `U2:${a.id}`, "R2:1"], ["w4", `U2:${b.id}`, "R2:2"]]);
  assert.equal(d.joints.length, original.joints.length * 2);
  assert.equal(d.firmware!.U2, ":00000001FF"); assert.equal(d.code!.U2.text, "void setup(){}");
  assert.deepEqual(d.damage, original.damage);
  assert.ok(d.parts.filter(p => ids.includes(p.id)).every(p => !p.pressed));
  assert.deepEqual(d.parts.slice(0, original.parts.length), original.parts);
  const saved = readCircuit(d);
  assert.deepEqual([saved.parts.length, saved.wires.length, saved.joints.length], [d.parts.length, d.wires.length, d.joints.length]);
});

test("wires that leave the copied group are not copied", () => {
  const d = doc({ parts: [{ id: "R1", type: "resistor", x: 0, y: 0 }, { id: "R2", type: "resistor", x: 0, y: 5 }], wires: [{ id: "w1", a: "R1:1", b: "R2:1" }] });
  assert.deepEqual(pasteParts(d, copyParts(d, new Set(["R1"])), [], box), ["R3"]);
  assert.equal(d.wires.length, 1);
});

test("copies on a breadboard use free strips, so no existing net gains a pin", () => {
  const d = bench(), clip = copyParts(d, new Set(["R1", "R2"]));
  for (let i = 0; i < 6; i++) {
    const strips = new Set([...assemblyIndex(d).occupied.keys()].flatMap(k => assemblyIndex(d).holes.get(k)!.strip));
    const ids = pasteParts(d, clip, [], box), nets = buildNets(d);
    for (const [pin, hole] of nets.seated) if (ids.includes(pin.split(":")[0])) assert.ok(!strips.has(hole), `${pin} shares ${hole}`);
  }
  const boxes = d.parts.slice(1).map(p => box(p, partDef(p.type)!));
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) assert.ok(a.x >= b.x + b.w || b.x >= a.x + a.w || a.y >= b.y + b.h || b.y >= a.y + a.h, "copies overlap");
});

test("a copied breadboard keeps its parts seated on the new board", () => {
  const d = bench(), ids = pasteParts(d, copyParts(d, new Set(["bb1", "R1", "R2"])), [], box);
  assert.deepEqual(ids, ["bb2", "R3", "R4"]);
  const holes = (board: string, a: string, b: string) => [...buildNets(d).seated].filter(([pin]) => pin.startsWith(a) || pin.startsWith(b)).map(([, hole]) => hole.replace(`${board}:`, ""));
  assert.deepEqual(holes("bb2", "R3", "R4"), holes("bb1", "R1", "R2"));
});

test("a copy beyond the document limits is refused and changes nothing", () => {
  const d = doc({ parts: Array.from({ length: CIRCUIT_LIMITS.parts }, (_, i) => ({ id: `R${i + 1}`, type: "resistor", x: 0, y: 0 })) });
  assert.throws(() => pasteParts(d, copyParts(d, new Set(["R1"])), [], box), /document limits/);
  assert.equal(d.parts.length, CIRCUIT_LIMITS.parts);
});

test("removing a group drops its wires, joints and sketches", () => {
  const [a] = partDef("arduino-uno-r3")!.pins;
  const d = doc({
    parts: [{ id: "U1", type: "arduino-uno-r3", x: 0, y: 0 }, { id: "R1", type: "resistor", x: 40, y: 0 }, { id: "R2", type: "resistor", x: 40, y: 5 }, { id: "R3", type: "resistor", x: 40, y: 9 }],
    wires: [{ id: "w1", a: `U1:${a.id}`, b: "R2:1" }, { id: "w2", a: "R2:2", b: "R3:1" }], firmware: { U1: ":00000001FF" },
  });
  removeParts(d, new Set(["U1", "R1"]));
  assert.deepEqual([d.parts.map(p => p.id), d.wires.map(w => w.id), d.firmware], [["R2", "R3"], ["w2"], {}]);
});

const editor = (d: CircuitDoc, selected: string | null, parts: string[] = [], wires: string[] = []) => Object.assign(Object.create(CircuitView.prototype), {
  doc: d, extra: [], selected, selectedParts: new Set(parts), selectedWires: new Set(wires), uploadGeneration: new Map(), clipboard: null, undo: [] as string[],
  snapshot() { this.undo.push(JSON.stringify(this.doc)); }, changed() {}, assemblyMessage() {},
});

test("deleting and duplicating act on the whole selection in one undo step", () => {
  const d = doc({ parts: ["R1", "R2", "R3"].map((id, i) => ({ id, type: "resistor", x: 0, y: i * 5 })), wires: [{ id: "w1", a: "R1:1", b: "R2:1" }, { id: "w2", a: "R2:2", b: "R3:1" }, { id: "w3", a: "R1:2", b: "R3:2" }] });
  const view = editor(structuredClone(d), "R2", ["R1", "R2", "gone"]);
  view.duplicateSelection();
  assert.equal(view.undo.length, 1);
  assert.deepEqual([...view.selectedParts], ["R4", "R5"]);
  view.removeSelection();
  assert.equal(view.undo.length, 2);
  assert.deepEqual(view.doc, d);
  assert.equal(view.selected, null);
  const wires = editor(structuredClone(d), "w2", [], ["w1", "w2"]);
  wires.removeSelection();
  assert.deepEqual([wires.doc.parts.length, wires.doc.wires.map((w: { id: string }) => w.id)], [3, ["w3"]]);
});
