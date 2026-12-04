import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";

const root = new URL("../../public/boards/", import.meta.url);
const attrs = (s: string) => Object.fromEntries([...s.matchAll(/([\w-]+)="([^"]*)"/g)].map(m => [m[1], m[2]]));
const DRILL_FILLS = new Set(["#8d949b", "#c3c8ce", "#c8a24e", "#8f7330", "#c9cdd2", "url(#metal)"]);

for (const id of readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name)) {
  const dir = new URL(`${id}/`, root);
  if (!existsSync(new URL("board.json", dir))) continue;
  const def = JSON.parse(readFileSync(new URL("board.json", dir), "utf8"));
  if (!Array.isArray(def.pcb)) continue;
  const [x0, y0, w, h] = def.pcb as number[], inside = (x: number, y: number, r: number) => x - r >= x0 && y - r >= y0 && x + r <= x0 + w && y + r <= y0 + h;

  test(`${id}: standoffs and cover holes sit fully on the PCB`, () => {
    const radius = Math.max(def.model3d?.cover?.holeRadius ?? 0, 15);
    for (const [x, y] of [...(def.model3d?.standoffs ?? []), ...(def.model3d?.cover?.standoffs ?? [])]) assert.ok(inside(x, y, radius), `${id} standoff ${x},${y}`);
  });

  test(`${id}: screw slots are centred on their screw heads`, () => {
    const file = def.art?.front;
    if (!file) return;
    const svg = readFileSync(new URL(file, dir), "utf8");
    for (const m of svg.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="15" fill="url\(#metal\)"[^>]*\/><circle[^>]*\/><path d="M([\d.]+) ([\d.]+) H([\d.]+) M([\d.]+) ([\d.]+) V([\d.]+)"/g)) {
      const [cx, cy, hx0, hy, hx1, vx, vy0, vy1] = m.slice(1).map(Number);
      assert.ok(Math.abs((hx0 + hx1) / 2 - cx) < 0.01 && Math.abs(hy - cy) < 0.01 && Math.abs(vx - cx) < 0.01 && Math.abs((vy0 + vy1) / 2 - cy) < 0.01, `${id} screw at ${cx},${cy} has an off-centre slot`);
    }
  });

  for (const side of ["front", "back"] as const) {
    const file = def.art?.[side];
    if (!file) continue;
    test(`${id} ${side}: drilled holes and their rings are inside the board outline`, () => {
      const svg = readFileSync(new URL(file, dir), "utf8");
      for (const m of svg.matchAll(/<circle\b([^>]*)>/g)) {
        const a = attrs(m[1]);
        if (!DRILL_FILLS.has(a.fill)) continue;
        const x = Number(a.cx), y = Number(a.cy), r = Number(a.r);
        assert.ok(inside(x, y, r), `${id} ${side} hole at ${x},${y} r ${r} crosses the PCB edge`);
      }
    });
  }
}
