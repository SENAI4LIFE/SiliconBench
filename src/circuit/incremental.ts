import { evaluate, SEGMENTS, type CircuitState, type SimInput } from "./sim.ts";
import { pinKey, type CircuitDoc } from "./model.ts";
import type { Nets } from "./nets.ts";
import type { PartDef } from "./catalog.ts";
import { solveDC, type DCResult } from "./dc.ts";
import { logicMemory, type LogicMemory } from "./parts/logic.ts";

/** Partition independent electrical networks once per topology change. */
export function createEvaluator(doc: CircuitDoc, nets: Nets, memory: LogicMemory = logicMemory(doc)) {
  if ([...nets.defs.values()].some(d => d.logic || d.truthTable || d.diodes || d.resistors)) {
    let state: CircuitState = evaluate(doc, nets, {}, new Map());
    return {
      get state() { return state; },
      update(input: SimInput = {}) {
        state = evaluate(doc, nets, input, memory);
        state.dc = solveDC(doc, nets, { ...input, drive: state.drive ?? input.drive, voltages: state.driveVoltages ?? input.voltages, logicResolved: true });
        for (const p of doc.parts) {
          const d = nets.defs.get(p.id);
          if (d?.diodes) state.segments.set(p.id, Object.fromEntries(d.diodes.map(s => [s.key, doc.damage?.[p.id] ? false : state.dc!.branchCurrents[`${p.id}.${s.key}`] == null ? null : state.dc!.branchCurrents[`${p.id}.${s.key}`]! > 1e-6])));
          if (d?.role === "led") state.leds.set(p.id, doc.damage?.[p.id] ? false : state.dc.branchCurrents[p.id] == null ? null : state.dc.branchCurrents[p.id]! > 1e-6);
          if (d?.role === "seg7") state.segments.set(p.id, Object.fromEntries(SEGMENTS.map(s => [s, doc.damage?.[p.id] ? false : state.dc!.branchCurrents[`${p.id}.${s}`] == null ? null : state.dc!.branchCurrents[`${p.id}.${s}`]! > 1e-6])));
        }
        const dc = state.dc;
        state.voltage = key => dc.nodeVoltages[nets.net(key)] ?? null;
        state.warnings = state.warnings.filter(w => {
          if (w.startsWith("not-modelled:divider:")) return dc.nodeVoltages[w.slice("not-modelled:divider:".length)] == null;
          if (w.startsWith("not-modelled:diodes:")) return dc.branchCurrents[w.slice("not-modelled:diodes:".length)] == null;
          return true;
        }).concat(dc.warnings);
        return { state, evaluated: 1 };
      }
    };
  }
  const parent = new Map<string, string>();
  const root = (n: string): string => { let r = n; while (parent.has(r)) r = parent.get(r)!; return r; };
  const join = (a: string, b: string) => { a = root(a); b = root(b); if (a !== b) parent.set(a, b); };
  for (const p of doc.parts) {
    const d = nets.defs.get(p.id);
    if (d?.role === "resistor") join(nets.net(pinKey(p.id, "1")), nets.net(pinKey(p.id, "2")));
    if (d?.role === "led") join(nets.net(pinKey(p.id, "A")), nets.net(pinKey(p.id, "K")));
    if (d?.role === "seg7") for (const s of SEGMENTS) join(nets.net(pinKey(p.id, "COM")), nets.net(pinKey(p.id, s)));
  }
  type Group = { doc: CircuitDoc; nets: Nets; state?: CircuitState; parts: Set<string> };
  const groups = new Map<string, Group>(), byPin = new Map<string, Group>();
  for (const p of doc.parts) {
    const def = nets.defs.get(p.id); if (!def) continue;
    const split = new Map<string, PartDef["pins"]>();
    for (const pin of def.pins) { const n = root(nets.net(pinKey(p.id, pin.id))); if (!split.has(n)) split.set(n, []); split.get(n)!.push(pin); }
    for (const [id, pins] of split) {
      let group = groups.get(id);
      if (!group) { group = { doc: { ...doc, parts: [], wires: [], joints: [] }, nets: { ...nets, defs: new Map() }, parts: new Set() }; groups.set(id, group); }
      group.doc.parts.push(p); group.parts.add(p.id); group.nets.defs.set(p.id, { ...def, pins });
      for (const pin of pins) byPin.set(pinKey(p.id, pin.id), group);
    }
  }
  let previous: SimInput | undefined;
  let dc: DCResult | undefined;
  // A pin that keeps toggling alternates between a few electrical states: their solutions are kept for this topology.
  const solved = new Map<string, DCResult>();
  const entries = (m?: Map<string, unknown>) => m ? [...m].map(([k, v]) => `${k}=${v}`).join(",") : "";
  const signature = (input: SimInput) => `${entries(input.drive)}|${entries(input.weak)}|${entries(input.voltages)}|${[...input.unpowered ?? []].join(",")}|${Object.keys(doc.damage ?? {}).join(",")}`;
  const leds = new Map<string, boolean | null>(), segments = new Map<string, Record<string, boolean | null>>();
  const state: CircuitState = {
    level: key => byPin.get(key)?.state?.level(key) ?? null,
    voltage: key => dc?.nodeVoltages[nets.net(key)] ?? null,
    get dc() { return dc; },
    leds, segments,
    get warnings() {
      return [...groups.values()].flatMap(g => g.state?.warnings ?? []).filter(w => {
        if (w.startsWith("not-modelled:divider:")) return dc?.nodeVoltages[w.slice("not-modelled:divider:".length)] == null;
        if (w.startsWith("not-modelled:diodes:")) return dc?.branchCurrents[w.slice("not-modelled:diodes:".length)] == null;
        return true;
      }).concat(dc?.warnings ?? []);
    }
  };
  return {
    state,
    update(input: SimInput = {}) {
      const dirty = new Set<Group>();
      if (!previous) for (const g of groups.values()) dirty.add(g);
      else {
        for (const field of ["drive", "weak", "voltages"] as const) {
          const a = previous[field], b = input[field];
          for (const key of new Set([...(a?.keys() ?? []), ...(b?.keys() ?? [])])) if (a?.get(key) !== b?.get(key)) { const g = byPin.get(key); if (g) dirty.add(g); }
        }
        for (const id of new Set([...(previous.unpowered ?? []), ...(input.unpowered ?? [])])) if (previous.unpowered?.has(id) !== input.unpowered?.has(id)) for (const g of groups.values()) if (g.parts.has(id)) dirty.add(g);
      }
      for (const g of dirty) {
        // Each partition consumes only its drivers, never all board pins.
        const select = <T>(map?: Map<string, T>) => new Map([...(map ?? [])].filter(([k]) => byPin.get(k) === g));
        g.state = evaluate(g.doc, g.nets, { ...input, drive: select(input.drive), weak: select(input.weak), voltages: select(input.voltages) });
        for (const [id, value] of g.state.leds) leds.set(id, value);
        for (const [id, value] of g.state.segments) segments.set(id, value);
      }
      if (dirty.size || !dc) {
        const key = signature(input), known = solved.get(key);
        if (known) { solved.delete(key); solved.set(key, known); dc = known; }
        else { dc = solveDC(doc, nets, input); solved.set(key, dc); if (solved.size > 64) solved.delete(solved.keys().next().value!); }
        for (const p of doc.parts) {
          const role = nets.defs.get(p.id)?.role;
          // Visual threshold is a heuristic (1 µA), not a photometric LED model.
          if (role === "led") leds.set(p.id, doc.damage?.[p.id] ? false : dc.branchCurrents[p.id] == null ? null : dc.branchCurrents[p.id]! > 1e-6);
          if (role === "seg7") segments.set(p.id, Object.fromEntries(SEGMENTS.map(s => [s, doc.damage?.[p.id] ? false : dc!.branchCurrents[`${p.id}.${s}`] == null ? null : dc!.branchCurrents[`${p.id}.${s}`]! > 1e-6])));
        }
      }
      previous = { drive: new Map(input.drive), weak: new Map(input.weak), voltages: new Map(input.voltages), unpowered: new Set(input.unpowered) };
      return { state, evaluated: dirty.size };
    }
  };
}
