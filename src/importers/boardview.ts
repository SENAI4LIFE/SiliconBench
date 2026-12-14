import { assertPcb, emptyPcb, indexPcbNets, pcbLayer, stitchPcbOutline, PCB_LIMITS, type PcbDocument, type PcbPoint } from "../core/pcb.ts";
import { eagleBrdImporter } from "./eagle-brd.ts";
import { packageHeight } from "../core/package-body.ts";
import type { Importer } from "./types.ts";

export type BoardviewFormat = "brd" | "brd2" | "bvr" | "bvr3" | "bdv" | "cad";
type Side = "top" | "bottom" | "both";
interface BvPart { name: string; side: Side }
interface BvPin { part: number; at: PcbPoint; side: Side; net: string; number?: string; name?: string; radius?: number; probe?: string }
interface BvNail { probe: string; at: PcbPoint; side: "top" | "bottom"; net: string }
/** Coordinates are mils (thou), as in OpenBoardView. */
interface Boardview { outline: PcbPoint[]; segments: [PcbPoint, PcbPoint][]; parts: BvPart[]; pins: BvPin[]; nails: BvNail[]; skipped: number }

const MIL = 0.0254;
function extent(points: PcbPoint[]): [x0: number, x1: number, y0: number, y1: number] {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of points) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return [x0, x1, y0, y1];
}
const BRD_ENCODED = [0x23, 0xe2, 0x63, 0x28];
const latin1 = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);

function bytesOf(data: ArrayBuffer | Uint8Array): Uint8Array {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength > PCB_LIMITS.bytes) throw Error("PCB input size limit exceeded");
  return bytes;
}

function decodeBrd(bytes: Uint8Array): Uint8Array {
  return bytes.map(c => c === 13 || c === 10 || c === 0 ? c : ~((c >> 6) | (c << 2)) & 0xff);
}

function decodeBdv(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.length);
  let key = 0xa0;
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (c === 13 && bytes[i + 1] === 10) key++;
    out[i] = c === 13 || c === 10 || c === 0 ? c : (key - c) & 0xff;
    if (key > 285) key = 159;
  }
  return out;
}

const hasBdvMarkers = (text: string) => text.includes("<<format.asc>>") && text.includes("<<pins.asc>>");

export function detectBoardview(data: ArrayBuffer | Uint8Array): BoardviewFormat | null {
  const bytes = bytesOf(data);
  if (BRD_ENCODED.every((b, i) => bytes[i] === b)) return "brd";
  const text = latin1(bytes);
  if (text.includes("str_length:") && text.includes("var_data:")) return "brd";
  if (text.includes("BRDOUT:") && text.includes("NETS:")) return "brd2";
  if (text.includes("BVRAW_FORMAT_3")) return "bvr3";
  if (text.includes("BVRAW_FORMAT_1")) return "bvr";
  if (hasBdvMarkers(text) || hasBdvMarkers(latin1(decodeBdv(bytes.subarray(0, 1 << 20))))) return "bdv";
  if (text.includes("###Panel Added") && /^\s*C_PIN\b/m.test(text) || /^\s*COMP\b/m.test(text) && /^\s*C_PIN\b/m.test(text)) return "cad";
  return null;
}

const lines = (text: string) => text.split(/\r\n|\r|\n/).map(s => s.trim()).filter(Boolean);
const fields = (line: string) => line.split(/\s+/);
function num(s: string | undefined): number {
  const n = Number(s);
  if (s === undefined || s === "" || !Number.isFinite(n)) throw Error(`Invalid boardview number ${String(s).slice(0, 40)}`);
  return n;
}
const count = (s: string | undefined) => {
  const n = num(s);
  if (!Number.isInteger(n) || n < 0 || n > PCB_LIMITS.primitives) throw Error("Invalid boardview record count");
  return n;
};
const empty = (): Boardview => ({ outline: [], segments: [], parts: [], pins: [], nails: [], skipped: 0 });
const isNumber = (s: string | undefined) => s !== undefined && s !== "" && Number.isFinite(Number(s));
const partSide = (loc: string): Side => loc === "(T)" ? "top" : "bottom";

