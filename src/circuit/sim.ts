import { pinKey, type CircuitDoc } from "./model.ts";
import type { Nets } from "./nets.ts";
import { runsFirmware, type PinDef } from "./catalog.ts";
import type { DCResult } from "./dc.ts";
import { chipTable, logicMemory, type LogicMemory } from "./parts/logic.ts";

export type Level = 0 | 1 | null;
export interface CircuitState {
  drive?: Map<string, 0 | 1>;
  driveVoltages?: Map<string, number>;
  dc?: DCResult;
  level: (key: string) => Level;
  voltage: (key: string) => number | null;
  leds: Map<string, boolean | null>;
  segments: Map<string, Record<string, boolean | null>>;
  warnings: string[];
}
export interface SimInput {
  logicResolved?: boolean;
  drive?: Map<string, 0 | 1>;
  weak?: Map<string, 0 | 1>;
  voltages?: Map<string, number>;
  unpowered?: Set<string>;
}
export const SEGMENTS = ["a", "b", "c", "d", "e", "f", "g", "dp"];

/** Nominal supply domains only; unregulated VIN/VSYS are not known voltages. */
export function supplyVoltage(pin: PinDef): number | null {
  if (pin.power === 0) return 0;
  const label = pin.label ?? pin.id;
  if (/^(3V3|3\.3|3V3\(OUT\))$/.test(label)) return 3.3;
  if (/^(5V|5V0|VBUS|IOREF)$/.test(label)) return 5;
  return null;
}

