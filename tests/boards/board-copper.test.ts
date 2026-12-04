import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { CATALOG } from "../../src/circuit/catalog.ts";
import { loadBoardGeometry } from "../../src/circuit/pcb-load.ts";
import type { BoardPcb } from "../../src/circuit/pcb/types.ts";
import type { PcbPoint as Point } from "../../src/core/pcb.ts";
import { parseGerber } from "../../src/importers/gerber.ts";
import { parseEagleDocument, xml } from "../../src/importers/eagle-brd.ts";
import { parsePadsAsc } from "../../src/importers/pads-asc.ts";
import { child, children, parseSExpr } from "../../src/importers/sexpr.ts";
import { drawBoard } from "../../src/ui/circuit-view.ts";

const sides = ["top", "bottom"] as const;
const pcbSamples = process.env.SB_PCB_SAMPLES;
type Side = typeof sides[number];
type Drawing = { rings: Point[][]; width: number; filled: boolean };
const svgNumber = /-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?/gi;

function svgContours(path: string): Point[][] {
  const tokens = path.match(new RegExp(`${svgNumber.source}|[a-z]`, "gi"))!;
  const rings: Point[][] = [];
  let x = 0, y = 0, command = "", ring: Point[] = [];
  for (let i = 0; i < tokens.length;) {
    if (/^[a-z]$/i.test(tokens[i])) command = tokens[i++];
    if (command === "Z") {
      ring.push(ring[0]);
      [x, y] = ring[0];
      continue;
    }
    const n = +tokens[i++];
    let p: Point;
    if (command === "H" || command === "h") p = [command === "H" ? n : x + n, y];
    else if (command === "V" || command === "v") p = [x, command === "V" ? n : y + n];
    else if (command === "A") {
      const radius = n, radiusY = +tokens[i++], angle = +tokens[i++];
      const large = +tokens[i++], clockwise = +tokens[i++];
      p = [+tokens[i++], +tokens[i++]];
      assert.equal(radius, radiusY);
      assert.equal(angle, 0);
      const dx = p[0] - x, dy = p[1] - y, chord = Math.hypot(dx, dy);
      if (chord) {
        const r = Math.max(radius, chord / 2), d = (large === clockwise ? -1 : 1) * Math.sqrt(r * r - chord * chord / 4) / chord;
        const cx = (x + p[0]) / 2 - d * dy, cy = (y + p[1]) / 2 + d * dx;
        const a = Math.atan2(y - cy, x - cx), b = Math.atan2(p[1] - cy, p[0] - cx), full = 2 * Math.PI;
        const turn = clockwise ? (b - a + full) % full : -((a - b + full) % full);
        const steps = Math.ceil(Math.abs(turn) * 32);
        for (let j = 1; j < steps; j++) {
          const t = a + turn * j / steps;
          ring.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]);
        }
      }
    } else {
      assert.match(command, /^[MLl]$/);
      const m = +tokens[i++];
      p = command === "l" ? [x + n, y + m] : [n, m];
      if (command === "M") { ring = []; rings.push(ring); command = "L"; }
    }
    ring.push(p);
    [x, y] = p;
  }
  return rings;
}

function renderedLayer(markup: string, side: Side): { fills: Drawing[]; tracks: Drawing[] } {
  const start = markup.indexOf(`data-pcb-layer="${side}"`);
  const next = markup.indexOf(side === "top" ? 'data-pcb-pads=""' : 'data-pcb-layer="top"', start);
  const outer = markup.slice(start, next);
  const fills = outer.match(/<g data-pcb-fill="" transform="translate\(([^ ]+) ([^)]+)\) scale\(([^)]+)\)">([\s\S]*?)<\/g>/);
  const paths = (html: string, scale = 1, dx = 0, dy = 0) => {
    return [...html.matchAll(/<path ([^>]*?)d="([^"]+)"\/>/g)].map(([, attrs, path]): Drawing => ({
      filled: attrs.includes('fill-rule="evenodd"'),
      width: +(attrs.match(/stroke-width="([^"]+)"/)?.[1] ?? 0) * scale,
      rings: svgContours(path).map(ring => ring.map(([x, y]) => [x * scale + dx, y * scale + dy]))
    }));
  };
  assert.ok(fills, `missing ${side} SVG fills`);
  assert.match(outer, side === "top" ? /opacity="0\.75"/ : /opacity="0\.2"/);
  return { fills: paths(fills[4], +fills[3], +fills[1], +fills[2]), tracks: paths(outer.slice(fills.index! + fills[0].length)) };
}

