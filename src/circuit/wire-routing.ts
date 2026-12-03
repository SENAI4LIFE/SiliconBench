import { CIRCUIT_LIMITS, type CircuitDoc, type WireInst } from "./model.ts";
import type { Nets } from "./nets.ts";

export type Point = [number, number];
export interface WireGeometry { wire: WireInst; points: Point[]; insertAt: number[]; auto?: boolean }
export interface Body { x: number; y: number; w: number; h: number }
export interface Crossing { point: Point; over: string; under: string; segment: number; t: number }
const EPS = 1e-7;
export const LANE_SPACING = 0.4;
export const BODY_CLEARANCE = 0.6, LANE_STEP = 0.35;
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

/** Waypoints that lead a flexible jumper out from under part bodies and around them. */
export function avoidBodies(a: Point, b: Point, bodies: readonly Body[], clearance = BODY_CLEARANCE, limit = 48): Point[] {
  if (Math.hypot(b[0] - a[0], b[1] - a[1]) < EPS) return [];
  const grown = bodies.map(o => ({ x: o.x - clearance, y: o.y - clearance, w: o.w + 2 * clearance, h: o.h + 2 * clearance }));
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
  if (!grown.some(r => crossesBody(ea, eb, r))) return ends;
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
  return path.filter(p => p !== a && p !== b).map(p => [Number(p[0].toFixed(6)), Number(p[1].toFixed(6))] as Point);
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

/** All geometry uses board units: one unit is a 0.1 inch hole pitch. Unrouted flexible jumpers go around the given part bodies, each lane a little farther out. */
export function wireGeometry(wire: WireInst, a: Point, b: Point, bodies?: readonly Body[], lane = 0): WireGeometry {
  if (bodies?.length && (wire.style ?? "flexible") === "flexible" && !wire.route?.length) {
    const plain = wireGeometry(wire, a, b), xs = plain.points.map(p => p[0]), ys = plain.points.map(p => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const touching = bodies.filter(o => o.x < x1 && o.x + o.w > x0 && o.y < y1 && o.y + o.h > y0);
    if (touching.some(o => within(a, o) || within(b, o) || plain.points.some((p, i) => i > 0 && crossesBody(plain.points[i - 1], p, o)))) {
      const points = rounded([a, ...avoidBodies(a, b, bodies, BODY_CLEARANCE + LANE_STEP * (lane % 4)), b]);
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

/** Unique corridor rows and columns; terminal escapes stop before adjacent contacts. */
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
/** Walk cells along the segment, avoiding the quadratic area of diagonal bounds. */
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
        result.push({ point, over: top ? g.wire.id : other.wire.id, under: top ? other.wire.id : g.wire.id, segment: top ? s.index : q.index, t: top ? t : u });
      }
      const id = segments.length; segments.push(s);
      for (const key of keys) { let bucket = grid.get(key); if (!bucket) grid.set(key, bucket = []); bucket.push(id); }
    }
  }
  return result;
}

export function wirePath(g: WireGeometry, hops: Crossing[] = [], scale = 10): string {
  if (!hops.length) {
    const a = g.points[0], start = `M${a[0] * scale} ${a[1] * scale}`;
    if (g.points.length === 1) return start;
    if (g.auto || g.wire.style === "straight" || g.wire.style === "orthogonal" || g.wire.style === "breadboard") return start + g.points.slice(1).map(p => `L${p[0] * scale} ${p[1] * scale}`).join(" ");
    const anchors = [a, ...(g.wire.route ?? []), g.points.at(-1)!];
    return start + anchors.slice(1).map((b, i) => { const p = anchors[i], sag = Math.min(4, Math.hypot(b[0] - p[0], b[1] - p[1]) * 0.15); return `Q${(p[0] + b[0]) / 2 * scale} ${((p[1] + b[1]) / 2 + sag) * scale} ${b[0] * scale} ${b[1] * scale}`; }).join(" ");
  }
  const lengths = [0];
  for (let i = 1; i < g.points.length; i++) lengths.push(lengths[i - 1] + Math.hypot(g.points[i][0] - g.points[i - 1][0], g.points[i][1] - g.points[i - 1][1]));
  const total = lengths.at(-1)!, commands = [`M${g.points[0][0] * scale} ${g.points[0][1] * scale}`];
  const at = (distance: number): Point => {
    let i = 1; while (i < lengths.length - 1 && lengths[i] < distance) i++;
    if (lengths.length === 1) return g.points[0];
    const a = g.points[i - 1], b = g.points[i], t = (distance - lengths[i - 1]) / (lengths[i] - lengths[i - 1]); return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };
  const line = (p: Point) => commands.push(`L${p[0] * scale} ${p[1] * scale}`);
  let cursor = 0;
  const walk = (end: number) => { for (let i = 1; i < lengths.length; i++) if (lengths[i] > cursor + EPS && lengths[i] < end - EPS) line(g.points[i]); line(at(end)); cursor = end; };
  const distances = hops.map(h => lengths[h.segment] + h.t * (lengths[h.segment + 1] - lengths[h.segment])).sort((a, b) => a - b).filter((d, i, all) => !i || d - all[i - 1] > EPS);
  for (let i = 0; i < distances.length; i++) {
    const d = distances[i], radius = Math.min(0.45, d / 2, (total - d) / 2, (d - (distances[i - 1] ?? -Infinity)) / 2.1, ((distances[i + 1] ?? Infinity) - d) / 2.1);
    if (radius < 0.03 || d - radius < cursor - EPS) continue;
    walk(d - radius); const start = at(d - radius), end = at(d + radius), r = Math.hypot(end[0] - start[0], end[1] - start[1]) * scale / 2;
    commands.push(`A${r} ${r} 0 0 1 ${end[0] * scale} ${end[1] * scale}`); cursor = d + radius;
  }
  if (total > cursor) walk(total);
  return commands.join(" ");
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
