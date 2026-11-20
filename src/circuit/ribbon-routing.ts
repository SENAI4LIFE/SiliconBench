import type { WireInst } from "./model.ts";
import type { Point } from "./wire-routing.ts";

/** A rectangle in board units that routes should go around; cost scales how strongly. */
export interface RouteObstacle { x: number; y: number; w: number; h: number; cost: number }
export interface RibbonOptions { step?: number; margin?: number; maxCells?: number }

const STEP = 0.5, MARGIN = 6, GATHER = 10, MAX_CELLS = 400_000, TURN = 2, STACKED = 12, BESIDE = 0.5, OVERLAP = 40, PIN = 60;
const DIRS: Point[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];

class Heap {
  private keys: number[] = []; private items: number[] = [];
  get size() { return this.items.length; }
  push(item: number, key: number) {
    const k = this.keys, it = this.items; let i = it.length; k.push(key); it.push(item);
    while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; it[i] = it[p]; i = p; }
    k[i] = key; it[i] = item;
  }
  pop(): number {
    const k = this.keys, it = this.items, top = it[0], key = k.pop()!, item = it.pop()!;
    if (it.length) {
      let i = 0;
      for (;;) { let c = 2 * i + 1; if (c >= it.length) break; if (c + 1 < it.length && k[c + 1] < k[c]) c++; if (k[c] >= key) break; k[i] = k[c]; it[i] = it[c]; i = c; }
      k[i] = key; it[i] = item;
    }
    return top;
  }
}

/**
 * Routes jumpers as right-angle ribbons: wires between the same pair of parts form one bundle that
 * follows a shared corridor around component bodies, its members side by side one cell apart.
 */