function parseBrd(text: string): Boardview {
  const b = empty();
  let block = 0, declared: number[] | undefined;
  const sections: Record<string, number> = { "str_length:": 1, "var_data:": 2, "Format:": 3, "format:": 3, "Parts:": 4, "Pins1:": 4, "Pins:": 5, "Pins2:": 5, "Nails:": 6 };
  const nails: [string, PcbPoint, "top" | "bottom", string][] = [];
  for (const line of lines(text)) {
    if (sections[line]) { block = sections[line]; continue; }
    const f = fields(line);
    if (block === 2) declared = f.slice(0, 4).map(count);
    else if (block === 3) b.outline.push([num(f[0]), num(f[1])]);
    else if (block === 4) {
      const type = count(f[1]);
      b.parts.push({ name: f[0], side: type === 1 || type >= 4 && type < 8 ? "top" : type === 2 || type >= 8 ? "bottom" : "both" });
      if (count(f[2]) > (declared?.[2] ?? Infinity)) throw Error("Boardview part pin range exceeds the pin count");
    } else if (block === 5) b.pins.push({ at: [num(f[0]), num(f[1])], net: f[4] ?? "", part: count(f[3]), side: "both", probe: String(Math.trunc(num(f[2]))) });
    else if (block === 6) nails.push([String(count(f[0])), [num(f[1]), num(f[2])], count(f[3]) === 1 ? "top" : "bottom", f[4] ?? ""]);
  }
  if (!block) throw Error("Not a BRD boardview");
  if (declared && (b.outline.length > declared[0] || b.parts.length > declared[1] || b.pins.length > declared[2] || nails.length > declared[3])) throw Error("Boardview records exceed the counts in var_data");
  const probeNets = new Map(nails.map(([probe, , , net]) => [probe, net]));
  for (const pin of b.pins) {
    const part = b.parts[pin.part - 1];
    if (!part) throw Error("Boardview pin refers to a missing part");
    pin.side = part.side;
    if (!pin.net) pin.net = probeNets.get(pin.probe!) ?? "";
  }
  b.nails = nails.map(([probe, at, side, net]) => ({ probe, at, side, net }));
  return b;
}

function parseBrd2(text: string): Boardview {
  const b = empty();
  const nets = new Map<string, string>();
  const starts: number[] = [];
  let block = "", max: PcbPoint = [0, 0];
  const declared: Record<string, number> = {};
  for (const line of lines(text)) {
    const header = /^(BRDOUT|NETS|PARTS|PINS|NAILS):\s*(.*)$/.exec(line);
    if (header) {
      block = header[1];
      const f = fields(header[2]);
      declared[block] = count(f[0]);
      if (block === "BRDOUT") max = [num(f[1]), num(f[2])];
      continue;
    }
    const f = fields(line);
    if (block === "BRDOUT") b.outline.push([num(f[0]), num(f[1])]);
    else if (block === "NETS") nets.set(String(count(f[0])), f[1] ?? "");
    else if (block === "PARTS") {
      const side = count(f[6]);
      b.parts.push({ name: f[0], side: side === 1 ? "top" : side === 2 ? "bottom" : "both" });
      starts.push(count(f[5]));
    } else if (block === "PINS") {
      const side = count(f[3]);
      b.pins.push({ at: [num(f[0]), num(f[1])], net: nets.get(String(count(f[2]))) ?? "", side: side === 1 ? "top" : side === 2 ? "bottom" : "both", part: 0 });
    } else if (block === "NAILS") {
      const top = count(f[4]) === 1, at: PcbPoint = [num(f[1]), num(f[2])];
      b.nails.push({ probe: String(count(f[0])), at: top ? at : [at[0], max[1] - at[1]], side: top ? "top" : "bottom", net: nets.get(String(count(f[3]))) ?? "UNCONNECTED" });
    }
  }
  if (!block) throw Error("Not a BRD2 boardview");
  const got: Record<string, number> = { BRDOUT: b.outline.length, NETS: nets.size, PARTS: b.parts.length, PINS: b.pins.length, NAILS: b.nails.length };
  for (const key in declared) if (declared[key] !== got[key]) throw Error(`Boardview ${key} count does not match its header`);
  let pin = 0;
  b.parts.forEach((part, i) => {
    const end = i === b.parts.length - 1 ? b.pins.length : Math.min(b.pins.length, starts[i + 1]);
    let through = true;
    for (; pin < end; pin++) {
      const p = b.pins[pin];
      p.part = i + 1;
      if (p.side !== "top") p.at = [p.at[0], max[1] - p.at[1]];
      if (p.side === part.side) through = false;
    }
    if (through) part.side = "both";
  });
  if (b.pins.some(p => !p.part)) throw Error("Boardview pin refers to a missing part");
  return b;
}

