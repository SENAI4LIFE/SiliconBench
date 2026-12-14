import { blindDrillPath, substratePath, type BoardSubstrate } from "../core/board-substrate.ts";
import { strokePolygons } from "../core/pcb-polygons.ts";
import { stitchPcbOutline, assertPcb, emptyPcb, indexPcbNets, pcbLayer, type PcbPoint, type PcbDocument } from "../core/pcb.ts";
import { BOARD_FORMAT, BOARD_FORMAT_VERSION, type BoardDef, type BoardPackage, type ComponentDef } from "../core/board.ts";
import { child, children, num, parseSExpr, str, type SExpr } from "./sexpr.ts";
import { packageHeight, packageShape } from "../core/package-body.ts";
import type { BoardGeometry, Footprint, Importer, Pad, Track } from "./types.ts";

type Pt = [number, number];

const rotate = (x: number, y: number, deg: number): Pt => {
  if (!deg) return [x, y];
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return [x * c + y * s, -x * s + y * c];
};
const xy = (e: SExpr[] | undefined): Pt => [num(e, 1), num(e, 2)];
const layerOf = (e: SExpr[]): string => str(child(e, "layer"), 1) ?? "";
const arcPoints = (a: Pt, m: Pt, b: Pt, steps = 16): Pt[] => {
  const d = 2 * (a[0] * (m[1] - b[1]) + m[0] * (b[1] - a[1]) + b[0] * (a[1] - m[1]));
  if (Math.abs(d) < 1e-12) return [a, b];
  const sq = (p: Pt) => p[0] * p[0] + p[1] * p[1];
  const cx = (sq(a) * (m[1] - b[1]) + sq(m) * (b[1] - a[1]) + sq(b) * (a[1] - m[1])) / d;
  const cy = (sq(a) * (b[0] - m[0]) + sq(m) * (a[0] - b[0]) + sq(b) * (m[0] - a[0])) / d;
  const r = Math.hypot(a[0] - cx, a[1] - cy);
  const ang = (p: Pt) => Math.atan2(p[1] - cy, p[0] - cx);
  const wrap = (t: number) => ((t % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const t0 = ang(a), toMid = wrap(ang(m) - t0), toEnd = wrap(ang(b) - t0);
  const sweep = toMid <= toEnd ? toEnd : toEnd - 2 * Math.PI;
  const out: Pt[] = [];
  for (let k = 0; k <= steps; k++) { const t = t0 + (sweep * k) / steps; out.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]); }
  return out;
};

function shapePoints(e: SExpr[]): Pt[] | null {
  const kind = String(e[0]).replace(/^(gr|fp)_/, "");
  if (kind === "line") return [xy(child(e, "start")), xy(child(e, "end"))];
  if (kind === "rect") { const [x1, y1] = xy(child(e, "start")), [x2, y2] = xy(child(e, "end")); return [[x1, y1], [x2, y1], [x2, y2], [x1, y2], [x1, y1]]; }
  if (kind === "circle") {
    const c = xy(child(e, "center")), p = xy(child(e, "end")), r = Math.hypot(p[0] - c[0], p[1] - c[1]);
    return Array.from({ length: 33 }, (_, k): Pt => [c[0] + r * Math.cos((k * Math.PI) / 16), c[1] + r * Math.sin((k * Math.PI) / 16)]);
  }
  if (kind === "arc") {
    const mid = child(e, "mid");
    if (mid) return arcPoints(xy(child(e, "start")), xy(mid), xy(child(e, "end")));
    const c = xy(child(e, "start")), p = xy(child(e, "end")), sweep = num(child(e, "angle"), 1);
    const r = Math.hypot(p[0] - c[0], p[1] - c[1]), t0 = Math.atan2(p[1] - c[1], p[0] - c[0]);
    return Array.from({ length: 17 }, (_, k): Pt => { const t = t0 + ((sweep * Math.PI) / 180) * (k / 16); return [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]; });
  }
  if (kind === "poly") { const pts = (child(e, "pts") ?? []).filter((p): p is SExpr[] => Array.isArray(p) && p[0] === "xy").map(xy); return pts.length ? [...pts, pts[0]] : pts; }
  return null;
}

