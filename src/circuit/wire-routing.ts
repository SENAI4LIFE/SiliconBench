import { CIRCUIT_LIMITS, type CircuitDoc, type WireInst } from "./model.ts";
import type { Nets } from "./nets.ts";

export type Point = [number, number];
export interface WireGeometry { wire: WireInst; points: Point[]; insertAt: number[]; auto?: boolean }
export interface Body { x: number; y: number; w: number; h: number }
export interface Crossing { point: Point; over: string; under: string; segment: number; t: number; underSegment: number; underT: number; crowded?: boolean }
const EPS = 1e-7;
export const LANE_SPACING = 0.4;
export const BODY_CLEARANCE = 0.6, LANE_STEP = 0.35, LANES = 8;
/** NARROW_GAP and MIN_CLEARANCE are in board units, HIDDEN_COST is in crossings per unit of length. */
const LANE_SEARCH_LIMIT = 48, HIDDEN_COST = 4, MIN_CLEARANCE = 0.25, NARROW_GAP = 12, HAIR = 0.02;
const DIRECTIONS: Point[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];

const within = (p: Point, r: Body) => p[0] > r.x + EPS && p[0] < r.x + r.w - EPS && p[1] > r.y + EPS && p[1] < r.y + r.h - EPS;

export function crossesBody(p: Point, q: Point, r: Body): boolean {
  const dx = q[0] - p[0], dy = q[1] - p[1];
  let t0 = 0, t1 = 1;
  for (const [k, room] of [[-dx, p[0] - r.x - EPS], [dx, r.x + r.w - EPS - p[0]], [-dy, p[1] - r.y - EPS], [dy, r.y + r.h - EPS - p[1]]]) {
    if (Math.abs(k) < 1e-12) { if (room <= 0) return false; continue; }
    const t = room / k;
    if (k < 0) { if (t > t1) return false; t0 = Math.max(t0, t); } else { if (t < t0) return false; t1 = Math.min(t1, t); }
  }
  return t1 - t0 > 1e-9;
}

/** Edge nearest to a point inside a body, as an index into DIRECTIONS. */
const nearestEdge = (p: Point, r: Body) => { const gaps = [r.x + r.w - p[0], p[0] - r.x, r.y + r.h - p[1], p[1] - r.y]; return gaps.indexOf(Math.min(...gaps)); };

/**
 * Clearance around each body. In a narrow gap the body whose terminal faces the other one takes
 * the space that the lane leaves, so jumpers run parallel along the other body.
 */
function clearances(a: Point, b: Point, bodies: readonly Body[], clearance: number): number[] {
  const room = bodies.map(() => clearance), hold = [a, b].map(p => bodies.findIndex(r => within(p, r)));
  if (hold[0] < 0 || hold[1] < 0 || hold[0] === hold[1]) return room;
  for (const [near, far, p] of [[hold[0], hold[1], a], [hold[1], hold[0], b]] as const) {
    const r = bodies[near], o = bodies[far], edge = nearestEdge(p, r);
    const gap = [o.x - r.x - r.w, r.x - o.x - o.w, o.y - r.y - r.h, r.y - o.y - o.h][edge];
    const apart = edge < 2 ? o.y >= r.y + r.h || o.y + o.h <= r.y : o.x >= r.x + r.w || o.x + o.w <= r.x;
    if (apart || gap <= 2 * MIN_CLEARANCE || gap > NARROW_GAP) continue;
    room[far] = Math.min(clearance, gap - MIN_CLEARANCE - 0.01); room[near] = gap - room[far] - 0.01;
    break;
  }
  return room;
}

/** Replaces diagonal runs with right angles that stay clear of the bodies, using few bends and no reversals. */
function squared(path: readonly Point[], bodies: readonly Body[]): Point[] {
  const heading = (p: Point, q: Point) => Math.abs(q[0] - p[0]) > Math.abs(q[1] - p[1]) ? (q[0] > p[0] ? 0 : 1) : q[1] > p[1] ? 2 : 3;
  const at = path.map(p => [...p] as Point);
  // Offsets of a hair would leave bends too short to round.
  for (let i = at.length - 2; i > 0; i--) for (const k of [0, 1]) if (Math.abs(at[i][k] - at[i + 1][k]) <= HAIR) at[i][k] = at[i + 1][k];
  let states = new Map<number, { points: Point[]; cost: number }>([[-1, { points: [at[0]], cost: 0 }]]);
  for (let i = 1; i < path.length; i++) {
    const p = at[i - 1], q = at[i], runs: Point[][] = [[q]];
    if (Math.min(Math.abs(q[0] - p[0]), Math.abs(q[1] - p[1])) > HAIR) {
      const between = (v: number, axis: number) => v > Math.min(p[axis], q[axis]) + HAIR && v < Math.max(p[axis], q[axis]) - HAIR;
      const xs = bodies.flatMap(r => [r.x, r.x + r.w]).filter(x => between(x, 0)), ys = bodies.flatMap(r => [r.y, r.y + r.h]).filter(y => between(y, 1));
      const square = [[[q[0], p[1]], q], [[p[0], q[1]], q], ...xs.map(x => [[x, p[1]], [x, q[1]], q]), ...ys.map(y => [[p[0], y], [q[0], y], q])] as Point[][];
      const clear = square.filter(run => run.every((v, k) => !bodies.some(r => crossesBody(k ? run[k - 1] : p, v, r))));
      if (clear.length) runs.splice(0, 1, ...clear);
    }
    const next: typeof states = new Map();
    for (const [last, state] of states) for (const run of runs) {
      let { cost } = state, from = last, here = p;
      for (const v of run) {
        const to = heading(here, v);
        if (from >= 0 && to !== from) cost += to === (from ^ 1) ? 10 : 1;
        from = to; here = v;
      }
      if (cost < (next.get(from)?.cost ?? Infinity)) next.set(from, { points: [...state.points, ...run], cost });
    }
    states = next;
  }
  const { points } = [...states.values()].reduce((a, b) => b.cost < a.cost ? b : a);
  const straight = (a: Point, b: Point, c: Point) => [0, 1].some(k => a[k] === b[k] && b[k] === c[k]);
  return points.filter((v, i) => !i || i === points.length - 1 || !straight(points[i - 1], v, points[i + 1]));
}

