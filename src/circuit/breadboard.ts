import { partDef, type PartDef } from "./catalog.ts";
import { buildNets } from "./nets.ts";
import { CIRCUIT_LIMITS, nextId, pinKey, pinWorld, releaseLegacySeating, sizeOf, splitKey, type CircuitDoc, type PartInst, type Rot, type WireInst } from "./model.ts";
import { findCrossings, wireGeometry, type Point } from "./wire-routing.ts";
import { supplyVoltage } from "./sim.ts";
import { chipTable } from "./parts/logic.ts";

// Common 14-size pre-formed kits, measured between the bent legs in hole pitches.
export const KIT_LENGTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 30, 40, 50] as const;
// User-editable palette; kit manufacturers do not share a length/colour standard.
export const KIT_COLOURS = ["#d93636", "#e87822", "#e8c400", "#65a833", "#168f78", "#2563eb", "#9333ea", "#a34c91", "#884b2e", "#777777", "#ffffff", "#1f2937", "#cf718c", "#38bdf8"];
export interface Hole { key: string; id: string; board: string; point: Point; strip: string[]; rail: boolean }
export interface AssemblyIndex { holes: Map<string, Hole>; at: Map<string, Hole>; occupied: Map<string, string[]>; hosts: { part: PartInst; def: PartDef }[] }
const coordinate = (x: number, y: number) => `${x.toFixed(5)},${y.toFixed(5)}`;
const isHost = (d: PartDef) => d.role === "breadboard" || d.role === "perfboard";

// Reserve the package envelope as well as its contacts, with room for bent leads.
function footprint(def: PartDef, part: PartInst): [number, number, number, number] {
  const [w, h] = sizeOf(def, part.rot);
  return [part.x - .5, part.y - .5, part.x + w - .5, part.y + h - .5];
}
const inside = ([x, y]: Point, [l, t, r, b]: number[], margin = 0) => x >= l - margin && x <= r + margin && y >= t - margin && y <= b + margin;
const overlaps = (a: number[], b: number[]) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
function segmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
function segmentsTouch(a: Point, b: Point, c: Point, d: Point): boolean {
  const cross = (p: Point, q: Point, r: Point) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return true;
  return Math.min(segmentDistance(a, c, d), segmentDistance(b, c, d), segmentDistance(c, a, b), segmentDistance(d, a, b)) < .4;
}
function segmentHitsBody(a: Point, b: Point, box: number[]): boolean {
  if (inside(a, box, .25) || inside(b, box, .25)) return true;
  const [l, t, r, bottom] = box, corners: Point[] = [[l, t], [r, t], [r, bottom], [l, bottom]];
  return corners.some((p, i) => segmentsTouch(a, b, p, corners[(i + 1) % 4]));
}

function railPathFree(doc: CircuitDoc, index: AssemblyIndex, a: Hole, b: Hole, extra: PartDef[]): boolean {
  const defs = [...doc.customParts ?? [], ...extra];
  for (const key of index.occupied.keys()) if (segmentDistance(index.holes.get(key)!.point, a.point, b.point) < .4) return false;
  const endpoints = new Map<string, Point>();
  for (const part of doc.parts) {
    const def = partDef(part.type, defs)!;
    if (!isHost(def) && segmentHitsBody(a.point, b.point, footprint(def, part))) return false;
    for (const pin of def.pins) endpoints.set(pinKey(part.id, pin.id), pinWorld(def, part, pin));
  }
  for (const wire of doc.wires) {
    const start = endpoints.get(wire.a), end = endpoints.get(wire.b); if (!start || !end) continue;
    const points = wireGeometry(wire, start, end).points;
    if (points.slice(1).some((p, i) => segmentsTouch(a.point, b.point, points[i], p))) return false;
  }
  return true;
}

