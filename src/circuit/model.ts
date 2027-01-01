import { legacyPcbPins } from "./boards.ts";
import { partDef, type PartDef, type PinDef } from "./catalog.ts";
import { readCustomParts } from "./parts/custom.ts";

export type Rot = 0 | 90 | 180 | 270;
export interface PartInst { id: string; type: string; x: number; y: number; rot?: Rot; props?: Record<string, string>; pressed?: boolean; pos?: 0 | 1; leadSpan?: number }
export type WireStyle = "flexible" | "straight" | "orthogonal" | "breadboard";
export interface WireInst { id: string; a: string; b: string; color?: string; route?: [number, number][]; style?: WireStyle; z?: number }
export type JointQuality = "good" | "cold" | "bridge";
export interface Joint { at: string; quality: JointQuality; bridge?: string; peak?: number }
export interface Damage { kind: "open" | "pin" | "polyfuse" | "vented" | "pad"; measured: number; limit: number; unit: "mA" | "W" | "V" | "s"; cause: "device" | "led" | "resistor" | "pin" | "mcu" | "rp2040" | "polyfuse" | "reverse" | "pad" }
/** Source shown in the code view for an Arduino part: a sketch or a siliconbench-model file. */
export interface CircuitCode { lang: "ino" | "model"; text: string }
export const MAX_CODE = 512 * 1024;
/** Characters of Intel HEX. A full ATmega2560 flash takes about 740,000, and MicroPython for the Pico about 815,000. */
export const MAX_FIRMWARE = 2_000_000;
export interface CircuitDoc { format: "siliconbench-circuit"; version: 3; parts: PartInst[]; wires: WireInst[]; joints: Joint[]; customParts?: PartDef[]; firmware?: Record<string, string>; code?: Record<string, CircuitCode>; legacySeating?: Record<string, string | null>; damage?: Record<string, Damage> }

export const emptyCircuit = (): CircuitDoc => ({ format: "siliconbench-circuit", version: 3, parts: [], wires: [], joints: [] });

export const DEVKITC_MIGRATION_WARNING = "ESP32-DevKitC V4 header spacing corrected to 1.0 in. J2 stays in place; J3 moves one row. Existing connections are retained until the board or its host is moved.";

// v1 migration needs the original pin-1 offsets and body sizes.
const V1_FOOTPRINTS: Record<string, { x: number; y: number; w: number; h: number }> = {
  "arduino-nano": { x: 1, y: 1, w: 17, h: 8 },
  "arduino-uno-r3": { x: 8, y: 1, w: 27, h: 21 },
  "arduino-mega-2560": { x: 8, y: 1, w: 40, h: 21 },
  "icebreaker": { x: 2, y: 12, w: 28, h: 15 },
  "esp32-devkitc-v4": { x: 1, y: 1, w: 21, h: 11 }
};

export const pinKey = (part: string, pin: string) => `${part}:${pin}`;
export const splitKey = (key: string): [string, string] => { const i = key.indexOf(":"); return [key.slice(0, i), key.slice(i + 1)]; };

export function rotate(def: Pick<PartDef, "w" | "h">, p: { x: number; y: number }, rot: Rot = 0): [number, number] {
  switch (rot) {
    case 90: return [def.h - 1 - p.y, p.x];
    case 180: return [def.w - 1 - p.x, def.h - 1 - p.y];
    case 270: return [p.y, def.w - 1 - p.x];
    default: return [p.x, p.y];
  }
}

export function pinWorld(def: PartDef, inst: PartInst, pin: PinDef): [number, number] {
  const [x, y] = rotate(def, assemblyPin(def, inst, pin), inst.rot);
  return [inst.x + x, inst.y + y];
}

/** Formed two-lead components may use adjacent 0.1 inch columns. */
export function assemblyPin(def: PartDef, inst: PartInst, pin: PinDef): PinDef {
  if (inst.leadSpan === undefined || def.pins.length !== 2 || def.physical || def.category === "boards") return pin;
  const [a, b] = def.pins, dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
  return length ? { ...pin, x: a.x + (pin.x - a.x) * inst.leadSpan / length, y: a.y + (pin.y - a.y) * inst.leadSpan / length } : pin;
}

export function sizeOf(def: PartDef, rot: Rot = 0): [number, number] {
  return rot === 90 || rot === 270 ? [def.h, def.w] : [def.w, def.h];
}