export function avoidBodies(a: Point, b: Point, bodies: readonly Body[], clearance = BODY_CLEARANCE, limit = 48): Point[] {
  if (Math.hypot(b[0] - a[0], b[1] - a[1]) < EPS) return [];
  const room = clearances(a, b, bodies, clearance);
  const grown = bodies.map((o, i) => ({ x: o.x - room[i], y: o.y - room[i], w: o.w + 2 * room[i], h: o.h + 2 * room[i] }));
  const escape = (p: Point, toward: Point): Point => {
    const holder = grown.filter(r => within(p, r)).sort((r, s) => r.w * r.h - s.w * s.h)[0];
    if (!holder) return p;
    const gaps = [holder.x + holder.w - p[0], p[0] - holder.x, holder.y + holder.h - p[1], p[1] - holder.y];
    const lean = (i: number) => DIRECTIONS[i][0] * (toward[0] - p[0]) + DIRECTIONS[i][1] * (toward[1] - p[1]);
    const [dx, dy] = DIRECTIONS[[0, 1, 2, 3].sort((i, j) => gaps[i] - gaps[j] || lean(j) - lean(i) || i - j)[0]];
    let q = p;
    for (let n = 0; n <= grown.length; n++) {
      const r = grown.find(r => within(q, r)); if (!r) break;
      const run = dx > 0 ? r.x + r.w - q[0] : dx < 0 ? q[0] - r.x : dy > 0 ? r.y + r.h - q[1] : q[1] - r.y;
      q = [q[0] + dx * (run + 1e-3), q[1] + dy * (run + 1e-3)];
    }
    return [Number(q[0].toFixed(6)), Number(q[1].toFixed(6))];
  };
  const ea = escape(a, b), eb = escape(b, a), ends = [ea, eb].filter((p, i) => p !== (i ? b : a));
  const square = (via: Point[]) => squared([a, ...via, b], grown.map(r => ({ x: r.x + 2 * HAIR, y: r.y + 2 * HAIR, w: r.w - 4 * HAIR, h: r.h - 4 * HAIR }))).slice(1, -1).map(p => [Number(p[0].toFixed(6)), Number(p[1].toFixed(6))] as Point);
  if (!grown.some(r => crossesBody(ea, eb, r))) return square(ends);
  const margin = Math.max(10, Math.hypot(eb[0] - ea[0], eb[1] - ea[1]) / 2);
  const x0 = Math.min(ea[0], eb[0]) - margin, x1 = Math.max(ea[0], eb[0]) + margin, y0 = Math.min(ea[1], eb[1]) - margin, y1 = Math.max(ea[1], eb[1]) + margin;
  const near = grown.length <= limit ? grown : grown.filter(r => r.x < x1 && r.x + r.w > x0 && r.y < y1 && r.y + r.h > y0);
  if (near.length > limit) return ends;
  const nodes: Point[] = [ea, eb];
  for (const r of near) for (const corner of [[r.x - 1e-3, r.y - 1e-3], [r.x + r.w + 1e-3, r.y - 1e-3], [r.x - 1e-3, r.y + r.h + 1e-3], [r.x + r.w + 1e-3, r.y + r.h + 1e-3]] as Point[]) {
    if (!near.some(o => within(corner, o))) nodes.push(corner);
  }
  const cost = nodes.map(() => Infinity), from = nodes.map(() => -1), done = nodes.map(() => false);
  cost[0] = 0;
  for (;;) {
    let i = -1;
    for (let k = 0; k < nodes.length; k++) if (!done[k] && cost[k] < Infinity && (i < 0 || cost[k] < cost[i])) i = k;
    if (i < 0 || i === 1) break;
    done[i] = true;
    for (let k = 0; k < nodes.length; k++) {
      if (done[k]) continue;
      const length = cost[i] + Math.hypot(nodes[k][0] - nodes[i][0], nodes[k][1] - nodes[i][1]);
      if (length >= cost[k] || near.some(r => crossesBody(nodes[i], nodes[k], r))) continue;
      cost[k] = length; from[k] = i;
    }
  }
  if (cost[1] === Infinity) return ends;
  const path: Point[] = [];
  for (let k = 1; k >= 0; k = from[k]) path.unshift(nodes[k]);
  return square(path.filter(p => p !== a && p !== b));
}