/** Construct once per gesture. Candidate seating only visits the moving pins. */
export function assemblyIndex(doc: CircuitDoc, extra: PartDef[] = [], exclude = new Set<string>()): AssemblyIndex {
  const defs = [...doc.customParts ?? [], ...extra], holes = new Map<string, Hole>(), at = new Map<string, Hole>(), occupied = new Map<string, string[]>();
  const hosts = doc.parts.flatMap(part => { const def = partDef(part.type, defs); return def && isHost(def) ? [{ part, def }] : []; });
  for (const { part, def } of hosts) {
    const groups = new Map<string, string[]>();
    for (const group of def.groups ?? []) for (const id of group) groups.set(id, group.map(id => pinKey(part.id, id)));
    for (const pin of def.pins) {
      const key = pinKey(part.id, pin.id), point = pinWorld(def, part, pin);
      const hole = { key, id: pin.id, board: part.id, point, strip: groups.get(pin.id) ?? [key], rail: /^(tp|tn|bp|bn)\d+$/.test(pin.id) };
      holes.set(key, hole); at.set(coordinate(...point), hole);
    }
  }
  const insert = (hole: string, item: string) => { if (holes.has(hole)) occupied.set(hole, [...occupied.get(hole) ?? [], item]); };
  for (const part of doc.parts) {
    const def = partDef(part.type, defs); if (!def || isHost(def) || exclude.has(part.id)) continue;
    for (const pin of def.pins) {
      const key = pinKey(part.id, pin.id), hole = Object.hasOwn(doc.legacySeating ?? {}, key) ? doc.legacySeating![key] : at.get(coordinate(...pinWorld(def, part, pin)))?.key;
      if (hole) insert(hole, key);
    }
  }
  for (const wire of doc.wires) if (!exclude.has(wire.id)) for (const end of [wire.a, wire.b]) insert(end, wire.id);
  return { holes, at, occupied, hosts };
}

export function snapHole(index: AssemblyIndex, x: number, y: number, free = true, radius = 0.6): Hole | undefined {
  let best: Hole | undefined, distance = radius;
  // At most nine grid lookups for ordinary 0.1 inch holes, including translated boards.
  for (const { part, def } of index.hosts) {
    const [w, h] = sizeOf(def, part.rot);
    if (x < part.x - radius || y < part.y - radius || x > part.x + w + radius || y > part.y + h + radius) continue;
    for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) {
      const hole = index.at.get(coordinate(part.x + Math.round(x - part.x) + dx, part.y + Math.round(y - part.y) + dy));
      if (!hole || free && index.occupied.has(hole.key)) continue;
      const d = Math.hypot(x - hole.point[0], y - hole.point[1]); if (d < distance) { best = hole; distance = d; }
    }
  }
  return best;
}

export function isDip(def: PartDef): boolean {
  if (def.category === "boards" || def.pins.length < 6 || def.pins.length % 2) return false;
  const ys = [...new Set(def.pins.map(p => p.y))];
  return ys.length === 2 && def.pins.every(p => def.pins.some(q => q !== p && q.x === p.x && q.y !== p.y));
}
export interface Seating { part: PartInst; board?: string; pins: { pin: string; hole?: Hole; problem?: string }[]; problems: string[]; valid: boolean }
export function previewSeating(index: AssemblyIndex, def: PartDef, candidate: PartInst): Seating {
  const result: Seating = { part: { ...candidate }, pins: [], problems: [], valid: true };
  if (isHost(def)) return result;
  const first = def.pins[0]; if (!first) return result;
  const point = pinWorld(def, candidate, first), nearest = snapHole(index, ...point, false, .75);
  if (nearest) { result.part.x += nearest.point[0] - point[0]; result.part.y += nearest.point[1] - point[1]; }
  const positions = def.pins.map(pin => pinWorld(def, result.part, pin));
  const host = nearest ? index.hosts.find(h => h.part.id === nearest.board) : index.hosts.find(({ part, def }) => { const [w, h] = sizeOf(def, part.rot); return positions.some(([x, y]) => x >= part.x && y >= part.y && x < part.x + w && y < part.y + h); });
  if (!host) return result;
  result.board = host.part.id;
  const used = new Set<string>();
  for (let i = 0; i < def.pins.length; i++) {
    const hole = index.at.get(coordinate(...positions[i]));
    const problem = !hole || hole.board !== host.part.id ? "Pin off board" : index.occupied.has(hole.key) || used.has(hole.key) ? "Occupied hole" : undefined;
    if (hole) used.add(hole.key);
    result.pins.push({ pin: pinKey(candidate.id, def.pins[i].id), hole, problem });
    if (problem) result.problems.push(problem);
  }
  if (host.def.role === "breadboard" && isDip(def)) {
    const banks = [...new Set(def.pins.map(p => p.y))].map(y => result.pins.filter((_, i) => def.pins[i].y === y));
    const sides = banks.map(bank => new Set(bank.map(p => { const row = p.hole?.id.match(/^([a-j])\d+$/)?.[1]; return row ? row <= "e" ? 0 : 1 : undefined; })));
    if (sides.some(s => s.size !== 1 || s.has(undefined)) || [...sides[0]][0] === [...sides[1]][0]) result.problems.push("DIP must straddle the centre channel");
  }
  result.problems = [...new Set(result.problems)]; result.valid = !result.problems.length; return result;
}

