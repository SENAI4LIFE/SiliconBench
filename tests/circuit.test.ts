import { test } from "node:test";
import assert from "node:assert/strict";
import { CATALOG, fpgaTemplate, GPIO_HEADER } from "../src/circuit/catalog.ts";
import { emptyCircuit, pinWorld, readCircuit, type CircuitDoc } from "../src/circuit/model.ts";
import { buildNets } from "../src/circuit/nets.ts";
import { evaluate } from "../src/circuit/sim.ts";

const doc = (parts: CircuitDoc["parts"], wires: CircuitDoc["wires"] = [], joints: CircuitDoc["joints"] = []): CircuitDoc => ({ ...emptyCircuit(), parts, wires, joints });

test("catalog parts have unique pin ids and pins inside their outline", () => {
  for (const d of CATALOG) {
    const ids = new Set(d.pins.map((p) => p.id));
    assert.equal(ids.size, d.pins.length, d.type);
    for (const p of d.pins) assert.ok(p.x >= 0 && p.y >= 0 && p.x < d.w && p.y < d.h, `${d.type} ${p.id}`);
    for (const g of d.groups ?? []) for (const id of g) assert.ok(ids.has(id), `${d.type} group ${id}`);
  }
  assert.equal(GPIO_HEADER.filter((n) => n.startsWith("GPIO")).length, 36);
  assert.equal(CATALOG.find((d) => d.type === "breadboard-full")!.pins.length, 630 + 4 * 53);
});

test("breadboard columns join a-e but not across the gap", () => {
  const n = buildNets(doc([{ id: "bb", type: "breadboard-half", x: 0, y: 0 }]));
  assert.equal(n.net("bb:a1"), n.net("bb:e1"));
  assert.notEqual(n.net("bb:e1"), n.net("bb:f1"));
  assert.notEqual(n.net("bb:a1"), n.net("bb:a2"));
  assert.equal(n.net("bb:tp1"), n.net("bb:tp29"));
});

test("LED and resistor on a breadboard light from the rails", () => {
  const bb = CATALOG.find((d) => d.type === "breadboard-half")!;
  const at = (id: string) => pinWorld(bb, { id: "bb", type: bb.type, x: 0, y: 0 }, bb.pins.find((q) => q.id === id)!);
  const [rx, ry] = at("a3"), [lx, ly] = at("e7");
  const c = doc([
    { id: "bb", type: "breadboard-half", x: 0, y: 0 },
    { id: "r1", type: "resistor", x: rx, y: ry },
    { id: "d1", type: "led", x: lx, y: ly - 2 },
    { id: "u", type: "arduino-uno-r3", x: 0, y: 30 }
  ], [{ id: "w1", a: "u:5V", b: "bb:b3" }, { id: "w2", a: "bb:c8", b: "u:GND_5" }]);
  const s = evaluate(c, buildNets(c));
  assert.equal(s.leds.get("d1"), true);
  assert.deepEqual(s.warnings, []);
  c.parts[2] = { ...c.parts[2], rot: 180, x: lx - 1, y: ly };
  assert.equal(evaluate(c, buildNets(c)).leds.get("d1"), false, "reversed LED stays dark");
});

test("LED straight across the supply warns about the missing resistor", () => {
  const c = doc([{ id: "d1", type: "led", x: 0, y: 0 }, { id: "u", type: "arduino-uno-r3", x: 10, y: 10 }], [{ id: "w1", a: "u:5V", b: "d1:A" }, { id: "w2", a: "d1:K", b: "u:GND_6" }]);
  assert.deepEqual(evaluate(c, buildNets(c)).warnings, ["no-resistor:d1"]);
});

test("button with pull-up reads high until pressed, and shorts are reported", () => {
  const c = doc([
    { id: "u", type: "arduino-uno-r3", x: 0, y: 0 }, { id: "r", type: "resistor", x: 40, y: 0 }, { id: "b", type: "button", x: 50, y: 0 }
  ], [{ id: "w1", a: "u:5V", b: "r:1" }, { id: "w2", a: "r:2", b: "b:1" }, { id: "w3", a: "b:3", b: "u:GND_5" }, { id: "w4", a: "b:2", b: "u:D2" }]);
  assert.equal(evaluate(c, buildNets(c)).level("u:D2"), 1);
  c.parts[2].pressed = true;
  assert.equal(evaluate(c, buildNets(c)).level("u:D2"), 0);
  c.wires.push({ id: "w5", a: "u:5V", b: "u:GND_t" });
  assert.ok(evaluate(c, buildNets(c)).warnings.some((w) => w.startsWith("short:")));
});

