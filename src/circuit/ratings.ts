import { DC_MODEL, solveDC, type DCResult } from "./dc.ts";
import { splitKey, type CircuitDoc, type Damage } from "./model.ts";
import type { Nets } from "./nets.ts";
import type { SimInput } from "./sim.ts";

export const RATING_SOURCES = {
  led: "https://www.kingbrightusa.com/images/catalog/SPEC/WP7113ID.pdf",
  resistor: "https://www.yageo.com/upload/media/product/productsearch/datasheet/lr/Leaded-R_CFR_1.pdf",
  avr: "https://ww1.microchip.com/downloads/en/DeviceDoc/Atmel-7810-Automotive-Microcontrollers-ATmega328P_Datasheet.pdf",
  mega: "https://ww1.microchip.com/downloads/aemDocuments/documents/OTH/ProductDocuments/DataSheets/ATmega640-1280-1281-2560-2561-Datasheet-DS40002211A.pdf",
  rp2040: "https://datasheets.raspberrypi.com/rp2040/rp2040-datasheet.pdf",
  uno: "https://docs.arduino.cc/resources/schematics/A000066-schematics.pdf"
};
export const RATINGS = {
  ledRecommended: 0.020, // Model target uses the WP7113ID forward-voltage test current (A).
  ledAbsolute: 0.030, // Kingbright WP7113ID continuous absolute maximum (A).
  resistorWatts: 0.25, // W: Yageo CFR-25 carbon-film rating at specified ambient; no thermal derating model.
  pinAmps: 0.040, mcuAmps: 0.200, // Absolute maxima of the ATmega328P (section 28.1) and the ATmega2560: 40 mA I/O, 200 mA VCC/GND.
  rp2040Amps: 0.050, // RP2040 datasheet section 5.5.3: all GPIO and QSPI pins together, sourcing or sinking. It gives no absolute maximum per pin.
  fuseAmps: 0.500, // UNO R3 F1 (MF-MSMF050-2) hold current (A).
  capacitorReverse: 1, // Heuristic electrolytic reverse-voltage limit (V).
  dwellSeconds: 2, instantMultiple: 2, resetSeconds: 5, // Heuristic damage and PTC response thresholds.
  glowStart: 0.8 // Visual heuristic: warm glow from 80% to 100% of absolute rating.
};
export interface Stress { key: string; damage: Damage; ratio: number }

const computed = new WeakMap<DCResult, { doc: CircuitDoc; nets: Nets; damage: string; result: Stress[] }>();
export function stresses(doc: CircuitDoc, nets: Nets, dc: DCResult): Stress[] {
  const damage = Object.keys(doc.damage ?? {}).join(","), known = computed.get(dc);
  if (known && known.doc === doc && known.nets === nets && known.damage === damage) return known.result;
  const result = measure(doc, nets, dc);
  computed.set(dc, { doc, nets, damage, result });
  return result;
}