export function makeBreadboardJumper(doc: CircuitDoc, a: string, b: string, extra: PartDef[] = [], colour?: string): WireInst {
  const index = assemblyIndex(doc, extra), ah = index.holes.get(a), bh = index.holes.get(b);
  if (!ah || !bh || a === b || ah.board !== bh.board) throw new Error("Choose two holes on the same board");
  if (index.occupied.has(a) || index.occupied.has(b)) throw new Error("Occupied hole");
  if (doc.wires.length >= CIRCUIT_LIMITS.wires) throw new Error("Circuit exceeds document limits");
  const dx = Math.abs(ah.point[0] - bh.point[0]), dy = Math.abs(ah.point[1] - bh.point[1]);
  const length = Math.round(Math.hypot(dx, dy));
  if (dx > 1e-6 && dy > 1e-6 || Math.abs(length - Math.hypot(dx, dy)) > 1e-6) throw new Error("Rigid jumpers must follow a row or column");
  return { id: nextId(doc, "w"), a, b, style: "breadboard", color: colour ?? KIT_COLOURS[KIT_LENGTHS.indexOf(length as typeof KIT_LENGTHS[number])] ?? "#d93636" };
}

export function railGroups(index: AssemblyIndex, board: string): Hole[][] {
  const groups = new Map<string, Hole[]>();
  for (const hole of index.holes.values()) if (hole.board === board && hole.rail) { const key = hole.strip.join("|"); if (!groups.has(key)) groups.set(key, hole.strip.map(k => index.holes.get(k)!)); }
  return [...groups.values()];
}
export function connectRails(doc: CircuitDoc, board: string, mode: "top-bottom" | "split", extra: PartDef[] = []): CircuitDoc {
  const result = structuredClone(doc), index = assemblyIndex(result, extra), groups = railGroups(index, board);
  const pairs: [Hole[], Hole[]][] = [];
  for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) {
    const a = groups[i][0].id.match(/^(tp|tn|bp|bn)/)![1], b = groups[j][0].id.match(/^(tp|tn|bp|bn)/)![1];
    const columns = new Set(groups[i].map(h => h.id.replace(/^[a-z]+/, "")));
    if (mode === "split" ? a === b : a[1] === b[1] && a[0] !== b[0] && groups[j].some(h => columns.has(h.id.replace(/^[a-z]+/, "")))) pairs.push([groups[i], groups[j]]);
  }
  for (const [a, b] of pairs) {
    const nets = buildNets(result, extra);
    if (nets.net(a[0].key) === nets.net(b[0].key)) continue;
    let wire: WireInst | undefined;
    // Bridge near the split, using the shortest free aligned pair of holes.
    const candidates = a.filter(h => !index.occupied.has(h.key)).flatMap(ah => b.filter(bh => !index.occupied.has(bh.key) && (Math.abs(ah.point[0] - bh.point[0]) < 1e-6 || Math.abs(ah.point[1] - bh.point[1]) < 1e-6)).map(bh => ({ ah, bh, length: Math.hypot(ah.point[0] - bh.point[0], ah.point[1] - bh.point[1]) }))).sort((a, b) => a.length - b.length);
    for (const { ah, bh } of candidates) {
      if (!railPathFree(result, index, ah, bh, extra)) continue;
      try { wire = makeBreadboardJumper(result, ah.key, bh.key, extra, /^.p/.test(ah.id) ? "#d93636" : "#1f2937"); break; }
      catch { /* Try another free aligned pair. */ }
    }
    if (!wire) throw new Error("No free holes for rail jumpers"); result.wires.push(wire);
    index.occupied.set(wire.a, [wire.id]); index.occupied.set(wire.b, [wire.id]);
  }
  return result;
}

