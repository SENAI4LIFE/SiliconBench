import { pinKey, type CircuitDoc } from "./model.ts";
import type { Nets } from "./nets.ts";
import { I2cBitDecoder, SpiBitDecoder, Ssd1306 } from "./parts/ssd1306.ts";
import { ColorOled, type ColorOledKind } from "./parts/color-oled.ts";
import { Hd44780 } from "./parts/hd44780.ts";
import { MCU_BOARDS } from "../mcu/boards.ts";
import type { Mcu, McuBoard } from "../mcu/mcu.ts";

type Level = 0 | 1 | null;
/** SPI module pins: D0=SCLK, D1=SDIN, CS=CS#, DC=D/C#, RES=RES#. */
const SPI_7 = { D0: "D0", D1: "D1", CS: "CS", DC: "DC", RES: "RES" }, SPI_RGB = { D0: "CLK", D1: "DIN", CS: "CS", DC: "DC", RES: "RST" };
const LCD_PARALLEL = Object.fromEntries(["RS", "RW", "E", "D0", "D1", "D2", "D3", "D4", "D5", "D6", "D7"].map(label => [label, label]));
type Controller = "ssd1306" | ColorOledKind | "hd44780";
const SIGNALS: Record<string, { pins: Record<string, string>; controller: Controller; supply?: [string, string] }> = {
  "oled-ssd1306": { pins: { SCL: "SCL", SDA: "SDA" }, controller: "ssd1306" },
  "oled-ssd1306-spi": { pins: SPI_7, controller: "ssd1306" },
  "oled-ssd1331": { pins: SPI_RGB, controller: "ssd1331" },
  "oled-ssd1351": { pins: SPI_RGB, controller: "ssd1351" },
  "lcd-16x2": { pins: LCD_PARALLEL, controller: "hd44780", supply: ["VDD", "VSS"] },
};
export const DISPLAY_TYPES = Object.keys(SIGNALS);
const DRIVERS = ["fpga", "logic", "custom", "board", "esp32-devkitc"];
type Device = Ssd1306 | ColorOled | Hd44780;
const create = (controller: Controller): Device => controller === "ssd1306" ? new Ssd1306() : controller === "hd44780" ? new Hd44780() : new ColorOled(controller);
/** The HD44780 decodes its own parallel bus. */
const decoder = (dev: Device, spi: boolean) => dev instanceof Hd44780 ? null : spi ? new SpiBitDecoder(dev) : new I2cBitDecoder(dev as Ssd1306);
/**
 * LCD module limits in volts. HD44780U logic works from 2.7 V. The glass follows VDD − V0: 3.0 V is the controller's lowest
 * drive voltage and 4.5 V the typical module value at 25 °C; the linear contrast between them is a heuristic.
 * The backlight threshold is a heuristic for a 4.2 V typical LED array.
 */
const LCD_VOLTS = { logic: 2.7, faint: 3.0, full: 4.5, backlight: 3.0 };

interface Display {
  id: string; spi: boolean; controller: Controller; dev: Device; bus: I2cBitDecoder | SpiBitDecoder | null;
  pins: Record<string, string>; nets: Record<string, string>; powered: boolean; resHeld: boolean; fast: boolean; fresh: number;
  frame?: [number | string, string | null];
  /** LCD only: contrast in percent, backlight, and the microcontroller that drives E and so times the bus. */
  contrast: number; backlight: boolean; clock?: string;
}
interface FastNet { gpio: { mcu: string; name: string; port: readonly [name: string, bit: number] }[]; pulled: boolean }