function measure(doc: CircuitDoc, nets: Nets, dc: DCResult): Stress[] {
  const out: Stress[] = [];
  const add = (key: string, kind: Damage["kind"], cause: Damage["cause"], value: number | null | undefined, limit: number, unit: Damage["unit"]) => {
    if (value != null && Number.isFinite(value)) out.push({ key, ratio: value / limit, damage: { kind, cause, measured: value, limit, unit } });
  };
  for (const p of doc.parts) {
    const d = nets.defs.get(p.id), op = dc.parts[p.id];
    if (d?.role === "led" || d?.role === "seg7") {
      const currents = Object.entries(dc.branchCurrents).filter(([k]) => k === p.id || k.startsWith(`${p.id}.`)).map(([, v]) => Math.abs(v ?? 0));
      add(p.id, "open", "led", currents.length ? Math.max(...currents) * 1000 : null, RATINGS.ledAbsolute * 1000, "mA");
    }
    if(d?.diodes)for(const branch of d.diodes){
      const i=dc.branchCurrents[`${p.id}.${branch.key}`],a=dc.nodeVoltages[nets.net(`${p.id}:${branch.a}`)],k=dc.nodeVoltages[nets.net(`${p.id}:${branch.k}`)];
      if(branch.maxAmps)add(p.id,"open","device",i==null?null:Math.abs(i)*1000,branch.maxAmps*1000,"mA");
      if(branch.maxWatts)add(p.id,"open","device",i==null||a==null||k==null?null:Math.abs(i*(a-k)),branch.maxWatts,"W");
    }
    if(d?.resistors){
      for(const [i,[a,b]] of d.resistors.entries()){
        const current=dc.branchCurrents[`${p.id}.R${i+1}`],va=dc.nodeVoltages[nets.net(`${p.id}:${a}`)],vb=dc.nodeVoltages[nets.net(`${p.id}:${b}`)];
        if(d.ratings?.resistorWatts)add(p.id,"open","device",current==null||va==null||vb==null?null:Math.abs(current*(va-vb)),d.ratings.resistorWatts,"W");
      }
      if(d.ratings?.packageWatts)add(p.id,"open","device",op?.power,d.ratings.packageWatts,"W");
    }
    if(d?.logic){
      let source=0,sink=0,watts=0;
      for(const pin of d.pins){
        if(d.supply?.includes(pin.id))continue;
        const key=`${p.id}:${pin.id}`,i=dc.branchCurrents[key];if(i==null)continue;
        if(d.ratings?.outputAmps)add(key,"pin","device",Math.abs(i)*1000,d.ratings.outputAmps*1000,"mA");
        if(i<0)source-=i;else sink+=i;watts+=i*i*DC_MODEL.avrOhms;
      }
      if(d.ratings?.packageAmps)add(p.id,"open","device",Math.max(source,sink)*1000,d.ratings.packageAmps*1000,"mA");
      if(d.ratings?.packageWatts)add(p.id,"open","device",watts,d.ratings.packageWatts,"W");
    }
    if (d?.role === "resistor") add(p.id, "open", "resistor", op?.power, RATINGS.resistorWatts, "W");
    if (d?.role === "capacitor") add(p.id, "vented", "reverse", op?.voltage == null ? null : Math.max(0, -op.voltage), RATINGS.capacitorReverse, "V");
    if (d?.role === "avr" || d?.role === "rp2040") {
      let source = 0, sink = 0;
      for (const pin of d.pins) {
        if (pin.power !== undefined) continue;
        const key = `${p.id}:${pin.id}`, i = dc.branchCurrents[key]; if (i == null) continue;
        if (d.role === "avr") add(key, "pin", "pin", Math.abs(i) * 1000, RATINGS.pinAmps * 1000, "mA");
        if (i < 0) source -= i; else sink += i;
      }
      // MCU core and quiescent currents are unmodelled.
      if (d.role === "avr") add(p.id, "open", "mcu", Math.max(source, sink) * 1000, RATINGS.mcuAmps * 1000, "mA");
      else add(p.id, "open", "rp2040", Math.max(source, sink) * 1000, RATINGS.rp2040Amps * 1000, "mA");
    }
    if (p.type === "arduino-uno-r3") {
      let supply = 0, known = true;
      for (const pin of d?.pins ?? []) if (/^(5V|IOREF)$/.test(pin.label ?? pin.id)) {
        const i = dc.branchCurrents[`${p.id}:${pin.id}`]; if (i === null) known = false;
        supply += Math.max(0, -(i ?? 0));
      }
      // USB budget heuristic includes sourced pin current and excludes the ideal 3.3 V rail.
      for (const pin of d?.pins ?? []) if (pin.power === undefined) {
        const i = dc.branchCurrents[`${p.id}:${pin.id}`]; if (i === null) known = false;
        supply += Math.max(0, -(i ?? 0));
      }
      add(`${p.id}:polyfuse`, "polyfuse", "polyfuse", known ? supply * 1000 : null, RATINGS.fuseAmps * 1000, "mA");
    }
  }
  const worst=new Map<string,Stress>();
  for(const stress of out)if(!worst.has(stress.key)||stress.ratio>worst.get(stress.key)!.ratio)worst.set(stress.key,stress);
  return [...worst.values()];
}

/** Exposure uses simulated seconds as a thermal heuristic. */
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
        (doc.damage ??= {})[key] = { ...damage }; this.exposure.delete(key); newlyFailed.add(key); changed = true;
      }
    }
    for (const key of this.exposure.keys()) if (!live.has(key)) this.exposure.delete(key);
    for (const [key, damage] of Object.entries(doc.damage ?? {})) {
      if (damage.kind !== "polyfuse" || newlyFailed.has(key)) continue;
      // A remaining short prevents reset, so simulate restoring this fuse alone.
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

export function replacePart(doc: CircuitDoc, id: string) {
  for (const key of Object.keys(doc.damage ?? {})) if (key === id || splitKey(key)[0] === id) delete doc.damage![key];
  if (doc.damage && !Object.keys(doc.damage).length) delete doc.damage;
}