/** Compare electrical partitions rather than UnionFind's arbitrary representative names. */
export function sameConnections(a: CircuitDoc, b: CircuitDoc, keys: string[], extra: PartDef[] = []): boolean {
  const an = buildNets(a, extra), bn = buildNets(b, extra), forward = new Map<string, string>(), reverse = new Map<string, string>();
  for (const key of keys) { const x = an.net(key), y = bn.net(key); if (forward.has(x) && forward.get(x) !== y || reverse.has(y) && reverse.get(y) !== x) return false; forward.set(x, y); reverse.set(y, x); } return true;
}

export function autoArrange(doc: CircuitDoc, board: string, selected: ReadonlySet<string>, extra: PartDef[] = []): CircuitDoc {
  const result = structuredClone(doc), defs = [...doc.customParts ?? [], ...extra], original = buildNets(doc, extra);
  const host = result.parts.find(p => p.id === board), hd = host && partDef(host.type, defs);
  if (!host || hd?.role !== "breadboard") throw new Error("Select a breadboard and parts");
  const moving = result.parts.filter(p => selected.has(p.id) && !isHost(partDef(p.type, defs)!)).sort((a, b) => a.id.localeCompare(b.id, "en"));
  if (!moving.length) throw new Error("Select a breadboard and parts");
  const keys = doc.parts.flatMap(p => { const d = partDef(p.type, defs)!; return isHost(d) ? [] : d.pins.map(pin => pinKey(p.id, pin.id)); });
  // Each destination strip is reserved for one original net, including unselected residents and wires.
  const base = assemblyIndex(result, extra, new Set(moving.map(p => p.id))), ownership = new Map<string, string>();
  // Power rails remain physical connection points even if no component uses them yet.
  for (const { part } of base.hosts) for (const rail of railGroups(base, part.id)) keys.push(rail[0].key);
  for (const hole of base.holes.values()) if (base.occupied.has(hole.key)) ownership.set(hole.strip[0], original.net(hole.key));
  const reserved = new Map<string, string>(); let column = 1;
  const fixed = result.parts.filter(p => !selected.has(p.id) && !isHost(partDef(p.type, defs)!));
  const bodies = fixed.map(p => footprint(partDef(p.type, defs)!, p));
  for (const part of moving) {
    const def = partDef(part.type, defs)!; let placed: Seating | undefined;
    for (let col = column; col <= 63 && !placed; col++) {
      for (const rotation of [0, 180, 90, 270]) {
        const rot = ((rotation + (host.rot ?? 0)) % 360) as Rot;
        const trial = { ...part, rot, ...(def.pins.length === 2 && !def.physical && def.category !== "boards" ? { leadSpan: 1 } : {}) };
        const anchor = base.holes.get(pinKey(board, `${isDip(def) ? "f" : "b"}${col}`)); if (!anchor) continue;
        const [px, py] = pinWorld(def, { ...trial, x: 0, y: 0 }, def.pins[0]); trial.x = anchor.point[0] - px; trial.y = anchor.point[1] - py;
        const seat = previewSeating(base, def, trial); if (!seat.valid || seat.board !== board) continue;
        const box = footprint(def, seat.part);
        if (bodies.some(body => overlaps(box, body)) || [...base.occupied.keys()].some(key => inside(base.holes.get(key)!.point, box))) continue;
        const stripNets = new Map<string, string>(); let fits = true;
        for (const pin of seat.pins) { const strip = pin.hole!.strip[0], net = original.net(pin.pin), owner = ownership.get(strip) ?? stripNets.get(strip); if (owner && owner !== net) { fits = false; break; } stripNets.set(strip, net); }
        if (!fits) continue;
        Object.assign(part, seat.part); releaseLegacySeating(result, part.id);
        bodies.push(box);
        for (const pin of seat.pins) { const strip = pin.hole!.strip[0]; ownership.set(strip, original.net(pin.pin)); reserved.set(pin.pin, pin.hole!.key); base.occupied.set(pin.hole!.key, [pin.pin]); }
        placed = seat; column = col + (isDip(def) ? Math.max(...def.pins.map(p => p.x)) - Math.min(...def.pins.map(p => p.x)) + 2 : 2); break;
      }
    }
    if (!placed) throw new Error("No space preserving connectivity");
  }
  // Board wire ends follow their original net into a free hole of a destination strip.
  const destinations = new Map<string, Hole[]>();
  for (const [key, holeKey] of reserved) { const net = original.net(key), hole = base.holes.get(holeKey)!; destinations.set(net, [...destinations.get(net) ?? [], ...hole.strip.map(k => base.holes.get(k)!)]); }
  const current = assemblyIndex(result, extra);
  for (const wire of result.wires) for (const end of ["a", "b"] as const) {
    const hole = base.holes.get(wire[end]); if (!hole || hole.board !== board || hole.rail) continue;
    const targets = destinations.get(original.net(wire[end])); if (!targets) continue;
    const free = targets.find(h => !bodies.some(box => inside(h.point, box)) && (h.key === wire[end] || !current.occupied.has(h.key))); if (!free) throw new Error("No space preserving connectivity");
    const old = wire[end], remaining = (current.occupied.get(old) ?? []).filter(k => k !== wire.id);
    if (remaining.length) current.occupied.set(old, remaining); else current.occupied.delete(old);
    wire[end] = free.key; current.occupied.set(free.key, [wire.id]); delete wire.route;
    if (wire.style === "breadboard") { try { const checked = makeBreadboardJumper({ ...result, wires: result.wires.filter(w => w.id !== wire.id) }, wire.a, wire.b, extra, wire.color); wire.color = checked.color; } catch { wire.style = "flexible"; } }
  }
  // Retain every original component connection, including connections through unselected parts.
  const byNet = new Map<string, string[]>();
  for (const key of keys) { const net = original.net(key); byNet.set(net, [...byNet.get(net) ?? [], key]); }
  for (const group of byNet.values()) for (const key of group.slice(1)) {
    const nets = buildNets(result, extra); if (nets.net(group[0]) === nets.net(key)) continue;
    const index = assemblyIndex(result, extra);
    const end = (k: string) => { const hole = nets.seated.get(k) ?? (index.holes.has(k) ? k : undefined); if (!hole) return k; const h = index.holes.get(hole)!; const free = h.strip.find(k => !index.occupied.has(k) && !bodies.some(box => inside(index.holes.get(k)!.point, box))); if (!free) throw new Error("No space preserving connectivity"); index.occupied.set(free, ["reserved"]); return free; };
    result.wires.push({ id: nextId(result, "w"), a: end(group[0]), b: end(key), style: "flexible" });
  }
  if (result.wires.length > CIRCUIT_LIMITS.wires || !sameConnections(doc, result, keys, extra)) throw new Error("No space preserving connectivity");
  return result;
}