function parseBvr(text: string): Boardview {
  const b = empty();
  let block = "", previous = "";
  for (const line of lines(text)) {
    if (line === "<<Layout>>" || line === "<<Pin>>" || line === "<<Nail>>") { block = line; continue; }
    if (block === "<<Layout>>") {
      const m = /^(-?[\d.eE+-]+)\s*[,\s]\s*(-?[\d.eE+-]+)$/.exec(line);
      if (m && isNumber(m[1]) && isNumber(m[2])) b.outline.push([Math.trunc(num(m[1]) * 1000), Math.trunc(num(m[2]) * 1000)]);
      else b.skipped++;
    } else if (block === "<<Pin>>") {
      const f = fields(line);
      if (f.length < 8 || !isNumber(f[4]) || !isNumber(f[5])) { b.skipped++; continue; }
      if (f[0] !== previous) { b.parts.push({ name: f[0], side: partSide(f[1]) }); previous = f[0]; }
      const part = b.parts.length;
      b.pins.push({ part, side: b.parts[part - 1].side, number: f[3], at: [Math.trunc(num(f[4]) * 1000), Math.trunc(num(f[5]) * 1000)], net: f[7] });
    } else if (block === "<<Nail>>") {
      const tab = line.split("\t"), f = fields(tab.length > 1 ? tab.slice(1).join(" ") : line);
      if (f.length < 7 || !isNumber(f[0]) || !isNumber(f[1])) { b.skipped++; continue; }
      b.nails.push({ probe: tab.length > 1 ? tab[0].trim() : String(b.nails.length + 1), at: [num(f[0]) * 1000, num(f[1]) * 1000], side: f[4] === "(T)" ? "top" : "bottom", net: f[6] });
    }
  }
  if (!block) throw Error("Not a BVR boardview");
  b.skipped = Math.max(0, b.skipped - 3);
  return b;
}

