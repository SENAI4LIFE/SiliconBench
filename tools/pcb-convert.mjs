// Usage: node tools/pcb-convert.mjs <directory containing the four official CAD files>
// Only derived geometry and attribution notices are written; CAD files remain outside the repository.
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const grid = 2.54, rad = Math.PI / 180;
const round = n => Math.round(n * 100) / 100;
const point = (x, y) => [Number(x), Number(y)];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const decode = s => s.replace(/&(?:quot|apos|lt|gt|amp);/g, s => ({ '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>', '&amp;': '&' })[s]);

// Eagle's XML contains no mixed-content geometry. Ignore the DTD and never resolve entities.
export function xml(text) {
  const root = { tag: '', a: {}, children: [] }, stack = [root];
  for (const m of text.matchAll(/<([^>]+)>/g)) {
    const t = m[1];
    if (/^[!?]/.test(t)) continue;
    if (t[0] === '/') { stack.pop(); continue; }
    const tag = t.match(/^\S+/)[0], a = {};
    for (const p of t.matchAll(/([\w:-]+)="([^"]*)"/g)) a[p[1]] = decode(p[2]);
    const n = { tag, a, children: [] }; stack.at(-1).children.push(n);
    if (!t.endsWith('/')) stack.push(n);
  }
  return root;
}
const kids = (n, tag) => n.children.filter(c => c.tag === tag);
const child = (n, tag) => kids(n, tag)[0];
const descendants = (n, tag) => [...kids(n, tag), ...n.children.flatMap(c => descendants(c, tag))];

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
const eagleWire = a => curved(point(a.x1, a.y1), point(a.x2, a.y2), Number(a.curve ?? 0));

