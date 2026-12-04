import test from "node:test";
import assert from "node:assert/strict";
import { ribbonWires, type RouteObstacle } from "../../src/circuit/ribbon-routing.ts";
import { findCrossings, wireGeometry, type Point } from "../../src/circuit/wire-routing.ts";
import { partDef } from "../../src/circuit/catalog.ts";
import { pinWorld, sizeOf, readCircuit, emptyCircuit, type PartInst, type WireInst } from "../../src/circuit/model.ts";

const part = (key: string) => key.split(":")[0];
const board: RouteObstacle = { x: 4, y: -2, w: 6, h: 10, cost: 30 };
const endpoints = new Map<string, Point>([["U:1", [2, 0]], ["U:2", [2, 1]], ["U:3", [2, 2]], ["L:1", [14, 0]], ["L:2", [14, 1]], ["L:3", [14, 2]]]);
const wires = [1, 2, 3].map(i => ({ id: `w${i}`, a: `U:${i}`, b: `L:${i}` }));

test("ribbons go around component bodies with right-angle segments", () => {
  const routed = ribbonWires(wires, endpoints, [board], part);
  for (const w of routed) {
    assert.equal(w.style, "orthogonal");
    const g = wireGeometry(w, endpoints.get(w.a)!, endpoints.get(w.b)!);
    for (let i = 1; i < g.points.length; i++) {
      const [a, b] = [g.points[i - 1], g.points[i]];
      assert.ok(a[0] === b[0] || a[1] === b[1], `${w.id} has a diagonal segment`);
      for (let t = 0; t <= 1; t += 0.1) {
        const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
        assert.ok(!(x > board.x && x < board.x + board.w && y > board.y && y < board.y + board.h), `${w.id} crosses the body at ${x},${y}`);
      }
    }
  }
});

test("wires between the same parts form one ribbon whose members run side by side", () => {
  const longest = (pts: Point[]) => pts.slice(1).map((p, i) => [pts[i], p] as const).filter(([a, b]) => a[1] === b[1]).sort((s, t) => Math.abs(t[1][0] - t[0][0]) - Math.abs(s[1][0] - s[0][0]))[0];
  for (const step of [.3, .4, .5]) {
    const routed = ribbonWires(wires, endpoints, [board], part, { step });
    const geometry = routed.map(w => wireGeometry(w, endpoints.get(w.a)!, endpoints.get(w.b)!));
    const segments = geometry.map(g => longest(g.points));
    for (const coordinate of [(s: readonly Point[]) => s[0][1], (s: readonly Point[]) => Math.min(s[0][0], s[1][0]), (s: readonly Point[]) => Math.max(s[0][0], s[1][0])]) {
      const lanes = segments.map(coordinate).sort((a, b) => a - b);
      for (let i = 1; i < lanes.length; i++) assert.ok(Math.abs(lanes[i] - lanes[i - 1] - step) < 1e-7, "shared rows and concentric bends are one lane apart");
    }
    assert.equal(findCrossings(geometry).length, 0);
  }
});

test("ribbon routing is deterministic, keeps breadboard jumpers and bounds its grid", () => {
  const withRigid = [...wires, { id: "j", a: "U:1", b: "L:1", style: "breadboard" as const }];
  assert.deepEqual(ribbonWires(withRigid, endpoints, [board], part), ribbonWires(withRigid, endpoints, [board], part));
  assert.equal(ribbonWires(withRigid, endpoints, [board], part).find(w => w.id === "j")!.style, "breadboard");
  assert.throws(() => ribbonWires(wires, new Map([...endpoints, ["L:3", [4000, 2]]]), [board], part, { maxCells: 1000 }), /Model limit/);
});

const length = (points: Point[]) => points.slice(1).reduce((sum, p, i) => sum + Math.abs(p[0] - points[i][0]) + Math.abs(p[1] - points[i][1]), 0);
const crossesBody = (a: Point, b: Point, o: RouteObstacle) => Math.max(a[0], b[0]) > o.x + 1e-7 && Math.min(a[0], b[0]) < o.x + o.w - 1e-7
  && Math.max(a[1], b[1]) > o.y + 1e-7 && Math.min(a[1], b[1]) < o.y + o.h - 1e-7;

function scenario(copies = 1) {
  const parts: PartInst[] = [], wires: WireInst[] = [];
  for (let i = 0; i < copies; i++) {
    const x = i % 4 * 70, y = Math.floor(i / 4) * 34, prefix = `s${i}-`;
    const layout: PartInst[] = [{ id: "U1", type: "arduino-uno-r3", x: 0, y: 0 }, { id: "bb1", type: "breadboard-half", x: 32, y: 2 },
      ...[40, 44, 48, 52].map((x, j) => ({ id: `D${j + 1}`, type: "led", x, y: 5 })),
      { id: "R1", type: "resistor", x: 40, y: 12 }, { id: "R2", type: "resistor", x: 46, y: 12 }];
    parts.push(...layout.map(p => ({ ...p, id: prefix + p.id, x: p.x + x, y: p.y + y })));
    wires.push(...[["D13", "D1:A"], ["D12", "D2:A"], ["D11", "D3:A"], ["D10", "D4:A"], ["5V", "R2:2"],
      ["GND_t", "R1:1"], ["3V3", "D2:K"], ["A0", "D1:K"], ["A1", "D3:K"], ["A2", "D4:K"]]
      .map(([a, b], j) => ({ id: `${prefix}w${j}`, a: `${prefix}U1:${a}`, b: prefix + b })));
  }
  const endpoints = new Map<string, Point>(parts.flatMap(p => partDef(p.type)!.pins.map(q => [`${p.id}:${q.id}`, pinWorld(partDef(p.type)!, p, q)] as const)));
  const obstacles = parts.map(p => {
    const d = partDef(p.type)!, [w, h] = sizeOf(d, p.rot);
    return { x: p.x - .5, y: p.y - .5, w, h, cost: d.role === "breadboard" ? 8 : 30, part: p.id };
  });
  return { parts, wires, endpoints, obstacles };
}