export const CIRCUIT_GRID = 10;
export const CIRCUIT_LIMITS = { min: -1000, max: 5000, parts: 2000, wires: 5000, joints: 20000 };
export const WIRE_ROUTE_LIMIT = 32;

export function snapOrigin(def: PartDef, x: number, y: number, rot: Rot = 0): [number, number] {
  const [ax, ay] = (def.category === "boards" || def.physical) && def.pins.length ? rotate(def, def.pins[0], rot) : [0, 0];
  const snap = (v: number, a: number) => Math.max(CIRCUIT_LIMITS.min, Math.min(CIRCUIT_LIMITS.max, Math.round(v + a) - a));
  return [snap(x, ax), snap(y, ay)];
}

export function validEndpoint(doc: CircuitDoc, key: string, extra: PartDef[] = []): boolean {
  const [id, pin] = splitKey(key), p = doc.parts.find(p => p.id === id);
  return !!p && !!partDef(p.type, [...(doc.customParts ?? []), ...extra])?.pins.some(p => p.id === pin);
}

const ID = /^[A-Za-z][\w-]{0,40}$/;
const num = (v: unknown, lo: number, hi: number) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;

export function assertCircuitLimits(raw: unknown) {
  if (!raw || typeof raw !== "object") return;
  const r = raw as Partial<CircuitDoc>;
  readCustomParts(r.customParts);
  for (const name of ["parts", "wires", "joints"] as const) {
    if (Array.isArray(r[name]) && r[name]!.length > CIRCUIT_LIMITS[name]) throw new Error("Circuit exceeds document limits");
  }
}