const bboxOf = (pts: Pt[]): [number, number, number, number] => {
  if (!pts.length) return [0, 0, 0, 0];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return [x0, y0, x1 - x0, y1 - y0];
};

const samePoint = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-5;
function stitchOutline(edges: Pt[][]): Pt[][] {
  const key = (p: Pt, dx = 0, dy = 0) => `${Math.round(p[0] * 1e5) + dx},${Math.round(p[1] * 1e5) + dy}`;
  const endpoints = new Map<string, number[]>(), used = new Set<number>(), contours: Pt[][] = [];
  edges.forEach((p, i) => { if (p.length) for (const end of [p[0], p[p.length - 1]]) { const k = key(end); endpoints.set(k, [...(endpoints.get(k) ?? []), i]); } });
  edges.forEach((edge, i) => {
    if (used.has(i) || !edge.length) return;
    used.add(i);
    const contour = [...edge];
    while (!samePoint(contour[0], contour[contour.length - 1])) {
      const end = contour[contour.length - 1];
      let next: number | undefined;
      for (let dx = -1; dx <= 1 && next === undefined; dx++) for (let dy = -1; dy <= 1 && next === undefined; dy++) {
        next = (endpoints.get(key(end, dx, dy)) ?? []).find((j) => !used.has(j) && (samePoint(edges[j][0], end) || samePoint(edges[j][edges[j].length - 1], end)));
      }
      if (next === undefined) break;
      used.add(next);
      const points = samePoint(edges[next][0], end) ? edges[next] : [...edges[next]].reverse();
      contour.push(...points.slice(1));
    }
    if (contour.length > 2 && samePoint(contour[0], contour[contour.length - 1])) contour[contour.length - 1] = contour[0];
    contours.push(contour);
  });
  return contours;
}

