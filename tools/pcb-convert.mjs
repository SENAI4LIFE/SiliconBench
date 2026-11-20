// Usage: node tools/pcb-convert.mjs <directory containing the four official CAD files>
// Only derived geometry and attribution notices are written; CAD files remain outside the repository.
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseEagle, xml } from '../src/importers/eagle-brd.ts';
import { parsePadsAsc } from '../src/importers/pads-asc.ts';
import { parseKicadDocument } from '../src/importers/kicad-pcb.ts';
export { parsePadsAsc };
export { parseEagle, xml };
const grid = 2.54, rad = Math.PI / 180;
const round = n => Math.round(n * 100) / 100;
const point = (x, y) => [Number(x), Number(y)];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const decode = s => s.replace(/&(?:quot|apos|lt|gt|amp);/g, s => ({ '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>', '&amp;': '&' })[s]);

export function sexpr(text) {
  const root = [], stack = [root];
  for (const m of text.matchAll(/\(|\)|"(?:\\.|[^"\\])*"|[^\s()]+/g)) {
    const t = m[0];
    if (t === '(') { const a = []; stack.at(-1).push(a); stack.push(a); }
    else if (t === ')') stack.pop();
    else stack.at(-1).push(t[0] === '"' ? JSON.parse(t) : t);
  }
  if (stack.length !== 1) throw Error('Unbalanced KiCad file');
  return root[0];
}
const ks = (n, tag) => n.filter(c => Array.isArray(c) && c[0] === tag);
const k = (n, tag) => ks(n, tag)[0];
const xy = n => point(n[1], n[2]);
const rotate = (p, angle) => [p[0] * Math.cos(angle * rad) - p[1] * Math.sin(angle * rad), p[0] * Math.sin(angle * rad) + p[1] * Math.cos(angle * rad)];

// Circular curves remain SVG arcs. Polygonal outlines sample arcs at <= 2 degrees.
function curved(a, b, degrees) {
  if (!degrees) return { a, b };
  const theta = degrees * rad, dx = b[0] - a[0], dy = b[1] - a[1];
  const c = [(a[0] + b[0]) / 2 - dy / (2 * Math.tan(theta / 2)), (a[1] + b[1]) / 2 + dx / (2 * Math.tan(theta / 2))];
  return { a, b, c, sweep: degrees, r: dist(a, c) };
}
function threePointArc(a, m, b) {
  const d = 2 * (a[0] * (m[1] - b[1]) + m[0] * (b[1] - a[1]) + b[0] * (a[1] - m[1]));
  if (Math.abs(d) < 1e-12) throw Error('Degenerate arc');
  const q = p => p[0] ** 2 + p[1] ** 2;
  const c = [(q(a) * (m[1] - b[1]) + q(m) * (b[1] - a[1]) + q(b) * (a[1] - m[1])) / d,
    (q(a) * (b[0] - m[0]) + q(m) * (a[0] - b[0]) + q(b) * (m[0] - a[0])) / d];
  const ang = p => Math.atan2(p[1] - c[1], p[0] - c[0]) / rad;
  const positive = v => (v + 720) % 360;
  let sweep = positive(ang(b) - ang(a));
  if (positive(ang(m) - ang(a)) > sweep) sweep -= 360;
  return { a, b, c, sweep, r: dist(a, c) };
}
function sample(e) {
  if (!e.c) return [e.a, e.b];
  const n = Math.ceil(Math.abs(e.sweep) / 2), a = Math.atan2(e.a[1] - e.c[1], e.a[0] - e.c[0]);
  return Array.from({ length: n + 1 }, (_, i) => [e.c[0] + e.r * Math.cos(a + e.sweep * rad * i / n), e.c[1] + e.r * Math.sin(a + e.sweep * rad * i / n)]);
}

