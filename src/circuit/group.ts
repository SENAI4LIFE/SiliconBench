import { assemblyIndex, previewSeating, type Seating } from "./breadboard.ts";
import { partDef, type PartDef } from "./catalog.ts";
import { CIRCUIT_LIMITS, pinKey, splitKey, type CircuitCode, type CircuitDoc, type Joint, type PartInst, type WireInst } from "./model.ts";

type Point = [number, number];
type Box = { x: number; y: number; w: number; h: number };
export interface GroupMove { parts: PartInst[]; routes: Map<string, Point[]>; pins: Seating["pins"]; problems: string[]; valid: boolean }
/** Copied parts with the wires and joints that lie entirely between them. */
export interface CircuitClip { parts: PartInst[]; wires: WireInst[]; joints: Joint[]; firmware: Record<string, string>; code: Record<string, CircuitCode> }

const isHost = (d: PartDef) => d.role === "breadboard" || d.role === "perfboard";
const partOf = (key: string) => splitKey(key)[0];
const within = (ids: ReadonlySet<string>, w: WireInst) => ids.has(partOf(w.a)) && ids.has(partOf(w.b));
const shift = (points: Point[], dx: number, dy: number) => points.map(([x, y]): Point => [x + dx, y + dy]);

/** Translate the parts together. Bends move only on wires with both ends in the group. */
export function previewGroup(doc: CircuitDoc, ids: ReadonlySet<string>, dx: number, dy: number, extra: PartDef[] = []): GroupMove {
  const defs = [...doc.customParts ?? [], ...extra], members = doc.parts.filter(p => ids.has(p.id)), wires = doc.wires.filter(w => w.route && within(ids, w));
  // One part beyond the limits would be dropped on reload, so the whole group stops there.
  const points: Point[] = [...members.map((p): Point => [p.x, p.y]), ...wires.flatMap(w => w.route!)];
  const bound = (delta: number, axis: 0 | 1) => {
    const values = points.map(p => p[axis]);
    return Math.max(CIRCUIT_LIMITS.min - values.reduce((a, b) => Math.min(a, b), Infinity), Math.min(CIRCUIT_LIMITS.max - values.reduce((a, b) => Math.max(a, b), -Infinity), delta));
  };
  dx = bound(dx, 0); dy = bound(dy, 1);
  const moved = members.map(p => ({ ...p, x: p.x + dx, y: p.y + dy })), byId = new Map(moved.map(p => [p.id, p]));
  const before = assemblyIndex(doc, extra, new Set(ids)), after = assemblyIndex({ ...doc, parts: doc.parts.map(p => byId.get(p.id) ?? p) }, extra, new Set(ids));
  const result: GroupMove = { parts: [], routes: new Map(wires.map(w => [w.id, shift(w.route!, dx, dy)])), pins: [], problems: [], valid: true };
  for (const [i, candidate] of moved.entries()) {
    const def = partDef(candidate.type, defs);
    if (!def || isHost(def)) { result.parts.push(candidate); continue; }
    const old = previewSeating(before, def, members[i]), seat = previewSeating(after, def, candidate);
    // Parts carried by their board keep the exact offset; the others may snap to a hole.
    result.parts.push(old.board && ids.has(old.board) ? candidate : seat.part);
    result.pins.push(...seat.pins);
    result.problems.push(...seat.problems.filter(problem => !old.problems.includes(problem)));
  }
  result.problems = [...new Set(result.problems)]; result.valid = !result.problems.length;
  return result;
}

export function applyGroup(doc: CircuitDoc, move: GroupMove) {
  const parts = new Map(move.parts.map(p => [p.id, p]));
  for (const p of doc.parts) { const next = parts.get(p.id); if (next) { p.x = next.x; p.y = next.y; } }
  for (const w of doc.wires) { const route = move.routes.get(w.id); if (route) w.route = route; }
  // Retained contacts survive only when the part and its board moved together.
  const released = new Set<string>(), seating = doc.legacySeating;
  for (const key in seating) {
    const hole = seating[key], part = parts.has(partOf(key)), board = !!hole && parts.has(partOf(hole));
    if (part !== board) released.add(partOf(key));
  }
  for (const key in seating) if (released.has(partOf(key))) delete seating[key];
  if (seating && !Object.keys(seating).length) delete doc.legacySeating;
}

export function removeParts(doc: CircuitDoc, ids: ReadonlySet<string>) {
  const keep = (key: string) => !ids.has(partOf(key));
  doc.parts = doc.parts.filter(p => !ids.has(p.id));
  doc.wires = doc.wires.filter(w => keep(w.a) && keep(w.b));
  doc.joints = doc.joints.filter(j => keep(j.at) && (!j.bridge || keep(j.bridge)));
  for (const id of ids) { delete doc.firmware?.[id]; delete doc.code?.[id]; }
}

/** Damage and pressed buttons are state of the original, so they are not copied. */
export function copyParts(doc: CircuitDoc, ids: ReadonlySet<string>): CircuitClip {
  const own = <T>(record: Record<string, T> | undefined) => Object.fromEntries(Object.entries(record ?? {}).filter(([id]) => ids.has(id)));
  return structuredClone({
    parts: doc.parts.filter(p => ids.has(p.id)).map(({ pressed: _, ...p }) => p),
    wires: doc.wires.filter(w => within(ids, w)),
    joints: doc.joints.filter(j => ids.has(partOf(j.at))),
    firmware: own(doc.firmware), code: own(doc.code),
  });
}

const OVERLAP_CHECKS = 2_000_000;