export function parseKicadPcb(text: string): BoardGeometry {
  const root = parseSExpr(text).find((e) => Array.isArray(e) && e[0] === "kicad_pcb") as SExpr[] | undefined;
  if (!root) throw new Error("Not a KiCad PCB file: no (kicad_pcb ...) root");
  const netNames: Record<string, string> = Object.create(null);
  for (const n of children(root, "net")) netNames[String(n[1])] = String(n[2] ?? n[1]);
  const netOf = (e: SExpr[]): string | undefined => {
    const n = child(e, "net");
    if (!n) return undefined;
    if (n.length >= 3) return String(n[2]) || undefined;
    const k = String(n[1]);
    return (k in netNames ? netNames[k] : k) || undefined;
  };
  const outline: Pt[][] = [];
  const silk: BoardGeometry["silk"] = [];
  for (const e of root) {
    if (!Array.isArray(e) || typeof e[0] !== "string") continue;
    if (/^gr_(line|rect|circle|arc|poly)$/.test(e[0]) && layerOf(e) === "Edge.Cuts") { const p = shapePoints(e); if (p) outline.push(p); }
    if (e[0] === "gr_text" && /SilkS$/.test(layerOf(e))) {
      const at = child(e, "at"), size = child(child(child(e, "effects") ?? [], "font") ?? [], "size");
      silk.push({ x: num(at, 1), y: num(at, 2), text: String(e[1]), size: num(size, 1, 1), side: layerOf(e).startsWith("B.") ? "back" : "front" });
    }
  }
  const footprints: Footprint[] = [];
  for (const f of root.filter((e): e is SExpr[] => Array.isArray(e) && (e[0] === "footprint" || e[0] === "module"))) {
    const at = child(f, "at"), fx = num(at, 1), fy = num(at, 2), frot = num(at, 3);
    const toBoard = (x: number, y: number): Pt => { const [rx, ry] = rotate(x, y, frot); return [fx + rx, fy + ry]; };
    const prop = (name: string) => {
      for (const p of children(f, "property")) if (p[1] === name) return String(p[2] ?? "");
      for (const t of children(f, "fp_text")) if (t[1] === name.toLowerCase()) return String(t[2] ?? "");
      return "";
    };
    const pads: Pad[] = [];
    const pts: Pt[] = [];
    for (const p of children(f, "pad")) {
      const pa = child(p, "at"), size = child(p, "size");
      const [x, y] = toBoard(num(pa, 1), num(pa, 2));
      const pad: Pad = { number: String(p[1]), x, y, width: num(size, 1), height: num(size, 2, num(size, 1)), rotation: num(pa, 3, frot), shape: String(p[3] ?? "rect") };
      const net = netOf(p);
      if (net) pad.net = net;
      pads.push(pad);
      const r = Math.hypot(pad.width, pad.height) / 2;
      pts.push([x - r, y - r], [x + r, y + r]);
    }
    let body: Pt[] = [];
    for (const g of f.filter((e): e is SExpr[] => Array.isArray(e) && /^fp_(line|rect|circle|arc|poly)$/.test(String(e[0])))) {
      if (!/(CrtYd|Fab)$/.test(layerOf(g))) continue;
      body = body.concat((shapePoints(g) ?? []).map(([x, y]) => toBoard(x, y)));
    }
    const layer = str(child(f, "layer"), 1) ?? "F.Cu";
    footprints.push({
      reference: prop("Reference"), value: prop("Value"), library: String(f[1] ?? ""),
      x: fx, y: fy, rotation: frot, side: layer.startsWith("B.") ? "back" : "front", pads,
      bbox: bboxOf(body.length ? body : pts.length ? pts : [[fx - 0.5, fy - 0.5], [fx + 0.5, fy + 0.5]])
    });
  }
  const tracks: Track[] = [];
  for (const s of children(root, "segment")) {
    const [x1, y1] = xy(child(s, "start")), [x2, y2] = xy(child(s, "end"));
    const t: Track = { x1, y1, x2, y2, width: num(child(s, "width"), 1, 0.2), layer: layerOf(s) };
    const net = netOf(s);
    if (net) t.net = net;
    tracks.push(t);
  }
  const contours = stitchOutline(outline);
  const all = contours.flat();
  const bbox = all.length ? bboxOf(all) : bboxOf(footprints.flatMap((f): Pt[] => [[f.bbox[0], f.bbox[1]], [f.bbox[0] + f.bbox[2], f.bbox[1] + f.bbox[3]]]));
  return {
    units: "mm",
    thickness: num(child(child(root, "general") ?? [], "thickness"), 1, 1.6),
    outline: contours, bbox, footprints, tracks,
    nets: Object.values(netNames).filter(Boolean),
    silk
  };
}

