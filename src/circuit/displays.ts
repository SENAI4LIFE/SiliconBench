import { pinKey, type CircuitDoc } from "./model.ts";
import type { Nets } from "./nets.ts";
import { I2cBitDecoder, SpiBitDecoder, Ssd1306 } from "./parts/ssd1306.ts";
import { ColorOled, type ColorOledKind } from "./parts/color-oled.ts";
import { UNO_PINS, type AvrUno } from "../mcu/avr.ts";

type Level = 0 | 1 | null;
/** Signal role -> module pin label. SPI roles: D0 = SCLK, D1 = SDIN (MOSI), CS = CS#, DC = D/C#, RES = RES#. */
const SPI_7 = { D0: "D0", D1: "D1", CS: "CS", DC: "DC", RES: "RES" }, SPI_RGB = { D0: "CLK", D1: "DIN", CS: "CS", DC: "DC", RES: "RST" };
const SIGNALS: Record<string, { pins: Record<string, string>; controller: "ssd1306" | ColorOledKind }> = {
  "oled-ssd1306": { pins: { SCL: "SCL", SDA: "SDA" }, controller: "ssd1306" },
  "oled-ssd1306-spi": { pins: SPI_7, controller: "ssd1306" },
  "oled-ssd1331": { pins: SPI_RGB, controller: "ssd1331" },
  "oled-ssd1351": { pins: SPI_RGB, controller: "ssd1351" },
};
export const DISPLAY_TYPES = Object.keys(SIGNALS);
type Device = Ssd1306 | ColorOled;
const create = (controller: "ssd1306" | ColorOledKind): Device => controller === "ssd1306" ? new Ssd1306() : new ColorOled(controller);

interface Display {
  id: string; spi: boolean; controller: "ssd1306" | ColorOledKind; dev: Device; i2c: I2cBitDecoder; sbits: SpiBitDecoder;
  pins: Record<string, string>; nets: Record<string, string>; powered: boolean; resHeld: boolean; fast: boolean; fresh: number;
  frame?: [number, string | null];
}
interface FastNet { avr: { mcu: string; name: string }[]; pulled: boolean }

/**
 * SSD1306 panels in a circuit: power gating, the hardware TWI/SPI buses of each AVR and bit-level decoding of
 * software buses. A net qualifies for the fast path when only AVR GPIO pins, display signal pins and breadboard
 * or perfboard contacts touch it: a GPIO change confined to such nets is resolved here, without a full circuit
 * evaluation, so bit-banged buses run at the AVR's own pace.
 */
export class DisplayBus {
  private displays = new Map<string, Display>();
  private fastNets = new Map<string, FastNet>();
  private fastMasks = new Map<string, [number, number, number]>();
  private levels = new Map<string, Level>();
  private signatures = new Map<string, string>();
  private fastDisplays: Display[] = [];
  private nets!: Nets;

  get size() { return this.displays.size; }

  configure(doc: CircuitDoc, nets: Nets) {
    this.nets = nets;
    const previous = this.displays;
    this.displays = new Map(); this.fastNets.clear(); this.fastMasks.clear(); this.levels.clear(); this.signatures.clear();
    for (const p of doc.parts) {
      const def = nets.defs.get(p.id), spec = def && SIGNALS[def.type];
      if (!def || !spec) continue;
      const labels = Object.fromEntries(def.pins.map(q => [q.label ?? q.id, pinKey(p.id, q.id)]));
      const pins: Record<string, string> = { VCC: labels.VCC, GND: labels.GND, ...Object.fromEntries(Object.entries(spec.pins).map(([role, label]) => [role, labels[label]])) };
      const spi = "D0" in spec.pins, old = previous.get(p.id), dev = old && old.controller === spec.controller && old.spi === spi ? old.dev : create(spec.controller);
      this.displays.set(p.id, { id: p.id, spi, controller: spec.controller, dev, i2c: new I2cBitDecoder(dev as Ssd1306), sbits: new SpiBitDecoder(dev), pins,
        nets: Object.fromEntries(Object.keys(spec.pins).map(role => [role, nets.net(pins[role])])), powered: false, resHeld: false, fast: false, fresh: old && old.dev === dev ? old.fresh : dev.revision });
    }
    if (!this.displays.size) return;
    const members = new Map<string, { part: string; role: string; name: string; pulled: boolean; power: boolean }[]>();
    for (const p of doc.parts) {
      const def = nets.defs.get(p.id); if (!def) continue;
      for (const q of def.pins) {
        const net = nets.net(pinKey(p.id, q.id));
        (members.get(net) ?? members.set(net, []).get(net)!).push({ part: p.id, role: def.type in SIGNALS ? "display" : def.role, name: q.label ?? q.id, pulled: !!q.pull, power: q.power !== undefined });
      }
    }
    for (const d of this.displays.values()) {
      d.fast = Object.values(d.nets).every(net => {
        if (this.fastNets.has(net)) return true;
        const list = members.get(net) ?? [];
        const ok = list.every(m => !m.power && (m.role === "display" || m.role === "breadboard" || m.role === "perfboard" || (m.role === "avr" && (Object.hasOwn(UNO_PINS, m.name) || m.name === "SDA" || m.name === "SCL"))));
        if (ok) this.fastNets.set(net, { avr: list.filter(m => m.role === "avr" && Object.hasOwn(UNO_PINS, m.name)).map(m => ({ mcu: m.part, name: m.name })), pulled: list.some(m => m.pulled) });
        return ok;
      });
    }
    this.fastDisplays = [...this.displays.values()].filter(d => d.fast);
    for (const [net, f] of this.fastNets) {
      if (![...this.displays.values()].some(d => d.fast && Object.values(d.nets).includes(net))) { this.fastNets.delete(net); continue; }
      for (const a of f.avr) {
        const mask = this.fastMasks.get(a.mcu) ?? this.fastMasks.set(a.mcu, [0, 0, 0]).get(a.mcu)!, [port, bit] = UNO_PINS[a.name];
        mask["BCD".indexOf(port)] |= 1 << bit;
      }
    }
  }

