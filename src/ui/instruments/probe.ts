import type { CircuitDoc } from "../../circuit/model.ts";
import { pinKey } from "../../circuit/model.ts";
import type { Nets } from "../../circuit/nets.ts";
import type { CircuitState, SimInput } from "../../circuit/sim.ts";

export interface Driver { key: string; kind: "Supply" | "Output" | "Pull-up" }

/** Trace only sources represented by the digital model, including resistor paths. */
export function inspectNet(doc: CircuitDoc, nets: Nets, state: CircuitState | null, key: string, input: SimInput = {}, opaquePins: Set<string> = new Set()) {
  const pins = new Set(doc.parts.flatMap(p => (nets.defs.get(p.id)?.pins ?? []).map(q => pinKey(p.id, q.id))));
  if (!pins.has(key)) return null;
  const sources = new Map<string, Driver[]>(), weak = new Map<string, Driver[]>(), edges = new Map<string, string[]>();
  const add = (key: string, kind: Driver["kind"], target = sources) => {
    const n = nets.net(key); target.set(n, [...(target.get(n) ?? []), { key, kind }]);
  };
  for (const p of doc.parts) {
    const d = nets.defs.get(p.id);
    if (!input.unpowered?.has(p.id)) for (const q of d?.pins ?? []) if (q.power !== undefined) add(pinKey(p.id, q.id), "Supply");
    if (d?.role === "resistor") {
      const a = nets.net(pinKey(p.id, "1")), b = nets.net(pinKey(p.id, "2"));
      edges.set(a, [...(edges.get(a) ?? []), b]); edges.set(b, [...(edges.get(b) ?? []), a]);
    }
  }
  for (const k of input.drive?.keys() ?? []) if (pins.has(k)) add(k, "Output");
  for (const k of input.weak?.keys() ?? []) if (pins.has(k)) add(k, "Pull-up", weak);
  const unknown = new Set([...opaquePins].filter(k => pins.has(k)).map(k => nets.net(k)));
  const strongDrivers: Driver[] = [], weakDrivers: Driver[] = [], seen = new Set<string>(), stack = [nets.net(key)];
  let driversKnown = true;
  while (stack.length) {
    const n = stack.pop()!; if (seen.has(n)) continue; seen.add(n);
    if (unknown.has(n)) driversKnown = false;
    strongDrivers.push(...(sources.get(n) ?? []));
    if (sources.has(n)) continue;
    weakDrivers.push(...(weak.get(n) ?? [])); stack.push(...(edges.get(n) ?? []));
  }
  return { net: nets.net(key), level: state?.level(key) ?? null, voltage: state?.voltage(key) ?? null,
    drivers: strongDrivers.length ? strongDrivers : weakDrivers, driversKnown };
}
