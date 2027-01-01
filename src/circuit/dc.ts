import { pinKey, splitKey, type CircuitDoc } from "./model.ts";
import type { Nets } from "./nets.ts";
import { runsFirmware } from "./catalog.ts";
import { evaluate, supplyVoltage, SEGMENTS, type SimInput } from "./sim.ts";

/** Sources: ATmega328P output-voltage/current curves (typical, not guaranteed):
 * https://ww1.microchip.com/downloads/en/DeviceDoc/Atmel-7810-Automotive-Microcontrollers-ATmega328P_Datasheet.pdf
 * LED family reference: https://www.kingbrightusa.com/images/catalog/SPEC/WP7113ID.pdf
 * Every approximation below is a heuristic, including colour substitutions, not a device specification.
 */
export const DC_MODEL = {
  railOhms: 0.5, // Heuristic board and USB path resistance.
  avrOhms: 25, // Heuristic linear fit to typical 5 V ATmega328P VOH/IOL curves, both polarities.
  fpgaOhms: 50, // Heuristic 3.3 V LVTTL Thevenin resistance, also for the RP2040.
  pullupOhms: 30000, // Heuristic within ATmega328P's 20–50 kΩ pull-up range (datasheet DC characteristics).
  picoPullOhms: 65000, // Heuristic: middle of the RP2040's 50–80 kΩ pull range (datasheet section 5.5.3).
  picoInputVolts: 3.6, // RP2040 datasheet section 5.5.3: highest input voltage, IOVDD + 0.3 V.
  ledOhms: 15, // Heuristic piecewise-linear LED slope.
  vf: { red: 2, yellow: 2.1, green: 2.2, blue: 3.2, white: 3.2 } as Record<string, number>, // Typical colour defaults approximate WP7113 bins.
  offSiemens: 1e-12, // Heuristic leakage regularises dangling diode terminals.
  shortOhms: 1e-6, // Numerical substitute for an ideal short.
  iterations: 100, tolerance: 1e-8, maxUnknowns: 512 // Numerical limits per connected island.
};
export interface PartOperatingPoint { voltage: number | null; current: number | null; power: number | null }
export interface DCResult {
  nodeVoltages: Record<string, number | null>;
  branchCurrents: Record<string, number | null>;
  parts: Record<string, PartOperatingPoint>;
  warnings: string[];
  converged: boolean;
}
interface Branch { key: string; part: string; a: string; b: string | null; r: number; e: number; diode?: boolean }

