import type { WireInst } from "./model.ts";
import { WIRE_ROUTE_LIMIT } from "./model.ts";
import { findCrossings, wireGeometry, type Point } from "./wire-routing.ts";

export interface RouteObstacle { x: number; y: number; w: number; h: number; cost: number; part?: string }
export interface RibbonOptions { step?: number; margin?: number; maxCells?: number }

const STEP = 0.5, MARGIN = 6, GATHER = 10, MAX_CELLS = 400_000, TURN = 8, CROSSING = 80, OVERLAP = 24, PIN = 6;
const DIRS: Point[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const normal = ([x, y]: Point): Point => [-y, x];
const dot = (p: Point, q: Point) => p[0] * q[0] + p[1] * q[1];
const distance = (p: Point, q: Point) => Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]);
const inside = (p: Point, o: RouteObstacle, pad = 0) => p[0] > o.x - pad + 1e-7 && p[0] < o.x + o.w + pad - 1e-7 && p[1] > o.y - pad + 1e-7 && p[1] < o.y + o.h + pad - 1e-7;
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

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

interface Terminal { pin: Point; dir: number; body?: RouteObstacle }
interface Member { wire: WireInst; a: Terminal; b: Terminal; reversed: boolean }
interface Fan { gate: Point; paths: Point[][] }