test("perfboard holes connect only when soldered; cold joints stay open and long ones bridge", () => {
  const pb = CATALOG.find((d) => d.type === "perfboard")!;
  const hole = pb.pins.find((p) => p.id === "h2_2")!;
  const c = doc([{ id: "pb", type: "perfboard", x: 0, y: 0 }, { id: "d1", type: "led", x: hole.x, y: hole.y - 2 }, { id: "u", type: "arduino-uno-r3", x: 0, y: 40 }],
    [{ id: "w1", a: "u:5V", b: "pb:h2_2" }, { id: "w2", a: "d1:K", b: "u:GND_5" }]);
  let n = buildNets(c);
  assert.deepEqual(n.unsoldered.sort(), ["pb:h2_2", "pb:h2_3"]);
  assert.notEqual(n.net("d1:A"), n.net("u:5V"));
  c.joints.push({ at: "pb:h2_2", quality: "cold" });
  n = buildNets(c);
  assert.notEqual(n.net("d1:A"), n.net("u:5V"));
  c.joints[0].quality = "good";
  n = buildNets(c);
  assert.equal(n.net("d1:A"), n.net("u:5V"));
  c.joints.push({ at: "pb:h2_3", quality: "bridge", bridge: "pb:h2_2" });
  n = buildNets(c);
  assert.equal(n.net("d1:K"), n.net("d1:A"), "bridge shorts the LED");
});

test("FPGA template maps header pins to FPGA pins and the engine drives them", () => {
  const def = fpgaTemplate("DE board", { GPIO0: "PIN_T21" });
  const c = doc([{ id: "f", type: "fpga-board", x: 0, y: 0 }, { id: "d1", type: "led", x: 0, y: 20 }, { id: "r", type: "resistor", x: 0, y: 30 }],
    [{ id: "w1", a: "f:P1", b: "d1:A" }, { id: "w2", a: "d1:K", b: "r:1" }, { id: "w3", a: "r:2", b: "f:P12" }]);
  const n = buildNets(c, [def]);
  assert.equal(def.pins[0].fpga, "PIN_T21");
  assert.equal(evaluate(c, n, { drive: new Map([["f:P1", 1]]) }).leds.get("d1"), true);
  assert.equal(evaluate(c, n, { drive: new Map([["f:P1", 0]]) }).leds.get("d1"), false);
});

test("readCircuit drops malformed entries", () => {
  const d = readCircuit({ parts: [{ id: "a1", type: "led", x: 1, y: 2 }, { id: "a1", type: "led", x: 1, y: 2 }, { id: "<x>", type: "led", x: 0, y: 0 }, { id: "b", type: "nope", x: 0, y: 0 }],
    wires: [{ id: "w", a: "a1:A", b: "zz:1" }, { id: "w2", a: "a1:A", b: "a1:K", color: "red" }], joints: [{ at: "a1:A", quality: "melted" }] });
  assert.equal(d.parts.length, 1);
  assert.deepEqual(d.wires, [{ id: "w2", a: "a1:A", b: "a1:K" }]);
  assert.equal(d.joints.length, 0);
});

test("resistor chains between opposite supplies leave every middle net undefined", () => {
  const c = doc([{ id: "u", type: "arduino-uno-r3", x: 0, y: 0 }, { id: "r1", type: "resistor", x: 40, y: 0 }, { id: "r2", type: "resistor", x: 40, y: 5 }, { id: "r3", type: "resistor", x: 40, y: 10 }],
    [{ id: "w1", a: "u:5V", b: "r1:1" }, { id: "w2", a: "r1:2", b: "r2:1" }, { id: "w3", a: "r2:2", b: "r3:1" }, { id: "w4", a: "r3:2", b: "u:GND_5" }]);
  const s = evaluate(c, buildNets(c));
  assert.equal(s.level("r1:2"), null);
  assert.equal(s.level("r2:2"), null);
});

test("readCircuit rejects unknown pins and joints off solderable boards", () => {
  const d = readCircuit({ parts: [{ id: "d", type: "led", x: 0, y: 0 }, { id: "pb", type: "perfboard", x: 0, y: 10 }],
    wires: [{ id: "w1", a: "d:A", b: "d:ZZ" }], joints: [{ at: "d:A", quality: "bridge", bridge: "d:K" }, { at: "pb:h0_0", quality: "bridge", bridge: "pb:h5_5" }, { at: "pb:h1_1", quality: "bridge", bridge: "pb:h1_2" }] });
  assert.equal(d.wires.length, 0);
  assert.deepEqual(d.joints, [{ at: "pb:h0_0", quality: "good" }, { at: "pb:h1_1", quality: "bridge", bridge: "pb:h1_2" }]);
});