const distance = ([x, y]: Point, [a, b]: Point, [c, d]: Point) => {
  const dx = c - a, dy = d - b, t = Math.max(0, Math.min(1, ((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - a - t * dx, y - b - t * dy);
};

class CopperMask {
  readonly width: number;
  readonly height: number;
  readonly bits: Uint8Array;
  readonly bounds: [x: number, y: number, u: number, v: number];
  readonly step: number;
  constructor(outline: Point[], step = 0.025) {
    this.step = step;
    this.bounds = [
      Math.min(...outline.map(p => p[0])) - 0.3, Math.min(...outline.map(p => p[1])) - 0.3,
      Math.max(...outline.map(p => p[0])) + 0.3, Math.max(...outline.map(p => p[1])) + 0.3
    ];
    this.width = Math.ceil((this.bounds[2] - this.bounds[0]) / this.step);
    this.height = Math.ceil((this.bounds[3] - this.bounds[1]) / this.step);
    this.bits = new Uint8Array(this.width * this.height);
  }
  point(i: number): Point {
    return this.at(i % this.width, Math.floor(i / this.width));
  }
  at(x: number, y: number): Point {
    return [this.bounds[0] + (x + 0.5) * this.step, this.bounds[1] + (y + 0.5) * this.step];
  }
  polygon(rings: Point[][], bit = 1) {
    const rows = new Map<number, number[]>(), [x0, y0] = this.bounds;
    for (const ring of rings) for (let i = 0; i < ring.length; i++) {
      let [a, b] = [ring[i], ring[(i + 1) % ring.length]];
      if (a[1] === b[1]) continue;
      if (a[1] > b[1]) [a, b] = [b, a];
      const start = Math.max(0, Math.ceil((a[1] - y0) / this.step - 0.5));
      const end = Math.min(this.height, Math.ceil((b[1] - y0) / this.step - 0.5));
      for (let row = start; row < end; row++) {
        const xs = rows.get(row) ?? [];
        xs.push(a[0] + (this.at(0, row)[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
        rows.set(row, xs);
      }
    }
    for (const [row, xs] of rows) {
      xs.sort((a, b) => a - b);
      for (let i = 1; i < xs.length; i += 2) {
        const start = Math.max(0, Math.ceil((xs[i - 1] - x0) / this.step - 0.5));
        const end = Math.min(this.width, Math.ceil((xs[i] - x0) / this.step - 0.5));
        if (end > start) this.bits.fill(bit, row * this.width + start, row * this.width + end);
      }
    }
  }
  stroke(ring: Point[], width: number, bit = 1) {
    const r = width / 2;
    if (!r) return;
    for (let i = 0; i < Math.max(1, ring.length - 1); i++) {
      const a = ring[i], b = ring[i + 1] ?? a, angle = Math.atan2(b[1] - a[1], b[0] - a[0]), contour: Point[] = [];
      for (const [at, start] of [[b, angle - Math.PI / 2], [a, angle + Math.PI / 2]] as const) {
        for (let j = 0; j <= 16; j++) {
          const t = start + Math.PI * j / 16;
          contour.push([at[0] + r * Math.cos(t), at[1] + r * Math.sin(t)]);
        }
      }
      this.polygon([contour], bit);
    }
  }
  nearby(i: number, cells: number): boolean {
    const x = i % this.width, y = Math.floor(i / this.width);
    for (let dy = -cells; dy <= cells; dy++) for (let dx = -cells; dx <= cells; dx++) {
      if (dx * dx + dy * dy > cells * cells || x + dx < 0 || x + dx >= this.width) continue;
      if (this.bits[(y + dy) * this.width + x + dx]) return true;
    }
    return false;
  }
}

function boardPads(pcb: BoardPcb, side: Side, toMm: (p: Point) => Point, mask: CopperMask) {
  for (const [i, [x, y, w, h, degrees, shape, layer, drill, radius]] of pcb.pads.entries()) {
    if (layer !== side && layer !== "both") continue;
    const angle = degrees * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
    const map = ([u, v]: Point) => toMm([x + u * c - v * s, y + u * s + v * c]);
    let contour: Point[];
    const custom = pcb.padShapes[i];
    if (custom) contour = svgContours(custom)[0];
    else if (shape === "circle") contour = Array.from({ length: 64 }, (_, j) => [w / 2 * Math.cos(j * Math.PI / 32), h / 2 * Math.sin(j * Math.PI / 32)]);
    else {
      const r = shape === "oblong" ? Math.min(w, h) / 2 : radius;
      contour = [];
      for (let k = 0; k < 4; k++) {
        const a = (w / 2 - r) * (k === 0 || k === 3 ? 1 : -1), b = (h / 2 - r) * (k < 2 ? 1 : -1);
        for (let j = 0; j <= 8; j++) {
          const t = (k + j / 8) * Math.PI / 2;
          contour.push([a + r * Math.cos(t), b + r * Math.sin(t)]);
        }
      }
    }
    mask.polygon([contour.map(map)]);
    if (drill) mask.stroke([toMm([x, y])], drill * 2.54, 0);
  }
  for (const [i, [x, y, r]] of pcb.vias.entries()) {
    const at = toMm([x, y]);
    mask.stroke([at], r * 5.08);
    mask.stroke([at], pcb.viaDrills[i] * 5.08, 0);
  }
}

test("PADS route vertices set the outgoing segment's width and layer", () => {
  const cad = parsePadsAsc(`!PADS-POWERPCB-V9.5-METRIC!
*PCB*
UNITS 1
*ROUTES*
*SIGNAL* VBUS
J1.1 J2.1
1 1 2 0.254 1280 THERMAL TEARDROP N 90 45 CA
2 1 2 0.635 256 THERMAL TEARDROP P 90 45 CA N 90 45 CA
3 1 1 0.381 256 THERMAL
4 1 65 0.127 768 THERMAL
J2.1 J1.1
4 1 1 0.381 1280 THERMAL
3 1 2 0.635 256 THERMAL
2 1 2 0.254 256 THERMAL
1 1 65 0.127 768 THERMAL
*END*`);
  const segments = (layer: string) => cad.layers.find(l => l.id === layer)?.paths.map(p => [p.points, p.width]);
  assert.deepEqual(segments("B.Cu"), [
    [[[1, 1], [2, 1]], 0.254],
    [[[2, 1], [3, 1]], 0.635],
    [[[3, 1], [2, 1]], 0.635],
    [[[2, 1], [1, 1]], 0.254]
  ]);
  assert.deepEqual(segments("F.Cu"), [
    [[[3, 1], [4, 1]], 0.381],
    [[[4, 1], [3, 1]], 0.381]
  ]);
});

test("an uncached PADS pour floods its connected island and clears another net", () => {
  const cad = parsePadsAsc(`!PADS-LAYOUT-V9.5-BASIC-TEST
*PCB*
MAXIMUMLAYER 2
PLNSEPGAP 300000
*ROUTE*
*SIGNAL* GND
1500000 3000000 1 300000 0
6000000 3000000 65 300000 0
*SIGNAL* OTHER
7500000 0 1 300000 0
7500000 12000000 65 300000 0
*POUR*
G POUROUT 0 0 1 0 G GND
POLY 5 0 300000 1
0 0
15000000 0
15000000 12000000
0 12000000
0 0
*END*`);
  const pour = cad.layers.find(l => l.id === "F.Cu")!.paths.find(p => p.pour && p.filled)!;
  assert.equal(pour.net, "GND");
  assert.ok(cad.warnings.some(w => w.includes("uncached pours")));
  const mask = new CopperMask([[0, 0], [10, 8]], 0.05);
  mask.polygon([pour.points, ...pour.holes ?? []]);
  let cells = 0;
  for (let i = 0; i < mask.bits.length; i++) if (mask.bits[i]) {
    assert.ok(mask.point(i)[0] < 4.7);
    cells++;
  }
  assert.ok(cells * mask.step ** 2 > 25);
});

const vendors = [
  { id: "esp32-s3-devkitc-1", folder: "s3", asc: "PCB_ESP32-S3-DevKitC-1_V1.1_20220429.asc", top: "top.pho", bottom: "bot.pho", offset: [25.4, 25.4] },
  { id: "esp32-devkitc-v4", folder: "devkitc", asc: "ESP32_DevKitc_V4-ForPADS9.5_20171206A.asc", top: "top.pho", bottom: "bottom.pho", offset: [500, 400] }
] as const;
const vendorSamples = process.env.SB_VENDOR_SAMPLES;
for (const vendor of vendors) test(`${vendor.id} rendered copper against the Gerbers`, { skip: !vendorSamples }, async t => {
  const root = join(vendorSamples!, vendor.folder), files = readdirSync(root, { recursive: true, encoding: "utf8" });
  const read = (name: string) => {
    const file = files.find(f => basename(f) === name);
    assert.ok(file, `missing vendor sample ${name}`);
    return readFileSync(join(root, file), "latin1");
  };
  await loadBoardGeometry(vendor.id);
  const def = CATALOG.find(d => d.type === vendor.id)!, pcb = def.style!.pcb!, markup = drawBoard(def);
  const cad = parsePadsAsc(read(vendor.asc)), outline = cad.outline.flat();
  const s3 = vendor.folder === "s3";
  const anchor = s3 ? "J1" : "J2";
  const [ax, ay] = cad.pads.find(p => p.part === anchor && p.number === "1")!.at;
  const [gx, gy] = pcb.pads[pcb.pinPads[`${anchor}_1`]];
  const toMm = ([x, y]: Point): Point => s3 ? [ax - (y - gy) * 2.54, ay - (x - gx) * 2.54] : [ax + (y - gy) * 2.54, ay + (x - gx) * 2.54];
  for (const side of sides) await t.test(side, t => {
    const reference = new CopperMask(outline), model = new CopperMask(outline);
    const plots = parseGerber(read(vendor[side]), vendor[side]);
    const shift = ([x, y]: Point): Point => [x - vendor.offset[0], y - vendor.offset[1]];
    if (side === "top") {
      const matchingFlashes = plots.pads.filter(f => {
        const [x, y] = shift(f.at);
        return cad.pads.some(p => Math.hypot(x - p.at[0], y - p.at[1]) < 0.001);
      }).length;
      assert.ok(matchingFlashes > 25, `photoplot registration matches only ${matchingFlashes} pads`);
    }
    let profiles = 0;
    const strokes: { a: Point; b: Point; width: number }[] = [];
    for (const layer of plots.layers) for (const path of layer.paths) {
      if (path.nonImaging) continue;
      const points = path.points.map(shift), bit = path.polarity === "clear" ? 0 : 1;
      if (!path.filled && points.every(p => cad.outline.some(ring => ring.slice(1).some((q, i) => distance(p, ring[i], q) < 0.004)))) {
        profiles++;
        continue;
      }
      if (path.filled) reference.polygon([points, ...(path.holes ?? []).map(hole => hole.map(shift))], bit);
      else {
        reference.stroke(points, path.width, bit);
        if (bit) for (let i = 1; i < points.length; i++) {
          strokes.push({ a: points[i - 1], b: points[i], width: path.width });
        }
      }
    }
    assert.ok(profiles >= 4, `found ${profiles} plotted profile segments`);
    for (const drill of cad.drills) reference.stroke(drill.end ? [drill.at, drill.end] : [drill.at], drill.diameter, 0);
    const { fills, tracks } = renderedLayer(markup, side);
    const plottedWidths = (a: Point, b: Point, tolerance: number) => strokes
      .filter(s => distance(a, s.a, s.b) < tolerance && distance(b, s.a, s.b) < tolerance)
      .map(s => s.width);
    const routed = cad.layers.find(l => l.id === (side === "top" ? "F.Cu" : "B.Cu"))!.paths.filter(p => !p.pour && !p.filled && !p.closed);
    for (const { points: [a, b], width, net } of routed) {
      const widths = plottedWidths(a, b, 0.001);
      assert.ok(widths.some(w => Math.abs(w - width) < 0.001),
        `${net} track at ${JSON.stringify([a, b])} is ${width} mm in the import, Gerber widths: [${widths}]`);
    }
    let renderedSegments = 0;
    for (const { rings, width } of tracks) for (const ring of rings) {
      const points = ring.map(toMm);
      for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]];
        const widths = plottedWidths(a, b, 0.02);
        assert.ok(widths.some(w => width === Math.round(w / 2.54 * 100) / 100),
          `SVG track at ${JSON.stringify([a, b])} is ${width * 2.54} mm, Gerber widths: [${widths}]`);
        renderedSegments++;
      }
    }
    assert.equal(renderedSegments, routed.length);
    const paint = (item: Drawing) => {
      const rings = item.rings.map(ring => ring.map(toMm));
      if (item.filled) model.polygon(rings);
      if (item.width) for (const ring of rings) model.stroke(ring, item.width * 2.54);
    };
    tracks.forEach(paint);
    boardPads(pcb, side, toMm, model);
    const before = model.bits.slice();
    fills.forEach(paint);
    tracks.forEach(paint);
    boardPads(pcb, side, toMm, model);
    let total = 0, missed = 0, baseline = 0, extra = 0, off = 0;
    const examples: Point[] = [];
    for (let i = 0; i < reference.bits.length; i++) {
      if (reference.bits[i]) {
        total++; missed += Number(!model.bits[i]); baseline += Number(!before[i]);
      }
      else if (model.bits[i]) {
        extra++;
        if (!reference.nearby(i, 3)) {
          off++;
          if (examples.length < 5) examples.push(model.point(i));
        }
      }
    }
    const percent = (n: number) => (100 * n / total).toFixed(3);
    t.diagnostic(`Gerber covered before ${percent(total - baseline)}%, after ${percent(total - missed)}%; missing ${percent(missed)}%, extra ${percent(extra)}%`);
    // The remaining area is largely teardrops, layer-specific pad/thermal details and photoplot edge scallops.
    assert.ok(missed / total < 0.01, `${percent(missed)}% of Gerber copper is missing`);
    assert.equal(off, 0, `samples beyond the 0.075 mm SVG/grid tolerance at ${JSON.stringify(examples)}`);
  });
});

const eagleBoards = [
  { id: "arduino-nano", file: "A00005-cad-files/NanoV3.3.brd", anchor: ["J1", "1"], axes: [1, -1] },
  { id: "arduino-uno-r3", file: "A000066-cad-files/UNO-TH_Rev3e.brd", anchor: ["IOH", "10"], axes: [1, -1] },
  { id: "arduino-mega-2560", file: "A000067-cad-files/MEGA2560_Rev3e.brd", anchor: ["JP6", "1"], axes: [1, -1] }
] as const;
for (const spec of eagleBoards) test(`${spec.id} pours stay inside their Eagle polygons and clear other nets`, { skip: !pcbSamples }, async t => {
  await loadBoardGeometry(spec.id);
  const def = CATALOG.find(d => d.type === spec.id)!, pcb = def.style!.pcb!, markup = drawBoard(def);
  const source = readFileSync(join(pcbSamples!, spec.file), "utf8"), cad = parseEagleDocument(source);
  const tree = xml(source);
  type Xml = typeof tree;
  const select = (n: Xml, tag: string) => n.children.filter(c => c.tag === tag);
  const get = (n: Xml, tag: string) => select(n, tag)[0];
  const board = get(get(get(tree, "eagle"), "drawing"), "board"), signals = select(get(board, "signals"), "signal");
  const classes = new Map(signals.map(n => [n.a.name, n.a.class ?? "0"]));
  const classSpacing = new Map(select(get(board, "classes"), "class").flatMap(c =>
    select(c, "clearance").map(s => [`${c.a.number}:${s.a.class}`, Number(s.a.value)] as const)));
  const params = new Map(select(get(board, "designrules"), "param").map(n => [n.a.name, n.a.value]));
  const rule = (name: string) => {
    const value = params.get(name)!;
    return parseFloat(value) * (value.endsWith("mil") ? 0.0254 : 1);
  };
  const [ref, number] = spec.anchor;
  const [ax, ay] = cad.pads.find(p => p.part === ref && p.number === number)!.at;
  const pin = spec.id === "arduino-nano" ? "P1" : "SCL", [gx, gy] = pcb.pads[pcb.pinPads[pin]];
  const toMm = ([x, y]: Point): Point => [ax + (x - gx) * 2.54 * spec.axes[0], ay + (y - gy) * 2.54 * spec.axes[1]];
  for (const side of sides) await t.test(side, t => {
    const layer = side === "top" ? "F.Cu" : "B.Cu", cadLayer = side === "top" ? "1" : "16";
    const pours = signals.flatMap(signal => select(signal, "polygon").filter(p => p.a.layer === cadLayer).map(p => ({
      net: signal.a.name, rank: Number(p.a.rank ?? 1), isolate: Number(p.a.isolate ?? 0),
      outline: select(p, "vertex").map((p): Point => [Number(p.a.x), Number(p.a.y)])
    }))).sort((a, b) => a.rank - b.rank);
    const { fills } = renderedLayer(markup, side);
    assert.equal(fills.length, pours.length);
    const higher: { net: string; rings: Point[][]; isolate: number }[] = [];
    const grid = () => new CopperMask(cad.outline.flat(), 0.05);
    const sourceArea = grid(), filledArea = grid();
    for (const [i, pour] of pours.entries()) {
      const rings = fills[i].rings.map(r => r.map(toMm)), allowed = grid(), actual = grid(), blocked = grid();
      allowed.polygon([pour.outline]);
      sourceArea.polygon([pour.outline]);
      actual.polygon(rings);
      filledArea.polygon(rings);
      const clearance = (name: string, net?: string) => {
        const a = classes.get(pour.net) ?? "0", b = classes.get(net ?? "") ?? "0";
        return Math.max(pour.isolate, rule(name), classSpacing.get(`${a}:${b}`) ?? 0, classSpacing.get(`${b}:${a}`) ?? 0);
      };
      for (const p of cad.layers.find(l => l.id === layer)!.paths) {
        if (p.pour || !p.net || p.net === pour.net) continue;
        blocked.stroke(p.points, p.width + 2 * clearance("mdWireWire", p.net));
      }
      for (const via of cad.vias) if (via.net !== pour.net && via.layers.includes(layer)) {
        blocked.stroke([via.at], via.diameter + 2 * clearance("mdWireVia", via.net));
      }
      for (const p of cad.pads) if (p.net !== pour.net && p.layers.includes(layer)) {
        const m = clearance("mdWirePad", p.net), [w, h] = p.size;
        const angle = p.rotation * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
        const place = ([x, y]: Point): Point => [p.at[0] + x * c - y * s, p.at[1] + x * s + y * c];
        if (p.contours?.length) {
          const contours = p.contours.map(ring => ring.map(place));
          blocked.polygon(contours);
          for (const ring of contours) blocked.stroke([...ring, ring[0]], 2 * m);
        } else if (p.shape === "circle" || p.shape === "oblong") {
          const dx = Math.max(0, w - h) / 2, dy = Math.max(0, h - w) / 2;
          blocked.stroke([place([-dx, -dy]), place([dx, dy])], Math.min(w, h) + 2 * m);
        } else {
          const r = p.radius ?? 0, corners: Point[] = [[w / 2 - r, h / 2 - r],[-w / 2 + r, h / 2 - r],[-w / 2 + r, -h / 2 + r],[w / 2 - r, -h / 2 + r]];
          const contour = corners.flatMap(([x,y], k) => Array.from({ length: 9 }, (_, j) => {
            const theta = (k + j / 8) * Math.PI / 2;
            return place([x + (r + m) * Math.cos(theta), y + (r + m) * Math.sin(theta)]);
          }));
          blocked.polygon([contour]);
        }
      }
      for (const drill of cad.drills) if (!drill.plated) blocked.stroke([drill.at], drill.diameter + 2 * rule("mdCopperDimension"));
      for (const p of higher) if (p.net !== pour.net) {
        blocked.polygon(p.rings);
        const width = 2 * Math.max(p.isolate, clearance("mdWireWire", p.net));
        for (const ring of p.rings) blocked.stroke(ring, width);
      }
      let count = 0;
      for (let j = 0; j < actual.bits.length; j++) if (actual.bits[j]) {
        if (!allowed.bits[j] || blocked.bits[j]) assert.fail(`${side} ${pour.net} violates outline/clearance at ${actual.point(j)}`);
        count++;
      }
      assert.ok(count > 0, `${side} ${pour.net} has no flood`);
      higher.push({ net: pour.net, rings, isolate: pour.isolate });
    }
    const area = (mask: CopperMask) => mask.bits.reduce((sum, bit) => sum + bit, 0);
    t.diagnostic(`Eagle polygon outline area filled before 0%, after ${(100 * area(filledArea) / area(sourceArea)).toFixed(1)}%`);
  });
});

test("iCEBreaker stores all KiCad filled_polygon vertices exactly in native units", { skip: !pcbSamples }, async () => {
  await loadBoardGeometry("icebreaker");
  const def = CATALOG.find(d => d.type === "icebreaker")!, pcb = def.style!.pcb!;
  const [scale] = pcb.fills.transform!;
  assert.equal(scale, 1 / 2_540_000);
  const root = parseSExpr(readFileSync(join(pcbSamples!, "icebreaker-v1.0e.kicad_pcb"), "utf8"))[0] as ReturnType<typeof parseSExpr>;
  const expected = new Map<string, Point[][]>();
  for (const zone of children(root, "zone")) for (const fill of children(zone, "filled_polygon")) {
    const layer = String(child(fill, "layer")![1]);
    const rings = expected.get(layer) ?? [];
    const points = children(child(fill, "pts")!, "xy").map(([,x,y]): Point => [Math.round(Number(x) * 1e6), Math.round(Number(y) * 1e6)]);
    const ring = points.filter((p, i) => !i || p[0] !== points[i - 1][0] || p[1] !== points[i - 1][1]);
    if (ring[0][0] !== ring.at(-1)![0] || ring[0][1] !== ring.at(-1)![1]) ring.push(ring[0]);
    rings.push(ring);
    expected.set(layer, rings);
  }
  for (const [layer, rings] of expected) {
    const paths = layer === "F.Cu" ? pcb.fills.top : layer === "B.Cu" ? pcb.fills.bottom : pcb.fills.inner[layer];
    assert.ok(paths.every(([width]) => width === 0));
    assert.deepEqual(paths.flatMap(([, path]) => svgContours(path)), rings, layer);
  }
});
