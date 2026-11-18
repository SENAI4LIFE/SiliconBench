import { pinKey, type CircuitDoc } from "./model.ts";
import type { Nets } from "./nets.ts";

export type Level = 0 | 1 | null;
export interface CircuitState {
  level: (key: string) => Level;
  leds: Map<string, boolean>;
  segments: Map<string, Record<string, boolean>>;
  warnings: string[];
}

export interface SimInput {
  /** Pins driven by a running board or chip (pin key to level). */
  drive?: Map<string, 0 | 1>;
  /** Parts whose power pins are off. */
  unpowered?: Set<string>;
}

export const SEGMENTS = ["a", "b", "c", "d", "e", "f", "g", "dp"];

/** Evaluates logic levels: strong drivers per net, then resistors carry levels to undriven nets. */
export function evaluate(doc: CircuitDoc, nets: Nets, input: SimInput = {}): CircuitState {
  const strong = new Map<string, Set<number>>();
  const put = (key: string, v: 0 | 1) => { const n = nets.net(key); let s = strong.get(n); if (!s) strong.set(n, (s = new Set())); s.add(v); };
  const warnings: string[] = [];
  for (const p of doc.parts) {
    const d = nets.defs.get(p.id);
    if (!d || input.unpowered?.has(p.id)) continue;
    for (const pin of d.pins) if (pin.power !== undefined) put(pinKey(p.id, pin.id), pin.power);
  }
  for (const [k, v] of input.drive ?? []) put(k, v);
  const level = new Map<string, Level>();
  for (const [n, s] of strong) {
    if (s.size > 1) { level.set(n, null); warnings.push(`short:${n}`); } else level.set(n, s.has(1) ? 1 : 0);
  }
  const edges = new Map<string, string[]>();
  const link = (a: string, b: string) => { let l = edges.get(a); if (!l) edges.set(a, (l = [])); l.push(b); };
  for (const p of doc.parts) {
    if (nets.defs.get(p.id)?.role !== "resistor") continue;
    const a = nets.net(pinKey(p.id, "1")), b = nets.net(pinKey(p.id, "2"));
    if (a !== b) { link(a, b); link(b, a); }
  }
  // Each group of undriven nets joined by resistors takes the level of the drivers around it, or none if they disagree.
  const seen = new Set<string>();
  for (const start of edges.keys()) {
    if (strong.has(start) || seen.has(start)) continue;
    const group: string[] = [], values = new Set<Level>(), stack = [start];
    seen.add(start);
    while (stack.length) {
      const n = stack.pop()!;
      group.push(n);
      for (const m of edges.get(n) ?? []) {
        if (strong.has(m)) { values.add(level.get(m) ?? null); continue; }
        if (!seen.has(m)) { seen.add(m); stack.push(m); }
      }
    }
    const v: Level = values.size === 1 ? [...values][0] : null;
    if (values.size) for (const n of group) level.set(n, v);
  }
  const lv = (key: string): Level => level.get(nets.net(key)) ?? null;
  const leds = new Map<string, boolean>(), segments = new Map<string, Record<string, boolean>>();
  for (const p of doc.parts) {
    const d = nets.defs.get(p.id);
    if (d?.role === "led") {
      const a = pinKey(p.id, "A"), k = pinKey(p.id, "K");
      const on = lv(a) === 1 && lv(k) === 0;
      leds.set(p.id, on);
      if (on && strong.has(nets.net(a)) && strong.has(nets.net(k))) warnings.push(`no-resistor:${p.id}`);
    } else if (d?.role === "seg7") {
      const anode = p.props?.common === "anode", com = lv(pinKey(p.id, "COM"));
      const seg: Record<string, boolean> = {};
      for (const s of SEGMENTS) seg[s] = anode ? com === 1 && lv(pinKey(p.id, s)) === 0 : com === 0 && lv(pinKey(p.id, s)) === 1;
      segments.set(p.id, seg);
    }
  }
  return { level: lv, leds, segments, warnings };
}