/** Nets limited to microcontroller GPIO, display signals and passive carrier contacts resolve at GPIO speed. */
export class DisplayBus {
  private displays = new Map<string, Display>();
  private fastNets = new Map<string, FastNet>();
  private fastMasks = new Map<string, Record<string, number>>();
  private levels = new Map<string, Level>();
  private signatures = new Map<string, string>();
  private fastDisplays: Display[] = [];
  /** Data bus bits that LCDs drive during reads, by pin and by net. */
  private driven = new Map<string, 0 | 1>();
  private drivenNets = new Map<string, 0 | 1>();
  /** SDA pins that an I²C display holds low to acknowledge a byte. */
  private acks = new Set<string>();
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
      const pins: Record<string, string> = { VCC: labels[spec.supply?.[0] ?? "VCC"], GND: labels[spec.supply?.[1] ?? "GND"], ...Object.fromEntries(Object.entries(spec.pins).map(([role, label]) => [role, labels[label]])) };
      if (spec.controller === "hd44780") Object.assign(pins, { VO: labels.VO, A: labels.A, K: labels.K });
      const spi = spec.controller !== "hd44780" && "D0" in spec.pins, old = previous.get(p.id), dev = old && old.controller === spec.controller && old.spi === spi ? old.dev : create(spec.controller);
      this.displays.set(p.id, { id: p.id, spi, controller: spec.controller, dev, bus: decoder(dev, spi), pins, contrast: 0, backlight: false,
        nets: Object.fromEntries(Object.keys(spec.pins).map(role => [role, nets.net(pins[role])])), powered: false, resHeld: false, fast: false, fresh: old && old.dev === dev ? old.fresh : dev.revision });
    }
    if (!this.displays.size) return;
    const members = new Map<string, { part: string; role: string; board?: McuBoard; name: string; pulled: boolean; power: boolean }[]>();
    for (const p of doc.parts) {
      const def = nets.defs.get(p.id); if (!def) continue;
      const role = def.type in SIGNALS ? "display" : def.role, board = MCU_BOARDS.get(def.type);
      for (const q of def.pins) {
        const net = nets.net(pinKey(p.id, q.id));
        (members.get(net) ?? members.set(net, []).get(net)!).push({ part: p.id, role, board, name: q.label ?? q.id, pulled: !!q.pull, power: q.power !== undefined });
      }
    }
    const gpio = (m: { board?: McuBoard; name: string }) => !!m.board && Object.hasOwn(m.board.pins, m.name);
    for (const d of this.displays.values()) {
      d.clock = d.controller === "hd44780" ? members.get(d.nets.E)?.find(gpio)?.part : undefined;
      d.fast = Object.values(d.nets).every(net => {
        if (this.fastNets.has(net)) return true;
        const list = members.get(net) ?? [];
        // A signal tied to a supply (R/W or CS# to ground) keeps the level of the last full evaluation unless something can drive it.
        if (list.some(m => m.power) && list.every(m => m.power || !gpio(m) && !DRIVERS.includes(m.role))) return true;
        const ok = list.every(m => !m.power && (m.role === "display" || m.role === "breadboard" || m.role === "perfboard" || gpio(m) || (m.role === "avr" && (m.name === "SDA" || m.name === "SCL"))));
        if (ok) this.fastNets.set(net, { gpio: list.filter(gpio).map(m => ({ mcu: m.part, name: m.name, port: m.board!.pins[m.name] })), pulled: list.some(m => m.pulled) });
        return ok;
      });
    }
    this.fastDisplays = [...this.displays.values()].filter(d => d.fast);
    for (const [net, f] of this.fastNets) {
      if (![...this.displays.values()].some(d => d.fast && Object.values(d.nets).includes(net))) { this.fastNets.delete(net); continue; }
      for (const a of f.gpio) {
        const mask = this.fastMasks.get(a.mcu) ?? this.fastMasks.set(a.mcu, {}).get(a.mcu)!, [port, bit] = a.port;
        mask[port] = (mask[port] ?? 0) | 1 << bit;
      }
    }
  }

  /** Bits that LCDs drive onto the circuit, by pin. */
  get outputs(): ReadonlyMap<string, 0 | 1> { return this.driven; }
  /** Open-drain outputs that are low. They win over pull-ups, and a push-pull output wins over them. */
  get openDrains(): ReadonlySet<string> { return this.acks; }

  /** True means that the outputs changed and the circuit needs another evaluation. */
  service(level: (key: string) => Level, voltage: (key: string) => number | null, damaged: (id: string) => boolean, mcus: Map<string, Mcu>, mcuPins: Map<string, { name: string; key: string }[]>): boolean {
    if (!this.displays.size) return false;
    for (const d of this.displays.values()) {
      const vcc = voltage(d.pins.VCC), gnd = voltage(d.pins.GND);
      const lcd = d.dev instanceof Hd44780 ? d.dev : null;
      d.powered = vcc !== null && gnd === 0 && vcc >= (lcd ? LCD_VOLTS.logic : 3) && !damaged(d.id);
      if (!d.powered && (lcd ? !lcd.pristine : d.dev.revision !== d.fresh)) this.replace(d);
      if (lcd) {
        const vo = voltage(d.pins.VO), a = voltage(d.pins.A), k = voltage(d.pins.K);
        d.contrast = !d.powered || vo === null ? 0 : Math.round(100 * Math.min(1, Math.max(0, (vcc! - vo - LCD_VOLTS.faint) / (LCD_VOLTS.full - LCD_VOLTS.faint))));
        d.backlight = a !== null && k !== null && a - k >= LCD_VOLTS.backlight && !damaged(d.id);
      }
      for (const [signal, net] of Object.entries(d.nets)) this.levels.set(net, level(d.pins[signal]));
    }
    this.sample(this.displays.values(), mcus);
    const changed = this.collectDriven();
    const attached = [...this.displays.values()].filter(d => d.powered);
    for (const [id, mcu] of mcus) {
      const pins = mcuPins.get(id) ?? [], on = (names: readonly string[]) => new Set(pins.filter(q => names.includes(q.name)).map(q => this.nets.net(q.key)));
      for (const bus of mcu.i2cBuses) { const sda = on(bus.sda), scl = on(bus.scl); bus.targets = attached.filter(d => !d.spi && sda.has(d.nets.SDA) && scl.has(d.nets.SCL)).map(d => d.dev as Ssd1306); }
      for (const bus of mcu.spiBuses) {
        const sck = on(bus.sck), mosi = on(bus.mosi), spi = attached.filter(d => d.spi && sck.has(d.nets.D0) && mosi.has(d.nets.D1));
        bus.receive = spi.length ? (byte) => {
          for (const d of spi) if (d.powered && this.levels.get(d.nets.CS) === 0 && this.levels.get(d.nets.RES) !== 0) { const dc = this.levels.get(d.nets.DC); if (dc === 0 || dc === 1) (d.dev as Ssd1306 | ColorOled).spiByte(byte, dc); }
          return 0xff;
        } : null;
      }
      this.signatures.set(id, this.signature(id, mcu));
    }
    return changed;
  }

  /** True means the GPIO change was fully resolved on fast nets. */
  fast(id: string, mcu: Mcu, mcus: Map<string, Mcu>): boolean {
    if (!this.fastNets.size || this.signature(id, mcu) !== this.signatures.get(id)) return false;
    for (const f of this.fastNets.values()) {
      let high = false, low = false;
      for (const a of f.gpio) { const state = mcus.get(a.mcu)?.pin(a.name); if (state === "high") high = true; else if (state === "low") low = true; }
      if (high && low) return false; // contention: let the full evaluation report it
    }
    this.settle(mcus);
    this.sample(this.fastDisplays, mcus);
    if (this.collectDriven()) this.settle(mcus);
    return true;
  }

  private settle(mcus: Map<string, Mcu>) {
    for (const [net, f] of this.fastNets) {
      let high = false, low = false, up = f.pulled, down = false;
      for (const a of f.gpio) { const state = mcus.get(a.mcu)?.pin(a.name); if (state === "high") high = true; else if (state === "low") low = true; else if (state === "pullup") up = true; else if (state === "pulldown") down = true; }
      // The pull-ups of the modules are stronger than the pull-down of a pin.
      const level: Level = low ? 0 : high ? 1 : this.drivenNets.get(net) ?? (up ? 1 : down ? 0 : null);
      this.levels.set(net, level);
      for (const a of f.gpio) { const owner = mcus.get(a.mcu), state = owner?.pin(a.name); if (owner && state !== "high" && state !== "low") owner.setInput(a.name, level === 1, level === 1 ? 3.3 : 0); }
    }
  }

  frames(): [string, string | null][] {
    return [...this.displays.values()].map(d => {
      if (d.dev instanceof Hd44780) return [d.id, this.lcdFrame(d, d.dev)];
      const key = d.dev.revision * 2 + (d.dev.lit ? 1 : 0);
      if (d.frame?.[0] !== key) d.frame = [key, d.dev.lit ? d.dev.frame() : null];
      return [d.id, d.frame[1]];
    });
  }

  /** "lcd:contrast:backlight:base64 dots". Null means unpowered with the backlight off. */
  private lcdFrame(d: Display, lcd: Hd44780): string | null {
    if (!d.powered && !d.backlight) return null;
    const key = `${lcd.view}:${d.contrast}:${d.backlight}`;
    if (d.frame?.[0] !== key) d.frame = [key, `lcd:${d.contrast}:${d.backlight ? 1 : 0}:${btoa(String.fromCharCode(...lcd.dots()))}`];
    return d.frame[1];
  }

  /** Rebuilds the acknowledge bits of the I²C displays and the bits that LCDs drive during reads. HD44780 outputs are weak (0.205 mA source), so a push-pull driver wins. */
  private collectDriven(): boolean {
    const before = this.driven, acked = this.acks; this.driven = new Map(); this.acks = new Set(); this.drivenNets.clear();
    for (const d of this.displays.values()) {
      if (d.powered && d.bus instanceof I2cBitDecoder && d.bus.ack) { this.acks.add(d.pins.SDA); this.drivenNets.set(d.nets.SDA, 0); }
      const out = d.powered && d.dev instanceof Hd44780 ? d.dev.output : null;
      if (out) for (let i = 0; i < 8; i++) if ((out.mask >> i) & 1) {
        const bit = ((out.bits >> i) & 1) as 0 | 1;
        this.driven.set(d.pins[`D${i}`], bit); this.drivenNets.set(d.nets[`D${i}`], bit);
      }
    }
    return acked.size !== this.acks.size || [...this.acks].some(key => !acked.has(key)) || before.size !== this.driven.size || [...this.driven].some(([key, bit]) => before.get(key) !== bit);
  }

  private sample(list: Iterable<Display>, mcus: Map<string, Mcu>) {
    for (const d of list) {
      if (!d.powered) continue;
      const at = (signal: string) => this.levels.get(d.nets[signal]) ?? null;
      if (d.dev instanceof Hd44780) {
        // Pull-up MOS on RS, R/W and DB0 to DB7: an open input reads high.
        let bus = 0; for (let i = 0; i < 8; i++) if (at(`D${i}`) !== 0) bus |= 1 << i;
        d.dev.sample(at("E"), at("RS") === 0 ? 0 : 1, at("RW") === 0 ? 0 : 1, bus, (d.clock === undefined ? undefined : mcus.get(d.clock))?.seconds ?? null);
        continue;
      }
      if (d.bus instanceof I2cBitDecoder) { d.bus.sample(at("SCL"), at("SDA")); continue; }
      const res = at("RES") === 0;
      if (res && !d.resHeld) d.dev.hardReset();
      d.resHeld = res;
      if (!res) d.bus?.sample(at("D0"), at("D1"), at("CS"), at("DC"));
    }
  }

  private replace(d: Display) { d.dev = create(d.controller); d.fresh = d.dev.revision; d.bus = decoder(d.dev, d.spi); d.frame = undefined; }

  private signature(id: string, mcu: Mcu) { return mcu.driveSignature(this.fastMasks.get(id) ?? {}); }
}