test("planar ribbons remain planar with reversed terminals, shuffled input and fractional pins", () => {
  const pins = new Map([...endpoints].map(([key, p]) => [key, [p[0] + .13, p[1] + .17] as Point]));
  const shuffled = [...wires].reverse().map((w, i) => i % 2 ? { ...w, a: w.b, b: w.a } : w);
  const routed = ribbonWires(shuffled, pins, [board], part);
  assert.equal(findCrossings(routed.map(w => wireGeometry(w, pins.get(w.a)!, pins.get(w.b)!))).length, 0);
  assert.deepEqual(ribbonWires([...shuffled].reverse(), pins, [board], part).sort((a, b) => a.id.localeCompare(b.id)), [...routed].sort((a, b) => a.id.localeCompare(b.id)));
});

test("Arduino ribbons reduce crossings, respect hard bodies, escape straight and bound detours", t => {
  const s = scenario(), original = structuredClone(s.wires), started = performance.now();
  const routed = ribbonWires(s.wires, s.endpoints, s.obstacles, part), ms = performance.now() - started;
  const geometry = routed.map(w => wireGeometry(w, s.endpoints.get(w.a)!, s.endpoints.get(w.b)!));
  const crossings = findCrossings(geometry).length;
  assert.ok(crossings <= 12, `${crossings} crossings (previous router: 26)`);
  assert.equal(findCrossings(geometry.slice(0, 4)).length, 0);
  assert.deepEqual(s.wires, original, "routing must not mutate the undo snapshot");
  for (const g of geometry) {
    const points = g.points, direct = length([points[0], points.at(-1)!]);
    assert.ok(length(points) <= Math.max(direct * 1.8, direct + 2) + 1e-7, `${g.wire.id} exceeds detour bound`);
    const source = points[0], escape = points[1], destination = points.at(-1)!, approach = points.at(-2)!;
    assert.equal(escape[0], source[0], "UNO header escape is perpendicular");
    assert.ok(source[1] < 1 ? escape[1] < source[1] : escape[1] > source[1]);
    if (part(g.wire.b).includes("D")) {
      assert.equal(approach[0], destination[0], "LED escape is perpendicular");
      assert.ok(approach[1] >= destination[1] + .5, "terminal approach is a straight outward run");
    }
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      assert.ok(a[0] === b[0] || a[1] === b[1]);
      for (const o of s.obstacles.filter(o => o.cost >= 30)) {
        if ((i === 1 && o.part === part(g.wire.a)) || (i === points.length - 1 && o.part === part(g.wire.b))) continue;
        assert.ok(!crossesBody(a, b, o), `${g.wire.id} crosses ${o.part}`);
      }
    }
  }
  const saved = readCircuit({ ...emptyCircuit(), parts: s.parts, wires: routed });
  assert.deepEqual(saved.wires.map(w => w.route), routed.map(w => w.route), "editable routes survive saving");
  t.diagnostic(`10 wires: ${ms.toFixed(1)} ms; crossings 26 -> ${crossings}; max detour ${Math.max(...geometry.map(g => length(g.points) / length([g.points[0], g.points.at(-1)!]))).toFixed(2)}x`);
});

test("breadboard target channels enter from the source edge without circling the board", () => {
  const pins = new Map<string, Point>([["U:1", [0, 0]], ["D:1", [24, 7]]]);
  const routed = ribbonWires([{ id: "w", a: "U:1", b: "D:1" }], pins, [{ x: 10, y: -2, w: 40, h: 24, cost: 8 }], part);
  const points = wireGeometry(routed[0], pins.get("U:1")!, pins.get("D:1")!).points;
  assert.ok(length(points) <= 31 * 1.8);
  assert.ok(points.every(p => p[0] <= 24 && p[1] < 22), "use the near edge and an interior channel");
});

test("unrouteable barriers fail without crossing a hard body", () => {
  assert.throws(() => ribbonWires(wires, endpoints, [{ x: 5, y: -100, w: 2, h: 200, cost: 30 }], part), /No ribbon corridor/);
  assert.throws(() => ribbonWires(wires, endpoints, [], part, { step: 0 }), /Invalid ribbon grid/);
  assert.throws(() => ribbonWires(wires, new Map([...endpoints, ["L:3", [4000, 4000]]]), [], part, { maxCells: 1e9 }), /Model limit/);
});

test("200 wires stay within the bounded grid and retain editable routes", t => {
  const s = scenario(20), started = performance.now();
  const routed = ribbonWires(s.wires, s.endpoints, s.obstacles, part);
  const ms = performance.now() - started;
  assert.equal(routed.length, 200);
  assert.ok(routed.every(w => w.style === "orthogonal" && w.route && w.route.length <= 32));
  t.diagnostic(`200 wires (20 Arduino/breadboard fixtures): ${ms.toFixed(1)} ms`);
});
