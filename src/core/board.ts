export const BOARD_FORMAT = "siliconbench-board";
export const BOARD_FORMAT_VERSION = 1;

export type Rect = [x: number, y: number, w: number, h: number];

export interface InputDef {
  id: string;
  mode: "toggle" | "momentary";
  active?: 0 | 1;
  pins?: string[];
  count?: number;
  label: string;
  labels?: string[];
  keys?: string;
  side?: "front" | "back";
  initial?: 0 | 1;
  title?: string;
}

export interface OutputDef {
  id: string;
  kind: "led" | "segments";
  active: 0 | 1;
  pins?: string[];
  groups?: string[][];
  label: string;
  enable?: Record<string, [inputId: string, index: number]>;
}

export interface ComponentDef {
  id: string;
  name: string;
  category: string;
  rect: Rect;
  description: string;
  shape?: string;
  heightMm?: number;
  contactOrigin?: [number, number];
  passive?: boolean;
}

export type WiringRow = [signal: string, pin: string, standard?: string, shared?: string];

export interface WiringDef {
  source: string;
  note: string;
  tables: Record<string, WiringRow[]>;
  groups: Record<string, [group: string, filter?: string][]>;
  blocks: [group: string, x: number, y: number, summary: string][];
  notes?: [y: number, text: string][];
}

export type Block3DShape = "box" | "cylinder" | "slot-dimm" | "slot-pcie" | "socket-lga" | "connector-stacked";
export const BLOCK3D_SHAPES: readonly Block3DShape[] = ["box", "cylinder", "slot-dimm", "slot-pcie", "socket-lga", "connector-stacked"];
export const CONFIDENCE_LEVELS = ["measured", "region", "decorative"] as const;
export type Confidence = typeof CONFIDENCE_LEVELS[number];

/** rect is the unrotated body; rotation turns it about its centre in degrees, clockwise on screen. */
export interface Block3D {
  rect: Rect;
  heightMm: number;
  finish: string;
  rotation?: number;
  side?: "top" | "bottom";
  zMm?: number;
  shape?: Block3DShape;
  confidence?: Confidence;
  part?: string;
}

export interface CoverDef {
  rect: Rect;
  heightMm: number;
  thicknessMm: number;
  standoffs: [number, number][];
  outline?: [number, number][];
  holeRadius?: number;
  note?: string;
}

export interface CableDef {
  kind: "dc" | "usb-b" | "usb-mini" | "usb-micro";
  at: [x: number, y: number];
  dir: [dx: number, dy: number];
  heightMm: number;
  color?: string;
  name?: string;
  link?: CableLink;
}

export type CableLink = "power" | "jtag" | "uart";

export interface BoardDef {
  format: typeof BOARD_FORMAT;
  formatVersion: number;
  id: string;
  version: string;
  name: string;
  vendor: string;
  device?: { family: string; part: string };
  units: { width: number; height: number; mmPerUnit: number };
  pcb: Rect;
  substrate?: import("./board-substrate.ts").BoardSubstrate;
  art: { front: string; back?: string };
  clock: { pin: string; name: string };
  inputs: InputDef[];
  outputs: OutputDef[];
  categories: Record<string, { label: string; icon: string }>;
  components: ComponentDef[];
  componentsBack?: ComponentDef[];
  docs?: { manual?: { url: string; label: string }; schematic?: { url: string; label: string; note?: string }; components?: Record<string, string> };
  model3d?: { blocks: Block3D[]; standoffs?: [number, number][]; cover?: CoverDef; cables?: CableDef[] };
  wiring?: WiringDef;
  pads?: Record<string, [x: number, y: number]>;
  licence?: { data: string; art: string; notes?: string };
}

export interface BoardPackage {
  pcbDocument?: import("./pcb.ts").PcbDocument;
  def: BoardDef;
  front: string;
  back?: string;
}

export interface BoardIndexEntry {
  id: string;
  name: string;
  path: string;
}