export function readCircuit(raw: unknown, extra: PartDef[] = [], onMigration?: (warning: string) => void): CircuitDoc {
  const doc = emptyCircuit();
  if (!raw || typeof raw !== "object") return doc;
  const r = raw as Partial<Omit<CircuitDoc, "version">> & { version?: number };
  assertCircuitLimits(r);
  const customParts = readCustomParts(r.customParts);
  if (customParts.length) doc.customParts = customParts;
  extra = [...customParts, ...extra];
  const original = new Map<string, { inst: PartInst; def: PartDef }>();
  const oldGeometry = r.version === 1 || r.version === 2;
  let devkitcMigrated = false;
  const ids = new Set<string>();
  for (const p of Array.isArray(r.parts) ? r.parts.slice(0, 2000) : []) {
    if (!p || typeof p.id !== "string" || !ID.test(p.id) || ids.has(p.id) || typeof p.type !== "string" || !partDef(p.type, extra)) continue;
    if (!num(p.x, -1000, 5000) || !num(p.y, -1000, 5000)) continue;
    const rot = ([0, 90, 180, 270] as const).find((v) => v === p.rot) ?? 0;
    const props: Record<string, string> = {};
    if (p.props && typeof p.props === "object") for (const [k, v] of Object.entries(p.props).slice(0, 16)) if (typeof v === "string") props[k.slice(0, 32)] = v.slice(0, 64);
    ids.add(p.id);
    let x = p.x, y = p.y;
    const old = r.version === 1 ? V1_FOOTPRINTS[p.type] : undefined;
    if (old) {
      const def = partDef(p.type, extra)!;
      const pins = legacyPcbPins.get(def.pins) ?? def.pins.map(pin => ({ ...pin, x: 20 - pin.x }));
      original.set(p.id, { inst: { ...p, rot }, def: { ...def, ...old, pins } });
      const [ox, oy] = rotate(old, pins[0], rot), [nx, ny] = rotate(def, def.pins[0], rot);
      x += ox - nx; y += oy - ny;
    } else if (oldGeometry && (p.type === "esp32-devkitc-v4" || p.type === "fpga-board")) {
      const def = partDef(p.type, extra)!;
      const previous = p.type === "esp32-devkitc-v4"
        ? { ...def, w: 21, h: 11, pins: legacyPcbPins.get(def.pins)! }
        : { ...def, h: 8 };
      original.set(p.id, { inst: { ...p, rot }, def: previous });
      const [ox, oy] = rotate(previous, previous.pins[0], rot), [nx, ny] = rotate(def, def.pins[0], rot);
      x += ox - nx; y += oy - ny;
    }
    if (oldGeometry && p.type === "esp32-devkitc-v4") devkitcMigrated = true;
    doc.parts.push({ id: p.id, type: p.type, x, y, rot, props, ...(p.pressed ? { pressed: true } : {}), ...(p.pos === 1 ? { pos: 1 as const } : {}), ...(num(p.leadSpan, 1, 25) && partDef(p.type, extra)!.pins.length === 2 && !partDef(p.type, extra)!.physical && partDef(p.type, extra)!.category !== "boards" ? { leadSpan: p.leadSpan } : {}) });
  }
  const pinSets = new Map(doc.parts.map((p) => [p.id, new Set(partDef(p.type, extra)?.pins.map((q) => q.id) ?? [])]));
  const solderable = new Set(doc.parts.filter((p) => partDef(p.type, extra)?.solder).map((p) => p.id));
  const validKey = (k: unknown): k is string => { if (typeof k !== "string" || k.length >= 100) return false; const [part, pin] = splitKey(k); return !!pinSets.get(part)?.has(pin); };
  const padKey = (k: unknown): k is string => validKey(k) && solderable.has(splitKey(k)[0]);
  const wids = new Set<string>();
  const endpoint = (key: string): string => {
    if (r.version !== 1 || typeof key !== "string") return key;
    const [id, pin] = splitKey(key);
    const part = doc.parts.find(p => p.id === id);
    const rail = /^(tp|tn|bp|bn)(61|62|63)$/.exec(pin);
    return part?.type === "breadboard-full" && rail ? pinKey(id, `${rail[1]}59`) : key;
  };
  for (const w of Array.isArray(r.wires) ? r.wires.slice(0, 5000) : []) {
    if (!w) continue;
    const a = endpoint(w.a), b = endpoint(w.b);
    if (typeof w.id !== "string" || !ID.test(w.id) || wids.has(w.id) || !validKey(a) || !validKey(b) || a === b) continue;
    wids.add(w.id);
    const route = Array.isArray(w.route) && w.route.length <= WIRE_ROUTE_LIMIT && Array.from(w.route).every(p => Array.isArray(p) && p.length === 2 && num(p[0], CIRCUIT_LIMITS.min, CIRCUIT_LIMITS.max) && num(p[1], CIRCUIT_LIMITS.min, CIRCUIT_LIMITS.max))
      ? w.route.map(([x, y]): [number, number] => [x, y]) : undefined;
    doc.wires.push({ id: w.id, a, b, ...(typeof w.color === "string" && /^#[0-9a-f]{6}$/i.test(w.color) ? { color: w.color } : {}),
      ...(route ? { route } : {}), ...(["flexible", "straight", "orthogonal", "breadboard"].includes(w.style ?? "") ? { style: w.style } : {}),
      ...(num(w.z, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) ? { z: w.z } : {}) });
  }
  const adjacent = (a: string, b: string) => {
    const part = doc.parts.find((p) => p.id === splitKey(a)[0])!, def = partDef(part.type, extra)!;
    const pa = def.pins.find((q) => q.id === splitKey(a)[1])!, pb = def.pins.find((q) => q.id === splitKey(b)[1])!;
    return Math.abs(pa.x - pb.x) + Math.abs(pa.y - pb.y) === 1;
  };
  const at = new Set<string>();
  for (const j of Array.isArray(r.joints) ? r.joints.slice(0, 20000) : []) {
    if (!j || !padKey(j.at) || at.has(j.at) || !["good", "cold", "bridge"].includes(j.quality)) continue;
    at.add(j.at);
    const bridge = j.quality === "bridge" && padKey(j.bridge) && splitKey(j.bridge)[0] === splitKey(j.at)[0] && adjacent(j.at, j.bridge) ? j.bridge : undefined;
    doc.joints.push({ at: j.at, quality: j.quality === "bridge" && !bridge ? "good" : j.quality, ...(bridge ? { bridge } : {}), ...(typeof j.peak === "number" && j.peak >= 0 && j.peak <= 600 ? { peak: Math.round(j.peak) } : {}) });
  }
  if (r.legacySeating && typeof r.legacySeating === "object") {
    const seating: Record<string, string | null> = {};
    for (const [key, hole] of Object.entries(r.legacySeating)) {
      const host = typeof hole === "string" && doc.parts.find(p => p.id === splitKey(hole)[0]);
      const role = host && partDef(host.type, extra)?.role;
      if (validKey(key) && (hole === null || (validKey(hole) && (role === "breadboard" || role === "perfboard")))) seating[key] = hole;
    }
    if (Object.keys(seating).length) doc.legacySeating = seating;
  }
  if (original.size) {
    const holes = new Map<string, string>();
    for (const host of doc.parts) {
      const def = partDef(host.type, extra)!;
      if (def.role !== "breadboard" && def.role !== "perfboard") continue;
      for (const pin of def.pins) { const [x, y] = pinWorld(def, host, pin); holes.set(`${x.toFixed(5)},${y.toFixed(5)}`, pinKey(host.id, pin.id)); }
    }
    doc.legacySeating ??= {};
    for (const [id, { inst, def }] of original) for (const pin of def.pins) {
      const [x, y] = pinWorld(def, inst, pin);
      const key = pinKey(id, pin.id);
      if (!Object.hasOwn(doc.legacySeating, key)) doc.legacySeating[key] = holes.get(`${x.toFixed(5)},${y.toFixed(5)}`) ?? null;
    }
  }
  if (devkitcMigrated) onMigration?.(DEVKITC_MIGRATION_WARNING);
  if (r.firmware && typeof r.firmware === "object") {
    for (const [id, hex] of Object.entries(r.firmware)) if (ids.has(id) && typeof hex === "string" && hex.length < MAX_FIRMWARE && /^[:0-9A-Fa-f\s]*$/.test(hex)) (doc.firmware ??= {})[id] = hex;
  }
  if (r.code && typeof r.code === "object" && !Array.isArray(r.code)) {
    for (const [id, c] of Object.entries(r.code as Record<string, Partial<CircuitCode>>)) if (ids.has(id) && c && (c.lang === "ino" || c.lang === "model") && typeof c.text === "string" && c.text.length <= MAX_CODE) (doc.code ??= {})[id] = { lang: c.lang, text: c.text };
  }
  // Missing damage state defaults to undamaged for v2 compatibility.
  if (r.damage && typeof r.damage === "object" && !Array.isArray(r.damage)) for (const [key, value] of Object.entries(r.damage).slice(0, CIRCUIT_LIMITS.joints)) {
    if (!value || typeof value !== "object") continue;
    const v = value as Damage, [id, pin] = splitKey(key), part = doc.parts.find(p => p.id === (key.includes(":") ? id : key)), role = part && partDef(part.type, extra)?.role;
    const fits = v.kind === "pad" ? padKey(key) && v.cause === "pad" && v.unit === "s"
      : v.kind === "pin" ? validKey(key) && (role === "avr" && v.cause === "pin" || role==="logic"&&v.cause==="device") && v.unit === "mA"
      : v.kind === "polyfuse" ? part?.type === "arduino-uno-r3" && pin === "polyfuse" && v.cause === "polyfuse" && v.unit === "mA"
      : v.kind === "vented" ? key === part?.id && role === "capacitor" && v.cause === "reverse" && v.unit === "V"
      : v.kind === "open" && key === part?.id && ((role === "led" || role === "seg7") && v.cause === "led" && v.unit === "mA" || role === "resistor" && v.cause === "resistor" && v.unit === "W" || (role === "avr" && v.cause === "mcu" || role === "rp2040" && v.cause === "rp2040") && v.unit === "mA" || ["indicator","network","logic"].includes(role??"")&&v.cause==="device"&&["mA","W"].includes(v.unit) || !!partDef(part.type, extra)?.divider && v.cause === "device" && v.unit === "W");
    if (fits && num(v.measured, 0, 1e12) && num(v.limit, Number.MIN_VALUE, 1e12) && v.measured > v.limit) (doc.damage ??= {})[key] = { kind: v.kind, cause: v.cause, measured: v.measured, limit: v.limit, unit: v.unit };
  }
  return doc;
}

export function nextId(doc: CircuitDoc, prefix: string): string {
  const used = new Set([...doc.parts.map((p) => p.id), ...doc.wires.map((w) => w.id)]);
  for (let i = 1; ; i++) if (!used.has(`${prefix}${i}`)) return `${prefix}${i}`;
}

export function releaseLegacySeating(doc: CircuitDoc, id: string) {
  const affected = new Set([id]);
  for (const key in doc.legacySeating) { const hole = doc.legacySeating[key]; if (hole && splitKey(hole)[0] === id) affected.add(splitKey(key)[0]); }
  for (const key in doc.legacySeating) if (affected.has(splitKey(key)[0])) delete doc.legacySeating[key];
  if (doc.legacySeating && !Object.keys(doc.legacySeating).length) delete doc.legacySeating;
}