export function ribbonWires(wires: WireInst[], endpoints: ReadonlyMap<string, Point>, obstacles: RouteObstacle[], partOf: (pin: string) => string, opt: RibbonOptions = {}): WireInst[] {
  const step = opt.step ?? STEP, margin = opt.margin ?? MARGIN;
  const routable = wires.filter(w => w.style !== "breadboard" && endpoints.has(w.a) && endpoints.has(w.b));
  if (!routable.length) return wires;
  const pts = routable.flatMap(w => [endpoints.get(w.a)!, endpoints.get(w.b)!]);
  const xs = [...pts.map(p => p[0]), ...obstacles.flatMap(o => [o.x, o.x + o.w])], ys = [...pts.map(p => p[1]), ...obstacles.flatMap(o => [o.y, o.y + o.h])];
  const x0 = Math.floor((Math.min(...xs) - margin) / step) * step, y0 = Math.floor((Math.min(...ys) - margin) / step) * step;
  const cols = Math.ceil((Math.max(...xs) + margin - x0) / step) + 1, rows = Math.ceil((Math.max(...ys) + margin - y0) / step) + 1;
  if (cols * rows > (opt.maxCells ?? MAX_CELLS)) throw new Error("Model limit: the circuit is too large to route as ribbons");
  const cell = (p: Point) => Math.round((p[1] - y0) / step) * cols + Math.round((p[0] - x0) / step);
  const base = new Float32Array(cols * rows).fill(1);
  for (const o of obstacles) {
    const c0 = Math.max(0, Math.floor((o.x - x0) / step)), c1 = Math.min(cols - 1, Math.ceil((o.x + o.w - x0) / step));
    const r0 = Math.max(0, Math.floor((o.y - y0) / step)), r1 = Math.min(rows - 1, Math.ceil((o.y + o.h - y0) / step));
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) base[r * cols + c] = Math.max(base[r * cols + c], o.cost);
  }
  const pinCells = new Set<number>();
  for (const p of endpoints.values()) pinCells.add(cell(p));
  const used = new Int32Array(cols * rows).fill(-1);

  // Bundles: wires leaving the same part whose far ends land close together share one ribbon.
  const root = routable.map((_, i) => i), find = (i: number): number => root[i] === i ? i : (root[i] = find(root[i]));
  const near = (p: Point, q: Point) => Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) <= GATHER;
  for (let i = 0; i < routable.length; i++) for (let j = i + 1; j < routable.length; j++) {
    const v = routable[i], w = routable[j], va = endpoints.get(v.a)!, vb = endpoints.get(v.b)!, wa = endpoints.get(w.a)!, wb = endpoints.get(w.b)!;
    const same = (partOf(v.a) === partOf(w.a) && near(vb, wb)) || (partOf(v.b) === partOf(w.b) && near(va, wa))
      || (partOf(v.a) === partOf(w.b) && near(vb, wa)) || (partOf(v.b) === partOf(w.a) && near(va, wb));
    if (same) root[find(i)] = find(j);
  }
  const bundles = new Map<string, WireInst[]>();
  routable.forEach((w, i) => { const key = String(find(i)); (bundles.get(key) ?? bundles.set(key, []).get(key)!).push(w); });
  const order = [...bundles.entries()].sort((a, b) => b[1].length - a[1].length || (a[1][0].id < b[1][0].id ? -1 : 1));
  const routes = new Map<string, Point[]>();
  order.forEach(([, members], bundle) => {
    members.sort((p, q) => { const a = endpoints.get(p.a)!, b = endpoints.get(q.a)!; return a[0] - b[0] || a[1] - b[1] || (p.id < q.id ? -1 : 1); });
    for (const w of members) {
      const start = cell(endpoints.get(w.a)!), goal = cell(endpoints.get(w.b)!);
      const path = search(start, goal, bundle);
      for (const c of path) if (!pinCells.has(c)) used[c] = bundle;
      routes.set(w.id, corners(path));
    }
  });
  return wires.map(w => routes.has(w.id) ? { ...w, style: "orthogonal", route: routes.get(w.id)! } : w);

  function search(start: number, goal: number, bundle: number): number[] {
    const states = cols * rows * 4, dist = new Float32Array(states).fill(Infinity), prev = new Int32Array(states).fill(-1), heap = new Heap();
    const gx = goal % cols, gy = Math.floor(goal / cols);
    const h = (c: number) => Math.abs(c % cols - gx) + Math.abs(Math.floor(c / cols) - gy);
    for (let d = 0; d < 4; d++) { dist[start * 4 + d] = 0; heap.push(start * 4 + d, h(start)); }
    let end = -1;
    while (heap.size) {
      const s = heap.pop(), c = s >> 2, d = s & 3;
      if (c === goal) { end = s; break; }
      const cx = c % cols, cy = Math.floor(c / cols);
      for (let nd = 0; nd < 4; nd++) {
        const nx = cx + DIRS[nd][0], ny = cy + DIRS[nd][1];
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const n = ny * cols + nx;
        let cost = base[n];
        if (n !== goal && pinCells.has(n)) cost += PIN;
        if (used[n] >= 0) cost += used[n] === bundle ? STACKED : OVERLAP;
        else if (besideBundle(nx, ny, bundle)) cost *= BESIDE;
        if (nd !== d && c !== start) cost += TURN;
        const ns = n * 4 + nd, nc = dist[s] + cost;
        if (nc < dist[ns]) { dist[ns] = nc; prev[ns] = s; heap.push(ns, nc + h(n)); }
      }
    }
    if (end < 0) return [start, goal];
    const path: number[] = [];
    for (let s = end; s >= 0; s = prev[s]) { const c = s >> 2; if (path.at(-1) !== c) path.push(c); }
    return path.reverse();
  }
  function besideBundle(x: number, y: number, bundle: number) {
    for (const [dx, dy] of DIRS) { const nx = x + dx, ny = y + dy; if (nx >= 0 && ny >= 0 && nx < cols && ny < rows && used[ny * cols + nx] === bundle) return true; }
    return false;
  }
  function corners(path: number[]): Point[] {
    const at = (c: number): Point => [Number((x0 + (c % cols) * step).toFixed(6)), Number((y0 + Math.floor(c / cols) * step).toFixed(6))];
    const out: Point[] = [];
    for (let i = 1; i < path.length - 1; i++) {
      const a = at(path[i - 1]), b = at(path[i]), c = at(path[i + 1]);
      if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) !== 0) out.push(b);
    }
    return out;
  }
}