export function parseKicad(text) {
  const doc = sexpr(text), out = { tracks: [], vias: [], pads: [], parts: [], edges: [], silk: [], holes: [], omitted: [] };
  const line = n => k(n, 'mid') ? threePointArc(xy(k(n, 'start')), xy(k(n, 'mid')), xy(k(n, 'end'))) : { a: xy(k(n, 'start')), b: xy(k(n, 'end')) };
  for (const n of [...ks(doc, 'gr_line'), ...ks(doc, 'gr_arc')]) if (k(n, 'layer')?.[1] === 'Edge.Cuts') out.edges.push(line(n));
  for (const n of [...ks(doc, 'segment'), ...ks(doc, 'arc')]) {
    const layer = k(n, 'layer')[1];
    out.tracks.push({ ...line(n), width: +k(n, 'width')[1], side: layer === 'F.Cu' ? 'top' : layer === 'B.Cu' ? 'bottom' : layer });
  }
  for (const n of ks(doc, 'via')) out.vias.push([...xy(k(n, 'at')), +k(n, 'size')[1] / 2, +(k(n, 'drill')?.[1] ?? 0) / 2]);
  for (const fp of [...ks(doc, 'footprint'), ...ks(doc, 'module')]) {
    const ref = ks(fp, 'property').find(n => n[1] === 'Reference')?.[2] ?? ks(fp, 'fp_text').find(n => n[1] === 'reference')?.[2];
    const value = ks(fp, 'property').find(n => n[1] === 'Value')?.[2] ?? ks(fp, 'fp_text').find(n => n[1] === 'value')?.[2] ?? '';
    const at = xy(k(fp, 'at')), angle = +(k(fp, 'at')[3] ?? 0), side = k(fp, 'layer')[1] === 'B.Cu' ? 'bottom' : 'top';
    // KiCad local Y points down; positive footprint rotation is counterclockwise on screen.
    const local = p => { const q = rotate(p, -angle); return [q[0] + at[0], q[1] + at[1]]; };
    const lines = [...ks(fp, 'fp_line'), ...ks(fp, 'fp_arc')].filter(n => ['F.SilkS', 'F.Fab', 'B.SilkS', 'B.Fab'].includes(k(n, 'layer')?.[1]));
    const fab = lines.filter(n => k(n, 'layer')[1].endsWith('.Fab'));
    let body = (fab.length ? fab : lines).flatMap(n => sample(line(n)));
    for (const n of ks(fp, 'fp_rect').filter(n => ['F.Fab', 'B.Fab'].includes(k(n, 'layer')?.[1]))) body.push(xy(k(n, 'start')), xy(k(n, 'end')));
    for (const n of ks(fp, 'fp_circle').filter(n => k(n, 'layer')[1].endsWith('.Fab'))) {
      const c = xy(k(n, 'center')), r = dist(c, xy(k(n, 'end'))); body.push([c[0] - r, c[1] - r], [c[0] + r, c[1] + r]);
    }
    const padBounds = [];
    for (const p of ks(fp, 'pad')) {
      const pos = xy(k(p, 'at')), size = xy(k(p, 'size')), layers = k(p, 'layers').slice(1), drill = k(p, 'drill');
      const d = drill ? Number(drill[1] === 'oval' ? drill[2] : drill[1]) : 0;
      if (p[2] === 'np_thru_hole') { out.holes.push([...local(pos), d / 2]); continue; }
      if (!layers.some(l => l.endsWith('.Cu'))) continue;
      out.pads.push({ ref, num: p[1], at: local(pos), w: size[0], h: size[1], rot: -Number(k(p, 'at')[3] ?? angle), shape: p[3] === 'circle' ? 'circle' : p[3] === 'oval' ? 'oblong' : 'rect', side: layers.includes('*.Cu') ? 'both' : layers.includes('F.Cu') ? 'top' : 'bottom', drill: d, radius: p[3] === 'roundrect' ? Math.min(...size) * +k(p, 'roundrect_rratio')[1] : 0 });
      padBounds.push([pos[0] - size[0] / 2, pos[1] - size[1] / 2], [pos[0] + size[0] / 2, pos[1] + size[1] / 2]);
    }
    if (!body.length || Math.min(...body.map(p => p[0])) === Math.max(...body.map(p => p[0])) || Math.min(...body.map(p => p[1])) === Math.max(...body.map(p => p[1]))) body = padBounds;
    // Logos are silkscreen, not populated components. Mechanical footprints were retained as holes.
    if (/logos:/i.test(fp[1])) { out.omitted.push('silkscreen logo'); continue; }
    if (!body.length) { out.omitted.push(`${ref} (${fp[1]}: documentation only)`); continue; }
    const xs = body.map(p => p[0]), ys = body.map(p => p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    out.parts.push({ ref, value, package: fp[1], at: local([(minX + maxX) / 2, (minY + maxY) / 2]), w: maxX - minX, h: maxY - minY, rot: -angle, side });
    for (const n of lines.filter(n => k(n, 'layer')[1].endsWith('.SilkS'))) { const e = line(n); out.silk.push({ ...e, a: local(e.a), b: local(e.b), c: e.c && local(e.c), side }); }
  }
  const document=parseKicadDocument(text);
  out.texts=document.layers.flatMap(l=>l.texts.map(t=>({...t,layer:l.id,side:l.side??'top'})));
  return out;
}

/** Adapts a PcbDocument (PADS importer) to the converter's raw shape: part bodies from their own decal outlines. */
export function rawFromDocument(doc) {
  const out = { tracks: [], vias: [], pads: [], parts: [], edges: [], silk: [], holes: [], texts: [], omitted: [] };
  const side = l => /^B\./.test(l) ? 'bottom' : /^F\./.test(l) ? 'top' : l;
  const segments = (pts, closed) => { const e = []; for (let i = 1; i < pts.length; i++) e.push({ a: pts[i - 1], b: pts[i] }); if (closed && pts.length > 2 && dist(pts[0], pts.at(-1)) > 1e-6) e.push({ a: pts.at(-1), b: pts[0] }); return e; };
  for (const layer of doc.layers) {
    if (layer.kind === 'copper') for (const path of layer.paths) { if (path.filled || path.closed || path.polarity === 'clear') continue; for (const e of segments(path.points, false)) out.tracks.push({ ...e, width: path.width, side: side(layer.id) }); }
    if (layer.kind === 'silk') {
      for (const path of layer.paths) for (const e of segments(path.points, path.closed)) out.silk.push({ ...e, side: side(layer.id) });
      for (const t of layer.texts) out.texts.push({ ...t, layer: layer.id, side: side(layer.id) });
    }
  }
  for (const loop of doc.outline) for (const e of segments(loop, true)) if (dist(e.a, e.b) > 1e-6) out.edges.push(e);
  for (const v of doc.vias) out.vias.push([v.at[0], v.at[1], v.diameter / 2, v.drill / 2]);
  const drills = doc.drills.filter(d => !d.end);
  const drillAt = at => drills.find(d => d.plated && dist(d.at, at) < 1e-3);
  for (const pad of doc.pads) {
    const both = pad.layers.includes('F.Cu') && pad.layers.includes('B.Cu');
    out.pads.push({ ref: pad.part, num: pad.number, at: pad.at, w: pad.size[0], h: pad.size[1], rot: pad.rotation, shape: pad.shape === 'circle' ? 'circle' : pad.shape === 'oblong' ? 'oblong' : 'rect', side: both ? 'both' : pad.layers.includes('B.Cu') ? 'bottom' : 'top', drill: drillAt(pad.at)?.diameter ?? 0, radius: pad.radius ?? 0 });
  }
  for (const d of drills) if (!d.plated) out.holes.push([d.at[0], d.at[1], d.diameter / 2]);
  const graphics = new Map();
  for (const layer of doc.layers) if (layer.kind === 'silk' || layer.kind === 'other') for (const path of layer.paths) if (path.component) { const list = graphics.get(path.component) ?? []; list.push(...path.points); graphics.set(path.component, list); }
  for (const part of doc.parts) {
    // Body extent in the part's own frame, so the rendered body rotates about its real centre.
    const inverse = q => { const dx = q[0] - part.position[0], dy = q[1] - part.position[1], x = part.side === 'bottom' ? -dx : dx; return rotate([x, dy], -part.rotation); };
    // Module antennas and connector shells genuinely overhang the PCB edge, so the outline is not clipped.
    let local = (graphics.get(part.ref) ?? []).map(inverse);
    const padLocal = doc.pads.filter(q => q.part === part.ref).flatMap(q => { const c = inverse(q.at), h = Math.max(q.size[0], q.size[1]) / 2; return [[c[0] - h, c[1] - h], [c[0] + h, c[1] + h]]; });
    if (!local.length || Math.min(...local.map(q => q[0])) === Math.max(...local.map(q => q[0]))) local = padLocal;
    if (!local.length) { out.omitted.push(`${part.ref} (${part.footprint}: no geometry)`); continue; }
    const xs = local.map(q => q[0]), ys = local.map(q => q[1]), cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const c = rotate([cx, cy], part.rotation), at = [part.position[0] + (part.side === 'bottom' ? -c[0] : c[0]), part.position[1] + c[1]];
    out.parts.push({ ref: part.ref, value: part.value, package: part.footprint, at, w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), rot: part.side === 'bottom' ? -part.rotation : part.rotation, side: part.side });
  }
  return out;
}