export interface AssemblyCheck { kind: string; item: string; detail: string; pins?: string[] }
export function assemblyChecks(doc: CircuitDoc, extra: PartDef[] = []): AssemblyCheck[] {
  const index = assemblyIndex(doc, extra), nets = buildNets(doc, extra), checks: AssemblyCheck[] = [], endpoints = new Map<string, Point>();
  const physical = new Map<string, Set<string>>(), supplies = new Map<string, Set<string>>();
  for (const part of doc.parts) {
    const def = nets.defs.get(part.id)!; for (const pin of def.pins) endpoints.set(pinKey(part.id, pin.id), pinWorld(def, part, pin));
    if (isHost(def)) continue;
    for (const pin of def.pins) {
      const key = pinKey(part.id, pin.id), net = nets.net(key); if (!physical.has(net)) physical.set(net, new Set()); physical.get(net)!.add(key);
      const nominal = supplyVoltage(pin);
      const voltage = pin.power !== undefined && nominal !== null ? String(nominal) : undefined;
      if (voltage !== undefined) { if (!supplies.has(net)) supplies.set(net, new Set()); supplies.get(net)!.add(voltage); }
    }
    if (def.pins.length === 2) { const [a, b] = def.pins.map(p => nets.seated.get(pinKey(part.id, p.id))); if (a && b && index.holes.get(a)?.strip.includes(b)) checks.push({ kind: "Both leads in one strip", item: part.id, detail: a }); }
    if (isDip(def)) {
      const occupied = new Map(index.occupied);
      for (const pin of def.pins) { const hole = nets.seated.get(pinKey(part.id, pin.id)); if (hole) { const others = (occupied.get(hole) ?? []).filter(k => splitKey(k)[0] !== part.id); if (others.length) occupied.set(hole, others); else occupied.delete(hole); } }
      const seat = previewSeating({ ...index, occupied }, def, part);
      if (seat.problems.includes("DIP must straddle the centre channel")) checks.push({ kind: "DIP must straddle the centre channel", item: part.id, detail: part.id });
    }
  }
  for (const [net, values] of supplies) if (values.size > 1) { const hole = [...index.holes.values()].find(h => nets.net(h.key) === net); if (hole) checks.push({ kind: "Shorted supplies", item: hole.board, detail: `${hole.id.toUpperCase()} · ${[...values].join(" / ")} V` }); }
  const wired = new Set(doc.wires.flatMap(w => [nets.net(w.a), nets.net(w.b)]));
  for (const part of doc.parts) {
    const def = nets.defs.get(part.id)!;
    if (isHost(def) || def.category === "boards" || def.family === "Modules" || ["avr", "board", "esp32-devkitc", "fpga"].includes(def.role)) continue;
    const connected = (id: string) => { const net = nets.net(pinKey(part.id, id)); return wired.has(net) || [...physical.get(net) ?? []].some(key => splitKey(key)[0] !== part.id); };
    if (!def.pins.some(pin => connected(pin.id))) continue;
    const outputs = def.logic ? chipTable(def.logic, {}).outputs : undefined;
    const inputs = def.truthTable?.inputs ?? (outputs && Object.keys(outputs).length ? def.pins.filter(p => !def.supply?.includes(p.id) && !Object.hasOwn(outputs, p.label ?? p.id) && p.label !== "NC").map(p => p.id) : undefined);
    const pins = def.pins.filter(p => !connected(p.id) && !supplies.has(nets.net(pinKey(part.id, p.id))) && (!inputs || inputs.includes(p.id))).map(p => p.id);
    if (pins.length) checks.push({ kind: inputs ? "Floating inputs" : "Floating pins", item: part.id, detail: pins.join(", "), pins });
  }
  const wireIds = new Set(doc.wires.map(w => w.id));
  for (const [hole, items] of index.occupied) if (items.length > 1) checks.push({ kind: "Occupied hole", item: wireIds.has(items[0]) ? items[0] : splitKey(items[0])[0], detail: `${hole} · ${items.join(", ")}` });
  for (const wire of doc.wires) {
    const a = index.holes.get(wire.a), b = index.holes.get(wire.b);
    if (!a || !b) continue;
    const without = buildNets({ ...doc, wires: doc.wires.filter(w => w.id !== wire.id) }, extra);
    const usedNets = new Set([...physical.values()].flatMap(pins => [...pins].map(key => without.net(key))));
    for (const { part } of index.hosts) for (const group of railGroups(index, part.id)) usedNets.add(without.net(group[0].key));
    if (without.net(wire.a) === without.net(wire.b) || [wire.a, wire.b].some(key => !usedNets.has(without.net(key)))) checks.push({ kind: "Unused jumper", item: wire.id, detail: wire.id });
    if (wire.style !== "breadboard") continue;
    const [x, y] = a.point, [u, v] = b.point;
    for (const [key, items] of index.occupied) {
      if (key === a.key || key === b.key || items.every(id => id === wire.id)) continue;
      const h = index.holes.get(key)!; if (h.board !== a.board) continue;
      const [px, py] = h.point, cross = (px - x) * (v - y) - (py - y) * (u - x), dot = (px - x) * (u - x) + (py - y) * (v - y);
      if (Math.abs(cross) < 1e-6 && dot > 0 && dot < (u - x) ** 2 + (v - y) ** 2) { checks.push({ kind: "Jumper over occupied holes", item: wire.id, detail: h.id.toUpperCase() }); break; }
    }
  }
  const geometry = doc.wires.flatMap(w => { const a = endpoints.get(w.a), b = endpoints.get(w.b); return a && b ? [wireGeometry(w, a, b)] : []; });
  const crossings = findCrossings(geometry);
  if (crossings.length) checks.push({ kind: "Crossings", item: crossings[0].over, detail: String(crossings.length) });
  return checks;
}