function rounded(points: Point[]): Point[] {
  const out: Point[] = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const u = points[i - 1], v = points[i], w = points[i + 1];
    const l1 = Math.hypot(v[0] - u[0], v[1] - u[1]), l2 = Math.hypot(w[0] - v[0], w[1] - v[1]), r = Math.min(1, l1 / 2, l2 / 2);
    if (r < 0.05) { out.push(v); continue; }
    const p: Point = [v[0] - (v[0] - u[0]) / l1 * r, v[1] - (v[1] - u[1]) / l1 * r], q: Point = [v[0] + (w[0] - v[0]) / l2 * r, v[1] + (w[1] - v[1]) / l2 * r];
    for (let j = 0; j <= 6; j++) { const t = j / 6; out.push([(1 - t) ** 2 * p[0] + 2 * (1 - t) * t * v[0] + t * t * q[0], (1 - t) ** 2 * p[1] + 2 * (1 - t) * t * v[1] + t * t * q[1]]); }
  }
  out.push(points.at(-1)!);
  return out.filter((p, i) => !i || Math.hypot(p[0] - out[i - 1][0], p[1] - out[i - 1][1]) > EPS);
}

/** One board unit is a 0.1 in hole pitch. */
export function wireGeometry(wire: WireInst, a: Point, b: Point, bodies?: readonly Body[], lane = 0): WireGeometry {
  if (bodies?.length && (wire.style ?? "flexible") === "flexible" && !wire.route?.length) {
    const plain = wireGeometry(wire, a, b), xs = plain.points.map(p => p[0]), ys = plain.points.map(p => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const touching = bodies.filter(o => o.x < x1 && o.x + o.w > x0 && o.y < y1 && o.y + o.h > y0);
    if (touching.some(o => within(a, o) || within(b, o) || plain.points.some((p, i) => i > 0 && crossesBody(plain.points[i - 1], p, o)))) {
      const points = rounded([a, ...avoidBodies(a, b, bodies, BODY_CLEARANCE + LANE_STEP * lane), b]);
      return { wire, points, insertAt: points.slice(1).map(() => 0), auto: true };
    }
    return plain;
  }
  if (wire.style === "breadboard") {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!length) return { wire, points: [a], insertAt: [] };
    const dx = (b[0] - a[0]) / length, dy = (b[1] - a[1]) / length;
    return { wire, points: [a, [a[0] + dx * .2 + dy * .18, a[1] + dy * .2 - dx * .18], [b[0] - dx * .2 + dy * .18, b[1] - dy * .2 - dx * .18], b], insertAt: [0, 0, 0] };
  }
  const anchors = [a, ...(wire.route ?? []), b], points: Point[] = [a], insertAt: number[] = [];
  const add = (p: Point, at: number) => { const last = points.at(-1)!; if (Math.hypot(last[0] - p[0], last[1] - p[1]) > EPS) { points.push(p); insertAt.push(at); } };
  for (let i = 1; i < anchors.length; i++) {
    const [x, y] = anchors[i - 1], end = anchors[i], [u, v] = end;
    if (wire.style === "orthogonal") { add([u, y], i - 1); add(end, i - 1); }
    else if (wire.style === "straight") add(end, i - 1);
    else {
      const sag = Math.min(4, Math.hypot(u - x, v - y) * 0.15);
      for (let j = 1; j <= 24; j++) { const t = j / 24; add([x + (u - x) * t, y + (v - y) * t + 2 * (1 - t) * t * sag], i - 1); }
    }
  }
  return { wire, points, insertAt };
}