  /** After a full evaluation: power, levels, software buses and the hardware bus targets of every AVR. */
  service(level: (key: string) => Level, voltage: (key: string) => number | null, damaged: (id: string) => boolean, mcus: Map<string, AvrUno>, avrPins: Map<string, { name: string; key: string }[]>) {
    if (!this.displays.size) return;
    for (const d of this.displays.values()) {
      const vcc = voltage(d.pins.VCC), gnd = voltage(d.pins.GND);
      d.powered = vcc !== null && gnd === 0 && vcc >= 3 && !damaged(d.id);
      if (!d.powered && d.dev.revision !== d.fresh) this.replace(d);
      for (const [signal, net] of Object.entries(d.nets)) this.levels.set(net, level(d.pins[signal]));
    }
    this.sample(this.displays.values());
    for (const [id, uno] of mcus) {
      const pins = avrPins.get(id) ?? [], bus = (names: string[]) => new Set(pins.filter(q => names.includes(q.name)).map(q => this.nets.net(q.key)));
      const sda = bus(["A4", "SDA"]), scl = bus(["A5", "SCL"]), sck = bus(["D13"]), mosi = bus(["D11"]);
      const attached = [...this.displays.values()].filter(d => d.powered);
      uno.i2c = attached.filter(d => !d.spi && sda.has(d.nets.SDA) && scl.has(d.nets.SCL)).map(d => d.dev as Ssd1306);
      const spi = attached.filter(d => d.spi && sck.has(d.nets.D0) && mosi.has(d.nets.D1));
      uno.spi = spi.length ? (byte) => {
        for (const d of spi) if (d.powered && this.levels.get(d.nets.CS) === 0 && this.levels.get(d.nets.RES) !== 0) { const dc = this.levels.get(d.nets.DC); if (dc === 0 || dc === 1) d.dev.spiByte(byte, dc); }
        return 0xff;
      } : null;
      this.signatures.set(id, this.signature(id, uno));
    }
  }

  /** A GPIO change on `mcu`. Returns true when it only touched fast nets and was fully handled here. */
  fast(mcu: string, uno: AvrUno, mcus: Map<string, AvrUno>): boolean {
    if (!this.fastNets.size || this.signature(mcu, uno) !== this.signatures.get(mcu)) return false;
    for (const f of this.fastNets.values()) {
      let high = false, low = false;
      for (const a of f.avr) { const state = mcus.get(a.mcu)?.pin(a.name); if (state === "high") high = true; else if (state === "low") low = true; }
      if (high && low) return false; // contention: let the full evaluation report it
    }
    for (const [net, f] of this.fastNets) {
      let high = false, low = false, pulled = f.pulled;
      for (const a of f.avr) { const state = mcus.get(a.mcu)?.pin(a.name); if (state === "high") high = true; else if (state === "low") low = true; else if (state === "pullup") pulled = true; }
      const level: Level = low ? 0 : high ? 1 : pulled ? 1 : null;
      this.levels.set(net, level);
      for (const a of f.avr) { const owner = mcus.get(a.mcu), state = owner?.pin(a.name); if (owner && (state === "input" || state === "pullup")) owner.setInput(a.name, level === 1, level === 1 ? 3.3 : 0); }
    }
    this.sample(this.fastDisplays);
    return true;
  }

  frames(): [string, string | null][] {
    return [...this.displays.values()].map(d => {
      const key = d.dev.revision * 2 + (d.dev.lit ? 1 : 0);
      if (d.frame?.[0] !== key) d.frame = [key, d.dev.lit ? d.dev.frame() : null];
      return [d.id, d.frame[1]];
    });
  }

  private sample(list: Iterable<Display>) {
    for (const d of list) {
      if (!d.powered) continue;
      const at = (signal: string) => this.levels.get(d.nets[signal]) ?? null;
      if (!d.spi) { d.i2c.sample(at("SCL"), at("SDA")); continue; }
      const res = at("RES") === 0;
      if (res && !d.resHeld) d.dev.hardReset();
      d.resHeld = res;
      if (!res) d.sbits.sample(at("D0"), at("D1"), at("CS"), at("DC"));
    }
  }

  private replace(d: Display) { d.dev = create(d.controller); d.fresh = d.dev.revision; d.i2c = new I2cBitDecoder(d.dev as Ssd1306); d.sbits = new SpiBitDecoder(d.dev); d.frame = undefined; }

  private signature(mcu: string, uno: AvrUno) { return uno.driveSignature(this.fastMasks.get(mcu) ?? [0, 0, 0]); }
}
