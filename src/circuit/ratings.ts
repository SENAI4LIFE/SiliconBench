import { solveDC, type DCResult } from "./dc.ts";
import { splitKey, type CircuitDoc, type Damage } from "./model.ts";
import type { Nets } from "./nets.ts";
import type { SimInput } from "./sim.ts";

export const RATING_SOURCES = {
  led: "https://www.kingbrightusa.com/images/catalog/SPEC/WP7113ID.pdf",
  resistor: "https://www.yageo.com/upload/media/product/productsearch/datasheet/lr/Leaded-R_CFR_1.pdf",
  avr: "https://ww1.microchip.com/downloads/en/DeviceDoc/Atmel-7810-Automotive-Microcontrollers-ATmega328P_Datasheet.pdf",
  uno: "https://docs.arduino.cc/resources/schematics/A000066-schematics.pdf"
};
export const RATINGS = {
  ledRecommended: 0.020, // A: WP7113ID typical forward-voltage test current; recommended operating target for this model.
  ledAbsolute: 0.030, // A continuous: Kingbright WP7113ID absolute maximum (not a safe operating current).
  resistorWatts: 0.25, // W: Yageo CFR-25 carbon-film rating at specified ambient; no thermal derating model.
  pinAmps: 0.040, mcuAmps: 0.200, // ATmega328P absolute maximum, section 28.1 (40 mA I/O, 200 mA VCC/GND).
  fuseAmps: 0.500, // UNO R3 schematic F1 MF-MSMF050-2 hold-current designation, not a guaranteed trip threshold.
  capacitorReverse: 1, // V: heuristic reverse-voltage failure threshold, not a universal electrolytic rating.
  dwellSeconds: 2, instantMultiple: 2, resetSeconds: 5, // Heuristics, NOT time-to-damage or PTC trip/reset specifications.
  glowStart: 0.8 // Visual heuristic: warm glow from 80% to 100% of absolute rating.
};
export interface Stress { key: string; damage: Damage; ratio: number }

export function stresses(doc: CircuitDoc, nets: Nets, dc: DCResult): Stress[] {
  const out: Stress[] = [];
  const add = (key: string, kind: Damage["kind"], cause: Damage["cause"], value: number | null | undefined, limit: number, unit: Damage["unit"]) => {
    if (value != null && Number.isFinite(value)) out.push({ key, ratio: value / limit, damage: { kind, cause, measured: value, limit, unit } });
  };
  for (const p of doc.parts) {
    const d = nets.defs.get(p.id), op = dc.parts[p.id];
    if (d?.role === "led" || d?.role === "seg7") {
      // Each display segment has its own continuous LED current rating.
      const currents = Object.entries(dc.branchCurrents).filter(([k]) => k === p.id || k.startsWith(`${p.id}.`)).map(([, v]) => Math.abs(v ?? 0));
      add(p.id, "open", "led", currents.length ? Math.max(...currents) * 1000 : null, RATINGS.ledAbsolute * 1000, "mA");
    }
    if (d?.role === "resistor") add(p.id, "open", "resistor", op?.power, RATINGS.resistorWatts, "W");
    if (d?.role === "capacitor") add(p.id, "vented", "reverse", op?.voltage == null ? null : Math.max(0, -op.voltage), RATINGS.capacitorReverse, "V");
    if (d?.role === "avr") {
      let source = 0, sink = 0;
      for (const pin of d.pins) {
        if (pin.power !== undefined) continue;
        const key = `${p.id}:${pin.id}`, i = dc.branchCurrents[key]; if (i == null) continue;
        add(key, "pin", "pin", Math.abs(i) * 1000, RATINGS.pinAmps * 1000, "mA");
        if (i < 0) source -= i; else sink += i;
      }
      // External output currents only: MCU core/quiescent current is not modelled.
      add(p.id, "open", "mcu", Math.max(source, sink) * 1000, RATINGS.mcuAmps * 1000, "mA");
    }
    if (p.type === "arduino-uno-r3") {
      let supply = 0, known = true;
      for (const pin of d?.pins ?? []) if (/^(5V|IOREF)$/.test(pin.label ?? pin.id)) {
        const i = dc.branchCurrents[`${p.id}:${pin.id}`]; if (i === null) known = false;
        supply += Math.max(0, -(i ?? 0));
      }
      // Heuristic USB supply budget includes sourced output current; excludes the separately idealised 3.3 V rail.
      for (const pin of d?.pins ?? []) if (pin.power === undefined) {
        const i = dc.branchCurrents[`${p.id}:${pin.id}`]; if (i === null) known = false;
        supply += Math.max(0, -(i ?? 0));
      }
      add(`${p.id}:polyfuse`, "polyfuse", "polyfuse", known ? supply * 1000 : null, RATINGS.fuseAmps * 1000, "mA");
    }
  }
  return out;
}

/** Continuous exposure uses observed circuit time in seconds. No thermal physics is implied. */
export class FailureTracker {
  private readonly exposure = new Map<string, number>();
  private readonly recovery = new Map<string, number>();
  update(doc: CircuitDoc, nets: Nets, dc: DCResult, seconds: number, input: SimInput = {}): boolean {
    const dt = Number.isFinite(seconds) ? Math.max(0, seconds) : 0; let changed = false;
    const newlyFailed = new Set<string>();
    const live = new Set<string>();
    for (const stress of stresses(doc, nets, dc)) {
      const { key, ratio, damage } = stress; live.add(key);
      if (doc.damage?.[key]) { this.exposure.delete(key); continue; }
      const duration = ratio > 1 ? (this.exposure.get(key) ?? 0) + dt : 0; this.exposure.set(key, duration);
      if (ratio > RATINGS.instantMultiple || ratio > 1 && duration >= RATINGS.dwellSeconds) {
        (doc.damage ??= {})[key] = damage; this.exposure.delete(key); newlyFailed.add(key); changed = true;
      }
    }
    for (const key of this.exposure.keys()) if (!live.has(key)) this.exposure.delete(key);
    for (const [key, damage] of Object.entries(doc.damage ?? {})) {
      if (damage.kind !== "polyfuse" || newlyFailed.has(key)) continue;
      // Check prospective current with only this fuse restored: a remaining short prevents reset.
      const trial = { ...doc, damage: { ...doc.damage } }; delete trial.damage[key];
      const prospective = stresses(trial, nets, solveDC(trial, nets, input)).find(s => s.key === key);
      const safe = prospective !== undefined && prospective.ratio <= 1;
      const elapsed = safe ? (this.recovery.get(key) ?? 0) + dt : 0; this.recovery.set(key, elapsed);
      if (elapsed >= RATINGS.resetSeconds) { delete doc.damage![key]; this.recovery.delete(key); changed = true; }
    }
    for (const key of this.recovery.keys()) if (!doc.damage?.[key]) this.recovery.delete(key);
    return changed;
  }
  replace(doc: CircuitDoc, id: string) { replacePart(doc, id); for (const map of [this.exposure, this.recovery]) for (const key of map.keys()) if (key === id || splitKey(key)[0] === id) map.delete(key); }
}

/** Replacement clears this part's damage, including its pins or lifted pads. */
export function replacePart(doc: CircuitDoc, id: string) {
  for (const key of Object.keys(doc.damage ?? {})) if (key === id || splitKey(key)[0] === id) delete doc.damage![key];
  if (doc.damage && !Object.keys(doc.damage).length) delete doc.damage;
}