/** Crossings between two paths plus the length they run on top of each other. */
function interference(p: readonly Point[], q: readonly Point[]): number {
  let sum = 0;
  for (let i = 1; i < p.length; i++) {
    const a = p[i - 1], b = p[i], rx = b[0] - a[0], ry = b[1] - a[1], length = Math.hypot(rx, ry), room = LANE_STEP / 2;
    const x0 = Math.min(a[0], b[0]) - room, x1 = Math.max(a[0], b[0]) + room, y0 = Math.min(a[1], b[1]) - room, y1 = Math.max(a[1], b[1]) + room;
    for (let j = 1; j < q.length; j++) {
      const c = q[j - 1], d = q[j];
      if (Math.max(c[0], d[0]) < x0 || Math.min(c[0], d[0]) > x1 || Math.max(c[1], d[1]) < y0 || Math.min(c[1], d[1]) > y1) continue;
      const vx = d[0] - c[0], vy = d[1] - c[1], dx = c[0] - a[0], dy = c[1] - a[1], det = rx * vy - ry * vx, other = Math.hypot(vx, vy);
      if (Math.abs(det) < 0.05 * length * other) {
        if (Math.abs(rx * dy - ry * dx) >= room * length) continue;
        const s = (rx * dx + ry * dy) / length, e = s + (rx * vx + ry * vy) / length;
        sum += Math.max(0, Math.min(length, Math.max(s, e)) - Math.max(0, Math.min(s, e)));
      } else {
        const t = (dx * vy - dy * vx) / det, u = (dx * ry - dy * rx) / det;
        if (t >= 0 && t < 1 && u >= 0 && u < 1) sum++;
      }
    }
  }
  return sum;
}

/** Length of a path that runs behind bodies. */
function hiddenLength(points: readonly Point[], bodies: readonly Body[]): number {
  let sum = 0;
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1], [bx, by] = points[i], length = Math.hypot(bx - ax, by - ay);
    for (const r of bodies) {
      let from = 0, to = 1;
      for (const [origin, delta, lo, hi] of [[ax, bx - ax, r.x, r.x + r.w], [ay, by - ay, r.y, r.y + r.h]]) {
        if (Math.abs(delta) < 1e-12) { if (origin <= lo || origin >= hi) to = 0; continue; }
        const s = (lo - origin) / delta, e = (hi - origin) / delta;
        from = Math.max(from, Math.min(s, e)); to = Math.min(to, Math.max(s, e));
      }
      sum += Math.max(0, to - from) * length;
    }
  }
  return sum;
}

/** Jumpers that go around bodies take the lanes with the fewest crossings and overlaps. */
export function routeWires(runs: readonly { wire: WireInst; a: Point; b: Point }[], bodies: readonly Body[]): { geometry: WireGeometry[]; lanes: Map<string, number> } {
  const geometry = runs.map((r, i) => wireGeometry(r.wire, r.a, r.b, bodies, i % 4)), lanes = new Map(runs.map((r, i) => [r.wire.id, i % 4]));
  const movable = geometry.flatMap((g, i) => g.auto ? [i] : []);
  // The search is quadratic in the jumpers that go around bodies.
  if (movable.length < 2 || movable.length > LANE_SEARCH_LIMIT) return { geometry, lanes };
  const options = movable.map(i => Array.from({ length: LANES }, (_, lane) => wireGeometry(runs[i].wire, runs[i].a, runs[i].b, bodies, lane)));
  const fixed = geometry.filter(g => !g.auto), chosen = movable.map(i => i % 4), memo = new Map<number, number>(), count = movable.length;
  const alone = options.map(o => o.map((g, lane) => fixed.reduce((sum, f) => sum + interference(g.points, f.points), 0.01 * lane + HIDDEN_COST * hiddenLength(g.points, bodies))));
  const pair = (i: number, li: number, j: number, lj: number): number => {
    if (i > j) return pair(j, lj, i, li);
    const key = ((i * count + j) * LANES + li) * LANES + lj;
    let value = memo.get(key);
    if (value === undefined) memo.set(key, value = interference(options[i][li].points, options[j][lj].points));
    return value;
  };
  const cost = (i: number, lane: number) => chosen.reduce((sum, other, j) => j === i ? sum : sum + pair(i, lane, j, other), alone[i][lane]);
  for (let pass = 0, moved = true; moved && pass < 8; pass++) {
    moved = false;
    for (let i = 0; i < count; i++) {
      let least = cost(i, chosen[i]);
      for (let lane = 0; lane < LANES; lane++) { const c = cost(i, lane); if (c < least - EPS) { least = c; chosen[i] = lane; moved = true; } }
    }
    for (let i = 0; i < count; i++) for (let j = i + 1; j < count; j++) {
      const li = chosen[i], lj = chosen[j]; if (li === lj) continue;
      const before = cost(i, li) + cost(j, lj) - pair(i, li, j, lj);
      chosen[i] = lj; chosen[j] = li;
      if (cost(i, lj) + cost(j, li) - pair(i, lj, j, li) < before - EPS) moved = true; else { chosen[i] = li; chosen[j] = lj; }
    }
  }
  movable.forEach((i, k) => { geometry[i] = options[k][chosen[k]]; lanes.set(runs[i].wire.id, chosen[k]); });
  return { geometry, lanes };
}

