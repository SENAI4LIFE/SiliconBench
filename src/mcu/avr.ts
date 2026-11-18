import { adcConfig, AVRADC, avrInstruction, AVRIOPort, AVRTimer, AVRUSART, CPU, PinState, portBConfig, portCConfig, portDConfig, timer0Config, timer1Config, timer2Config, usart0Config } from "avr8js";

export const UNO_HZ = 16_000_000;
const FLASH = 0x8000;

/** Parses Intel HEX into a flash image. Throws on malformed records or a bad checksum. */
export function parseHex(text: string, size = FLASH): Uint8Array {
  const out = new Uint8Array(size);
  let base = 0, records = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (!/^:[0-9A-Fa-f]{10,}$/.test(line) || line.length % 2 === 0) throw new Error(`Bad HEX record: ${line.slice(0, 20)}`);
    const bytes = line.slice(1).match(/../g)!.map((b) => parseInt(b, 16));
    const n = bytes[0], addr = (bytes[1] << 8) | bytes[2], type = bytes[3];
    if (bytes.length !== n + 5) throw new Error(`HEX record length mismatch at ${line.slice(0, 20)}`);
    if (bytes.reduce((a, b) => a + b, 0) & 0xff) throw new Error(`HEX checksum error at ${line.slice(0, 20)}`);
    records++;
    if (type === 0) {
      for (let i = 0; i < n; i++) { const a = base + addr + i; if (a >= size) throw new Error("The program does not fit in the flash memory"); out[a] = bytes[4 + i]; }
    } else if (type === 1) break;
    else if (type === 2) base = ((bytes[4] << 8) | bytes[5]) * 16;
    else if (type === 4) base = ((bytes[4] << 8) | bytes[5]) * 65536;
  }
  if (!records) throw new Error("The HEX file is empty");
  return out;
}

export type UnoPinState = "high" | "low" | "input" | "pullup";

/** Arduino UNO pin name to [port, bit]. */
export const UNO_PINS: Record<string, ["B" | "C" | "D", number]> = (() => {
  const m: Record<string, ["B" | "C" | "D", number]> = {};
  for (let i = 0; i < 8; i++) m[`D${i}`] = ["D", i];
  for (let i = 8; i < 14; i++) m[`D${i}`] = ["B", i - 8];
  for (let i = 0; i < 6; i++) m[`A${i}`] = ["C", i];
  return m;
})();

/** An ATmega328P at 16 MHz running an Arduino UNO sketch. */
export class AvrUno {
  readonly cpu: CPU;
  private readonly ports: Record<"B" | "C" | "D", AVRIOPort>;
  serial = "";
  private readonly adc: AVRADC;
  onSerial: ((s: string) => void) | null = null;

  constructor(hex: string) {
    const flash = parseHex(hex);
    this.cpu = new CPU(new Uint16Array(flash.buffer));
    new AVRTimer(this.cpu, timer0Config);
    new AVRTimer(this.cpu, timer1Config);
    new AVRTimer(this.cpu, timer2Config);
    this.adc = new AVRADC(this.cpu, adcConfig);
    this.ports = { B: new AVRIOPort(this.cpu, portBConfig), C: new AVRIOPort(this.cpu, portCConfig), D: new AVRIOPort(this.cpu, portDConfig) };
    const usart = new AVRUSART(this.cpu, usart0Config, UNO_HZ);
    usart.onByteTransmit = (b) => { const c = String.fromCharCode(b); this.serial = (this.serial + c).slice(-8000); this.onSerial?.(c); };
  }

  /** Runs for the given simulated time, stopping early when the wall-clock budget runs out. */
  run(ms: number, budgetMs = 12): number {
    const target = this.cpu.cycles + Math.floor((UNO_HZ * Math.min(ms, 100)) / 1000);
    const stop = performance.now() + budgetMs;
    while (this.cpu.cycles < target) {
      for (let i = 0; i < 5000 && this.cpu.cycles < target; i++) { avrInstruction(this.cpu); this.cpu.tick(); }
      if (performance.now() > stop) break;
    }
    return this.cpu.cycles;
  }

  pin(name: string): UnoPinState | null {
    const p = UNO_PINS[name];
    if (!p) return null;
    const s = this.ports[p[0]].pinState(p[1]);
    return s === PinState.High ? "high" : s === PinState.Low ? "low" : s === PinState.InputPullUp ? "pullup" : "input";
  }

  /** Drives an ADC-only input (A6 and A7 on the Nano) to the given voltage. */
  setAnalog(channel: number, volts: number) { if (channel >= 0 && channel < 8) this.adc.channelValues[channel] = volts; }

  setInput(name: string, high: boolean) {
    const p = UNO_PINS[name];
    if (!p) return;
    this.ports[p[0]].setPin(p[1], high);
    if (p[0] === "C") this.adc.channelValues[p[1]] = high ? 5 : 0;
  }
}