const CATEGORY: [RegExp, string][] = [[/^(U|IC)\d/, "chip"], [/^(LED|D)\d/, "led"], [/^(SW|S|BTN|KEY)\d/, "switch"], [/^(Y|X)\d/, "clock"], [/^JP\d/, "jumper"], [/^(J|P|CN|CON)\d/, "connector"], [/^(BT|F|PS)\d/, "power"]];
const ICONS: Record<string, string> = {
  chip: "M7 7h10v10H7zM9 3v4M12 3v4M15 3v4M9 17v4M12 17v4M15 17v4M3 9h4M3 12h4M3 15h4M17 9h4M17 12h4M17 15h4",
  passive: "M2 12h5l2-4 3 8 3-8 2 4h5",
  led: "M9 18h6M10 21h4M12 2a6 6 0 0 0-4 10.5c.8.8 1 1.5 1 2.5h6c0-1 .2-1.7 1-2.5A6 6 0 0 0 12 2z",
  switch: "M3 9h18v6H3zM13 9v6M15 11h3v2h-3z",
  clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2",
  jumper: "M6 8h12v8H6zM9 8V5M15 8V5M9 16v3M15 16v3",
  connector: "M5 4h14v16H5zM8 7h2v2H8zM14 7h2v2h-2zM8 11h2v2H8zM14 11h2v2h-2zM8 15h2v2H8zM14 15h2v2h-2z",
  power: "M13 2L4 14h7l-1 8 9-12h-7z"
};
const LABELS: Record<string, string> = { chip: "Integrated circuit", passive: "Passive", led: "LED", switch: "Switch", clock: "Clock", jumper: "Jumper", connector: "Connector", power: "Power" };
const escXml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function geometryToBoard(g: BoardGeometry, meta: { id: string; name: string; vendor?: string; unitsPerMm?: number; substrate?: BoardSubstrate }): BoardPackage {
  const k = meta.unitsPerMm ?? 10, margin = 2;
  const [bx, by, bw, bh] = g.bbox;
  const X = (x: number) => +((x - bx + margin) * k).toFixed(2), Y = (y: number) => +((y - by + margin) * k).toFixed(2);
  const width = Math.ceil((bw + 2 * margin) * k), height = Math.ceil((bh + 2 * margin) * k);
  const comp = (f: Footprint, i: number): ComponentDef => {
    const ref = f.reference || `FP${i + 1}`;
    const category = CATEGORY.find(([re]) => re.test(ref))?.[1] ?? (/^(R|C|L|FB|RN)\d/.test(ref) ? "passive" : "chip");
    const x = Math.max(0, X(f.bbox[0])), y = Math.max(0, Y(f.bbox[1]));
    const w = Math.max(1, Math.min(width - x, f.bbox[2] * k)), h = Math.max(1, Math.min(height - y, f.bbox[3] * k));
    return { id: ref.toLowerCase().replace(/[^a-z0-9]+/g, "_"), name: f.value ? `${ref} ${f.value}` : ref, category, rect: [x, y, +w.toFixed(2), +h.toFixed(2)], description: `${f.library} | ${f.pads.length}`, passive: category === "passive" };
  };
  const side = (s: "front" | "back") => {
    const parts: string[] = [];
    const flip = s === "back" ? ` transform="translate(${width} 0) scale(-1 1)"` : "";
    const substrate = meta.substrate ? substratePath(meta.substrate) : null;
    parts.push(`<path class="layer-main" d="${substrate ?? g.outline.map((p) => "M" + p.map(([x, y]) => `${X(x)} ${Y(y)}`).join(" L") + (p.length > 2 && samePoint(p[0], p[p.length - 1]) ? " Z" : "")).join(" ")}" fill="#1d5e3a" fill-rule="evenodd" stroke="#0e3320" stroke-width="2"/>`);
    const cu = s === "front" ? "F.Cu" : "B.Cu";
    for (const t of g.tracks.filter((t) => t.layer === cu)) parts.push(`<line class="layer-tracks" x1="${X(t.x1)}" y1="${Y(t.y1)}" x2="${X(t.x2)}" y2="${Y(t.y2)}" stroke="#c98b3a" stroke-opacity="0.7" stroke-width="${(t.width * k).toFixed(2)}" stroke-linecap="round"/>`);
    for (const f of g.footprints.filter((f) => f.side === s)) {
      const [x, y, w, h] = f.bbox;
      parts.push(`<rect class="layer-main" x="${X(x)}" y="${Y(y)}" width="${(w * k).toFixed(2)}" height="${(h * k).toFixed(2)}" fill="#202326" fill-opacity="0.55" rx="1"/>`);
      for (const p of f.pads) {
        const pw = p.width * k, ph = p.height * k;
        const shape = p.shape === "circle" ? `<circle cx="${X(p.x)}" cy="${Y(p.y)}" r="${(pw / 2).toFixed(2)}"` : `<rect x="${(X(p.x) - pw / 2).toFixed(2)}" y="${(Y(p.y) - ph / 2).toFixed(2)}" width="${pw.toFixed(2)}" height="${ph.toFixed(2)}" transform="rotate(${-p.rotation} ${X(p.x)} ${Y(p.y)})"${p.shape === "roundrect" || p.shape === "oval" ? ` rx="${(Math.min(pw, ph) / 2).toFixed(2)}"` : ""}`;
        parts.push(`${shape} class="layer-passive" fill="#d8b25a"/>`);
      }
      if (f.reference) parts.push(`<text class="layer-silk" x="${X(f.x)}" y="${Y(f.y)}" font-size="${(1 * k).toFixed(1)}" fill="#f0f0f0" text-anchor="middle" font-family="Arial, Helvetica, sans-serif"${s === "back" ? ` transform="translate(${2 * X(f.x)} 0) scale(-1 1)"` : ""}>${escXml(f.reference)}</text>`);
    }
    for (const t of g.silk.filter((t) => t.side === s)) parts.push(`<text class="layer-silk" x="${X(t.x)}" y="${Y(t.y)}" font-size="${(t.size * k).toFixed(1)}" fill="#f0f0f0" text-anchor="middle" font-family="Arial, Helvetica, sans-serif">${escXml(t.text)}</text>`);
    const blind = meta.substrate && blindDrillPath(meta.substrate, s === "front" ? 0 : 1);
    if (blind) parts.push(`<path d="${blind}" fill="#142a21"/>`);
    const clip = substrate ? `<defs><clipPath id="pcb-substrate"><path d="${substrate}" clip-rule="evenodd"/></clipPath></defs>` : "";
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${clip}<g id="art-${s}"${flip}${substrate ? ` clip-path="url(#pcb-substrate)"` : ""}>${parts.join("")}</g></svg>\n`;
  };
  const front = g.footprints.filter((f) => f.side === "front"), back = g.footprints.filter((f) => f.side === "back");
  const hasBack = !!meta.substrate || back.length > 0 || g.tracks.some((t) => t.layer === "B.Cu") || g.silk.some((t) => t.side === "back");
  const def: BoardDef = {
    format: BOARD_FORMAT,
    formatVersion: BOARD_FORMAT_VERSION,
    id: meta.id,
    version: "0.1.0",
    name: meta.name,
    vendor: meta.vendor ?? "",
    units: { width, height, mmPerUnit: 1 / k },
    pcb: [X(bx), Y(by), +(bw * k).toFixed(2), +(bh * k).toFixed(2)],
    ...(meta.substrate ? { substrate: meta.substrate } : {}),
    art: { front: "front.svg", ...(hasBack ? { back: "back.svg" } : {}) },
    clock: { pin: "", name: "" },
    inputs: [],
    outputs: [],
    categories: Object.fromEntries(Object.keys(ICONS).map((c) => [c, { label: LABELS[c], icon: ICONS[c] }])),
    components: front.map(comp),
    componentsBack: back.map((f, i) => comp(f, front.length + i)),
    model3d: { blocks: front.filter((f) => !/^(R|C|L|FB)\d/.test(f.reference)).map((f) => ({ rect: comp(f, 0).rect, heightMm: /^(J|P|CN|SW)\d/.test(f.reference) ? 6 : 1.2, finish: /^(J|P|CN)\d/.test(f.reference) ? "black" : /^SW\d/.test(f.reference) ? "metal" : "black" })) }
  };
  return { def, front: side("front"), ...(hasBack ? { back: side("back") } : {}) };
}

export const kicadPcbImporter: Importer = {
  id: "kicad-pcb",
  label: "KiCad PCB",
  extensions: [".kicad_pcb"],
  status: "ready",
  notes: "All copper layers, pads, vias, zone outlines, silkscreen and Edge.Cuts.",
  async import(file) {
    return { kind: "pcb-document", document: parseKicadDocument(new TextDecoder().decode(file.data), file.name) };
  }
};

export function parseKicadDocument(text: string, name = "PCB"): PcbDocument {
  const g = parseKicadPcb(text), d = emptyPcb(name);
  d.thickness = g.thickness; d.outline = g.outline;
  const root = parseSExpr(text).find(e => Array.isArray(e) && e[0] === "kicad_pcb") as SExpr[];
  const names = new Map(children(root,"net").map(n => [String(n[1]), String(n[2] ?? "")]));
  const net = (e: SExpr[]) => { const n = child(e,"net"); return n ? (str(n,2) ?? names.get(String(n[1])) ?? str(n,1)) || undefined : undefined; };
  const layers = child(root,"layers") ?? [];
  for (const l of layers) if (Array.isArray(l) && typeof l[1] === "string") {
    const layer = pcbLayer(d,l[1]); layer.order = Number(l[0]);
    if (typeof l[3] === "string" && l[3].trim()) layer.name = l[3].slice(0, 120);
    if (layer.kind === "other") { layer.color = kicadLayerColor(l[1]) ?? layer.color; if (!/^[FB]\./.test(l[1])) delete layer.side; }
  }
  if (!d.layers.some(l => l.kind === "copper")) { pcbLayer(d,"F.Cu"); pcbLayer(d,"B.Cu"); }
  const layerNames = (e: SExpr[], fallback: string) => {
    const ls = child(e,"layers")?.slice(1).filter((s): s is string => typeof s === "string") ?? [fallback];
    return [...new Set(ls.flatMap(l => l === "*.Cu" ? d.layers.filter(l => l.kind === "copper").map(l=>l.id) : l === "F&B.Cu" ? ["F.Cu","B.Cu"] : [l]).filter(l => l.endsWith(".Cu")))];
  };
  let seq = 0;
  const path = (e: SExpr[], transform: (p: PcbPoint)=>PcbPoint = p=>p) => {
    const layer = layerOf(e); if (!layer) return;
    const pts = shapePoints(e[0] === "arc" ? ["gr_arc",...e.slice(1)] : e);
    if (pts) { const p = { id: `k${seq++}`, points: pts.map(transform), width: num(child(e,"width"),1,num(child(child(e,"stroke") ?? [],"width"),1,0.15)), net: net(e) }; pcbLayer(d,layer).paths.push(p); }
  };
  const textItem = (e: SExpr[], transform: (p:PcbPoint)=>PcbPoint = p=>p, part?:string) => {
    const l=layerOf(e), reference=e[0]==="fp_text"&&e[1]==="reference"||e[0]==="property"&&e[1]==="Reference";
    if(!/SilkS$/.test(l)&&!reference)return;
    const at=child(e,"at"),effects=child(e,"effects")??[],size=child(child(effects,"font")??[],"size"),justify=child(effects,"justify");
    const t={at:transform(xy(at)),text:String(e[e[0]==="fp_text"||e[0]==="property"?2:1]),size:num(size,1,1),rotation:-num(at,3),hidden:e.includes("hide")||child(e,"hide")?.[1]==="yes"||!/SilkS$/.test(l),anchor:(justify?.includes("left")?"start":justify?.includes("right")?"end":"middle") as "start"|"middle"|"end",...(reference?{role:"reference" as const,part}:{})};
    pcbLayer(d,l).texts.push(t);return {...t,layer:l};
  };
  for (const e of root) if (Array.isArray(e)) {
    if (/^gr_/.test(String(e[0])) || e[0] === "arc") { path(e); if(e[0] === "gr_text") textItem(e); }
    if(e[0] === "segment") { pcbLayer(d,layerOf(e)).paths.push({ id:`k${seq++}`, points:[xy(child(e,"start")),xy(child(e,"end"))],width:num(child(e,"width"),1),net:net(e) }); }
    if(e[0] === "via") { const at = xy(child(e,"at")), diameter = num(child(e,"size"),1), drill = num(child(e,"drill"),1); let ls = layerNames(e,"F.Cu"); const copper = d.layers.filter(l=>l.kind === "copper").sort((a,b)=>a.order-b.order); if(ls.length === 2) { const a=copper.findIndex(l=>l.id===ls[0]),b=copper.findIndex(l=>l.id===ls[1]); if(a>=0&&b>=0) ls=copper.slice(Math.min(a,b),Math.max(a,b)+1).map(l=>l.id); } ls.forEach(l=>pcbLayer(d,l)); d.vias.push({ id:`k${seq++}`,at,diameter,drill,layers:ls,net:net(e) }); d.drills.push({id:`k${seq++}`,at,diameter:drill,plated:true,layers:ls}); }
    if(e[0] === "zone") {
      const ls = layerNames(e, layerOf(e)), fills = children(e, "filled_polygon");
      const zoneNet = str(child(e, "net_name"), 1) || net(e);
      for (const poly of fills) {
        const pts = children(child(poly, "pts") ?? [], "xy").map(xy);
        const layer = layerOf(poly) || (ls.length === 1 ? ls[0] : "");
        if (!layer || pts.length < 3) {
          d.warnings.push("Model limit: KiCad zone fill has no unambiguous layer or contour");
          continue;
        }
        pcbLayer(d, layer).paths.push({
          id: `k${seq++}`, points: pts, width: child(e, "filled_areas_thickness")?.[1] === "yes" ? num(child(e, "min_thickness"), 1) : 0,
          closed: true, filled: true, pour: true, net: zoneNet
        });
      }
      if (!fills.length) for (const poly of children(e, "polygon")) {
        const pts = children(child(poly, "pts") ?? [], "xy").map(xy);
        if (pts.length) for (const l of ls) pcbLayer(d, l).paths.push({
          id: `k${seq++}`, points: [...pts, pts[0]], width: 0.08, closed: true, nonImaging: true, net: zoneNet
        });
      }
      if (!fills.length && ls.length && !child(e, "keepout") && child(e, "fill")?.[1] === "yes") {
        const warning = "Model limit: KiCad zone has no stored filled_polygon";
        if (!d.warnings.includes(warning)) d.warnings.push(warning);
      }
    }
  }
  const fps = root.filter((e): e is SExpr[]=>Array.isArray(e)&&(e[0]==="footprint"||e[0]==="module"));
  fps.forEach((f,i)=>{
    const fp=g.footprints[i], transform = ([x,y]:PcbPoint):PcbPoint=> { const p=rotate(x,y,fp.rotation); return [fp.x+p[0],fp.y+p[1]]; }, pins:string[]=[];
    children(f,"pad").forEach((e,j)=> { const p=fp.pads[j], ls=layerNames(e,fp.side === "back" ? "B.Cu":"F.Cu"), id=`k${seq++}`, drill=child(e,"drill"); ls.forEach(l=>pcbLayer(d,l));
      const local=(q:PcbPoint):PcbPoint=>{const v=rotate(q[0],q[1],p.rotation);return [p.x+v[0],p.y+v[1]];};
      if(e[2] !== "np_thru_hole" && ls.length) {
        let contours:PcbPoint[][]|undefined,radius:number|undefined;
        if(child(e,"chamfer"))throw Error("Model limit: KiCad chamfered pads are not supported");
        if(p.shape==="roundrect")radius=Math.min(p.width,p.height)*Math.min(.5,Math.max(0,num(child(e,"roundrect_rratio"),1,.25)));
        if(p.shape==="trapezoid"){
          const delta=child(e,"rect_delta"),dx=num(delta,1)/2,dy=num(delta,2)/2,w=p.width/2,h=p.height/2;
          if(Math.abs(dx)>=h||Math.abs(dy)>=w)throw Error("Invalid KiCad trapezoid pad");
          contours=[[[-w-dy,h+dx],[w+dy,h-dx],[w-dy,-h+dx],[-w+dy,-h-dx],[-w-dy,h+dx]]];
        }
        if(p.shape==="custom"){
          const anchor=str(child(child(e,"options")??[],"anchor"),1)??"rect",w=p.width/2,h=p.height/2;
          contours=[anchor==="circle"?Array.from({length:33},(_,i):PcbPoint=>[w*Math.cos(i*Math.PI/16),w*Math.sin(i*Math.PI/16)]):[[-w,-h],[w,-h],[w,h],[-w,h],[-w,-h]]];
          for(const item of child(e,"primitives")?.slice(1)??[])if(Array.isArray(item)){
            if(item[0]==="gr_bbox")continue;
            const pts=shapePoints(item);if(!pts)throw Error("Model limit: KiCad custom pad primitive is not supported");
            const width=num(child(item,"width"),1),filled=str(child(item,"fill"),1)==="yes"||item[0]==="gr_poly"&&!child(item,"fill");
            if(filled)contours.push(pts);
            if(width>0)contours.push(...strokePolygons(pts,width));
          }
        }
        d.pads.push({id,number:p.number,part:fp.reference,at:[p.x,p.y],size:[p.width,p.height],rotation:-p.rotation,shape:p.shape,radius,contours,layers:ls,net:p.net});pins.push(id);
      }
      if(drill){
        const oval=drill[1]==="oval",w=num(drill,oval?2:1),h=num(drill,oval?3:1,w),diameter=Math.min(w,h),offset=xy(child(drill,"offset")),delta:PcbPoint=[(w-diameter)/2,(h-diameter)/2];
        const at=local([offset[0]-delta[0],offset[1]-delta[1]]),end=local([offset[0]+delta[0],offset[1]+delta[1]]);
        d.drills.push({id:`k${seq++}`,at,diameter,...(oval&&(delta[0]||delta[1])?{end}:{}),plated:e[2]!=="np_thru_hole",...(e[2]!=="np_thru_hole"?{layers:ls}:{})});
      }
    });
    const attr=child(f,"attr")?.slice(1)??[],decorative=!fp.pads.length&&(attr.includes("board_only")||attr.includes("exclude_from_bom"));
    const local=(re:RegExp)=>f.filter((e):e is SExpr[]=>Array.isArray(e)&&/^fp_(line|rect|circle|arc|poly)$/.test(String(e[0]))&&re.test(layerOf(e))).flatMap(e=>shapePoints(e)??[]);
    const padCorners=children(f,"pad").flatMap((e):Pt[]=>{const at=xy(child(e,"at")),size=child(e,"size"),w=num(size,1)/2,h=num(size,2,num(size,1))/2,a=num(child(e,"at"),3)-fp.rotation;const r=a%180?Math.hypot(w,h):0;return r?[[at[0]-r,at[1]-r],[at[0]+r,at[1]+r]]:[[at[0]-w,at[1]-h],[at[0]+w,at[1]+h]];});
    const outline=[local(/Fab$/),local(/CrtYd$/),padCorners,local(/SilkS$/)].find(p=>{if(p.length<2)return false;const b=bboxOf(p);return b[2]>0&&b[3]>0;}),shape=packageShape(fp.library);
    const [bx,by,bw,bh]=outline?bboxOf(outline):[0,0,0,0],body=bw>0&&bh>0?{size:[+bw.toFixed(4),+bh.toFixed(4)] as PcbPoint,height:decorative?0.05:packageHeight(fp.library,fp.reference,shape).height,offset:[+(bx+bw/2).toFixed(4),+(by+bh/2).toFixed(4)] as PcbPoint,...(shape?{shape}:{})}:undefined;
    d.parts.push({...(decorative?{confidence:"decorative" as const,ref:"",value:""}:{confidence:"measured" as const,ref:fp.reference,value:fp.value}),footprint:fp.library,side:fp.side==="back"?"bottom":"top",position:[fp.x,fp.y],rotation:-fp.rotation,pins,...(body?{body}:{})});
    for(const e of f) if(Array.isArray(e)) { if(/^fp_(line|rect|circle|arc|poly)$/.test(String(e[0]))) { path(e,transform); if(layerOf(e)==="Edge.Cuts") { const pts=shapePoints(e); if(pts)d.outline.push(pts.map(transform)); } } if(e[0]==="fp_text"||e[0]==="property"){if(decorative&&/^(reference|value)$/i.test(String(e[1])))continue;const t=textItem(e,transform,decorative?undefined:fp.reference);if(t?.role==="reference"&&!decorative)d.parts.at(-1)!.referenceText=t;} }
  });
  if(d.drills.length)pcbLayer(d,"Drill","drill");
  d.outline=stitchPcbOutline(d.outline);indexPcbNets(d); return assertPcb(d);
}

const KICAD_COLORS: Record<string, string> = {
  "F.Fab": "#afafaf", "B.Fab": "#585d84", "F.CrtYd": "#ff26e2", "B.CrtYd": "#26e9ff", "Dwgs.User": "#c2c2c2", "Cmts.User": "#5994dc", "Eco1.User": "#b4dbd2", "Eco2.User": "#d8c852", "Margin": "#ff26e2",
  "User.1": "#c2c2c2", "User.2": "#5994dc", "User.3": "#b4dbd2", "User.4": "#d8c852", "User.5": "#c2c2c2", "User.6": "#5994dc", "User.7": "#b4dbd2", "User.8": "#d8c852", "User.9": "#e8b2a7"
};
/** KiCad's default colour theme; layer colours are not stored in the board file. */
export const kicadLayerColor = (id: string): string | undefined => KICAD_COLORS[id] ?? (/^User\.\d+$/.test(id) ? ["#c2c2c2", "#5994dc", "#b4dbd2", "#d8c852"][(+id.slice(5) - 1) % 4] : undefined);