/** Terminal escapes stop before adjacent contacts. */
export function tidyWires(wires: WireInst[], endpoints: ReadonlyMap<string, Point>): WireInst[] {
  const contacts = new Map<string, Point>();
  for (const w of wires) for (const key of [w.a, w.b]) { const p = endpoints.get(key); if (p) contacts.set(key, p); }
  const degrees = new Map<string, number>();
  for (const w of wires) for (const key of [w.a, w.b]) { const p = endpoints.get(key); if (p) { const key = p.join(","); degrees.set(key, (degrees.get(key) ?? 0) + 1); } }
  const coordinates = [new Set<number>(), new Set<number>()];
  for (const p of contacts.values()) for (const axis of [0, 1]) coordinates[axis].add(p[axis]);
  const radii = coordinates.map(values => {
    const sorted = [...values].sort((a, b) => a - b);
    return new Map(sorted.map((x, i) => [x, Math.max(1e-6, Math.min(LANE_SPACING, (x - (sorted[i - 1] ?? -Infinity)) / 3, ((sorted[i + 1] ?? Infinity) - x) / 3))]));
  });
  const lo = Math.ceil(CIRCUIT_LIMITS.min / LANE_SPACING), hi = Math.floor(CIRCUIT_LIMITS.max / LANE_SPACING);
  const free = (map: Map<number, number>, n: number): number => {
    let root = n; while (map.has(root)) root = map.get(root)!;
    while (map.has(n)) { const next = map.get(n)!; map.set(n, root); n = next; } return root;
  };
  const lanes = (blocked: Set<number>) => {
    const up = new Map<number, number>(), down = new Map<number, number>();
    const reserve = (n: number) => { up.set(n, free(up, n + 1)); down.set(n, free(down, n - 1)); };
    for (const y of blocked) { const n = Math.round(y / LANE_SPACING); if (n >= lo && n <= hi && Math.abs(n * LANE_SPACING - y) < EPS) reserve(n); }
    return (origin: number) => {
      const base = Math.max(lo, Math.min(hi, Math.round(origin / LANE_SPACING))), a = free(up, base), b = free(down, base);
      const n = a <= hi && (b < lo || a - base <= base - b) ? a : b;
      reserve(n); return Number((n * LANE_SPACING).toFixed(6));
    };
  };
  const verticalContacts = new Set([...contacts.values()].filter(p => degrees.get(p.join(","))! >= 3).map(p => p[0]));
  const row = lanes(coordinates[1]), column = lanes(verticalContacts);
  const ordinals = [new Map<number, number>(), new Map<number, number>()];
  const escape = (axis: number, value: number, direction?: number) => {
    const origin = Math.max(CIRCUIT_LIMITS.min, Math.min(CIRCUIT_LIMITS.max, value));
    const radius = radii[axis].get(value)!, start = ordinals[axis].get(origin) ?? 0;
    const slots = 2 * CIRCUIT_LIMITS.wires + 2;
    if (origin === CIRCUIT_LIMITS.min) direction = 1;
    if (origin === CIRCUIT_LIMITS.max) direction = -1;
    for (let i = start; i < 2 * slots; i++) {
      if (direction && (i % 2 ? -1 : 1) !== direction) continue;
      const offset = radius * (1 - Math.floor(i / 2) / slots) * (i % 2 ? -1 : 1), x = origin + offset;
      if (x < CIRCUIT_LIMITS.min || x > CIRCUIT_LIMITS.max || coordinates[axis].has(x) || Number.isInteger(x / LANE_SPACING)) continue;
      coordinates[axis].add(x); ordinals[axis].set(origin, i + 1); return x;
    }
    throw new Error("Circuit exceeds document limits");
  };
  const ports = new Map<string, number>();
  const terminal = (p: Point) => {
    const key = p.join(","), index = ports.get(key) ?? 0; ports.set(key, index + 1);
    const vertical = index % 4 >= 2, direction = index % 2 ? -1 : 1;
    return { vertical, x: escape(0, p[0], vertical ? undefined : direction), y: escape(1, p[1], vertical ? direction : undefined) };
  };
  const result = new Map<string, WireInst>();
  for (const w of [...wires].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
    const a = endpoints.get(w.a), b = endpoints.get(w.b); if (!a || !b) continue;
    const y = row((a[1] + b[1]) / 2), x = column(a[0]), u = column(b[0]);
    const at = terminal(a), bt = terminal(b), ax = at.x, ay = at.y, bx = bt.x, by = bt.y;
    const bound = (n: number) => Math.max(CIRCUIT_LIMITS.min, Math.min(CIRCUIT_LIMITS.max, n));
    result.set(w.id, { ...w, style: "orthogonal", route: [at.vertical ? [bound(a[0]), ay] : [ax, bound(a[1])], [ax, ay], [x, ay], [x, y], [u, y], [u, by], [bx, by], bt.vertical ? [bound(b[0]), by] : [bx, bound(b[1])]] });
  }
  return wires.map(w => w.style === "breadboard" ? w : result.get(w.id) ?? w);
}