/** Digital connectivity, with nominal voltage domains; no conductance/current solver. */
function evaluatePassive(doc: CircuitDoc, nets: Nets, input: SimInput = {}): CircuitState {
  const strong = new Map<string, Set<number>>(), weak = new Map<string, Set<number>>();
  const volts = new Map<string, Set<number | null>>(), weakVolts = new Map<string, Set<number | null>>();
  const put = (key: string, v: 0 | 1, voltage: number | null, isWeak = false) => {
    const n = nets.net(key), drivers = isWeak ? weak : strong, domains = isWeak ? weakVolts : volts;
    if (!drivers.has(n)) drivers.set(n, new Set());
    if (!domains.has(n)) domains.set(n, new Set());
    drivers.get(n)!.add(v); domains.get(n)!.add(voltage);
  };
  const warnings: string[] = [];
  const connected = new Map<string, number>();
  for (const p of doc.parts) for (const pin of nets.defs.get(p.id)?.pins ?? []) { const n = nets.net(pinKey(p.id, pin.id)); connected.set(n, (connected.get(n) ?? 0) + 1); }
  for (const p of doc.parts) {
    const d = nets.defs.get(p.id);
    if (!d || input.unpowered?.has(p.id) || doc.damage?.[p.id] && !runsFirmware(d.role)) continue;
    for (const pin of d.pins) if (pin.pull && !doc.damage?.[pinKey(p.id,pin.id)])
      put(pinKey(p.id,pin.id),pin.pull.to,pin.pull.to ? 3.3 : 0,true);
    for (const pin of d.pins) if (pin.power !== undefined && !(doc.damage?.[`${p.id}:polyfuse`] && supplyVoltage(pin) === 5)) put(pinKey(p.id, pin.id), pin.power, supplyVoltage(pin));
  }
  const canDrive = (k: string) => { const id = k.slice(0, k.indexOf(":")); return !doc.damage?.[k] && !doc.damage?.[id] && !doc.damage?.[`${id}:polyfuse`] && !input.unpowered?.has(id); };
  for (const [k, v] of input.drive ?? []) if (canDrive(k)) put(k, v, input.voltages?.get(k) ?? (v ? 5 : 0));
  for (const [k, v] of input.weak ?? []) if (canDrive(k)) put(k, v, input.voltages?.get(k) ?? (v ? 5 : 0), true);
  const level = new Map<string, Level>(), voltage = new Map<string, number | null>();
  for (const [n, s] of strong) {
    const domains = volts.get(n)!;
    if (s.size > 1) { level.set(n, null); warnings.push(`short:${n}`); }
    else if (domains.size > 1 && [...domains].filter(v => v !== null).length > 1) { level.set(n, null); warnings.push(`supply-conflict:${n}`); }
    else level.set(n, s.has(1) ? 1 : 0);
    voltage.set(n, domains.size === 1 ? [...domains][0] : null);
    if (domains.has(null)) { level.set(n, null); if ((connected.get(n) ?? 0) > 1) warnings.push(`not-modelled:voltage:${n}`); }
  }
  const edges = new Map<string, string[]>();
  const link = (a: string, b: string) => { if (!edges.has(a)) edges.set(a, []); edges.get(a)!.push(b); };
  for (const p of doc.parts) {
    const d = nets.defs.get(p.id);
    if (!d || doc.damage?.[p.id]) continue;
    for (const [pa, pb] of d.resistors ?? (d.role === "resistor" ? [["1", "2"]] : [])) {
      const a = nets.net(pinKey(p.id, pa)), b = nets.net(pinKey(p.id, pb));
      if (a !== b) { link(a, b); link(b, a); }
    }
  }
  const seen = new Set<string>();
  for (const start of new Set([...edges.keys(), ...weak.keys()])) {
    if (strong.has(start) || seen.has(start)) continue;
    const group: string[] = [], values = new Set<Level>(), domains = new Set<number | null>(), stack = [start];
    const weakValues = new Set<Level>(), weakDomains = new Set<number | null>();
    seen.add(start);
    while (stack.length) {
      const n = stack.pop()!; group.push(n);
      for (const v of weak.get(n) ?? []) weakValues.add(v as Level);
      for (const v of weakVolts.get(n) ?? []) weakDomains.add(v);
      for (const m of edges.get(n) ?? []) {
        if (strong.has(m)) { values.add(level.get(m) ?? null); domains.add(voltage.get(m) ?? null); continue; }
        if (!seen.has(m)) { seen.add(m); stack.push(m); }
      }
    }
    const source = values.size ? values : weakValues, vs = values.size ? domains : weakDomains;
    const supported = source.size === 1 && vs.size <= 1;
    for (const n of group) { level.set(n, supported ? [...source][0] : null); voltage.set(n, supported ? [...vs][0] ?? null : null); }
    if (values.size > 1 || domains.size > 1) warnings.push(`not-modelled:divider:${start}`);
  }
  const lv = (key: string): Level => level.get(nets.net(key)) ?? null;
  const leds = new Map<string, boolean | null>(), segments = new Map<string, Record<string, boolean | null>>();
  const anodes = new Map<string, Set<string>>(), cathodes = new Map<string, Set<string>>();
  const diode = (a: string, k: string, id: string) => {
    for (const [key, terminals] of [[a, anodes], [k, cathodes]] as const) {
      const n = nets.net(key); if (!terminals.has(n)) terminals.set(n, new Set()); terminals.get(n)!.add(id);
    }
  };
  for (const p of doc.parts) {
    const def = nets.defs.get(p.id), role = def?.role;
    for (const d of def?.diodes ?? []) diode(pinKey(p.id, d.a), pinKey(p.id, d.k), `${p.id}.${d.key}`);
    if (role === "led") diode(pinKey(p.id, "A"), pinKey(p.id, "K"), p.id);
    if (role === "seg7") for (const s of SEGMENTS) {
      const com = pinKey(p.id, "COM"), segment = pinKey(p.id, s);
      diode(p.props?.common === "anode" ? com : segment, p.props?.common === "anode" ? segment : com, `${p.id}.${s}`);
    }
  }
  const seriesTerminal = (key: string, opposite: Map<string, Set<string>>, id: string) => {
    const stack = [nets.net(key)], seen = new Set<string>();
    while (stack.length) {
      const n = stack.pop()!; if (seen.has(n) || strong.has(n)) continue; seen.add(n);
      if ([...(opposite.get(n) ?? [])].some(other => other !== id)) return true;
      stack.push(...(edges.get(n) ?? []));
    }
    return false;
  };
  const branch = (a: string, k: string, id: string): boolean | null => {
    if ((lv(a) === null || lv(k) === null) && (seriesTerminal(a, cathodes, id) || seriesTerminal(k, anodes, id))) { warnings.push(`not-modelled:diodes:${id}`); return null; }
    if (lv(a) === null || lv(k) === null) {
      return (level.has(nets.net(a)) && lv(a) === null) || (level.has(nets.net(k)) && lv(k) === null) ? null : false;
    }
    const on = lv(a) === 1 && lv(k) === 0;
    if (on && strong.has(nets.net(a)) && strong.has(nets.net(k))) warnings.push(`no-resistor:${id}`);
    return on;
  };
  for (const p of doc.parts) {
    const d = nets.defs.get(p.id);
    if (d?.diodes) segments.set(p.id, Object.fromEntries(d.diodes.map(s => [s.key, doc.damage?.[p.id] ? false : branch(pinKey(p.id, s.a), pinKey(p.id, s.k), `${p.id}.${s.key}`)])));
    if (d?.role === "led") leds.set(p.id, doc.damage?.[p.id] ? false : branch(pinKey(p.id, "A"), pinKey(p.id, "K"), p.id));
    else if (d?.role === "seg7") {
      const anode = p.props?.common === "anode", com = pinKey(p.id, "COM");
      const seg: Record<string, boolean | null> = {};
      for (const s of SEGMENTS) seg[s] = branch(anode ? com : pinKey(p.id, s), anode ? pinKey(p.id, s) : com, `${p.id}.${s}`);
      segments.set(p.id, seg);
    }
  }
  return { level: lv, voltage: key => voltage.get(nets.net(key)) ?? null, leds, segments, warnings };
}