export function parseEagle(text) {
  const doc = xml(text), board = descendants(doc, 'board')[0], plain = child(board, 'plain');
  const out = { tracks: [], vias: [], pads: [], parts: [], edges: [], silk: [], holes: [], omitted: [] };
  const params = Object.fromEntries(descendants(board, 'param').map(n => [n.a.name, n.a.value]));
  const length = (key, fallback) => params[key] ? parseFloat(params[key]) * (params[key].endsWith('mil') ? 0.0254 : 1) : fallback;
  const diameter = (a, via = false) => Number(a.diameter) || Number(a.drill) + 2 * Math.max(length(via ? 'rlMinViaOuter' : 'rlMinPadTop', 0.254), Math.min(length(via ? 'rlMaxViaOuter' : 'rlMaxPadTop', 0.508), Number(a.drill) * Number(params[via ? 'rvViaOuter' : 'rvPadTop'] ?? 0.25)));
  for (const n of kids(plain, 'wire')) if (n.a.layer === '20') out.edges.push(eagleWire(n.a));
  for (const n of kids(plain, 'hole')) out.holes.push([+n.a.x, +n.a.y, +n.a.drill / 2]);
  const packages = new Map();
  for (const lib of kids(child(board, 'libraries'), 'library')) for (const pkg of kids(child(lib, 'packages'), 'package')) packages.set(`${lib.a.name}:${pkg.a.name}`, pkg);
  for (const el of kids(child(board, 'elements'), 'element')) {
    const a = el.a, pkg = packages.get(`${a.library}:${a.package}`);
    if (!pkg) throw Error(`Missing package ${a.package}`);
    const mirror = (a.rot ?? '').includes('M'), rot = Number((a.rot ?? '').match(/R([\d.-]+)/)?.[1] ?? 0), side = mirror ? 'bottom' : 'top';
    const local = p => { const q = rotate([p[0] * (mirror ? -1 : 1), p[1]], rot); return [q[0] + +a.x, q[1] + +a.y]; };
    const lines = kids(pkg, 'wire').filter(n => n.a.layer === '21').map(n => eagleWire(n.a));
    // tDocu supplies complete body outlines when tPlace only has pad-clearance fragments.
    const docLines = kids(pkg, 'wire').filter(n => n.a.layer === '51').map(n => eagleWire(n.a));
    const geometry = layer => {
      const points = kids(pkg, 'wire').filter(n => n.a.layer === layer).flatMap(n => sample(eagleWire(n.a)));
      for (const n of kids(pkg, 'rectangle').filter(n => n.a.layer === layer)) points.push(point(n.a.x1, n.a.y1), point(n.a.x2, n.a.y2));
      for (const n of kids(pkg, 'circle').filter(n => n.a.layer === layer)) { const { x, y, radius } = n.a; points.push([+x - +radius, +y - +radius], [+x + +radius, +y + +radius]); }
      return points;
    };
    const extent = pts => pts.length ? [Math.max(...pts.map(p => p[0])) - Math.min(...pts.map(p => p[0])), Math.max(...pts.map(p => p[1])) - Math.min(...pts.map(p => p[1]))] : [0, 0];
    const placeBody = geometry('21'), docBody = geometry('51'), placeSize = extent(placeBody), docSize = extent(docBody);
    const useDoc = docBody.length && (Math.min(...placeSize) < 0.4 || docSize[0] * docSize[1] < placeSize[0] * placeSize[1]);
    const body = useDoc ? docBody : placeBody;
    const padBounds = [];
    for (const n of pkg.children.filter(n => n.tag === 'pad' || n.tag === 'smd')) {
      const p = n.a, through = n.tag === 'pad', size = diameter(p), elongation = Number(params[p.shape === 'offset' ? 'psElongationOffset' : 'psElongationLong'] ?? 100) / 100;
      const w = through ? size * (p.shape === 'long' || p.shape === 'offset' ? 1 + elongation : 1) : +p.dx, h = through ? size : +p.dy;
      const pp = point(p.x, p.y), pr = Number((p.rot ?? '').match(/R([\d.-]+)/)?.[1] ?? 0);
      for (const dx of [-w / 2, w / 2]) for (const dy of [-h / 2, h / 2]) { const q = rotate([dx, dy], pr); padBounds.push([pp[0] + q[0], pp[1] + q[1]]); }
      out.pads.push({ ref: a.name, num: p.name, at: local(pp), w, h, rot: rot + (mirror ? -pr : pr), shape: through ? p.shape === 'square' ? 'rect' : p.shape === 'long' || p.shape === 'offset' ? 'oblong' : 'circle' : +p.roundness === 100 ? 'oblong' : 'rect', side: through ? 'both' : (+p.layer === 1) !== mirror ? 'top' : 'bottom', drill: through ? +p.drill : 0, radius: through ? 0 : Math.min(w, h) * Number(p.roundness ?? 0) / 200, octagon: p.shape === 'octagon' });
    }
    if (!body.length && !padBounds.length) { out.omitted.push(`${a.name} (${a.package}: documentation only)`); continue; }
    const bounds = body.length ? body : padBounds;
    const xs = bounds.map(p => p[0]), ys = bounds.map(p => p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    out.parts.push({ ref: a.name, value: a.value, package: a.package, at: local([(minX + maxX) / 2, (minY + maxY) / 2]), w: maxX - minX, h: maxY - minY, rot, side });
    for (const line of lines) out.silk.push({ ...line, a: local(line.a), b: local(line.b), c: line.c && local(line.c), sweep: line.sweep * (mirror ? -1 : 1), side });
    for (const n of kids(pkg, 'rectangle').filter(n => n.a.layer === '21')) {
      const a = n.a, pts = [point(a.x1, a.y1), point(a.x2, a.y1), point(a.x2, a.y2), point(a.x1, a.y2)];
      pts.forEach((p, i) => out.silk.push({ a: local(p), b: local(pts[(i + 1) % 4]), side }));
    }
    for (const n of kids(pkg, 'circle').filter(n => n.a.layer === '21')) {
      const a = n.a, c = point(a.x, a.y), r = +a.radius, p = [+a.x - r, +a.y], q = [+a.x + r, +a.y];
      for (const [start, end] of [[p, q], [q, p]]) out.silk.push({ a: local(start), b: local(end), c: local(c), r, sweep: mirror ? -180 : 180, side });
    }
    for (const n of kids(pkg, 'hole')) out.holes.push([...local(point(n.a.x, n.a.y)), +n.a.drill / 2]);
  }
  for (const sig of kids(child(board, 'signals'), 'signal')) {
    for (const n of kids(sig, 'wire')) if (n.a.layer === '1' || n.a.layer === '16') out.tracks.push({ ...eagleWire(n.a), width: +n.a.width, side: n.a.layer === '1' ? 'top' : 'bottom' });
    for (const n of kids(sig, 'via')) out.vias.push([+n.a.x, +n.a.y, diameter(n.a, true) / 2, +n.a.drill / 2]);
  }
  return out;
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
  'https://github.com/icebreaker-fpga/icebreaker/blob/master/hardware/v1.0e/icebreaker.kicad_pcb'
];

export function attribution(type, text) {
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
  const root = process.argv[2];
  if (!root) throw Error('Provide the directory containing the official CAD files');
  const specs = [
    ['arduino-nano', 'NanoV3.3.brd', 'Nano V3.3'],
    ['arduino-uno-r3', 'UNO-TH_Rev3e.brd', 'UNO TH Rev3e'],
    ['arduino-mega-2560', 'MEGA2560_Rev3e.brd', 'Mega 2560 Rev3e'],
    ['icebreaker', 'icebreaker-v1.0e.kicad_pcb', 'v1.0e release (PCB title block V1.0d)']
  ];
  for (const [i, [type, name, revision]] of specs.entries()) {
    const file = findFile(root, name); if (!file) throw Error(`Missing ${name}`);
    const text = readFileSync(file, 'utf8');
    const raw = name.endsWith('.brd') ? parseEagle(text) : parseKicad(text);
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
  if (type === 'arduino-nano') {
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

function convert(type, raw, source) {
  const flip = type === 'icebreaker' ? 1 : -1;
  const loops = polygon(raw.edges), perimeter = loops[0];
  // Non-collinear reference header positions, in the real outline's (-.5,-.5) frame.
  // Unlike the previous illustration these preserve the actual pitch and row spacing.
  const anchors = {
    'arduino-nano': [['P1', [15, 0]], ['P15', [1, 0]], ['P30', [15, 6]]],
    'arduino-uno-r3': [['SCL', [18.796 / grid - 0.5, 0.5]], ['D0', [24.5, 0.5]], ['NC', [10.5, 19.5]]],
    'arduino-mega-2560': [['SCL', [(18.796 + 0.0256) / grid - 0.5, (53.3272 - 50.8) / grid - 0.5]], ['D0', [(63.5 + 0.0256) / grid - 0.5, (53.3272 - 50.8) / grid - 0.5]], ['NC', [(27.94 + 0.0256) / grid - 0.5, (53.3272 - 2.54) / grid - 0.5]]],
    'icebreaker': [['P1A_1', [(37.32 - 30) / grid - 0.5, (33.53 - 29) / grid - 0.5]], ['P1A_6', [(50.02 - 30) / grid - 0.5, (33.53 - 29) / grid - 0.5]], ['P2_1', [(75.42 - 30) / grid - 0.5, (41.15 - 29) / grid - 0.5]]]
  };
  const identities = correspondences(type);
  const headerPad = id => { const [, ref, num] = identities.find(p => p[0] === id); return raw.pads.find(p => p.ref === ref && p.num === num); };
  const fit = fitHeaders(anchors[type].map(([id, target]) => [headerPad(id).at, target]));
  if (fit.error > 1e-10 || fit.matrix.join() !== [1, 0, 0, flip].join()) throw Error(`Unexpected header orientation or pitch for ${type}`);
  const [ox, oy] = fit.offset;
  const map = p => [round(p[0] / grid + ox), round(p[1] * flip / grid + oy)];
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
  const pinPads = {};
  for (const [id, ref, num] of correspondences(type)) {
    const idx = raw.pads.findIndex(p => p.ref === ref && p.num === num);
    if (idx < 0) throw Error(`Missing header pad ${ref}.${num} for ${id}`);
    pinPads[id] = idx;
  }
  const pcb = {
    source,
    transform: `grid = mm / 2.54; x = mmX / 2.54 ${ox < 0 ? '-' : '+'} ${Math.abs(ox)}; y = ${flip === -1 ? '-' : ''}mmY / 2.54 ${oy < 0 ? '-' : '+'} ${Math.abs(oy)}; top view; header identities from CAD connector pad numbers; pin coordinates replaced with those pads`,
    outline: perimeter.map(map).filter((p, i, a) => !i || key(p) !== key(a[i - 1])),
    cutouts: loops.slice(1).map(p => p.map(map)),
    tracks,
    vias: raw.vias.map(([x, y, r]) => [...map([x, y]), round(r / grid)]),
    viaDrills: raw.vias.map(v => round(v[3] / grid)),
    pads: raw.pads.map(p => [...map(p.at), round(p.w / grid), round(p.h / grid), round(p.rot * flip), p.shape, p.side, round(p.drill / grid), round(p.radius / grid)]),
    padShapes: Object.fromEntries(raw.pads.flatMap((p, i) => {
      if (!p.octagon) return [];
      const r = p.w / grid / 2, v = r * (Math.SQRT2 - 1);
      const vertices = [[-r, -v], [-v, -r], [v, -r], [r, -v], [r, v], [v, r], [-v, r], [-r, v]];
      return [[i, `M${vertices.map(p => p.map(round).join(' ')).join('L')}Z`]];
    })),
    parts: raw.parts.map(p => { const [x, y] = map(p.at); return { ref: p.ref, value: p.value, package: p.package, x, y, w: round(p.w / grid), h: round(p.h / grid), rot: round(p.rot * flip), side: p.side }; }),
    silk: { top: path(raw.silk.filter(e => e.side === 'top')), bottom: path(raw.silk.filter(e => e.side === 'bottom')) },
    holes: raw.holes.map(([x, y, r]) => [...map([x, y]), round(r / grid)]), pinPads
  };
  const residual = Math.max(...Object.values(pinPads).map(i => dist(map(raw.pads[i].at), [raw.pads[i].at[0] / grid + ox, raw.pads[i].at[1] * flip / grid + oy])));
  if (residual >= 0.05) throw Error(`Header fit residual ${residual}`);
  const dest = join(dirname(fileURLToPath(import.meta.url)), '../src/circuit/pcb'); mkdirSync(dest, { recursive: true });
  const notice = [source.creator, ...source.copyright, `${source.licence}: ${source.licenceUrl}`, `${source.file}: ${source.url}`, source.revision, source.changes].join('\n').replace(/\*\//g, '* /');
  const text = `/*\n${notice}\n*/\nimport type { BoardPcb } from './types.ts';\nexport const pcb: BoardPcb = ${JSON.stringify(pcb)};\n`;
  if (Buffer.byteLength(text) > 82_000) throw Error(`${type}: ${Buffer.byteLength(text)} bytes exceeds compact-module budget`);
  writeFileSync(join(dest, `${type}.ts`), text);
  console.log(`${type}: maximum pin fit residual ${residual.toFixed(6)} grid units; ${Buffer.byteLength(text)} bytes; ${raw.parts.length} parts, ${raw.tracks.length} tracks, ${raw.pads.length} pads`);
  console.log('Excluded:', [...new Set(raw.omitted)].join('; ') || 'none');
}