interface Segment { wire: number; index: number; a: Point; b: Point }
const cross = (a: Point, b: Point) => a[0] * b[1] - a[1] * b[0];
/** Segment traversal avoids scanning the entire diagonal bounding box. */
function cells(a: Point, b: Point): string[] {
  const size = 8, dx = b[0] - a[0], dy = b[1] - a[1], sx = Math.sign(dx), sy = Math.sign(dy);
  let x = Math.floor(a[0] / size), y = Math.floor(a[1] / size);
  const ex = Math.floor(b[0] / size), ey = Math.floor(b[1] / size), result: string[] = [];
  let tx = dx ? ((x + (sx > 0 ? 1 : 0)) * size - a[0]) / dx : Infinity;
  let ty = dy ? ((y + (sy > 0 ? 1 : 0)) * size - a[1]) / dy : Infinity;
  while (true) {
    result.push(`${x},${y}`); if (x === ex && y === ey) break;
    if (x === ex) tx = Infinity;
    if (y === ey) ty = Infinity;
    if (Math.abs(tx - ty) < EPS) { result.push(`${x + sx},${y}`, `${x},${y + sy}`); x += sx; y += sy; tx += size / Math.abs(dx); ty += size / Math.abs(dy); }
    else if (tx < ty) { x += sx; tx += size / Math.abs(dx); }
    else { y += sy; ty += size / Math.abs(dy); }
  }
  return result;
}

export function findCrossings(geometry: WireGeometry[]): Crossing[] {
  const grid = new Map<string, number[]>(), segments: Segment[] = [], found = new Set<string>(), result: Crossing[] = [];
  for (let wi = 0; wi < geometry.length; wi++) {
    const g = geometry[wi];
    for (let i = 1; i < g.points.length; i++) {
      const s: Segment = { wire: wi, index: i - 1, a: g.points[i - 1], b: g.points[i] }, keys = cells(s.a, s.b), candidates = new Set<number>();
      for (const key of keys) for (const id of grid.get(key) ?? []) candidates.add(id);
      for (const id of candidates) {
        const q = segments[id]; if (q.wire === wi) continue;
        if (Math.max(s.a[0], s.b[0]) < Math.min(q.a[0], q.b[0]) - EPS || Math.max(q.a[0], q.b[0]) < Math.min(s.a[0], s.b[0]) - EPS || Math.max(s.a[1], s.b[1]) < Math.min(q.a[1], q.b[1]) - EPS || Math.max(q.a[1], q.b[1]) < Math.min(s.a[1], s.b[1]) - EPS) continue;
        const r: Point = [s.b[0] - s.a[0], s.b[1] - s.a[1]], v: Point = [q.b[0] - q.a[0], q.b[1] - q.a[1]], diff: Point = [q.a[0] - s.a[0], q.a[1] - s.a[1]], det = cross(r, v);
        if (Math.abs(det) < EPS) continue;
        const t = cross(diff, v) / det, u = cross(diff, r) / det;
        if (t < -EPS || t > 1 + EPS || u < -EPS || u > 1 + EPS) continue;
        const point: Point = [s.a[0] + t * r[0], s.a[1] + t * r[1]], other = geometry[q.wire];
        // Contacts at wire terminals are not geometric crossings.
        if ([g.points[0], g.points.at(-1)!, other.points[0], other.points.at(-1)!].some(p => Math.hypot(p[0] - point[0], p[1] - point[1]) < EPS)) continue;
        if (t < EPS || t > 1 - EPS || u < EPS || u > 1 - EPS) {
          const rays = (shape: WireGeometry, index: number, fraction: number, owner: number) => {
            const before = shape.points[fraction < EPS ? index - 1 : index], after = shape.points[fraction > 1 - EPS ? index + 2 : index + 1];
            return [before, after].map(p => ({ owner, angle: Math.atan2(p[1] - point[1], p[0] - point[0]) }));
          };
          const directions = [...rays(g, s.index, t, 0), ...rays(other, q.index, u, 1)].sort((a, b) => a.angle - b.angle);
          if (directions.some((d, i) => d.owner === directions[(i + 1) % 4].owner || Math.abs(Math.sin(d.angle - directions[(i + 1) % 4].angle)) < EPS)) continue;
        }
        const key = `${q.wire}:${wi}:${point[0].toFixed(5)}:${point[1].toFixed(5)}`;
        if (found.has(key)) continue; found.add(key);
        const top = (g.wire.z ?? 0) >= (other.wire.z ?? 0);
        result.push({ point, over: top ? g.wire.id : other.wire.id, under: top ? other.wire.id : g.wire.id, segment: top ? s.index : q.index, t: top ? t : u, underSegment: top ? q.index : s.index, underT: top ? u : t });
      }
      const id = segments.length; segments.push(s);
      for (const key of keys) { let bucket = grid.get(key); if (!bucket) grid.set(key, bucket = []); bucket.push(id); }
    }
  }
  markCrowded(result);
  // An arc needs room beside the wire as well.
  for (const c of result) if (!c.crowded) {
    const [x, y] = c.point, near = [x - HOP_ROOM, x + HOP_ROOM].flatMap(u => [y - HOP_ROOM, y + HOP_ROOM].map(v => `${Math.floor(u / 8)},${Math.floor(v / 8)}`));
    c.crowded = [...new Set(near)].some(key => grid.get(key)?.some(id => {
      const { wire, a, b } = segments[id], { id: owner } = geometry[wire].wire; if (owner === c.over || owner === c.under) return false;
      const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      const gap = Math.hypot(a[0] + t * dx - x, a[1] + t * dy - y); return gap > EPS && gap < HOP_ROOM;
    }));
  }
  orderCrowded(result, geometry);
  return result;
}