/** Settle old register outputs, sample every edge together, then settle the new outputs. */
export function evaluate(doc: CircuitDoc, nets: Nets, input: SimInput = {}, memory: LogicMemory = logicMemory(doc)): CircuitState {
  const active = doc.parts.filter(p => { const d = nets.defs.get(p.id); return d?.logic || d?.truthTable; });
  if (!active.length) return evaluatePassive(doc, nets, input);
  let drive = new Map(input.drive), driveVoltages = new Map(input.voltages), state = evaluatePassive(doc, nets, input);
  const compute = (before: LogicMemory, edges: boolean) => {
    const next = new Map(input.drive), volts = new Map(input.voltages), states: LogicMemory = new Map();
    for (const p of active) {
      const d = nets.defs.get(p.id)!, get = (id: string) => state.level(pinKey(p.id, id));
      if (input.unpowered?.has(p.id) || doc.damage?.[p.id] || d.supply && (get(d.supply[0]) !== 1 || get(d.supply[1]) !== 0)) { states.set(p.id, {}); continue; }
      if (d.logic) {
        const result = chipTable(d.logic, Object.fromEntries(d.pins.map(pin => [pin.label ?? pin.id, get(pin.id)])), before.get(p.id), edges);
        states.set(p.id, result.state);
        for (const pin of d.pins) { const value = result.outputs[pin.label ?? pin.id]; if (value === 0 || value === 1) { next.set(pinKey(p.id, pin.id), value); volts.set(pinKey(p.id, pin.id), value ? state.voltage(pinKey(p.id, d.supply![0])) ?? 5 : 0); } }
      } else if (d.truthTable) {
        const table = d.truthTable, values = table.inputs.map(get), row = values.includes(null) ? undefined : table.rows.find(r => r.in === values.join(""));
        table.outputs.forEach((id, i) => { const value = row?.out[i]; if (value === "0" || value === "1") { next.set(pinKey(p.id, id), Number(value) as 0 | 1); volts.set(pinKey(p.id, id), value === "0" ? 0 : d.supply ? state.voltage(pinKey(p.id, d.supply[0])) ?? 5 : 5); } });
      }
    }
    return { next, volts, states };
  };
  const propagate = (result: ReturnType<typeof compute>) => {
    drive = result.next; driveVoltages = result.volts;
    state = evaluatePassive(doc, nets, { ...input, drive, voltages: driveVoltages });
  };
  const settle = (before: LogicMemory): LogicMemory | undefined => {
    for (let iteration = 0; iteration < 64; iteration++) {
      const result = compute(before, false), same = result.next.size === drive.size && [...result.next].every(([k, v]) => drive.get(k) === v && result.volts.get(k) === driveVoltages.get(k));
      propagate(result);
      if (same) return result.states;
    }
  };
  const old = settle(memory);
  if (old) {
    // Keep the preceding observation of each clock until the atomic sampling phase.
    for (const [id, value] of old) value.previous = memory.get(id)?.previous;
    const sampled = compute(old, true); propagate(sampled);
    const settled = settle(sampled.states);
    if (settled) {
      for (const [id, value] of settled) {
        const type=nets.defs.get(id)?.logic,clocks=type==="74hc74"?["1CLK","2CLK"]:type==="74hc161"?["CLK"]:type==="74hc165"?["CP","CE"]:type==="74hc595"?["SRCLK","RCLK"]:[];
        if(clocks.some(pin=>sampled.states.get(id)?.previous?.[pin]!==value.previous?.[pin]))state.warnings.push("Model limit: Logic-generated clock edges during settling are not modelled.");
        memory.set(id, value);
      }
      return { ...state, drive, driveVoltages };
    }
  }
  state = evaluatePassive(doc, nets, input); state.warnings.push("not-modelled:logic-feedback");
  return { ...state, drive: new Map(input.drive) };
}
