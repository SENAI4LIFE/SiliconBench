import test from "node:test";
import assert from "node:assert/strict";
import { ribbonWires, type RouteObstacle } from "../src/circuit/ribbon-routing.ts";
import { wireGeometry, type Point } from "../src/circuit/wire-routing.ts";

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
  const routed = ribbonWires(wires, endpoints, [board], part);
  const lines = routed.map(w => wireGeometry(w, endpoints.get(w.a)!, endpoints.get(w.b)!).points);
  const longest = (pts: Point[]) => pts.slice(1).map((p, i) => [pts[i], p] as const).filter(([a, b]) => a[1] === b[1]).sort((s, t) => Math.abs(t[1][0] - t[0][0]) - Math.abs(s[1][0] - s[0][0]))[0];
  const rows = lines.map(pts => longest(pts)[0][1]).sort((a, b) => a - b);
  for (let i = 1; i < rows.length; i++) assert.equal(rows[i] - rows[i - 1], 0.5, "adjacent lanes one routing cell apart");
});

test("ribbon routing is deterministic, keeps breadboard jumpers and bounds its grid", () => {
  const withRigid = [...wires, { id: "j", a: "U:1", b: "L:1", style: "breadboard" as const }];
  assert.deepEqual(ribbonWires(withRigid, endpoints, [board], part), ribbonWires(withRigid, endpoints, [board], part));
  assert.equal(ribbonWires(withRigid, endpoints, [board], part).find(w => w.id === "j")!.style, "breadboard");
  assert.throws(() => ribbonWires(wires, new Map([...endpoints, ["L:3", [4000, 2]]]), [board], part, { maxCells: 1000 }), /Model limit/);
});