/** Marks crossings with another crossing closer than one hop. */
function markCrowded(crossings: Crossing[]) {
  const size = 2 * HOP_RADIUS, grid = new Map<string, Crossing[]>();
  for (const c of crossings) {
    const x = Math.floor(c.point[0] / size), y = Math.floor(c.point[1] / size);
    for (let i = x - 1; i <= x + 1; i++) for (let j = y - 1; j <= y + 1; j++) for (const o of grid.get(`${i},${j}`) ?? []) {
      const gap = Math.hypot(o.point[0] - c.point[0], o.point[1] - c.point[1]);
      if (gap > EPS && gap < size) c.crowded = o.crowded = true;
    }
    const key = `${x},${y}`, cell = grid.get(key);
    if (cell) cell.push(c); else grid.set(key, [c]);
  }
}

/** The wire that crosses the tighter or longer row passes over all of it, unless the stack order says otherwise. */
function orderCrowded(crossings: Crossing[], geometry: WireGeometry[]) {
  const crowded = crossings.filter(c => c.crowded); if (!crowded.length) return;
  const shapes = new Map(geometry.map(g => [g.wire.id, { z: g.wire.z ?? 0, lengths: runLengths(g) }])), marks = new Map<string, { at: number; crossing: Crossing }[]>();
  for (const c of crossings) for (const [id, segment, t] of [[c.over, c.segment, c.t], [c.under, c.underSegment, c.underT]] as const) {
    const { lengths } = shapes.get(id)!, mark = { at: lengths[segment] + t * (lengths[segment + 1] - lengths[segment]), crossing: c }, list = marks.get(id);
    if (list) list.push(mark); else marks.set(id, [mark]);
  }
  const rows = new Map<string, Map<Crossing, { gap: number; count: number }>>();
  for (const [id, list] of marks) {
    list.sort((a, b) => a.at - b.at);
    const row = new Map<Crossing, { gap: number; count: number }>();
    for (let from = 0, to = 0; from < list.length; from = to) {
      for (to = from + 1; to < list.length && list[to].at - list[to - 1].at < 2 * HOP_RADIUS;) to++;
      for (let i = from; i < to; i++) row.set(list[i].crossing, { count: to - from, gap: Math.min(list[i].at - (list[i - 1]?.at ?? -Infinity), (list[i + 1]?.at ?? Infinity) - list[i].at) });
    }
    rows.set(id, row);
  }
  for (const c of crowded) {
    if (shapes.get(c.over)!.z !== shapes.get(c.under)!.z) continue;
    const over = rows.get(c.over)!.get(c)!, under = rows.get(c.under)!.get(c)!;
    if (Math.abs(over.gap - under.gap) > 0.05 ? under.gap < over.gap : under.count > over.count) Object.assign(c, { over: c.under, under: c.over, segment: c.underSegment, t: c.underT, underSegment: c.segment, underT: c.t });
  }
}

/** Distance along the wire at every point. */
function runLengths(g: WireGeometry): number[] {
  const lengths = [0];
  for (let i = 1; i < g.points.length; i++) lengths.push(lengths[i - 1] + Math.hypot(g.points[i][0] - g.points[i - 1][0], g.points[i][1] - g.points[i - 1][1]));
  return lengths;
}

const SCALE = 10, HOP_RADIUS = 0.45, HOP_ROOM = 0.6, BRIDGE_REACH = 0.3, HALO_REACH = 0.7;
interface Hop { at: number; arc: boolean; crowded: boolean }
/** Distance along the wire for every hop. Crowded hops and hops on bends stay flat, because their arcs would run together. */
function measureHops(g: WireGeometry, hops: Crossing[]) {
  const lengths = runLengths(g), total = lengths.at(-1)!;
  const at = (distance: number): Point => {
    let i = 1; while (i < lengths.length - 1 && lengths[i] < distance) i++;
    if (lengths.length === 1) return g.points[0];
    const a = g.points[i - 1], b = g.points[i], t = (distance - lengths[i - 1]) / (lengths[i] - lengths[i - 1]); return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };
  const list = hops.map(h => ({ at: lengths[h.segment] + h.t * (lengths[h.segment + 1] - lengths[h.segment]), crowded: !!h.crowded })).sort((a, b) => a.at - b.at).filter((h, i, all) => !i || h.at - all[i - 1].at > EPS).map(({ at: d, crowded }): Hop => {
    if (crowded || Math.min(d, total - d) < HOP_RADIUS) return { at: d, arc: false, crowded };
    const p = at(d - HOP_RADIUS), q = at(d + HOP_RADIUS);
    return { at: d, crowded, arc: Math.hypot(q[0] - p[0], q[1] - p[1]) > 2 * HOP_RADIUS * 0.98 };
  });
  /** Commands from one distance to another, with the arcs that lie wholly between them. */
  const trace = (from: number, to: number): string => {
    const start = at(from), commands = [`M${start[0] * SCALE} ${start[1] * SCALE}`];
    let cursor = from;
    const walk = (end: number) => {
      for (let i = 1; i < lengths.length; i++) if (lengths[i] > cursor + EPS && lengths[i] < end - EPS) commands.push(`L${g.points[i][0] * SCALE} ${g.points[i][1] * SCALE}`);
      const p = at(end); commands.push(`L${p[0] * SCALE} ${p[1] * SCALE}`); cursor = end;
    };
    for (const hop of list) {
      if (!hop.arc || hop.at - HOP_RADIUS < from - EPS || hop.at + HOP_RADIUS > to + EPS) continue;
      walk(hop.at - HOP_RADIUS);
      const p = at(cursor), q = at(hop.at + HOP_RADIUS), r = Math.hypot(q[0] - p[0], q[1] - p[1]) * SCALE / 2;
      commands.push(`A${r} ${r} 0 0 1 ${q[0] * SCALE} ${q[1] * SCALE}`); cursor = hop.at + HOP_RADIUS;
    }
    if (to > cursor + EPS) walk(to);
    return commands.join(" ");
  };
  return { total, list, trace };
}

