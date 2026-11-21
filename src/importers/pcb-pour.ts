import type { PcbPoint as Point } from "../core/pcb.ts";

export type PourShape = { rings: Point[][] } | { line: Point[]; width: number };
export interface PourCopper {
  shape: PourShape;
  clearance: number;
  connected?: boolean;
  thermal?: { at: Point; angle: number; reach: number; gap: number; width: number };
}

export const POUR_GRID_MM = 0.05;
const step = POUR_GRID_MM, simplification = 0.032;
const guard = step / Math.SQRT2 + simplification + 0.002;
export const POUR_LIMIT = "Model limit: PCB flood geometry budget exceeded";
export function pourBudget() {
  let total = 0;
  return (work: number) => { if ((total += work) > 64_000_000) throw Error(POUR_LIMIT); };
}
const turn = (p: Point, at: Point, angle: number): Point => {
  const c = Math.cos(angle), s = Math.sin(angle);
  return [at[0] + p[0] * c - p[1] * s, at[1] + p[0] * s + p[1] * c];
};

export function pourPad(at: Point, w: number, h: number, angle: number, radius: number, octagon = false, offset = 0): PourShape {
  const rot = (p: Point) => turn([p[0] + offset, p[1]], at, angle);
  if (radius > 0 && w === h && radius === w / 2) return { line: [rot([0, 0])], width: w };
  if (octagon) {
    const a = w / 2, b = a * (Math.SQRT2 - 1);
    return { rings: [[[-a,-b],[-b,-a],[b,-a],[a,-b],[a,b],[b,a],[-b,a],[-a,b]].map(p => rot(p as Point))] };
  }
  const a = w / 2 - radius, b = h / 2 - radius, points: Point[] = [];
  for (let corner = 0; corner < 4; corner++) {
    const x = corner === 0 || corner === 3 ? a : -a, y = corner < 2 ? b : -b;
    for (let j = 0; j <= (radius ? 8 : 0); j++) {
      const t = (corner + j / 8) * Math.PI / 2;
      points.push(rot([x + radius * Math.cos(t), y + radius * Math.sin(t)]));
    }
  }
  return { rings: [points] };
}

