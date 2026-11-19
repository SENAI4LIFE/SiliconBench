import { adcConfig, AVREEPROM, EEPROMMemoryBackend, AVRADC, avrInstruction, AVRIOPort, AVRTimer, AVRUSART, CPU, PinState, portBConfig, portCConfig, portDConfig, timer0Config, timer1Config, timer2Config, usart0Config } from "avr8js";

export const UNO_HZ = 16_000_000;
const FLASH = 0x8000;

/** Parses Intel HEX into a flash image. Throws on malformed records or a bad checksum. */
export function parseHex(text: string, size = FLASH): Uint8Array {
  const out = new Uint8Array(size).fill(0xff);
  let base = 0, records = 0, ended = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (ended) throw new Error("HEX data after EOF");
    if (!/^:[0-9A-Fa-f]{10,}$/.test(line) || line.length % 2 === 0) throw new Error(`Bad HEX record: ${line.slice(0, 20)}`);
    const bytes = line.slice(1).match(/../g)!.map((b) => parseInt(b, 16));
    const n = bytes[0], addr = (bytes[1] << 8) | bytes[2], type = bytes[3];
    if (bytes.length !== n + 5) throw new Error(`HEX record length mismatch at ${line.slice(0, 20)}`);
    if (bytes.reduce((a, b) => a + b, 0) & 0xff) throw new Error(`HEX checksum error at ${line.slice(0, 20)}`);
    if (![0, 1, 2, 3, 4, 5].includes(type) || (type !== 0 && addr !== 0) ||
        (type === 1 && n !== 0) || ([2, 4].includes(type) && n !== 2) || ([3, 5].includes(type) && n !== 4) ||
        (type === 0 && addr + n > 0x10000)) throw new Error("Bad HEX record structure");
    records++;
    if (type === 0) {
      for (let i = 0; i < n; i++) { const a = base + addr + i; if (a >= size) throw new Error("The program does not fit in the flash memory"); out[a] = bytes[4 + i]; }
    } else if (type === 1) ended = true;
    else if (type === 2) base = ((bytes[4] << 8) | bytes[5]) * 16;
    else if (type === 4) base = ((bytes[4] << 8) | bytes[5]) * 65536;
  }
  if (records && !ended) throw new Error("HEX file has no EOF");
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
  cpu!: CPU;
  private ports!: Record<"B" | "C" | "D", AVRIOPort>;
  serial = "";
  serialOffset = 0;
  serialStartsLine = true;
  private adc!: AVRADC;
  onSerial: ((s: string) => void) | null = null;

  readonly eeprom = new EEPROMMemoryBackend(1024);
  onGPIOChange: (() => void) | null = null;
  private readonly flash: Uint8Array;
  private targetCycles = 0;
  resetHeld = false;
  get pendingCycles() { return Math.max(0, this.targetCycles - this.cpu.cycles); }
  get speedRatio() { return this.targetCycles ? Math.min(1, this.cpu.cycles / this.targetCycles) : 1; }

  constructor(hex: string) { this.flash = parseHex(hex); this.reset(); }

  diagnostic: string | null = null;

  reset(external = false) {
    const retained = external ? this.cpu?.data.slice(0x100) : undefined;
    const cause = external ? (this.cpu?.data[0x54] ?? 0) | 2 : 1;
    this.diagnostic = null;
    this.cpu = new CPU(new Uint16Array(this.flash.buffer), 2048);
    if (retained) this.cpu.data.set(retained, 0x100);
    this.cpu.data[0x54] = cause;
    this.targetCycles = 0;
    new AVREEPROM(this.cpu, this.eeprom);
    new AVRTimer(this.cpu, timer0Config);
    new AVRTimer(this.cpu, timer1Config);
    new AVRTimer(this.cpu, timer2Config);
    this.adc = new AVRADC(this.cpu, adcConfig);
    for (const [address, feature] of [[0x4c, "SPI"], [0x4d, "SPI"], [0x4e, "SPI"], [0xb8, "TWI"], [0xb9, "TWI"], [0xba, "TWI"], [0xbb, "TWI"], [0xbc, "TWI"], [0xbd, "TWI"]] as const) {
      this.cpu.readHooks[address] = () => { this.unsupported(feature); return 0; };
      this.cpu.writeHooks[address] = () => { this.unsupported(feature); return true; };
    }
    const adcWrite = this.cpu.writeHooks[0x7a];
    this.cpu.writeHooks[0x7a] = (value, old, address, mask) => {
      if ((value & 0xc0) === 0xc0 && !(this.cpu.data[0x7c] & 0xc0)) { this.unsupported("external AREF"); return true; }
      return adcWrite?.(value, old, address, mask) ?? false;
    };
    const adcRead = this.adc.onADCRead;
    this.adc.onADCRead = input => { if (!(this.cpu.data[0x7c] & 0xc0)) this.unsupported("external AREF"); else adcRead(input); };
    this.ports = { B: new AVRIOPort(this.cpu, portBConfig), C: new AVRIOPort(this.cpu, portCConfig), D: new AVRIOPort(this.cpu, portDConfig) };
    for (const port of Object.values(this.ports)) port.addListener(() => this.onGPIOChange?.());
    const usart = new AVRUSART(this.cpu, usart0Config, UNO_HZ);
    usart.onByteTransmit = (b) => {
      const c = String.fromCharCode(b), buffer = this.serial + c, dropped = Math.max(0, buffer.length - 8000);
      if (dropped) { this.serialStartsLine = /[\r\n]/.test(buffer[dropped - 1]); this.serialOffset += dropped; }
      this.serial = buffer.slice(dropped); this.onSerial?.(c);
    };
  }

  setReset(held: boolean) {
    if (held && !this.resetHeld) { this.resetHeld = true; this.reset(true); }
    this.resetHeld = held;
  }

  /** Runs for the given simulated time, stopping early when the wall-clock budget runs out. */
  run(ms: number, budgetMs = 12): number {
    if (this.resetHeld) return this.cpu.cycles;
    this.targetCycles += UNO_HZ * Math.max(0, ms) / 1000;
    if (!(budgetMs > 0) || this.diagnostic) return this.cpu.cycles;
    const target = Math.floor(this.targetCycles);
    const stop = performance.now() + budgetMs;
    // The clock is read once per batch: reading it per instruction costs more than the instruction itself.
    while (!this.resetHeld && !this.diagnostic && this.cpu.cycles < target && performance.now() < stop) {
      for (let i = 0; i < 2000 && !this.resetHeld && !this.diagnostic && this.cpu.cycles < target; i++) {
        if (this.cpu.progMem[this.cpu.pc] === 0x9588 && (this.cpu.data[0x53] & 1)) { this.unsupported("AVR SLEEP"); break; }
        avrInstruction(this.cpu); this.cpu.tick();
      }
    }
    return this.cpu.cycles;
  }

  pin(name: string): UnoPinState | null {
    const p = UNO_PINS[name];
    if (!p) return null;
    if (this.resetHeld) return "input";
    const s = this.ports[p[0]].pinState(p[1]);
    return s === PinState.High ? "high" : s === PinState.Low ? "low" : s === PinState.InputPullUp ? "pullup" : "input";
  }

  /** Drives an ADC-only input (A6 and A7 on the Nano) to the given voltage. */
  setAnalog(channel: number, volts: number) { if (channel >= 0 && channel < 8) this.adc.channelValues[channel] = volts; }

  private unsupported(feature: string) { this.diagnostic ??= feature; }

  setReferences(avcc: number, aref: number | null) { this.adc.avcc = avcc; this.adc.aref = aref ?? NaN; }

  setInput(name: string, high: boolean, volts = high ? 5 : 0) {
    const p = UNO_PINS[name];
    if (!p) return;
    this.ports[p[0]].setPin(p[1], high);
    if (p[0] === "C") this.adc.channelValues[p[1]] = volts;
  }
}