export function parseResistance(value: string): number | null {
  const m = /^(\d+(?:\.\d+)?)\s*([kKM])?\s*(?:Ω|ohms?)?$/i.exec(value.trim());
  if (!m) return null;
  const n = Number(m[1]) * (m[2]?.toLowerCase() === "k" ? 1e3 : m[2] ? 1e6 : 1);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Singular islands have unknown voltages. */
function linear(a: Float64Array[], z: Float64Array): Float64Array | null {
  for (let k = 0; k < z.length; k++) {
    let pivot = k;
    for (let j = k + 1; j < z.length; j++) if (Math.abs(a[j][k]) > Math.abs(a[pivot][k])) pivot = j;
    if (Math.abs(a[pivot][k]) < 1e-18) return null; // Numerical heuristic pivot tolerance.
    [a[k], a[pivot]] = [a[pivot], a[k]]; [z[k], z[pivot]] = [z[pivot], z[k]];
    for (let j = k + 1; j < z.length; j++) {
      const q = a[j][k] / a[k][k]; if (!q) continue;
      for (let i = k + 1; i < z.length; i++) a[j][i] -= q * a[k][i];
      z[j] -= q * z[k];
    }
  }
  const x = new Float64Array(z.length);
  for (let k = z.length - 1; k >= 0; k--) {
    let v = z[k]; for (let j = k + 1; j < z.length; j++) v -= a[k][j] * x[j];
    x[k] = v / a[k][k]; if (!Number.isFinite(x[k])) return null;
  }
  return x;
}

/** Position is the wiper travel from CCW in percent; R1 is CCW–W (pins 1–2). */
export function wiperFraction(position: string | undefined, segment: number): number {
  const v = Number.parseFloat(position ?? "50"), f = Number.isFinite(v) ? Math.min(100, Math.max(0, v)) / 100 : 0.5;
  return segment === 0 ? f : 1 - f;
}

/** Va − Vb − R I = E, ground-referenced. Floating voltages are unknown. Current follows pin 1→2, A→K or output→ground, with negative source delivery. */
export function solveDC(doc: CircuitDoc, nets: Nets, input: SimInput = {}, maxIterations = DC_MODEL.iterations): DCResult {
  if (!input.logicResolved && doc.parts.some(p => { const d = nets.defs.get(p.id); return d?.logic || d?.truthTable; })) { const state = evaluate(doc, nets, input); input = { ...input, drive: state.drive, voltages: state.driveVoltages }; }
  const nodeVoltages: DCResult["nodeVoltages"] = Object.create(null), branchCurrents: DCResult["branchCurrents"] = Object.create(null), parts: DCResult["parts"] = Object.create(null);
  const warnings: string[] = [], branches: Branch[] = [], grounds = new Set<string>();
  const net = (id: string, pin: string) => nets.net(pinKey(id, pin));
  const damaged = (key: string) => !!doc.damage?.[key];
  const add = (b: Branch) => { branches.push(b); branchCurrents[b.key] = null; };
  for (const p of doc.parts) {
    const d = nets.defs.get(p.id); if (!d) continue;
    parts[p.id] = { voltage: null, current: null, power: null };
    if(d.diodes||d.resistors||d.logic)warnings.push("Model limit: Device currents use approximate DC models; temperature, pulse ratings and failure times are not modelled.");
    if(d.diodes?.some(b=>!b.maxAmps))warnings.push("Model limit: Indicator absolute maximum ratings are unavailable; damage cannot be predicted.");
    if(d.logic&&!d.ratings?.outputAmps)warnings.push("Model limit: Logic output current limits are unavailable; only package power is checked.");
    for (const pin of d.pins) { nodeVoltages[net(p.id, pin.id)] = null; if (pin.power === 0) grounds.add(net(p.id, pin.id)); }
    const dead = damaged(p.id), off = input.unpowered?.has(p.id) || dead && !runsFirmware(d.role);
    if (d.role === "resistor") {
      const r = parseResistance(p.props?.value ?? d.props?.value.default ?? "330 Ω");
      if (r === null) warnings.push(`dc:resistance:${p.id}`);
      else if (!dead) add({ key: p.id, part: p.id, a: net(p.id, "1"), b: net(p.id, "2"), r: r || DC_MODEL.shortOhms, e: 0 });
    }
    for (const [i, [a, b]] of (d.resistors ?? []).entries()) {
      const total = parseResistance(p.props?.value ?? d.props?.value?.default ?? "10k"), r = total === null || !d.divider ? total : total * wiperFraction(p.props?.position, i);
      if (r === null) warnings.push(`dc:resistance:${p.id}`);
      else if (!dead) add({ key: `${p.id}.R${i + 1}`, part: p.id, a: net(p.id, a), b: net(p.id, b), r: r || DC_MODEL.shortOhms, e: 0 });
    }
    const diode = (key: string, a: string, b: string, color?: string) => {
      if (!dead) add({ key, part: p.id, a, b, r: DC_MODEL.ledOhms, e: DC_MODEL.vf[color ?? p.props?.color ?? "red"] ?? DC_MODEL.vf.red, diode: true });
    };
    for (const s of d.diodes ?? []) diode(`${p.id}.${s.key}`, net(p.id, s.a), net(p.id, s.k), s.color);
    if (d.role === "led") diode(p.id, net(p.id, "A"), net(p.id, "K"));
    if (d.role === "seg7") for (const s of SEGMENTS) diode(`${p.id}.${s}`, net(p.id, p.props?.common === "anode" ? "COM" : s), net(p.id, p.props?.common === "anode" ? s : "COM"));
    if (["led", "resistor", "capacitor", "seg7"].includes(d.role) && dead) parts[p.id] = { voltage: null, current: 0, power: 0 };
    const ground = d.pins.find(pin => pin.power === 0);
    const b = ground ? net(p.id, ground.id) : null;
    if (!off) for (const pin of d.pins) if (pin.pull && !damaged(pinKey(p.id,pin.id))) {
      const rail = pin.pull.to ? d.pins.find(q=>/^(3V3|3V3\(OUT\))$/.test(q.label??q.id)) : ground;
      if (rail) add({key:`${p.id}.${pin.pull.ref}`,part:p.id,a:net(p.id,pin.id),b:net(p.id,rail.id),r:pin.pull.ohms,e:0});
    }
    const supplies = new Set<string>();
    if (!off) for (const pin of [...d.pins].sort((a, b) => Number((a.label ?? a.id) === "IOREF") - Number((b.label ?? b.id) === "IOREF"))) {
      const v = supplyVoltage(pin), a = net(p.id, pin.id);
      if (pin.power !== 1 || v === null || supplies.has(`${a}:${v}`)) continue;
      supplies.add(`${a}:${v}`);
      if (doc.damage?.[`${p.id}:polyfuse`] && v === 5) continue;
      add({ key: pinKey(p.id, pin.id), part: p.id, a, b, r: DC_MODEL.railOhms, e: v });
    }
  }
  for (const [map, isWeak] of [[input.drive, false], [input.weak, true]] as const) for (const [key, level] of map ?? []) {
    const [id] = splitKey(key), d = nets.defs.get(id);
    if (!d || !d.pins.some(pin => pinKey(id, pin.id) === key) || isWeak && input.drive?.has(key) || damaged(key) || damaged(id) || doc.damage?.[`${id}:polyfuse`] || input.unpowered?.has(id)) continue;
    const ground = d.pins.find(pin => pin.power === 0 || pin.id === d.supply?.[1]), lvttl = d.role === "fpga" || d.role === "rp2040";
    if(d.supply&&!d.supply.some(pin=>pinKey(id,pin)===key)) {
      add({ key, part: id, a: nets.net(key), b: net(id,d.supply[level ? 0 : 1]), r: isWeak ? DC_MODEL.pullupOhms : DC_MODEL.avrOhms, e: 0 });
      continue;
    }
    add({ key, part: id, a: nets.net(key), b: ground && key !== pinKey(id, ground.id) ? net(id, ground.id) : null,
      r: isWeak ? d.role === "rp2040" ? DC_MODEL.picoPullOhms : DC_MODEL.pullupOhms : lvttl ? DC_MODEL.fpgaOhms : DC_MODEL.avrOhms,
      e: input.voltages?.get(key) ?? (level ? lvttl ? 3.3 : 5 : 0) });
  }
  // Partition before allocation to bound dense matrices by island size.
  const adjacency = new Map<string, Set<string>>(), anchored = new Set(grounds);
  for (const b of branches) {
    if (!adjacency.has(b.a)) adjacency.set(b.a, new Set());
    if (b.b !== null) { adjacency.get(b.a)!.add(b.b); if (!adjacency.has(b.b)) adjacency.set(b.b, new Set()); adjacency.get(b.b)!.add(b.a); }
    else anchored.add(b.a);
  }
  for (const g of grounds) nodeVoltages[g] = 0;
  const seen = new Set<string>(); let converged = true;
  for (const start of adjacency.keys()) {
    if (seen.has(start)) continue;
    const island = new Set<string>(), stack = [start];
    while (stack.length) { const n = stack.pop()!; if (island.has(n)) continue; island.add(n); seen.add(n); stack.push(...(adjacency.get(n) ?? [])); }
    if (![...island].some(n => anchored.has(n))) { warnings.push(`dc:floating:${start}`); continue; }
    const bs = branches.filter(b => island.has(b.a)), nodes = [...island].filter(n => !grounds.has(n)), index = new Map(nodes.map((n, i) => [n, i]));
    const size = nodes.length + bs.length;
    if (size > DC_MODEL.maxUnknowns) { warnings.push(`dc:budget:${start}`); converged = false; continue; }
    let active = bs.map(b => !!b.diode), result: Float64Array | null = null, done = false, singular = false;
    for (let iteration = 0; iteration < maxIterations; iteration++) {
      const a = Array.from({ length: size }, () => new Float64Array(size)), z = new Float64Array(size);
      bs.forEach((b, i) => {
        const row = nodes.length + i, na = index.get(b.a), nb = b.b === null ? undefined : index.get(b.b);
        if (na !== undefined) { a[na][row]++; a[row][na]++; }
        if (nb !== undefined) { a[nb][row]--; a[row][nb]--; }
        a[row][row] = -(b.diode && !active[i] ? 1 / DC_MODEL.offSiemens : b.r);
        z[row] = b.diode && !active[i] ? 0 : b.e;
      });
      result = linear(a, z); if (!result) { singular = true; break; }
      const v = (n: string | null) => n === null || grounds.has(n) ? 0 : result![index.get(n)!];
      const next = bs.map((b, i) => b.diode ? v(b.a) - v(b.b) > b.e + DC_MODEL.tolerance || (active[i] && result![nodes.length + i] > 0) : false);
      if (next.every((on, i) => on === active[i])) { done = true; break; } active = next;
    }
    if (!result || !done) { warnings.push(`dc:${singular ? "singular" : "non-convergence"}:${start}`); converged = false; continue; }
    nodes.forEach((n, i) => { nodeVoltages[n] = result![i]; });
    bs.forEach((b, i) => { branchCurrents[b.key] = b.diode && !active[i] ? 0 : result![nodes.length + i]; });
  }
  const totals = new Map<string, { current: number; power: number; voltage: number }>();
  for (const b of branches) {
    const va = nodeVoltages[b.a], vb = b.b === null ? 0 : nodeVoltages[b.b], current = branchCurrents[b.key];
    if (va == null || vb == null || current == null) continue;
    const voltage = va - vb, total = totals.get(b.part) ?? { current: 0, power: 0, voltage: 0 };
    total.current += Math.abs(current); total.power += Math.abs(current * voltage); total.voltage = Math.max(total.voltage, Math.abs(voltage)); totals.set(b.part, total);
    if (b.key === b.part) parts[b.part] = { voltage, current, power: Math.abs(voltage * current) };
  }
  for (const [id, total] of totals) if (!branches.some(b => b.key === id)) parts[id] = total;
  for (const p of doc.parts) {
    const d = nets.defs.get(p.id);
    if (d?.role === "rp2040" && d.pins.some(pin => pin.power === undefined && (nodeVoltages[net(p.id, pin.id)] ?? 0) > DC_MODEL.picoInputVolts)) warnings.push("Model limit: A Raspberry Pi Pico pin is above 3.6 V. The pins are not 5 V tolerant; this damage is not modelled.");
  }
  for (const p of doc.parts) if (nets.defs.get(p.id)?.role === "capacitor") {
    const a = nodeVoltages[net(p.id, "+")], b = nodeVoltages[net(p.id, "-")];
    parts[p.id] = { voltage: a == null || b == null ? null : a - b, current: 0, power: 0 }; // Capacitors are open circuits in the DC model.
  }
  return { nodeVoltages, branchCurrents, parts, warnings, converged };
}