export function outputPins(o: OutputDef): string[] {
  return o.kind === "segments" ? (o.groups ?? []).flat() : (o.pins ?? []);
}

export function inputCount(i: InputDef): number {
  return i.count ?? i.pins?.length ?? 0;
}

export function safeFilter(filter: unknown): filter is string {
  // Fixed-width atoms and alternatives only, with one optional leading negative lookahead.
  if (typeof filter !== "string" || filter.length > 80) return false;
  const atom = String.raw`(?:[A-Za-z0-9_ .,:/-]|\\[.\[\]$^|/-]|\[[A-Za-z0-9_ -]+\])`;
  const body = `(?:${atom}+)(?:\\|${atom}+)*`;
  const grammar = new RegExp(`^\\^?(?:${body}|\\(\\?!${body}\\))\\$?$`);
  return grammar.test(filter);

}

const isRect = (r: unknown): r is Rect => Array.isArray(r) && r.length === 4 && r.every(Number.isFinite);

export function validateBoard(def: BoardDef): string[] {
  const errors: string[] = [];
  if (!def || typeof def !== "object" || Array.isArray(def)) return ["board definition must be an object"];
  const fail = (m: string) => errors.push(m);
  if (def.format !== BOARD_FORMAT) fail(`format must be "${BOARD_FORMAT}"`);
  if (def.formatVersion !== BOARD_FORMAT_VERSION) fail(`unsupported formatVersion ${def.formatVersion}`);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(def.id ?? "")) fail("id must be lowercase letters, digits and dashes");
  if (!/^\d+\.\d+\.\d+$/.test(def.version ?? "")) fail("version must be semver x.y.z");
  const missing = (["name", "vendor", "units", "pcb", "art", "clock", "inputs", "outputs", "categories", "components"] as const).filter((k) => def[k] === undefined);
  missing.forEach((k) => fail(`missing ${k}`));
  if (missing.length) return errors;
  const object = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v);
  const shapes = (["units", "art", "clock", "categories"] as const).filter((k) => !object(def[k]));
  shapes.forEach((k) => fail(`${k} must be an object`));
  if (shapes.length) return errors;
  if (typeof def.art.front !== "string" || !def.art.front) fail("art.front is required");
  if (typeof def.clock.pin !== "string" || typeof def.clock.name !== "string") fail("clock needs a pin and a name");
  const list = (["inputs", "outputs", "components"] as const).filter((k) => !Array.isArray(def[k]));
  list.forEach((k) => fail(`${k} must be an array`));
  if (def.componentsBack !== undefined && !Array.isArray(def.componentsBack)) fail("componentsBack must be an array");
  const { width, height, mmPerUnit } = def.units;
  if (![width, height, mmPerUnit].every((v) => Number.isFinite(v) && v > 0)) fail("units need positive width, height and mmPerUnit");
  if (!isRect(def.pcb)) fail("pcb must be [x, y, w, h]");
  const point = (p: unknown): p is [number, number] => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
  const surface = def.substrate;
  if (surface !== undefined && (!surface || !Number.isFinite(surface.thicknessMm) || surface.thicknessMm <= 0 ||
      !Array.isArray(surface.contours) || !surface.contours.length ||
      surface.contours.some(ring => !Array.isArray(ring) || ring.length < 3 || !ring.every(point)) ||
      !Array.isArray(surface.drills) || surface.drills.some(drill => !drill || !point(drill.at) ||
        drill.end !== undefined && !point(drill.end) || !Number.isFinite(drill.diameter) || drill.diameter <= 0 ||
        drill.depth !== undefined && (!point(drill.depth) || drill.depth[0] < 0 || drill.depth[1] > 1 || drill.depth[0] >= drill.depth[1])))) fail("Invalid PCB substrate");
  for (const name of [def.art.front, def.art.back]) if (name !== undefined && !/^[\w][\w.-]*\.svg$/.test(String(name))) fail(`art file ${String(name)} must be an .svg file name without folders`);
  let malformed = list.length > 0;
  for (const k of ["inputs", "outputs", "components", "componentsBack"] as const) if (Array.isArray(def[k]) && !(def[k] as unknown[]).every(object)) { fail(`${k} entries must be objects`); malformed = true; }
  if (malformed || errors.some((e) => /^(units|clock|art\.front)/.test(e))) return errors;
  for (const k of ["docs", "wiring", "model3d", "pads", "licence"] as const) if (def[k] !== undefined && !object(def[k])) { fail(`${k} must be an object`); malformed = true; }
  if (malformed) return errors;
  if (Object.values(def.categories).some((c) => !object(c) || typeof c.label !== "string" || typeof c.icon !== "string")) fail("categories entries need label and icon strings");
  if (def.docs) {
    for (const k of ["manual", "schematic"] as const) if (def.docs[k] !== undefined && !object(def.docs[k])) { fail(`docs.${k} must be an object`); malformed = true; }
    if (def.docs.components !== undefined && !object(def.docs.components)) { fail("docs.components must be an object"); malformed = true; }
  }
  for (const o of def.outputs) if (o.enable !== undefined && !object(o.enable)) { fail(`${o.id}: enable must be an object`); malformed = true; }
  if (malformed) return errors;
  if (!def.clock.pin) fail("clock.pin is not set");
  const link = (url: unknown, where: string) => { if (typeof url !== "string" || !/^https:\/\/[^\s"'<>]+$/.test(url)) fail(`${where} must be an https URL`); };
  if (def.docs?.manual) link(def.docs.manual.url, "docs.manual.url");
  if (def.docs?.schematic) link(def.docs.schematic.url, "docs.schematic.url");
  for (const k in def.docs?.components ?? {}) link(def.docs!.components![k], `docs.components.${k}`);
  const seen = new Map<string, string>();
  const pin = (p: string, owner: string) => {
    if (seen.has(p)) fail(`pin ${p} used by ${seen.get(p)} and ${owner}`);
    seen.set(p, owner);
  };
  pin(def.clock.pin, "clock");
  const inputIds = new Set<string>(), sizes = new Map<string, number>(), ids = new Set<string>(["power"]);
  const pinList = (v: unknown) => Array.isArray(v) && v.length > 0 && v.every((p) => typeof p === "string" && !!p);
  const name = (id: unknown, what: string) => {
    if (typeof id !== "string" || !/^[A-Za-z][\w-]*$/.test(id)) { fail(`${what} id ${String(id)} must be letters, digits, dashes or underscores, starting with a letter`); return false; }
    if (ids.has(id)) fail(`duplicate id ${id}`);
    ids.add(id);
    return true;
  };
  for (const i of def.inputs) {
    if (!name(i.id, "input")) continue;
    if (i.pins !== undefined && !pinList(i.pins)) { fail(`${i.id}: pins must be a non-empty list of pin names`); continue; }
    if (i.pins && i.count !== undefined && i.count !== i.pins.length) fail(`${i.id}: count must match the number of pins`);
    inputIds.add(i.id);
    sizes.set(i.id, inputCount(i));
    if (i.mode !== "toggle" && i.mode !== "momentary") fail(`${i.id}: mode must be toggle or momentary`);
    if (i.count !== undefined && !(Number.isInteger(i.count) && i.count > 0 && i.count <= 1024)) fail(`${i.id}: count must be a positive integer`);
    else if (!inputCount(i)) fail(`${i.id}: needs pins or count`);
    if (i.pins && i.active !== 0 && i.active !== 1) fail(`${i.id}: active must be 0 or 1`);
    (i.pins ?? []).forEach((p) => pin(p, i.id));
  }
  for (const o of def.outputs) {
    if (!name(o.id, "output")) continue;
    if (o.kind !== "led" && o.kind !== "segments") { fail(`${o.id}: kind must be led or segments`); continue; }
    if (o.active !== 0 && o.active !== 1) fail(`${o.id}: active must be 0 or 1`);
    if (o.kind === "led" ? !pinList(o.pins) : !(Array.isArray(o.groups) && o.groups.length > 0 && o.groups.every((g) => pinList(g) && g.length >= 7 && g.length <= 8))) { fail(`${o.id}: ${o.kind === "led" ? "pins must be a non-empty list of pin names" : "groups must list 7 or 8 pins per digit"}`); continue; }
    outputPins(o).forEach((p) => pin(p, o.id));
    const groups = o.kind === "segments" ? o.groups!.length : 1;
    for (const g in o.enable ?? {}) {
      const e = o.enable![g];
      if (!/^\d+$/.test(g) || Number(g) >= groups) fail(`${o.id}: enable group ${g} does not exist`);
      if (!Array.isArray(e) || !inputIds.has(e[0])) fail(`${o.id}: enable refers to unknown input ${String(e?.[0])}`);
      else if (!Number.isInteger(e[1]) || e[1] < 0 || e[1] >= sizes.get(e[0])!) fail(`${o.id}: enable refers to ${e[0]}[${String(e[1])}], which does not exist`);
    }
  }
  for (const c of def.components.concat(def.componentsBack ?? [])) {
    if (!isRect(c.rect)) { fail(`${c.id}: rect must be [x, y, w, h]`); continue; }
    const [x, y, w, h] = c.rect;
    if (!(w > 0 && h > 0 && x >= 0 && y >= 0 && x + w <= width && y + h <= height)) fail(`${c.id} ${c.name}: rect outside the board`);
    if (!def.categories[c.category]) fail(`${c.id}: unknown category ${c.category}`);
  }
  if (def.wiring) {
    const W = def.wiring;
    if (!object(W.tables) || !object(W.groups) || !Array.isArray(W.blocks) || (W.notes !== undefined && !Array.isArray(W.notes))) fail("wiring needs tables and groups objects and blocks and notes arrays");
    else {
      for (const [g, rows] of Object.entries(W.tables)) if (!Array.isArray(rows) || rows.some((r) => !Array.isArray(r) || r.length < 2 || r.length > 4 || !r.every((v) => typeof v === "string"))) fail(`wiring: table ${g} needs signal/pin rows`);
      for (const comp in W.groups) {
        if (!Array.isArray(W.groups[comp])) { fail(`wiring: group ${comp} must be an array`); continue; }
        for (const entry of W.groups[comp]) {
          if (!Array.isArray(entry) || entry.length < 1 || entry.length > 2 || typeof entry[0] !== "string") { fail(`wiring: group ${comp} needs [table, filter] entries`); continue; }
          const [g, filter] = entry;
          if (!W.tables[g]) fail(`wiring: ${comp} refers to unknown table ${g}`);
          if (filter !== undefined && !safeFilter(filter)) fail(`wiring: filter ${String(filter)} must be a short pattern without repeated groups`);
        }
      }
      for (const entry of W.blocks) {
        if (!Array.isArray(entry) || entry.length !== 4 || typeof entry[0] !== "string") { fail("wiring: blocks must be [table, x, y, summary]"); continue; }
        const [g, x, y, summary] = entry;
        if (!W.tables[g]) fail(`wiring: block ${g} has no table`);
        if (!Number.isFinite(x) || !Number.isFinite(y) || typeof summary !== "string") fail(`wiring: block ${g} needs numeric x and y and a summary`);
      }
      for (const n of W.notes ?? []) if (!Array.isArray(n) || n.length !== 2 || !Number.isFinite(n[0]) || typeof n[1] !== "string") fail("wiring: notes must be [y, text]");
    }
  }
  if (def.model3d) {
    const M = def.model3d;
    if (!Array.isArray(M.blocks)) fail("model3d.blocks must be an array");
    else for (const b of M.blocks) {
      if (!object(b) || !isRect(b.rect) || !Number.isFinite(b.heightMm) || b.heightMm <= 0 || typeof b.finish !== "string") { fail("model3d block needs rect, positive heightMm and finish"); continue; }
      if ((b.rotation !== undefined && !(Number.isFinite(b.rotation) && Math.abs(b.rotation) <= 360)) || (b.side !== undefined && b.side !== "top" && b.side !== "bottom") || (b.zMm !== undefined && !(Number.isFinite(b.zMm) && b.zMm >= 0 && b.zMm <= 500)) ||
        (b.shape !== undefined && !BLOCK3D_SHAPES.includes(b.shape)) || (b.confidence !== undefined && !CONFIDENCE_LEVELS.includes(b.confidence)) || (b.part !== undefined && (typeof b.part !== "string" || b.part.length > 80))) fail("model3d block rotation, side, zMm, shape, confidence or part is invalid");
    }
    if (M.cables !== undefined && !Array.isArray(M.cables)) fail("model3d.cables must be an array");
    else for (const c of M.cables ?? []) {
      if (!object(c) || !["dc", "usb-b", "usb-mini", "usb-micro"].includes(c.kind) || !point(c.at) || !point(c.dir) || c.dir.every((n) => n === 0) || !Number.isFinite(c.heightMm) || c.heightMm < 0) { fail("model3d cable needs kind, at, nonzero dir and heightMm"); continue; }
      if (c.name !== undefined && (typeof c.name !== "string" || c.name.length > 60)) fail("model3d cable name must be text of up to 60 characters");
      if (c.link !== undefined && !["power", "jtag", "uart"].includes(c.link)) fail("model3d cable link must be power, jtag or uart");
      if (c.color !== undefined && !/^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20})$/.test(String(c.color))) fail(`model3d cable colour ${String(c.color)} must be a hex colour or a colour name`);
    }
    if (M.standoffs !== undefined && (!Array.isArray(M.standoffs) || !M.standoffs.every(point))) fail("model3d.standoffs must be coordinate pairs");
    if (M.cover !== undefined) {
      const c = M.cover;
      if (!object(c) || !isRect(c.rect) || !Number.isFinite(c.heightMm) || !Number.isFinite(c.thicknessMm) || !Array.isArray(c.standoffs) || !c.standoffs.every(point) || (c.outline !== undefined && (!Array.isArray(c.outline) || !c.outline.every(point)))) fail("model3d.cover needs rect, heights and coordinate arrays");
    }
  }
  for (const pin in def.pads ?? {}) { const p = def.pads![pin]; if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite)) fail(`pad ${pin} must be [x, y]`); }
  return errors;
}

export function validateArt(def: BoardDef, front: string, back = ""): string[] {
  const errors: string[] = [];
  if (!/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/.test(front)) errors.push("front art is not SVG");
  if (def.art.back && !/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/.test(back)) errors.push("back art is not SVG");
  const art = front + back;
  if (/<script|\son[a-z]+\s*=/i.test(art)) errors.push("art must not contain scripts or event handlers");
  const io = new Set([...art.matchAll(/data-io="([^"]+)"/g)].map((m) => m[1]));
  for (const o of def.outputs) {
    const groups = o.kind === "segments" ? o.groups ?? [] : [o.pins ?? []];
    groups.forEach((g, h) => g.forEach((_, k) => { const key = o.kind === "segments" ? `${o.id}:${h}:${k}` : `${o.id}:${k}:0`; if (!io.has(key)) errors.push(`art has no data-io="${key}"`); }));
  }
  const touch = new Set([...art.matchAll(/data-touch="([^"]+)"/g)].map((m) => m[1]));
  for (const i of def.inputs) for (let k = 0; k < inputCount(i); k++) if (!touch.has(`${i.id}:${k}`)) errors.push(`art has no data-touch="${i.id}:${k}"`);
  return errors;
}