export function floodPour(
  outline: Point[], board: Point[][], copper: PourCopper[],
  options: { edge: number; width: number; orphans: boolean; hatch?: number; spend?: (n: number) => void }
): Point[][] {
  if (outline.length < 3) return [];
  const min: Point = [Infinity, Infinity], max: Point = [-Infinity, -Infinity];
  for (const p of outline) for (let i = 0; i < 2; i++) {
    min[i] = Math.min(min[i], p[i]); max[i] = Math.max(max[i], p[i]);
  }
  const x0 = Math.floor(min[0] / step) * step - step, y0 = Math.floor(min[1] / step) * step - step;
  const nx = Math.ceil((max[0] - x0) / step) + 2, ny = Math.ceil((max[1] - y0) / step) + 2;
  const size = nx * ny;
  if (!Number.isSafeInteger(size) || size > 4_000_000) throw Error(POUR_LIMIT);
  let work = 0;
  const spend = (n: number) => {
    if ((work += n) > 32_000_000) throw Error(POUR_LIMIT);
    options.spend?.(n);
  };
  spend(size);
  const paint = (rings: Point[][], mask: Uint8Array, value: number) => {
    const rows = new Map<number, number[]>();
    for (const ring of rings) for (let i = 0; i < ring.length; i++) {
      let [a, b] = [ring[i], ring[(i + 1) % ring.length]];
      if (a[1] === b[1]) continue;
      if (a[1] > b[1]) [a, b] = [b, a];
      const start = Math.max(0, Math.ceil((a[1] - y0) / step - 0.5));
      const end = Math.min(ny, Math.ceil((b[1] - y0) / step - 0.5));
      const slope = (b[0] - a[0]) / (b[1] - a[1]);
      spend(1 + Math.max(0, end - start));
      for (let y = start; y < end; y++) {
        const xs = rows.get(y) ?? [];
        xs.push(a[0] + (y0 + (y + 0.5) * step - a[1]) * slope);
        rows.set(y, xs);
      }
    }
    for (const [y, xs] of rows) {
      xs.sort((a, b) => a - b);
      for (let i = 1; i < xs.length; i += 2) {
        const a = Math.max(0, Math.ceil((xs[i - 1] - x0) / step - 0.5));
        const b = Math.min(nx, Math.ceil((xs[i] - x0) / step - 0.5));
        if (a < b) { spend(b - a); mask.fill(value, y * nx + a, y * nx + b); }
      }
    }
  };
  const stroke = (points: Point[], radius: number, mask: Uint8Array, value: number, closed = false) => {
    if (!points.length || radius <= 0) return;
    const segments = Math.max(1, points.length - (closed ? 0 : 1));
    const r = radius / Math.cos(Math.PI / 32);
    for (let i = 0; i < segments; i++) {
      const a = points[i], b = points[(i + 1) % points.length], angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const ring: Point[] = [];
      for (const [end, start] of [[b, angle - Math.PI / 2], [a, angle + Math.PI / 2]] as const)
        for (let j = 0; j <= 16; j++) ring.push([end[0] + r * Math.cos(start + j * Math.PI / 16), end[1] + r * Math.sin(start + j * Math.PI / 16)]);
      paint([ring], mask, value);
    }
  };
  const stamp = (shape: PourShape, clearance: number, mask: Uint8Array, value: number) => {
    if ("line" in shape) stroke(shape.line, shape.width / 2 + clearance, mask, value);
    else {
      paint(shape.rings, mask, value);
      if (clearance) for (const ring of shape.rings) stroke(ring, clearance, mask, value, true);
    }
  };
  const allowed = new Uint8Array(size);
  paint(board.length ? board : [outline], allowed, 1);
  if (board.length) for (const ring of board) stroke(ring, options.edge + guard, allowed, 0, true);
  const domain = new Uint8Array(size);
  paint([outline], domain, 1);
  stroke(outline, guard, domain, 0, true);
  for (let i = 0; i < size; i++) allowed[i] &= domain[i];
  for (const item of copper) if (!item.connected) stamp(item.shape, item.clearance + guard, allowed, 0);
  let fill = allowed.slice();
  const thermals = copper.filter(item => item.thermal);
  for (const item of thermals) stamp(item.shape, item.thermal!.gap + guard, fill, 0);

  const width = Math.max(0, Math.floor(options.width / (2 * step)));
  if (width) {
    let scratch = new Uint8Array(size);
    const sweep = (lines: number, length: number, stride: number, next: number, value: number) => {
      for (let line = 0; line < lines; line++) {
        const start = line * next;
        let hits = 0;
        for (let i = 0; i <= width && i < length; i++) hits += Number(fill[start + i * stride] === value);
        for (let i = 0; i < length; i++) {
          scratch[start + i * stride] = hits ? value : 1 - value;
          if (i >= width) hits -= Number(fill[start + (i - width) * stride] === value);
          if (i + width + 1 < length) hits += Number(fill[start + (i + width + 1) * stride] === value);
        }
      }
      [fill, scratch] = [scratch, fill];
    };
    sweep(ny, nx, 1, nx, 0); sweep(nx, ny, nx, 1, 0);
    sweep(ny, nx, 1, nx, 1); sweep(nx, ny, nx, 1, 1);
  }
  const spokes = new Uint8Array(size);
  for (const item of thermals) {
    const { at, angle, reach, width } = item.thermal!;
    for (const theta of [angle, angle + Math.PI / 2]) {
      paint([[[-reach,-width/2],[reach,-width/2],[reach,width/2],[-reach,width/2]].map(p => turn(p as Point, at, theta))], spokes, 1);
    }
  }
  for (let i = 0; i < size; i++) fill[i] = (fill[i] | spokes[i]) & allowed[i];
  if (options.hatch && options.hatch > options.width) {
    const pitch = options.hatch, border = options.width / 2;
    for (let y = 1; y + 1 < ny; y++) for (let x = 1; x + 1 < nx; x++) {
      const i = y * nx + x;
      const lineDistance = (q: number) => Math.abs(q - Math.round(q / pitch) * pitch);
      if (fill[i] && [i - 1, i + 1, i - nx, i + nx].every(k => allowed[k]) &&
          lineDistance(x0 + (x + 0.5) * step) > border && lineDistance(y0 + (y + 0.5) * step) > border && !spokes[i]) fill[i] = 0;
    }
  }
  if (!options.orphans) {
    const seeds = new Uint8Array(size);
    for (const item of copper) if (item.connected) stamp(item.shape, step, seeds, 1);
    const queue = new Uint32Array(size);
    let head = 0, end = 0;
    for (let i = 0; i < size; i++) if (fill[i] && seeds[i]) { queue[end++] = i; fill[i] = 2; }
    const visit = (i: number) => { if (fill[i] === 1) { queue[end++] = i; fill[i] = 2; } };
    while (head < end) {
      const i = queue[head++];
      if (i % nx) visit(i - 1);
      if ((i + 1) % nx) visit(i + 1);
      visit(i - nx); visit(i + nx);
    }
    for (let i = 0; i < size; i++) fill[i] = Number(fill[i] === 2);
  }

  const stride = nx + 1, edges = new Uint8Array(stride * (ny + 1));
  const shifts = [1, stride, -1, -stride];
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    const i = y * nx + x, v = y * stride + x;
    if (!fill[i]) continue;
    if (!y || !fill[i - nx]) edges[v] |= 1;
    if (x === nx - 1 || !fill[i + 1]) edges[v + 1] |= 2;
    if (y === ny - 1 || !fill[i + nx]) edges[v + stride + 1] |= 4;
    if (!x || !fill[i - 1]) edges[v + stride] |= 8;
  }
  const rings: Point[][] = [];
  const point = (v: number): Point => [v % stride, Math.floor(v / stride)];
  for (let start = 0; start < edges.length; start++) while (edges[start]) {
    let v = start, direction = 31 - Math.clz32(edges[v] & -edges[v]);
    const points = [point(v)];
    do {
      edges[v] ^= 1 << direction;
      v += shifts[direction];
      if (v === start) break;
      if (!(edges[v] & (1 << direction))) {
        points.push(point(v));
        const right = (direction + 1) % 4;
        direction = edges[v] & (1 << right) ? right : (direction + 3) % 4;
      } else {
        const right = (direction + 1) % 4;
        if (edges[v] & (1 << right)) {
          points.push(point(v));
          direction = right;
        }
      }
    } while (edges[v]);
    points.push(points[0]);
    const retained = new Uint8Array(points.length), stack = [[0, points.length - 1]];
    retained[0] = retained[points.length - 1] = 1;
    while (stack.length) {
      const [a, b] = stack.pop()!, [x, y] = points[a], dx = points[b][0] - x, dy = points[b][1] - y, len = dx * dx + dy * dy;
      let max = (simplification / step) ** 2, split = 0;
      spend(b - a);
      for (let j = a + 1; j < b; j++) {
        const u = points[j][0] - x, v = points[j][1] - y, t = len ? Math.max(0, Math.min(1, (u * dx + v * dy) / len)) : 0;
        const distance = (u - t * dx) ** 2 + (v - t * dy) ** 2;
        if (distance > max) { max = distance; split = j; }
      }
      if (split) { retained[split] = 1; stack.push([a, split], [split, b]); }
    }
    const ring = points.slice(0, -1).filter((_, i) => retained[i]).map(([x, y]): Point => [x0 + x * step, y0 + y * step]);
    if (ring.length >= 3) rings.push(ring);
  }
  return rings;
}