function parseBvr3(text: string): Boardview {
  const b = empty();
  let part: BvPart = { name: "", side: "top" }, origin: PcbPoint = [0, 0], pin: Partial<BvPin> = {};
  for (const line of lines(text)) {
    const space = line.indexOf(" "), key = space < 0 ? line : line.slice(0, space), rest = space < 0 ? "" : line.slice(space + 1).trim(), f = fields(rest);
    const side = (s: string): Side => s === "T" ? "top" : s === "B" ? "bottom" : "both";
    switch (key) {
      case "PART_NAME": part.name = f[0]; break;
      case "PART_SIDE": part.side = side(f[0]); break;
      case "PART_ORIGIN": origin = [Math.trunc(num(f[0])), Math.trunc(num(f[1]))]; break;
      case "PIN_NUMBER": pin.number = f[0]; break;
      case "PIN_NAME": pin.name = f[0]; break;
      case "PIN_SIDE": pin.side = side(f[0]); break;
      case "PIN_ORIGIN": pin.at = [Math.trunc(num(f[0])) + origin[0], Math.trunc(num(f[1])) + origin[1]]; break;
      case "PIN_RADIUS": pin.radius = num(f[0]); break;
      case "PIN_NET": pin.net = f[0]; break;
      case "PIN_END":
        if (!pin.at) throw Error("Boardview pin has no origin");
        b.pins.push({ part: b.parts.length + 1, at: pin.at, side: pin.side ?? "both", net: pin.net ?? "", number: pin.number, name: pin.name, radius: pin.radius });
        pin = {};
        break;
      case "PART_END":
        b.parts.push(part);
        part = { name: "", side: "top" }; origin = [0, 0];
        break;
      case "OUTLINE_POINTS":
        for (let i = 0; i + 1 < f.length && isNumber(f[i]) && isNumber(f[i + 1]); i += 2) b.outline.push([Math.trunc(num(f[i])), Math.trunc(num(f[i + 1]))]);
        break;
      case "OUTLINE_SEGMENTED":
        for (let i = 0; i + 3 < f.length && f.slice(i, i + 4).every(isNumber); i += 4) b.segments.push([[Math.trunc(num(f[i])), Math.trunc(num(f[i + 1]))], [Math.trunc(num(f[i + 2])), Math.trunc(num(f[i + 3]))]]);
        break;
    }
  }
  if (b.pins.some(p => p.part > b.parts.length)) throw Error("Boardview pin is outside a part");
  if (!b.parts.length && !b.outline.length && !b.segments.length) throw Error("Not a BVR3 boardview");
  return b;
}

function parseBdv(text: string): Boardview {
  const b = empty();
  let block = "";
  const headers = { "<<format.asc>>": 8, "<<pins.asc>>": 8, "<<nails.asc>>": 7 } as Record<string, number>;
  let expected = 0;
  for (const line of lines(text)) {
    if (headers[line]) { block = line; expected += headers[line]; continue; }
    const f = fields(line);
    if (block === "<<format.asc>>") {
      if (f.length === 2 && isNumber(f[0]) && isNumber(f[1])) b.outline.push([num(f[0]) * 1000, num(f[1]) * 1000]);
      else b.skipped++;
    } else if (block === "<<pins.asc>>") {
      if (f[0] === "Part" && f.length >= 3) b.parts.push({ name: f[1], side: partSide(f[2]) });
      else if (/^Part\S/.test(f[0]) && f.length >= 2) b.parts.push({ name: f[0].slice(4), side: partSide(f[1]) });
      else if (f.length >= 7 && isNumber(f[0]) && isNumber(f[2]) && isNumber(f[3]) && b.parts.length) {
        const part = b.parts.length;
        b.pins.push({ part, side: b.parts[part - 1].side, number: f[1], at: [num(f[2]) * 1000, num(f[3]) * 1000], net: f[5] });
      } else b.skipped++;
    } else if (block === "<<nails.asc>>") {
      const probe = f[0]?.slice(1);
      if (f.length >= 8 && isNumber(probe) && isNumber(f[1]) && isNumber(f[2])) b.nails.push({ probe: probe!, at: [num(f[1]) * 1000, num(f[2]) * 1000], side: f[5] === "(T)" ? "top" : "bottom", net: f[7] });
      else b.skipped++;
    }
  }
  if (!block) throw Error("Not a BDV boardview");
  b.skipped = Math.max(0, b.skipped - expected);
  return b;
}