function polygon(edges) {
  const todo = edges.slice(), loops = [];
  while (todo.length) {
    const e = todo.shift(), loop = sample(e); let end = e.b;
    while (dist(end, loop[0]) > 0.001) {
      const i = todo.findIndex(e => dist(e.a, end) < 0.001 || dist(e.b, end) < 0.001);
      if (i < 0) throw Error(`Open board outline at ${end}`);
      const e = todo.splice(i, 1)[0], pts = sample(e);
      if (dist(e.b, end) < 0.001) pts.reverse();
      loop.push(...pts.slice(1)); end = pts.at(-1);
    }
    loops.push(loop);
  }
  // Edge.Cuts also contains closed internal cutouts: the largest loop is the perimeter.
  const area = p => Math.abs(p.reduce((a, q, i) => { const r = p[(i + 1) % p.length]; return a + q[0] * r[1] - r[0] * q[1]; }, 0));
  return loops.sort((a, b) => area(b) - area(a));
}

const urls = [
  'https://docs.arduino.cc/static/e3c4fe1f9bee7ec63df398422b3257f4/A000005-cad-files.zip',
  'https://docs.arduino.cc/static/6bb7a3ca51ebee82a252f60c0b418787/A000066-cad-files.zip',
  'https://docs.arduino.cc/static/00ab83283ad8f7aae17832d0fe1b1d51/A000067-cad-files.zip',
  'https://github.com/icebreaker-fpga/icebreaker/blob/master/hardware/v1.0e/icebreaker.kicad_pcb',
  'https://documentation.espressif.com/ESP32-S3-DevKitC-1_Reference_Design.zip',
  'https://documentation.espressif.com/esp32-devkitc-v4_reference_design.zip'
];