/** Stretches of the wire within a distance of the given hops. */
function stretches(g: WireGeometry, hops: Crossing[], wanted: (hop: Hop) => boolean, reach: number): string {
  const { total, list, trace } = measureHops(g, hops), spans: Point[] = [];
  for (const hop of list) {
    if (!wanted(hop)) continue;
    const from = Math.max(0, hop.at - reach), to = Math.min(total, hop.at + reach), last = spans.at(-1);
    if (last && from <= last[1]) last[1] = to; else spans.push([from, to]);
  }
  return spans.map(([from, to]) => trace(from, to)).join(" ");
}
/** Background strokes that cut the lower wire at isolated crossings, so parallel neighbours stay whole. */
export const haloPath = (g: WireGeometry, hops: Crossing[]) => stretches(g, hops, hop => !hop.crowded, HALO_REACH);
/** Stretches that pass over a tight row. They are drawn above all wires, because the wire can pass under others elsewhere. */
export const bridgePath = (g: WireGeometry, hops: Crossing[]) => stretches(g, hops, hop => hop.crowded, BRIDGE_REACH);

export function wirePath(g: WireGeometry, hops: Crossing[] = []): string {
  if (!hops.length) {
    const a = g.points[0], start = `M${a[0] * SCALE} ${a[1] * SCALE}`;
    if (g.points.length === 1) return start;
    if (g.auto || g.wire.style === "straight" || g.wire.style === "orthogonal" || g.wire.style === "breadboard") return start + g.points.slice(1).map(p => `L${p[0] * SCALE} ${p[1] * SCALE}`).join(" ");
    const anchors = [a, ...(g.wire.route ?? []), g.points.at(-1)!];
    return start + anchors.slice(1).map((b, i) => { const p = anchors[i], sag = Math.min(4, Math.hypot(b[0] - p[0], b[1] - p[1]) * 0.15); return `Q${(p[0] + b[0]) / 2 * SCALE} ${((p[1] + b[1]) / 2 + sag) * SCALE} ${b[0] * SCALE} ${b[1] * SCALE}`; }).join(" ");
  }
  const { total, trace } = measureHops(g, hops);
  return trace(0, total);
}

export const NET_PALETTE = ["#22c55e", "#3b82f6", "#a855f7", "#eab308", "#06b6d4", "#ec4899"];
export function coloursByNet(doc: CircuitDoc, nets: Nets): Map<string, string> {
  const labels = new Map<string, string[]>(), members = new Map<string, string[]>();
  for (const p of doc.parts) for (const pin of nets.defs.get(p.id)?.pins ?? []) {
    const key = `${p.id}:${pin.id}`, net = nets.net(key);
    if (!labels.has(net)) { labels.set(net, []); members.set(net, []); }
    labels.get(net)!.push(pin.power === 0 || pin.kind === "ground" ? "GND" : (pin.label ?? pin.id).toUpperCase()); members.get(net)!.push(key);
  }
  const colours = new Map<string, string>();
  for (const [net, names] of labels) {
    let hash = 2166136261; for (const c of members.get(net)!.sort().join("|")) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
    colours.set(net, names.some(n => /^(GND|G)(?:_|$)/.test(n)) ? "#000000" : names.some(n => /^(5V0?|VIN|VBUS)(?:_|$)/.test(n)) ? "#ef4444" : names.some(n => /^(3V3|3\.3V)(?:_|$)/.test(n)) ? "#f97316" : NET_PALETTE[(hash >>> 0) % NET_PALETTE.length]);
  }
  return new Map(doc.wires.map(w => [w.id, colours.get(nets.net(w.a)) ?? NET_PALETTE[0]]));
}