function parseCad(text: string): Boardview {
  const b = empty();
  const ids = new Map<string, number>();
  let net = "";
  const netName = (s: string | undefined) => s?.includes("/") ? s.slice(1) : s ?? "";
  for (const line of lines(text)) {
    const f = fields(line);
    if (/^COMP/.test(f[0])) {
      b.parts.push({ name: f[1], side: f[7] === "1" ? "top" : "bottom" });
      ids.set(f[1], b.parts.length);
    } else if (/^C_PIN/.test(f[0])) {
      const dash = f[1]?.indexOf("-") ?? -1, name = dash < 0 ? f[1] : f[1].slice(0, dash), part = ids.get(name);
      if (!part) throw Error("Boardview pin refers to a missing part");
      b.pins.push({ part, side: b.parts[part - 1].side, number: dash < 0 ? undefined : f[1].slice(dash + 1), at: [num(f[2]) * 1000, num(f[3]) * 1000], net: netName(f[8]) });
    } else if (/^NET /.test(line)) net = netName(f[1]);
    else if (/^N_VIA/.test(f[0])) b.nails.push({ probe: String(b.nails.length + 1), at: [num(f[1]) * 1000, num(f[2]) * 1000], side: num(f[4]) === 1 ? "top" : "bottom", net });
  }
  if (!b.parts.length) throw Error("Not a CAD boardview");
  return b;
}

const PARSERS: Record<BoardviewFormat, (text: string) => Boardview> = { brd: parseBrd, brd2: parseBrd2, bvr: parseBvr, bvr3: parseBvr3, bdv: parseBdv, cad: parseCad };
const LABELS: Record<BoardviewFormat, string> = { brd: "BRD", brd2: "BRD2", bvr: "BVR", bvr3: "BVR3", bdv: "BDV", cad: "CAD" };

function toDocument(b: Boardview, name: string, format: BoardviewFormat): PcbDocument {
  if (b.parts.length + b.pins.length + b.nails.length > PCB_LIMITS.primitives) throw Error("PCB geometry count limit exceeded");
  const d = emptyPcb(name);
  d.yAxis = "up";
  const mm = ([x, y]: PcbPoint): PcbPoint => [x * MIL, y * MIL];
  const front = pcbLayer(d, "F.Cu"), back = pcbLayer(d, "B.Cu"), silk = { top: pcbLayer(d, "F.SilkS"), bottom: pcbLayer(d, "B.SilkS") }, edge = pcbLayer(d, "Edge.Cuts");
  const copper = (side: Side) => side === "both" ? [front.id, back.id] : [side === "top" ? front.id : back.id];
  const net = (s: string) => !s || s.startsWith("UNCONNECTED") ? undefined : s;
  let seq = 0;
  const id = () => `bv${seq++}`;
  const outline = (rings: PcbPoint[][]) => {
    for (const pts of rings) {
      if (pts.length && (pts[0][0] !== pts.at(-1)![0] || pts[0][1] !== pts.at(-1)![1])) pts.push(pts[0]);
      d.outline.push(pts);
      edge.paths.push({ id: id(), points: pts, width: 0.1, closed: true });
    }
  };
  if (b.outline.length >= 3) outline([b.outline.map(mm)]);
  else if (b.segments.length) outline(stitchPcbOutline(b.segments.map(s => s.map(mm))));
  const byPart = new Map<number, BvPin[]>();
  for (const pin of b.pins) { const list = byPart.get(pin.part) ?? []; list.push(pin); byPart.set(pin.part, list); }
  b.parts.forEach((part, i) => {
    const pins = byPart.get(i + 1) ?? [];
    const at = pins.map(p => mm(p.at));
    let spacing = Infinity;
    if (at.length <= 64) for (let j = 0; j < at.length; j++) for (let k = j + 1; k < at.length; k++) spacing = Math.min(spacing, Math.hypot(at[j][0] - at[k][0], at[j][1] - at[k][1]) || Infinity);
    else {
      const sorted = [...at].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
      for (let j = 1; j < sorted.length; j++) spacing = Math.min(spacing, Math.hypot(sorted[j][0] - sorted[j - 1][0], sorted[j][1] - sorted[j - 1][1]) || Infinity);
    }
    const derived = Number.isFinite(spacing) ? Math.min(1.5, Math.max(0.2, spacing * 0.6)) : 1;
    const ids: string[] = [];
    pins.forEach((pin, j) => {
      const size = pin.radius && pin.radius > 0 ? Math.min(10, 2 * pin.radius * MIL) : derived;
      const pid = id();
      ids.push(pid);
      d.pads.push({ id: pid, number: pin.number ?? String(j + 1), part: part.name, at: at[j], size: [size, size], rotation: 0, shape: "circle", layers: copper(pin.side), net: net(pin.net), ...(pin.name && pin.name !== pin.number ? { attributes: { name: pin.name } } : {}) });
    });
    const pad = at.length ? derived / 2 + 0.2 : 0.5;
    const [x0, x1, y0, y1] = at.length ? extent(at).map((v, i) => i % 2 ? v + pad : v - pad) : [0, 0, 0, 0];
    const position: PcbPoint = [(x0 + x1) / 2, (y0 + y1) / 2];
    const layer = part.side === "bottom" ? silk.bottom : silk.top;
    if (at.length) layer.paths.push({ id: id(), points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]], width: 0.1, closed: true, component: part.name });
    const text = { at: position, text: part.name, size: Math.min(1.5, Math.max(0.3, Math.min(x1 - x0, y1 - y0) * 0.4)), rotation: 0, anchor: "middle" as const, part: part.name, role: "reference" as const };
    if (at.length) layer.texts.push(text);
    d.parts.push({ confidence: "region", ref: part.name, value: "", footprint: "", side: part.side === "bottom" ? "bottom" : "top", position, rotation: 0, pins: ids, ...(at.length ? { referenceText: { ...text, layer: layer.id }, body: { size: [+(x1 - x0).toFixed(4), +(y1 - y0).toFixed(4)], height: packageHeight("", part.name).height } } : {}) });
  });
  for (const nail of b.nails) d.pads.push({ id: id(), number: nail.probe, at: mm(nail.at), size: [1, 1], rotation: 0, shape: "circle", layers: copper(nail.side), net: net(nail.net), attributes: { kind: "test point" } });
  if (!d.outline.length && d.pads.length) {
    const margin = d.pads.reduce((m, p) => Math.max(m, p.size[0] / 2), 0) + 0.5;
    const [x0, x1, y0, y1] = extent(d.pads.map(p => p.at)).map((v, i) => i % 2 ? v + margin : v - margin);
    outline([[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]]);
  }
  d.warnings.push(`Model limit: ${LABELS[format]} boardview lists part pins with position, side and net only; pad sizes and part outlines follow the pin spacing, and traces, vias and drills are not in the file.`);
  if (b.skipped) d.warnings.push(`Model limit: ${b.skipped} unrecognised boardview lines were skipped.`);
  indexPcbNets(d);
  return assertPcb(d);
}