export function attribution(type, text) {
  if (type.startsWith('esp32')) return {
    creator: 'Espressif Systems',
    copyright: ['Copyright (c) Espressif Systems (Shanghai) Co., Ltd.'],
    licence: 'Espressif reference design (no licence file in the package)',
    licenceUrl: 'https://www.espressif.com/en/support/download/documents/development-board',
    changes: 'PCB geometry was converted from the PADS ASCII layout in Espressif\'s published reference design to compact simulator grid coordinates and SVG paths.'
  };
  const copyright = type === 'icebreaker'
    ? ks(k(sexpr(text), 'title_block'), 'comment').map(c => c[2]).filter(c => /\(C\)|copyright/i.test(c))
    : [...new Set([...text.matchAll(/<description>(Copyright[^<]*)<\/description>/gi)].map(m => decode(m[1])))];
  if (!copyright.length) throw Error(`Missing upstream copyright for ${type}`);
  return {
    creator: type === 'icebreaker' ? 'Piotr Esden-Tempski; 1BitSquared' : 'Arduino LLC',
    copyright,
    licence: 'CC BY-SA 4.0',
    licenceUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    changes: 'PCB geometry was converted from the upstream CAD layout to compact simulator grid coordinates and SVG paths.'
  };
}

function findFile(root, name) {
  for (const e of readdirSync(root, { withFileTypes: true })) {
    if (e.isFile() && e.name === name) return join(root, e.name);
    if (e.isDirectory()) { const f = findFile(join(root, e.name), name); if (f) return f; }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const roots = process.argv.slice(2).filter(a => !a.startsWith('--')), root = roots[0];
  if (!root) throw Error('Provide the directory containing the official CAD files');
  const specs = [
    ['arduino-nano', 'NanoV3.3.brd', 'Nano V3.3'],
    ['arduino-uno-r3', 'UNO-TH_Rev3e.brd', 'UNO TH Rev3e'],
    ['arduino-mega-2560', 'MEGA2560_Rev3e.brd', 'Mega 2560 Rev3e'],
    ['icebreaker', 'icebreaker-v1.0e.kicad_pcb', 'v1.0e release (PCB title block V1.0d)'],
    ['esp32-s3-devkitc-1', 'PCB_ESP32-S3-DevKitC-1_V1.1_20220429.asc', 'PCB V1.1 (2022-04-29), reference design package 2026-06-17'],
    ['esp32-devkitc-v4', 'ESP32_DevKitc_V4-ForPADS9.5_20171206A.asc', 'PCB 2017-12-06A, reference design r2.1']
  ];
  for (const [i, [type, name, revision]] of specs.entries()) {
    const file = roots.map(r => findFile(r, name)).find(Boolean); if (!file) throw Error(`Missing ${name}`);
    const pads = name.endsWith('.asc'), text = readFileSync(file, pads ? 'latin1' : 'utf8');
    const raw = pads ? rawFromDocument(parsePadsAsc(text, name)) : name.endsWith('.brd') ? parseEagle(text) : parseKicad(text);
    if (process.argv.includes('--inspect')) {
      console.log(type, JSON.stringify({ parts: raw.parts, headers: raw.pads.filter(p => /^(JP|J|P|IO|AD|POWER|XIO)/.test(p.ref)), outline: polygon(raw.edges), tracks: raw.tracks.length, omitted: raw.omitted }));
      continue;
    }
    convert(type, raw, { file: basename(file), url: urls[i], revision, ...attribution(type, text) });
  }
}

function correspondences(type) {
  const pairs = [], row = (ref, ids, reverse = false) => ids.forEach((id, i) => pairs.push([id, ref, String(reverse ? ids.length - i : i + 1)]));
  const top = ['SCL', 'SDA', 'AREF', 'GND_t', 'D13', 'D12', 'D11', 'D10', 'D9', 'D8'];
  const power = ['NC', 'IOREF', 'RESET', '3V3', type === 'arduino-mega-2560' ? '5V_p' : '5V', 'GND_5', 'GND_6', 'VIN'];
  if (type === 'esp32-s3-devkitc-1') {
    for (const ref of ['J1', 'J3']) row(ref, Array.from({ length: 22 }, (_, i) => `${ref}_${i + 1}`));
  } else if (type === 'esp32-devkitc-v4') {
    for (const ref of ['J2', 'J3']) row(ref, Array.from({ length: 19 }, (_, i) => `${ref}_${i + 1}`));
  } else if (type === 'arduino-nano') {
    row('J1', Array.from({ length: 15 }, (_, i) => `P${i + 1}`));
    row('J2', Array.from({ length: 15 }, (_, i) => `P${30 - i}`));
  } else if (type === 'icebreaker') {
    for (const [name, ref] of [['P1A', 'J21'], ['P1B', 'J22'], ['P2', 'J23']]) row(ref, Array.from({ length: 12 }, (_, i) => `${name}_${i + 1}`));
  } else {
    const mega = type === 'arduino-mega-2560';
    row(mega ? 'JP6' : 'IOH', top, !mega);
    row(mega ? 'PWML' : 'IOL', Array.from({ length: 8 }, (_, i) => `D${7 - i}`), true);
    row('POWER', power);
    if (mega) {
      row('COMMUNICATION', Array.from({ length: 8 }, (_, i) => `D${14 + i}`), true);
      row('ADCL', Array.from({ length: 8 }, (_, i) => `A${i}`));
      row('ADCH', Array.from({ length: 8 }, (_, i) => `A${i + 8}`));
      row('XIO', ['5V_a', '5V_b', ...Array.from({ length: 32 }, (_, i) => `D${22 + i}`), 'GND_a', 'GND_b']);
    } else row('AD', Array.from({ length: 6 }, (_, i) => `A${i}`));
  }
  return pairs;
}

// Enumerate orthogonal rotations/reflections with a fixed 1/2.54 scale, and fit translation.
export function fitHeaders(pairs) {
  let best;
  for (const swap of [false, true]) for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    const matrix = swap ? [0, sx, sy, 0] : [sx, 0, 0, sy];
    const apply = p => [(matrix[0] * p[0] + matrix[1] * p[1]) / grid, (matrix[2] * p[0] + matrix[3] * p[1]) / grid];
    const offsets = pairs.map(([from, to]) => { const q = apply(from); return [to[0] - q[0], to[1] - q[1]]; });
    const offset = [0, 1].map(i => offsets.reduce((s, p) => s + p[i], 0) / offsets.length);
    const error = offsets.reduce((s, p) => s + dist(p, offset) ** 2, 0);
    if (!best || error < best.error) best = { matrix, offset, error };
  }
  return best;
}