/** Nearest free place whose breadboard strips are unused, so a copy never joins existing nets. */
function freeOffset(doc: CircuitDoc, parts: PartInst[], extra: PartDef[], box: (p: PartInst, d: PartDef) => Box): Point {
  const defs = [...doc.customParts ?? [], ...extra], ids = new Set(parts.map(p => p.id));
  const shapes = (list: PartInst[]) => list.flatMap(part => { const def = partDef(part.type, defs); return def ? [{ part, def, host: isHost(def), box: box(part, def) }] : []; });
  const present = shapes(doc.parts), copies = shapes(parts), index = assemblyIndex(doc, extra), own = assemblyIndex({ ...doc, parts, wires: [], legacySeating: undefined }, extra);
  const loose = copies.filter(c => !c.host && !ids.has(previewSeating(own, c.def, c.part).board ?? ""));
  // A part may sit on a board; any other overlap hides one of the two.
  const pairs = copies.flatMap(c => present.filter(p => c.host || !p.host || !loose.includes(c)).map(p => [c.box, p.box] as const));
  const fits = (dx: number, dy: number) => pairs.every(([a, b]) => a.x + dx >= b.x + b.w || a.x + dx + a.w <= b.x || a.y + dy >= b.y + b.h || a.y + dy + a.h <= b.y)
    && copies.every(({ part }) => [part.x + dx, part.y + dy].every(v => v >= CIRCUIT_LIMITS.min && v <= CIRCUIT_LIMITS.max))
    && loose.every(({ part, def }) => {
      const x = part.x + dx, y = part.y + dy, seat = previewSeating(index, def, { ...part, x, y });
      return seat.valid && Math.abs(seat.part.x - x) < 1e-6 && Math.abs(seat.part.y - y) < 1e-6 && seat.pins.every(p => !p.hole?.strip.some(key => index.occupied.has(key)));
    });
  const offsets: Point[] = [];
  for (let dx = -64; dx <= 64; dx++) for (let dy = -32; dy <= 32; dy++) offsets.push([dx, dy]);
  // Prefer the same rows, to the right.
  const cost = ([dx, dy]: Point) => Math.abs(dx) + 3 * Math.abs(dy) + (dx < 0 ? .5 : 0) + (dy < 0 ? .25 : 0);
  offsets.sort((a, b) => cost(a) - cost(b));
  for (const [dx, dy] of offsets.slice(0, Math.ceil(OVERLAP_CHECKS / Math.max(1, pairs.length)))) if (fits(dx, dy)) return [dx, dy];
  const right = present.reduce((m, p) => Math.max(m, p.box.x + p.box.w), -Infinity), left = copies.reduce((m, c) => Math.min(m, c.box.x), Infinity);
  return [Math.ceil(right - left) + 1, 0];
}

/** Adds the clip under new ids and returns them. Throws when the copy does not fit the document. */
export function pasteParts(doc: CircuitDoc, clip: CircuitClip, extra: PartDef[], box: (p: PartInst, d: PartDef) => Box): string[] {
  if (doc.parts.length + clip.parts.length > CIRCUIT_LIMITS.parts || doc.wires.length + clip.wires.length > CIRCUIT_LIMITS.wires || doc.joints.length + clip.joints.length > CIRCUIT_LIMITS.joints)
    throw new Error("Circuit exceeds document limits");
  const used = new Set([...doc.parts, ...doc.wires].map(item => item.id)), next = new Map<string, number>(), names = new Map<string, string>();
  const rename = (id: string) => {
    const prefix = id.replace(/\d+$/, "").slice(0, 32);
    let n = next.get(prefix) ?? 1;
    while (used.has(`${prefix}${n}`)) n++;
    next.set(prefix, n + 1); used.add(`${prefix}${n}`);
    return `${prefix}${n}`;
  };
  const defs = [...doc.customParts ?? [], ...extra], sources = clip.parts.filter(p => partDef(p.type, defs));
  for (const p of sources) names.set(p.id, rename(p.id));
  const key = (k: string) => { const [id, pin] = splitKey(k); return pinKey(names.get(id)!, pin); };
  const parts = sources.map(p => ({ ...structuredClone(p), id: names.get(p.id)! }));
  const [dx, dy] = freeOffset(doc, parts, extra, box);
  const outside = (v: number) => v < CIRCUIT_LIMITS.min || v > CIRCUIT_LIMITS.max;
  if (parts.some(p => outside(p.x + dx) || outside(p.y + dy))) throw new Error("Circuit exceeds document limits");
  doc.parts.push(...parts.map(p => ({ ...p, x: p.x + dx, y: p.y + dy })));
  const known = new Set(names.keys());
  doc.wires.push(...clip.wires.filter(w => within(known, w)).map(w => {
    const route = w.route && shift(w.route, dx, dy);
    return { ...w, id: rename(w.id), a: key(w.a), b: key(w.b), ...(route ? { route: route.map(([x, y]): Point => [Math.max(CIRCUIT_LIMITS.min, Math.min(CIRCUIT_LIMITS.max, x)), Math.max(CIRCUIT_LIMITS.min, Math.min(CIRCUIT_LIMITS.max, y))]) } : {}) };
  }));
  doc.joints.push(...clip.joints.filter(j => known.has(partOf(j.at))).map(j => ({ ...j, at: key(j.at), ...(j.bridge ? { bridge: key(j.bridge) } : {}) })));
  for (const [id, hex] of Object.entries(clip.firmware)) if (names.has(id)) (doc.firmware ??= {})[names.get(id)!] = hex;
  for (const [id, code] of Object.entries(clip.code)) if (names.has(id)) (doc.code ??= {})[names.get(id)!] = { ...code };
  return parts.map(p => p.id);
}