export function parseBoardview(data: ArrayBuffer | Uint8Array, name = "Boardview"): PcbDocument {
  if (/\.fz$/i.test(name)) throw Error("Encrypted .fz boardview files are not supported");
  let bytes = bytesOf(data);
  const format = detectBoardview(bytes);
  if (!format) throw Error("Not a supported boardview file (BRD, BRD2, BVR, BVR3, BDV or CAD)");
  if (format === "brd" && BRD_ENCODED.every((b, i) => bytes[i] === b)) bytes = decodeBrd(bytes);
  if (format === "bdv" && !hasBdvMarkers(latin1(bytes))) bytes = decodeBdv(bytes);
  return toDocument(PARSERS[format](latin1(bytes)), name, format);
}

export const boardviewImporter: Importer = {
  id: "boardview", label: "Boardview", extensions: [".brd", ".bvr", ".cad", ".bdv", ".fz"], status: "ready",
  notes: "BRD, BRD2, BVR, BVR3, BDV and CAD boardviews: each pin with position, side and net. Encrypted .fz files are not supported.",
  async import(file) {
    if (/\.brd$/i.test(file.name) && !detectBoardview(file.data)) return eagleBrdImporter.import(file);
    return { kind: "pcb-document", document: parseBoardview(file.data, file.name) };
  }
};
