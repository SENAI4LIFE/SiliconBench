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

export interface Block3D {
  rect: Rect;
  heightMm: number;
  finish: string;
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
}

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

export function validateBoard(def: BoardDef): string[] {
  const errors: string[] = [];
  const fail = (m: string) => errors.push(m);
  if (def.format !== BOARD_FORMAT) fail(`format must be "${BOARD_FORMAT}"`);
  if (def.formatVersion !== BOARD_FORMAT_VERSION) fail(`unsupported formatVersion ${def.formatVersion}`);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(def.id ?? "")) fail("id must be lowercase letters, digits and dashes");
  if (!/^\d+\.\d+\.\d+$/.test(def.version ?? "")) fail("version must be semver x.y.z");
  const missing = (["name", "vendor", "units", "pcb", "art", "clock", "inputs", "outputs", "categories", "components"] as const).filter((k) => def[k] === undefined);
  missing.forEach((k) => fail(`missing ${k}`));
  if (missing.length) return errors;
  if (!def.clock.pin) fail("clock.pin is not set");
  const { width, height } = def.units;
  const seen = new Map<string, string>();
  const pin = (p: string, owner: string) => {
    if (seen.has(p)) fail(`pin ${p} used by ${seen.get(p)} and ${owner}`);
    seen.set(p, owner);
  };
  pin(def.clock.pin, "clock");
  const inputIds = new Set<string>();
  for (const i of def.inputs) {
    if (inputIds.has(i.id)) fail(`duplicate input ${i.id}`);
    inputIds.add(i.id);
    if (i.mode !== "toggle" && i.mode !== "momentary") fail(`${i.id}: mode must be toggle or momentary`);
    if (i.count !== undefined && !(Number.isInteger(i.count) && i.count > 0 && i.count <= 1024)) fail(`${i.id}: count must be a positive integer`);
    else if (!inputCount(i)) fail(`${i.id}: needs pins or count`);
    if (i.pins && i.active !== 0 && i.active !== 1) fail(`${i.id}: active must be 0 or 1`);
    (i.pins ?? []).forEach((p) => pin(p, i.id));
  }
  for (const o of def.outputs) {
    if (o.kind !== "led" && o.kind !== "segments") fail(`${o.id}: kind must be led or segments`);
    outputPins(o).forEach((p) => pin(p, o.id));
    for (const g in o.enable ?? {}) if (!inputIds.has(o.enable![g][0])) fail(`${o.id}: enable refers to unknown input ${o.enable![g][0]}`);
  }
  for (const c of def.components.concat(def.componentsBack ?? [])) {
    const [x, y, w, h] = c.rect;
    if (!(w > 0 && h > 0 && x >= 0 && y >= 0 && x + w <= width && y + h <= height)) fail(`${c.id} ${c.name}: rect outside the board`);
    if (!def.categories[c.category]) fail(`${c.id}: unknown category ${c.category}`);
  }
  if (def.wiring) {
    const W = def.wiring;
    for (const comp in W.groups) for (const [g, filter] of W.groups[comp]) {
      if (!W.tables[g]) fail(`wiring: ${comp} refers to unknown table ${g}`);
      if (filter) try { new RegExp(filter); } catch { fail(`wiring: bad filter ${filter}`); }
    }
    for (const [g, x, y, summary] of W.blocks) {
      if (!W.tables[g]) fail(`wiring: block ${g} has no table`);
      if (!Number.isFinite(x) || !Number.isFinite(y) || typeof summary !== "string") fail(`wiring: block ${g} needs numeric x and y and a summary`);
    }
    for (const n of W.notes ?? []) if (!Number.isFinite(n[0]) || typeof n[1] !== "string") fail("wiring: notes must be [y, text]");
  }
  for (const b of def.model3d?.blocks ?? []) if (!b.rect.every(Number.isFinite) || !Number.isFinite(b.heightMm)) fail(`model3d block ${b.rect}`);
  return errors;
}
