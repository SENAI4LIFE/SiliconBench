/** All coordinates and widths are millimetres in the source board frame. */
export type PcbPoint = [number, number];
export type PcbLayerKind = "copper" | "silk" | "mask" | "paste" | "outline" | "drill" | "other";
export interface PcbPath {
  id: string;
  points: PcbPoint[];
  holes?: PcbPoint[][];
  width: number;
  nonImaging?: boolean;
  closed?: boolean;
  filled?: boolean;
  pour?: boolean;
  polarity?: "dark" | "clear";
  net?: string;
  component?: string;
  apertureFunction?: string;
  attributes?: Record<string,string>
}
export interface PcbText {
  at: PcbPoint;
  text: string;
  size: number;
  rotation: number;
  hidden?: boolean;
  anchor?: "start" | "middle" | "end";
  part?: string;
  role?: "reference" | "value";
}
export interface PcbLayer {
  id: string;
  name: string;
  kind: PcbLayerKind;
  side?: "top" | "bottom" | "inner";
  order: number;
  color: string;
  paths: PcbPath[];
  texts: PcbText[];
  attributes?: Record<string, string>
}
export interface PcbPad {
  id: string;
  number: string;
  part?: string;
  at: PcbPoint;
  size: PcbPoint;
  rotation: number;
  shape: string;
  radius?: number;
  contours?: PcbPoint[][];
  layers: string[];
  net?: string;
  apertureFunction?: string;
  sourcePath?: string;
  attributes?:Record<string,string>
}
export interface PcbVia {
  id: string;
  at: PcbPoint;
  diameter: number;
  drill: number;
  layers: string[];
  net?: string
}
export interface PcbDrill {
  id: string;
  at: PcbPoint;
  diameter: number;
  end?: PcbPoint;
  plated: boolean
  layers?: string[];
  span?: [number, number];
}
export type PcbConfidence = "measured" | "region" | "decorative";
export const PCB_CONFIDENCE: readonly PcbConfidence[] = ["measured", "region", "decorative"];
export type PcbBodyShape = "box" | "cylinder" | "slot-dimm" | "slot-pcie" | "socket-lga" | "connector-stacked";
export const PCB_BODY_SHAPES: readonly PcbBodyShape[] = ["box", "cylinder", "slot-dimm", "slot-pcie", "socket-lga", "connector-stacked"];
/** A body block in the part frame: size and offset before rotation, z above the board face the part sits on. */
export interface PcbBodyBlock { size: PcbPoint; height: number; offset?: PcbPoint; z?: number; shape?: PcbBodyShape }
export interface PcbBody { size: PcbPoint; height: number; offset?: PcbPoint; shape?: PcbBodyShape; stack?: PcbBodyBlock[] }
export interface PcbPart {
  confidence?: PcbConfidence;
  body?: PcbBody;
  ref: string;
  value: string;
  footprint: string;
  side: "top" | "bottom";
  position: PcbPoint;
  rotation: number;
  pins: string[];
  referenceText?: PcbText & { layer: string };
  valueText?: PcbText & { layer: string };
}
export interface PcbDocument {
  format: "siliconbench-pcb";
  version: 1;
  name: string;
  units: "mm";
  yAxis?: "up" | "down";
  thickness: number;
  layers: PcbLayer[];
  pads: PcbPad[];
  vias: PcbVia[];
  drills: PcbDrill[];
  outline: PcbPoint[][];
  parts: PcbPart[];
  nets: Record<string, string[]>;
  warnings: string[]
}
export const PCB_LIMITS = {
  bytes: 32 * 1024 * 1024, totalBytes: 64 * 1024 * 1024, files: 128, primitives: 250_000, points: 2_000_000, coordinate: 100_000, depth: 128
};
export function checkPcbText(text: string) {
  if (text.length > PCB_LIMITS.bytes || new TextEncoder().encode(text).byteLength > PCB_LIMITS.bytes) throw Error("PCB input size limit exceeded");
}
export function emptyPcb(name = "PCB"): PcbDocument {
  return {
    format: "siliconbench-pcb", version: 1, name, units: "mm", thickness: 1.6, layers: [], pads: [], vias: [], drills: [], outline: [], parts: [], nets: {}, warnings: []
  };
}
export function pcbLayer(doc: PcbDocument, id: string, kind: PcbLayerKind = /\.Cu$/.test(id) ? "copper" : /Silk/.test(id) ? "silk" : /Mask/.test(id) ? "mask" : /Paste/.test(id) ? "paste" : /Edge/.test(id) ? "outline" : "other"): PcbLayer {
  let l = doc.layers.find(l => l.id === id);
  if (!l) {
    l = {
      id, name: id, kind, side: /^B\.|bottom/i.test(id) ? "bottom" : /^In/.test(id) ? "inner" : "top", order: doc.layers.length, color: kind === "silk" ? "#eee8d5" : kind === "mask" ? "#286e45" : id === "B.Cu" ? "#568ade" : "#d5a54b", paths: [], texts: []
    };
    doc.layers.push(l);
  }
  return l;
}
export function indexPcbNets(doc: PcbDocument) {
  doc.nets = Object.create(null) as Record<string, string[]>;
  for (const p of [...doc.pads, ...doc.vias, ...doc.layers.flatMap(l => l.paths)]) if (p.net) (doc.nets[p.net] ??= []).push(p.id);
}
export function validatePcbDocument(value: unknown): string[] {
  const errors: string[] = [];
  if (!value || typeof value !== "object") return ["Invalid PCB document"];
  const d = value as PcbDocument;
  if (d.format !== "siliconbench-pcb" || d.version !== 1 || d.units !== "mm") errors.push("Unsupported PCB format");
  if (!["layers", "pads", "vias", "drills", "outline", "parts", "warnings"].every(k => Array.isArray((d as unknown as Record<string, unknown>)[k]))) return [...errors, "Invalid PCB collections"];
  let count = 0, points = 0;
  const ids = new Set<string>();
  const point = (p: unknown) => {
    points++;
    if (!Array.isArray(p) || p.length !== 2 || !p.every(n => Number.isFinite(n) && Math.abs(n) <= PCB_LIMITS.coordinate)) throw Error("PCB coordinate limit exceeded");
  };
  const size = (n: number) => {
    if (!Number.isFinite(n) || n < 0 || n > PCB_LIMITS.coordinate) throw Error("Invalid PCB size");
  };
  const id = (s: string) => {
    if (typeof s !== "string" || !s || ids.has(s)) throw Error("Duplicate or invalid PCB primitive id");
    ids.add(s);
    count++;
  };
  try {
    if (d.yAxis !== undefined && d.yAxis !== "up" && d.yAxis !== "down") throw Error("Invalid PCB coordinate system");
    if (d.layers.length > 128 || typeof d.name !== "string" || !d.nets || typeof d.nets !== "object") throw Error("Invalid PCB metadata");
    size(d.thickness);
    const layerIds = new Set(d.layers.map(l => l.id));
    if (layerIds.size !== d.layers.length) throw Error("Duplicate PCB layer");
    for (const l of d.layers) {
      if (typeof l.id !== "string" || !/^#[0-9a-f]{6}$/i.test(l.color) || !["copper","silk","mask","paste","outline","drill","other"].includes(l.kind) || !Number.isFinite(l.order)) throw Error("Invalid PCB layer metadata");
      if (l.side !== undefined && !["top","bottom","inner"].includes(l.side)) throw Error("Invalid PCB layer metadata");
      if (!Array.isArray(l.paths) || !Array.isArray(l.texts) || typeof l.name !== "string") throw Error("Invalid PCB layer");
      for (const p of l.paths) {
        id(p.id);
        size(p.width);
        if (!Array.isArray(p.points)) throw Error("Invalid PCB path");
        p.points.forEach(point);
        if(p.holes) p.holes.forEach(c=>c.forEach(point));
      }
      for (const t of l.texts) {
        count++;
        point(t.at);
        size(t.size);
        if (!Number.isFinite(t.rotation) || typeof t.text !== "string") throw Error("Invalid PCB text");
      }
    }
    for (const p of d.pads) {
      id(p.id);
      point(p.at);
      point(p.size);
      p.size.forEach(size);
      if(p.radius!==undefined){size(p.radius);if(p.radius>Math.min(...p.size)/2)throw Error("Invalid PCB pad");}
      if(p.contours)p.contours.forEach(c=>c.forEach(point));
      if (!Number.isFinite(p.rotation) || typeof p.number !== "string" || typeof p.shape !== "string" || !Array.isArray(p.layers) || p.layers.some(l => !layerIds.has(l))) throw Error("Invalid PCB pad");
    }
    for (const v of d.vias) {
      id(v.id);
      point(v.at);
      size(v.diameter);
      size(v.drill);
      if (!Array.isArray(v.layers) || v.layers.some(l => !layerIds.has(l))) throw Error("Invalid PCB via");
    }
    for (const h of d.drills) {
      id(h.id);
      point(h.at);
      if (h.end) point(h.end);
      size(h.diameter);
      if(typeof h.plated!=="boolean" || h.layers!==undefined&&(!Array.isArray(h.layers)||h.layers.some(l=>!layerIds.has(l))) || h.span!==undefined&&(!Array.isArray(h.span)||h.span.length!==2||h.span.some(n=>!Number.isInteger(n)||n<1||n>128)||h.span[0]>h.span[1]))throw Error("Invalid PCB drill span");
    }
    d.outline.forEach(c => c.forEach(point));
    for (const p of d.parts) {
      count++;
      if (p.confidence !== undefined && !PCB_CONFIDENCE.includes(p.confidence)) throw Error("Invalid PCB part confidence");
      if (p.confidence === "decorative" && (p.pins?.length || p.ref || p.value)) throw Error("Decorative PCB elements have no reference, value or net");
      if (p.body !== undefined) {
        const block = (b: PcbBodyBlock) => {
          if (!b || typeof b !== "object") throw Error("Invalid PCB part body");
          point(b.size); b.size.forEach(size);
          if (!(b.size[0] > 0 && b.size[1] > 0) || !Number.isFinite(b.height) || b.height < 0 || b.height > 500) throw Error("Invalid PCB part body");
          if (b.offset !== undefined) point(b.offset);
          if ((b.z !== undefined && !(Number.isFinite(b.z) && b.z >= 0 && b.z <= 500)) || (b.shape !== undefined && !PCB_BODY_SHAPES.includes(b.shape))) throw Error("Invalid PCB part body");
        };
        block(p.body);
        if (p.body.stack !== undefined) { if (!Array.isArray(p.body.stack) || p.body.stack.length > 16) throw Error("Invalid PCB part body"); p.body.stack.forEach(block); }
      }
      point(p.position);
      for(const t of [p.referenceText,p.valueText])if(t){point(t.at);size(t.size);if(!Number.isFinite(t.rotation)||typeof t.text!=="string"||!layerIds.has(t.layer))throw Error("Invalid PCB part text");}
      if (![p.ref, p.value, p.footprint].every(s => typeof s === "string") || !Array.isArray(p.pins) || p.pins.some(id => !ids.has(id)) || !["top","bottom"].includes(p.side) || !Number.isFinite(p.rotation)) throw Error("Invalid PCB part");
    }
    if (Object.values(d.nets).some(v => !Array.isArray(v) || v.some(id => !ids.has(id)))) throw Error("Invalid PCB net mapping");
    if (count > PCB_LIMITS.primitives || points > PCB_LIMITS.points) throw Error("PCB geometry count limit exceeded");
  } catch (e) {
    errors.push((e as Error).message);
  }
  return errors;
}
export function assertPcb(doc: PcbDocument): PcbDocument {
  const errors = validatePcbDocument(doc);
  if (errors.length) throw Error(errors.join("; "));
  return doc;
}
export function pcbBounds(doc: PcbDocument): [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = ([x, y]: PcbPoint, r = 0) => {
    x0 = Math.min(x0, x-r);
    y0 = Math.min(y0, y-r);
    x1 = Math.max(x1, x+r);
    y1 = Math.max(y1, y+r);
  };
  doc.outline.forEach(p => p.forEach(q => add(q)));
  doc.layers.forEach(l => l.paths.forEach(p => p.points.forEach(q => add(q, p.width/2))));
  doc.pads.forEach(p => add(p.at, Math.hypot(...p.size)/2));
  doc.vias.forEach(v => add(v.at, v.diameter/2));
  doc.drills.forEach(d => {
    add(d.at, d.diameter/2);
    if(d.end) add(d.end,d.diameter/2);
  });
  return Number.isFinite(x0) ? [x0, y0, Math.max(1, x1-x0), Math.max(1, y1-y0)] : [0,0,10,10];
}
export function groupBom(doc: PcbDocument) {
  const groups = new Map<string, {
    refs: string[];
    value: string;
    footprint: string;
    side: string;
    quantity: number
  }>();
  for (const p of doc.parts) {
    if (p.confidence === "decorative") continue;
    const key = JSON.stringify([p.value,p.footprint,p.side]);
    let row = groups.get(key);
    if (!row) {
      row = {
        refs: [], value: p.value, footprint: p.footprint, side: p.side, quantity: 0
      };
      groups.set(key,row);
    }
    row.refs.push(p.ref);
    row.quantity++;
  }
  return [...groups.values()].map(r => ({
    ...r, refs: r.refs.sort((a,b)=>a.localeCompare(b,undefined,{
      numeric:true
    }))
  }));
}
export function convertDistance(mm: number, unit: "mm" | "mil" | "inch") {
  return unit === "mil" ? mm / 0.0254 : unit === "inch" ? mm / 25.4 : mm;
}
export function pcbForScreen(doc:PcbDocument):PcbDocument {
  if(doc.yAxis!=="up")return doc;
  const map=([x,y]:PcbPoint):PcbPoint=>[x,-y];
  return {
    ...doc,yAxis:"down",outline:doc.outline.map(c=>c.map(map)),layers:doc.layers.map(l=>({
      ...l,paths:l.paths.map(p=>({
        ...p,points:p.points.map(map),holes:p.holes?.map(h=>h.map(map))
      })),texts:l.texts.map(t=>({
        ...t,at:map(t.at),rotation:-t.rotation
      }))
    })),pads:doc.pads.map(p=>({
      ...p,at:map(p.at),rotation:-p.rotation,contours:p.contours?.map(c=>c.map(map))
    })),vias:doc.vias.map(v=>({
      ...v,at:map(v.at)
    })),drills:doc.drills.map(d=>({
      ...d,at:map(d.at),end:d.end?map(d.end):undefined
    })),parts:doc.parts.map(p=>({
      ...p,position:map(p.position),rotation:-p.rotation,
      ...(p.body?{body:{...p.body,...(p.body.offset?{offset:map(p.body.offset)}:{}),...(p.body.stack?{stack:p.body.stack.map(b=>b.offset?{...b,offset:map(b.offset)}:b)}:{})}}:{}),
      referenceText:p.referenceText?{...p.referenceText,at:map(p.referenceText.at),rotation:-p.referenceText.rotation}:undefined,
      valueText:p.valueText?{...p.valueText,at:map(p.valueText.at),rotation:-p.valueText.rotation}:undefined
    }))
  };
}
export function stitchPcbOutline(edges:PcbPoint[][]):PcbPoint[][] {
  const key=([x,y]:PcbPoint)=>`${Math.round(x*1000)},${Math.round(y*1000)}`,ends=new Map<string,number[]>(),used=new Set<number>(),out:PcbPoint[][]=[];
  edges.forEach((p,i)=>{
    if(p.length)for(const point of [p[0],p.at(-1)!]){
      const k=key(point),a=ends.get(k)??[];
      a.push(i);
      ends.set(k,a);
    }
  });
  edges.forEach((edge,i)=>{
    if(used.has(i)||!edge.length)return;
    used.add(i);
    const loop=[...edge];
    while(key(loop[0])!==key(loop.at(-1)!)){
      const end=loop.at(-1)!,next=(ends.get(key(end))??[]).find(j=>!used.has(j));
      if(next===undefined)break;
      used.add(next);
      const points=key(edges[next][0])===key(end)?edges[next]:[...edges[next]].reverse();
      for(let j=1;j<points.length;j++)loop.push(points[j]);
    }
    out.push(loop);
  });
  return out;
}

export const partConfidence = (p: Pick<PcbPart, "confidence">): PcbConfidence => p.confidence ?? "measured";
/** Corners of a part body block in board coordinates, for a document with yAxis down. */
export function partBodyCorners(p: Pick<PcbPart, "position" | "rotation">, b: Pick<PcbBodyBlock, "size" | "offset">): PcbPoint[] {
  const a = p.rotation * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), [ox, oy] = b.offset ?? [0, 0], [w, h] = b.size;
  return ([[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]] as PcbPoint[]).map(([x, y]) => [p.position[0] + (x + ox) * c - (y + oy) * s, p.position[1] + (x + ox) * s + (y + oy) * c]);
}