export function ribbonWires(wires: WireInst[], endpoints: ReadonlyMap<string, Point>, obstacles: RouteObstacle[], partOf: (pin: string) => string, opt: RibbonOptions = {}): WireInst[] {
  const step = opt.step ?? STEP, margin = opt.margin ?? MARGIN;
  if (!(step > 0) || !Number.isFinite(step) || !(margin >= 0) || !Number.isFinite(margin) || !((opt.maxCells ?? MAX_CELLS) > 0)) throw new Error("Invalid ribbon grid");
  const routable = wires.filter(w => w.style !== "breadboard" && endpoints.has(w.a) && endpoints.has(w.b) && distance(endpoints.get(w.a)!, endpoints.get(w.b)!) > 1e-7);
  if (!routable.length) return wires;
  const routedIds = new Set(routable.map(w => w.id));
  const pts = routable.flatMap(w => [endpoints.get(w.a)!, endpoints.get(w.b)!]);
  const xs = [...pts.map(p => p[0]), ...obstacles.flatMap(o => [o.x, o.x + o.w])], ys = [...pts.map(p => p[1]), ...obstacles.flatMap(o => [o.y, o.y + o.h])];
  const x0 = Math.floor((Math.min(...xs) - margin) / step) * step, y0 = Math.floor((Math.min(...ys) - margin) / step) * step;
  const cols = Math.ceil((Math.max(...xs) + margin - x0) / step) + 1, rows = Math.ceil((Math.max(...ys) + margin - y0) / step) + 1, cells = cols * rows;
  if (!Number.isSafeInteger(cells) || cells > Math.min(opt.maxCells ?? MAX_CELLS, MAX_CELLS)) throw new Error("Model limit: the circuit is too large to route as ribbons");
  const cell = (p: Point) => {
    const x = Math.round((p[0] - x0) / step), y = Math.round((p[1] - y0) / step);
    return x >= 0 && x < cols && y >= 0 && y < rows ? y * cols + x : -1;
  };
  const at = (c: number): Point => [x0 + c % cols * step, y0 + Math.floor(c / cols) * step];
  const hard = obstacles.filter(o => o.cost >= 30);
  const contacts = new Map<string, Point[]>();
  for (const [key, p] of endpoints) { const id = partOf(key); (contacts.get(id) ?? contacts.set(id, []).get(id)!).push(p); }
  const pinCells = new Uint8Array(cells);
  for (const p of endpoints.values()) { const c = cell(p); if (c >= 0 && c < cells) pinCells[c] = 1; }
  const occupied = [new Int32Array(cells).fill(-1), new Int32Array(cells).fill(-1)];
  const block = new Uint8Array(cells), base = new Float32Array(cells);
  const dist = new Float64Array(cells * 4), length = new Float64Array(cells * 4), prev = new Int32Array(cells * 4), seen = new Uint32Array(cells * 4), closed = new Uint32Array(cells * 4);
  let generation = 0, bundleId = 0;
  const terminal = (key: string, other: Point): Terminal => {
    const pin = endpoints.get(key)!, id = partOf(key);
    const body = hard.find(o => o.part === id) ?? hard.filter(o => !o.part && inside(pin, o)).sort((a, b) => a.w * a.h - b.w * b.h)[0];
    let dir: number;
    if (body) {
      const distances = [body.x + body.w - pin[0], pin[0] - body.x, body.y + body.h - pin[1], pin[1] - body.y];
      const centre: Point = [pin[0] - body.x - body.w / 2, pin[1] - body.y - body.h / 2];
      dir = [0, 1, 2, 3].sort((a, b) => distances[a] - distances[b] || dot(centre, DIRS[b]) - dot(centre, DIRS[a]) || a - b)[0];
    } else {
      const peers = contacts.get(id)!;
      const width = Math.max(...peers.map(p => p[0])) - Math.min(...peers.map(p => p[0]));
      const height = Math.max(...peers.map(p => p[1])) - Math.min(...peers.map(p => p[1]));
      dir = height > width ? (other[0] >= pin[0] ? 0 : 1) : (other[1] >= pin[1] ? 2 : 3);
    }
    return { pin, dir, body };
  };
  const degrees = new Map<string, number>();
  for (const w of routable) for (const key of [w.a, w.b]) { const id = partOf(key); degrees.set(id, (degrees.get(id) ?? 0) + 1); }
  const members: Member[] = routable.map(wire => {
    const reversed = degrees.get(partOf(wire.a))! < degrees.get(partOf(wire.b))!
      || (degrees.get(partOf(wire.a)) === degrees.get(partOf(wire.b)) && compare(partOf(wire.a), partOf(wire.b)) > 0);
    const a = reversed ? wire.b : wire.a, b = reversed ? wire.a : wire.b;
    return { wire, a: terminal(a, endpoints.get(b)!), b: terminal(b, endpoints.get(a)!), reversed };
  });
  const groups = new Map<string, Member[]>();
  for (const m of members) {
    const key = `${partOf(m.reversed ? m.wire.b : m.wire.a)}:${m.a.dir}:${m.b.dir}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(m);
  }
  const bundles: Member[][] = [];
  for (const group of groups.values()) {
    group.sort((a, b) => dot(a.a.pin, normal(DIRS[a.a.dir])) - dot(b.a.pin, normal(DIRS[b.a.dir])) || compare(a.wire.id, b.wire.id));
    const strips: Member[][] = [];
    for (const m of group) {
      const target = -dot(m.b.pin, normal(DIRS[m.b.dir]));
      const n = normal(DIRS[m.a.dir]), source = partOf(m.reversed ? m.wire.b : m.wire.a);
      const strip = strips.find(s => s.length < 12 && s.every(p => distance(p.b.pin, m.b.pin) <= 2 * GATHER && distance(p.a.pin, m.a.pin) <= GATHER)
        && group.indexOf(s.at(-1)!) === group.indexOf(m) - 1
        && !members.some(p => p.a.dir === m.a.dir && partOf(p.reversed ? p.wire.b : p.wire.a) === source
          && dot(p.a.pin, n) > dot(s.at(-1)!.a.pin, n) && dot(p.a.pin, n) < dot(m.a.pin, n))
        && -dot(s.at(-1)!.b.pin, normal(DIRS[m.b.dir])) < target - 1e-7);
      if (strip) strip.push(m); else strips.push([m]);
    }
    bundles.push(...strips);
  }
  const priority = (s: Member[]) => {
    const n = normal(DIRS[s[0].a.dir]);
    const side = Math.sign(dot(s[0].b.pin, n) - dot(s[0].a.pin, n));
    return side * s.reduce((sum, m) => sum + dot(m.a.pin, n), 0) / s.length;
  };
  bundles.sort((a, b) => b[0].a.dir - a[0].a.dir || priority(b) - priority(a) || b.length - a.length || compare(a[0].wire.id, b[0].wire.id));
  const routes = new Map<string, Point[]>();
  const plans = bundles.map(bundle => ({ bundle, id: bundleId++, a: fan(bundle.map(m => m.a), false), b: fan(bundle.map(m => m.b), true) }));
  let best: WireInst[] | undefined, bestScore = Infinity, order = plans;
  for (let pass = 0; pass < (plans.length > 1 ? 3 : 1); pass++) {
    routes.clear(); for (const axis of occupied) axis.fill(-1);
    for (const plan of plans) for (const path of [...plan.a.paths, ...plan.b.paths]) reserve(path, plan.id);
    try { for (const plan of order) route(plan.bundle, plan.id, plan.a, plan.b); }
    catch (error) { if (!(error instanceof Error) || !error.message.startsWith("No ribbon corridor")) throw error; continue; }
    const result = wires.map(w => routes.has(w.id) ? { ...w, style: "orthogonal" as const, route: routes.get(w.id)! } : w);
    const geometry = result.filter(w => routes.has(w.id)).map(w => wireGeometry(w, endpoints.get(w.a)!, endpoints.get(w.b)!));
    const crossings = findCrossings(geometry);
    const score = crossings.length * 1e6 + geometry.reduce((sum, g) => sum + g.points.length * 4 + g.points.slice(1).reduce((length, p, i) => length + distance(p, g.points[i]), 0), 0);
    if (score < bestScore) { best = result; bestScore = score; }
    if (!crossings.length) break;
    const conflicts = new Map<string, number>();
    for (const c of crossings) for (const id of [c.over, c.under]) conflicts.set(id, (conflicts.get(id) ?? 0) + 1);
    order = pass === 0 ? [...plans].reverse() : [...plans].sort((a, b) => b.bundle.reduce((sum, m) => sum + (conflicts.get(m.wire.id) ?? 0), 0)
      - a.bundle.reduce((sum, m) => sum + (conflicts.get(m.wire.id) ?? 0), 0) || a.id - b.id);
  }
  if (!best) throw new Error("No ribbon corridor within the detour limit; move parts farther apart");
  const conflicts = new Map<string, number>();
  for (const c of findCrossings(best.filter(w => routedIds.has(w.id)).map(w => wireGeometry(w, endpoints.get(w.a)!, endpoints.get(w.b)!)))) {
    for (const id of [c.over, c.under]) conflicts.set(id, (conflicts.get(id) ?? 0) + 1);
  }
  const repair = [...plans].sort((a, b) => b.bundle.reduce((sum, m) => sum + (conflicts.get(m.wire.id) ?? 0), 0)
    - a.bundle.reduce((sum, m) => sum + (conflicts.get(m.wire.id) ?? 0), 0) || a.id - b.id).slice(0, 4);
  for (const plan of repair) {
    if (!plan.bundle.some(m => conflicts.has(m.wire.id))) continue;
    routes.clear(); for (const w of best) if (w.route && routedIds.has(w.id)) routes.set(w.id, w.route);
    for (const axis of occupied) axis.fill(-1);
    for (const other of plans) if (other !== plan) for (const m of other.bundle) {
      const path = routes.get(m.wire.id)!;
      reserve([endpoints.get(m.wire.a)!, ...path, endpoints.get(m.wire.b)!], other.id);
    }
    try { route(plan.bundle, plan.id, plan.a, plan.b); }
    catch (error) { if (!(error instanceof Error) || !error.message.startsWith("No ribbon corridor")) throw error; continue; }
    const result = wires.map(w => routes.has(w.id) ? { ...w, style: "orthogonal" as const, route: routes.get(w.id)! } : w);
    const geometry = result.filter(w => routes.has(w.id)).map(w => wireGeometry(w, endpoints.get(w.a)!, endpoints.get(w.b)!));
    const score = findCrossings(geometry).length * 1e6 + geometry.reduce((sum, g) => sum + g.points.length * 4 + g.points.slice(1).reduce((length, p, i) => length + distance(p, g.points[i]), 0), 0);
    if (score < bestScore) { best = result; bestScore = score; }
  }
  return best;

  function fan(terminals: Terminal[], reverse: boolean): Fan {
    const d = DIRS[terminals[0].dir], n = normal(d), count = terminals.length;
    const centre = (dot(terminals[0].pin, n) + dot(terminals.at(-1)!.pin, n)) / 2;
    const lanes = terminals.map((_, i) => centre + (reverse ? -1 : 1) * (i - (count - 1) / 2) * step);
    const tangent = terminals.map(t => dot(t.pin, n));
    const depths = terminals.map(() => 0), edges = terminals.map(() => [] as number[]);
    const between = (x: number, a: number, b: number) => x > Math.min(a, b) + 1e-7 && x < Math.max(a, b) - 1e-7;
    for (let i = 0; i < count; i++) for (let j = 0; j < count; j++) if (i !== j) {
      if (between(tangent[j], tangent[i], lanes[i])) edges[j].push(i);
      if (between(lanes[j], tangent[i], lanes[i])) edges[i].push(j);
    }
    for (let k = 0; k < count; k++) for (let i = 0; i < count; i++) for (const j of edges[i]) depths[j] = Math.max(depths[j], depths[i] + step);
    let base = Math.max(...terminals.map(t => {
      const p = t.pin, o = t.body;
      return Math.max(dot(p, d) + step, o ? Math.max(...([[o.x, o.y], [o.x + o.w, o.y + o.h]] as Point[]).map(q => dot(q, d))) + step : -Infinity);
    }));
    base = Math.ceil(base / step) * step;
    const reach = base + Math.max(...depths);
    const point = (t: number, r: number): Point => [n[0] * t + d[0] * r, n[1] * t + d[1] * r];
    return { gate: point(centre, reach), paths: terminals.map((t, i) => compact([t.pin, point(tangent[i], base + depths[i]), point(lanes[i], base + depths[i]), point(lanes[i], reach)])) };
  }

  function route(bundle: Member[], id = bundleId++, a = fan(bundle.map(m => m.a), false), b = fan(bundle.map(m => m.b), true)) {
    const radius = (bundle.length - 1) * step / 2;
    const spine = search(a, b, bundle[0].a.dir, bundle[0].b.dir, radius, bundle, id);
    const candidates = spine && bundle.map((m, i) => {
      const lane = offset(spine, (i - (bundle.length - 1) / 2) * step);
      return trim(compact([...a.paths[i], ...lane, ...[...b.paths[i]].reverse()]), m, id);
    });
    const crossing = candidates && bundle.length > 1 && findCrossings(candidates.map((path, i) => ({ wire: bundle[i].wire, points: path, insertAt: [] }))).length;
    if (!candidates || crossing || candidates.some((p, i) => !valid(p, bundle[i]) || p.length - 2 > WIRE_ROUTE_LIMIT)) {
      if (bundle.length > 1) { const half = Math.ceil(bundle.length / 2); route(bundle.slice(0, half)); route(bundle.slice(half)); return; }
      throw new Error("No ribbon corridor within the detour limit; move parts farther apart");
    }
    candidates.forEach((path, i) => {
      const m = bundle[i];
      reserve(path, id);
      routes.set(m.wire.id, (m.reversed ? [...path].reverse() : path).slice(1, -1));
    });
  }

  function search(af: Fan, bf: Fan, ad: number, bd: number, radius: number, bundle: Member[], id: number): Point[] | null {
    const a = af.gate, b = bf.gate;
    const lead = Math.ceil(radius / step) * step;
    const aa: Point = [a[0] + DIRS[ad][0] * lead, a[1] + DIRS[ad][1] * lead];
    const bb: Point = [b[0] + DIRS[bd][0] * lead, b[1] + DIRS[bd][1] * lead];
    const start = cell(aa), goal = cell(bb), gx = goal % cols, gy = Math.floor(goal / cols);
    if (start < 0 || goal < 0) return null;
    block.fill(0); base.fill(1);
    const entrances = obstacles.filter(o => o.cost < 30).flatMap(o => {
      const from = bundle.every(m => inside(m.a.pin, o)), to = bundle.every(m => inside(m.b.pin, o));
      if (from === to) return [];
      const p = from ? b : a;
      const side = p[1] < o.y ? 3 : p[1] > o.y + o.h ? 2 : p[0] < o.x ? 1 : 0;
      return [{ o, side }];
    });
    const fanBounds = [af, bf].map(f => {
      const points = f.paths.flat(), xx = points.map(p => p[0]), yy = points.map(p => p[1]);
      const x = Math.min(...xx), y = Math.min(...yy);
      return { x, y, w: Math.max(...xx) - x, h: Math.max(...yy) - y, cost: 30 };
    });
    for (const o of [...obstacles, ...fanBounds]) {
      const pad = o.cost >= 30 ? radius : 0;
      const c0 = Math.max(0, Math.floor((o.x - pad - x0) / step + 1e-7) + 1), c1 = Math.min(cols - 1, Math.ceil((o.x + o.w + pad - x0) / step - 1e-7) - 1);
      const r0 = Math.max(0, Math.floor((o.y - pad - y0) / step + 1e-7) + 1), r1 = Math.min(rows - 1, Math.ceil((o.y + o.h + pad - y0) / step - 1e-7) - 1);
      const own = bundle.some(m => inside(m.a.pin, o) || inside(m.b.pin, o));
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        const index = r * cols + c;
        if (o.cost >= 30) block[index] = 1;
        else base[index] = Math.max(base[index], own ? 1.15 : o.cost);
      }
    }
    if (block[start] || block[goal]) return null;
    const maxLength = Math.max(...bundle.map(m => detour(m) - distance(m.a.pin, a) - distance(m.b.pin, b) - 2 * lead)) / step;
    const h = (c: number) => Math.abs(c % cols - gx) + Math.abs(Math.floor(c / cols) - gy);
    const heap = new Heap(), stamp = ++generation, first = start * 4 + ad;
    seen[first] = stamp; dist[first] = 0; length[first] = 0; prev[first] = -1; heap.push(first, h(start));
    let end = -1;
    while (heap.size) {
      const s = heap.pop(); if (closed[s] === stamp) continue; closed[s] = stamp;
      const c = s >> 2, d = s & 3;
      if (c === goal && (lead ? d !== bd : d === (bd ^ 1))) { end = s; break; }
      const cx = c % cols, cy = Math.floor(c / cols);
      const px = x0 + cx * step, py = y0 + cy * step;
      for (let nd = 0; nd < 4; nd++) {
        if (nd === (d ^ 1) || (!lead && c === start && nd !== ad)) continue;
        const nx = cx + DIRS[nd][0], ny = cy + DIRS[nd][1];
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const n = ny * cols + nx, ns = n * 4 + nd, travel = length[s] + 1;
        if (block[n] || closed[ns] === stamp || travel + h(n) > maxLength) continue;
        const qx = x0 + nx * step, qy = y0 + ny * step;
        let forbidden = false;
        for (const { o, side } of entrances) {
          const before = px >= o.x && px <= o.x + o.w && py >= o.y && py <= o.y + o.h;
          const after = qx >= o.x && qx <= o.x + o.w && qy >= o.y && qy <= o.y + o.h;
          if (before === after) continue;
          const x = before ? qx : px, y = before ? qy : py;
          if ((x < o.x ? 1 : x > o.x + o.w ? 0 : y < o.y ? 3 : 2) !== side) { forbidden = true; break; }
        }
        if (forbidden) continue;
        const axis = nd < 2 ? 0 : 1;
        let cost = base[n] + (pinCells[n] ? PIN : 0) + (nd !== d ? TURN : 0);
        for (let lane = -radius; lane <= radius + 1e-7; lane += step) {
          const x = Math.round(nx - DIRS[nd][1] * lane / step), y = Math.round(ny + DIRS[nd][0] * lane / step), q = y * cols + x;
          if (x >= 0 && x < cols && y >= 0 && y < rows) cost += (occupied[1 - axis][q] >= 0 && occupied[1 - axis][q] !== id ? CROSSING : 0)
            + (occupied[axis][q] >= 0 && occupied[axis][q] !== id ? OVERLAP : 0);
        }
        const nc = dist[s] + cost;
        if (seen[ns] !== stamp || nc < dist[ns]) { seen[ns] = stamp; dist[ns] = nc; length[ns] = travel; prev[ns] = s; heap.push(ns, nc + h(n)); }
      }
    }
    if (end < 0) return null;
    const path: Point[] = [];
    for (let s = end; s >= 0; s = prev[s]) path.push(at(s >> 2));
    const result = compact(path.reverse());
    if (result.length === 1) return compact([a, aa, [bb[0], aa[1]], bb, b]);
    const horizontalStart = result[0][1] === result[1][1], horizontalEnd = result.at(-1)![1] === result.at(-2)![1];
    result[0] = aa; result[result.length - 1] = bb;
    if (horizontalStart) result[1][1] = aa[1]; else result[1][0] = aa[0];
    if (horizontalEnd) result[result.length - 2][1] = bb[1]; else result[result.length - 2][0] = bb[0];
    return compact([a, ...result, b]);
  }

  function offset(path: Point[], amount: number): Point[] {
    const normals = path.slice(1).map((p, i): Point => normal([Math.sign(p[0] - path[i][0]), Math.sign(p[1] - path[i][1])]));
    return path.map((p, i): Point => {
      const before = normals[Math.max(0, i - 1)], after = normals[Math.min(i, normals.length - 1)];
      return [p[0] + (before[0] || after[0]) * amount, p[1] + (before[1] || after[1]) * amount];
    });
  }
  function detour(m: Member) { const direct = distance(m.a.pin, m.b.pin); return Math.max(direct * 1.8, direct + 4 * step); }
  function trim(path: Point[], m: Member, id: number): Point[] {
    const cost = (points: Point[]) => {
      let sum = points.length * TURN;
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i], count = Math.ceil(distance(a, b) / step), axis = a[1] === b[1] ? 0 : 1;
        sum += distance(a, b) / step;
        for (let j = 1; j < count; j++) {
          const c = cell([a[0] + (b[0] - a[0]) * j / count, a[1] + (b[1] - a[1]) * j / count]);
          if (c >= 0 && c < cells) sum += occupied[1 - axis][c] >= 0 && occupied[1 - axis][c] !== id ? CROSSING : 0;
        }
      }
      return sum;
    };
    const end = (points: Point[], t: Terminal) => {
      const d = DIRS[t.dir], axis = d[0] ? 1 : 0;
      let best = points, bestCost = cost(points);
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i];
        if (a[axis] === b[axis] || t.pin[axis] < Math.min(a[axis], b[axis]) - GATHER || t.pin[axis] > Math.max(a[axis], b[axis]) + GATHER) continue;
        const hit: Point = axis === 0 ? [t.pin[0], a[1]] : [a[0], t.pin[1]];
        if (dot([hit[0] - a[0], hit[1] - a[1]], [b[0] - a[0], b[1] - a[1]]) < 0
          || dot(hit, d) <= dot(t.pin, d) + step / 2
          || hard.some(o => (o !== t.body && intersects(t.pin, hit, o)) || intersects(a, hit, o))) continue;
        const candidate = compact([...points.slice(0, i), hit, t.pin]), value = cost(candidate);
        if (value < bestCost) { best = candidate; bestCost = value; }
      }
      return best;
    };
    return end(end(path, m.b).reverse(), m.a).reverse();
  }
  function valid(path: Point[], m: Member) {
    let total = 0;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      if (a[0] !== b[0] && a[1] !== b[1]) return false;
      total += distance(a, b);
      for (const o of hard) {
        if ((i === 1 && o === m.a.body) || (i === path.length - 1 && o === m.b.body)) continue;
        if (intersects(a, b, o)) return false;
      }
    }
    const start: Point = [Math.sign(path[1][0] - path[0][0]), Math.sign(path[1][1] - path[0][1])];
    const end: Point = [Math.sign(path.at(-2)![0] - path.at(-1)![0]), Math.sign(path.at(-2)![1] - path.at(-1)![1])];
    return total <= detour(m) + 1e-7 && dot(start, DIRS[m.a.dir]) === 1 && dot(end, DIRS[m.b.dir]) === 1;
  }
  function reserve(path: Point[], id: number) {
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i], count = Math.ceil(distance(a, b) / step), axis = a[1] === b[1] ? 0 : 1;
      for (let j = 0; j <= count; j++) {
        const t = count ? j / count : 0, c = cell([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        if (c >= 0 && c < cells) occupied[axis][c] = id;
      }
    }
  }
}

function intersects(a: Point, b: Point, o: RouteObstacle) {
  return Math.max(a[0], b[0]) > o.x + 1e-7 && Math.min(a[0], b[0]) < o.x + o.w - 1e-7
    && Math.max(a[1], b[1]) > o.y + 1e-7 && Math.min(a[1], b[1]) < o.y + o.h - 1e-7;
}

function compact(path: Point[]): Point[] {
  const out: Point[] = [];
  for (const raw of path) {
    const p: Point = [Number(raw[0].toFixed(6)), Number(raw[1].toFixed(6))];
    if (out.length && distance(out.at(-1)!, p) < 1e-7) continue;
    while (out.length > 1) {
      const a = out.at(-2)!, b = out.at(-1)!;
      if ((b[0] - a[0]) * (p[1] - b[1]) !== (b[1] - a[1]) * (p[0] - b[0])) break;
      out.pop();
    }
    if (!out.length || distance(out.at(-1)!, p) > 1e-7) out.push(p);
  }
  return out;
}