export function convert(type, raw, source) {
  // KiCad uses a Y-down frame; Eagle and PADS use Y-up. A top view must never mirror the board.
  const yUp = type !== 'icebreaker';
  const loops = polygon(raw.edges), perimeter = loops[0];
  // Non-collinear reference header positions, in the real outline's (-.5,-.5) frame.
  // Unlike the previous illustration these preserve the actual pitch and row spacing.
  const anchors = {
    'arduino-nano': [['P1', [15, 0]], ['P15', [1, 0]], ['P30', [15, 6]]],
    'arduino-uno-r3': [['SCL', [18.796 / grid - 0.5, 0.5]], ['D0', [24.5, 0.5]], ['NC', [10.5, 19.5]]],
    'arduino-mega-2560': [['SCL', [(18.796 + 0.0256) / grid - 0.5, (53.3272 - 50.8) / grid - 0.5]], ['D0', [(63.5 + 0.0256) / grid - 0.5, (53.3272 - 50.8) / grid - 0.5]], ['NC', [(27.94 + 0.0256) / grid - 0.5, (53.3272 - 2.54) / grid - 0.5]]],
    'esp32-s3-devkitc-1': [['J1_1', [0, 9]], ['J1_22', [21, 9]], ['J3_1', [0, 0]]],
    'esp32-devkitc-v4': [['J2_1', [19, 1]], ['J2_19', [1, 1]], ['J3_1', [19, 11]]],
    'icebreaker': [['P1A_1', [(37.32 - 30) / grid - 0.5, (33.53 - 29) / grid - 0.5]], ['P1A_6', [(50.02 - 30) / grid - 0.5, (33.53 - 29) / grid - 0.5]], ['P2_1', [(75.42 - 30) / grid - 0.5, (41.15 - 29) / grid - 0.5]]]
  };
  const identities = correspondences(type);
  const headerPad = id => { const [, ref, num] = identities.find(p => p[0] === id); return raw.pads.find(p => p.ref === ref && p.num === num); };
  const fit = fitHeaders(anchors[type].map(([id, target]) => [headerPad(id).at, target]));
  const m = fit.matrix, det = m[0] * m[3] - m[1] * m[2], flip = det;
  if (fit.error > 1e-10 || det !== (yUp ? -1 : 1)) throw Error(`Unexpected header orientation or pitch for ${type}`);
  let [ox, oy] = fit.offset;
  // PADS boards plug into breadboards: anchors fix orientation and pitch, then whole-pitch shifts bring the
  // outline's top-left to about (-0.5, -0.5) while header pins stay exactly on the 0.1 in grid.
  if (type.startsWith('esp32')) {
    const pts = perimeter.map(p => [(m[0] * p[0] + m[1] * p[1]) / grid + ox, (m[2] * p[0] + m[3] * p[1]) / grid + oy]);
    ox += Math.round(-0.5 - Math.min(...pts.map(p => p[0]))); oy += Math.round(-0.5 - Math.min(...pts.map(p => p[1])));
  }
  const exact = p => [(m[0] * p[0] + m[1] * p[1]) / grid + ox, (m[2] * p[0] + m[3] * p[1]) / grid + oy];
  const map = p => exact(p).map(round);
  // Source angles are counter-clockwise in the source frame; rendered angles follow the mapped direction.
  const textAngle = a => { const c = Math.cos(a * rad), s = Math.sin(a * rad), r = Math.atan2(m[2] * c + m[3] * s, m[0] * c + m[1] * s) / rad; return Math.abs(r) < 1e-9 ? 0 : r; };
  const key = p => `${p[0]},${p[1]}`;
  const path = edges => {
    const es = edges.map(e => ({ ...e, a: map(e.a), b: map(e.b), r: e.r && round(e.r / grid), sweep: e.sweep * flip }));
    const ends = new Map();
    es.forEach((e, i) => { for (const p of [e.a, e.b]) { const v = ends.get(key(p)) ?? []; v.push(i); ends.set(key(p), v); } });
    const seen = new Set(); let result = '';
    for (let i = 0; i < es.length; i++) {
      if (seen.has(i)) continue;
      let index = i, current = es[i].a;
      result += `M${current.join(' ')}`;
      while (index !== undefined) {
        const e = es[index]; seen.add(index);
        const reverse = key(current) !== key(e.a), end = reverse ? e.a : e.b;
        if (e.c) result += `A${e.r} ${e.r} 0 ${Math.abs(e.sweep) > 180 ? 1 : 0} ${(reverse ? -e.sweep : e.sweep) > 0 ? 1 : 0} ${end.join(' ')}`;
        else {
          const absolute = end[0] === current[0] ? `V${end[1]}` : end[1] === current[1] ? `H${end[0]}` : `L${end.join(' ')}`;
          const relative = end[0] === current[0] ? `v${round(end[1] - current[1])}` : end[1] === current[1] ? `h${round(end[0] - current[0])}` : `l${round(end[0] - current[0])} ${round(end[1] - current[1])}`;
          result += relative.length < absolute.length ? relative : absolute;
        }
        current = end; index = ends.get(key(current))?.find(i => !seen.has(i));
      }
    }
    return result;
  };
  const tracks = { top: [], bottom: [], inner: {} };
  for (const side of new Set(['top', 'bottom', ...raw.tracks.map(e => e.side)])) {
    const groups = new Map();
    for (const e of raw.tracks.filter(e => e.side === side)) { const w = round(e.width / grid), list = groups.get(w) ?? []; list.push(e); groups.set(w, list); }
    const paths = [...groups].sort((a, b) => a[0] - b[0]).map(([w, edges]) => [w, path(edges)]);
    if (side === 'top' || side === 'bottom') tracks[side] = paths;
    else tracks.inner[side] = paths;
  }
  const pinPads = {}, omittedSilk = [];
  for (const [id, ref, num] of correspondences(type)) {
    const idx = raw.pads.findIndex(p => p.ref === ref && p.num === num);
    if (idx < 0) throw Error(`Missing header pad ${ref}.${num} for ${id}`);
    pinPads[id] = idx;
  }
  const pcb = {
    source,
    transform: `grid = mm / 2.54; x = (${m[0]}·mmX ${m[1] < 0 ? '-' : '+'} ${Math.abs(m[1])}·mmY) / 2.54 ${ox < 0 ? '-' : '+'} ${Math.abs(round(ox))}; y = (${m[2]}·mmX ${m[3] < 0 ? '-' : '+'} ${Math.abs(m[3])}·mmY) / 2.54 ${oy < 0 ? '-' : '+'} ${Math.abs(round(oy))}; top view; header identities from CAD connector pad numbers; pin coordinates replaced with those pads`,
    outline: perimeter.map(map).filter((p, i, a) => !i || key(p) !== key(a[i - 1])),
    cutouts: loops.slice(1).map(p => p.map(map)),
    tracks,
    vias: raw.vias.map(([x, y, r]) => [...map([x, y]), round(r / grid)]),
    viaDrills: raw.vias.map(v => round(v[3] / grid)),
    pads: raw.pads.map(p => [...map(p.at), round(p.w / grid), round(p.h / grid), round(textAngle(p.rot)), p.shape, p.side, round(p.drill / grid), round(p.radius / grid)]),
    padShapes: Object.fromEntries(raw.pads.flatMap((p, i) => {
      if (!p.octagon) return [];
      const r = p.w / grid / 2, v = r * (Math.SQRT2 - 1);
      const vertices = [[-r, -v], [-v, -r], [v, -r], [r, -v], [r, v], [v, r], [-v, r], [-r, v]];
      return [[i, `M${vertices.map(p => p.map(round).join(' ')).join('L')}Z`]];
    })),
    parts: raw.parts.map(p => { const [x, y] = map(p.at); return { ref: p.ref, value: p.value, package: p.package, x, y, w: round(p.w / grid), h: round(p.h / grid), rot: round(textAngle(p.rot)), side: p.side }; }),
    silk: (() => {
      // Dense bottom artwork (logos, hatching) is faint in the top view; it is dropped when it would dominate the module.
      const top = path(raw.silk.filter(e => e.side === 'top')), bottom = path(raw.silk.filter(e => e.side === 'bottom'));
      if (bottom.length > 40_000) omittedSilk.push(`bottom silkscreen artwork (${bottom.length} path bytes)`);
      return { top, bottom: bottom.length > 40_000 ? '' : bottom };
    })(),
    // Printed silkscreen text only (designators and board markings), compacted to the fields the renderer reads.
    texts: (raw.texts??[]).filter(t=>/SilkS|silk|tPlace|bPlace|tNames|bNames|Names/i.test(t.layer??'silk')&&String(t.text??'').trim()).map(t=>Object.fromEntries(Object.entries({at:map(t.at),text:t.text,size:round(t.size/grid),rotation:round(textAngle(t.rotation)),side:t.side,hidden:t.hidden||undefined,anchor:t.anchor==='middle'?undefined:t.anchor,part:t.part,role:t.role}).filter(([,v])=>v!==undefined))),
    holes: raw.holes.map(([x, y, r]) => [...map([x, y]), round(r / grid)]), pinPads
  };
  const residual = Math.max(...Object.values(pinPads).map(i => dist(map(raw.pads[i].at), exact(raw.pads[i].at))));
  if (residual >= 0.05) throw Error(`Header fit residual ${residual}`);
  const dest = join(dirname(fileURLToPath(import.meta.url)), '../src/circuit/pcb'); mkdirSync(dest, { recursive: true });
  const notice = [source.creator, ...source.copyright, `${source.licence}: ${source.licenceUrl}`, `${source.file}: ${source.url}`, source.revision, source.changes].join('\n').replace(/\*\//g, '* /');
  const text = `/*\n${notice}\n*/\nimport type { BoardPcb } from './types.ts';\nexport const pcb: BoardPcb = ${JSON.stringify(pcb)};\n`;
  if (Buffer.byteLength(text) > 120_000) throw Error(`${type}: ${Buffer.byteLength(text)} bytes exceeds compact-module budget (${Object.entries(pcb).map(([k, v]) => `${k} ${JSON.stringify(v).length}`).join(', ')})`);
  writeFileSync(join(dest, `${type}.ts`), text);
  console.log(`${type}: maximum pin fit residual ${residual.toFixed(6)} grid units; ${Buffer.byteLength(text)} bytes; ${raw.parts.length} parts, ${raw.tracks.length} tracks, ${raw.pads.length} pads`);
  console.log('Excluded:', [...new Set([...raw.omitted, ...omittedSilk])].join('; ') || 'none');
}
