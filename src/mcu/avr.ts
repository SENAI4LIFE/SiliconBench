import { adcConfig, AVREEPROM, EEPROMMemoryBackend, AVRADC, avrInstruction, AVRIOPort, AVRSPI, AVRTimer, AVRTWI, AVRUSART, CPU, PinState, portBConfig, portCConfig, portDConfig, timer0Config, timer1Config, spiConfig, timer2Config, twiConfig, usart0Config } from "avr8js";

export const UNO_HZ = 16_000_000;
const FLASH = 0x8000;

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

const reverseBits = (v: number) => { let r = 0; for (let i = 0; i < 8; i++) r |= ((v >> i) & 1) << (7 - i); return r; };

/** Each I²C phase returns true for ACK. */
export interface I2cTarget { start(): void; stop(): void; connect(address: number, write: boolean): boolean; write(byte: number): boolean }

export type UnoPinState = "high" | "low" | "input" | "pullup";

export const UNO_PINS: Record<string, ["B" | "C" | "D", number]> = (() => {
  const m: Record<string, ["B" | "C" | "D", number]> = {};
  for (let i = 0; i < 8; i++) m[`D${i}`] = ["D", i];
  for (let i = 8; i < 14; i++) m[`D${i}`] = ["B", i - 8];
  for (let i = 0; i < 6; i++) m[`A${i}`] = ["C", i];
  return m;
})();

/** The host serial buffer fits a few seconds of RGB565 video. */
export const SERIAL_QUEUE_LIMIT = 16 << 20;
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
  /** SDA=A4, SCL=A5. An empty bus NACKs all addresses. */
  i2c: I2cTarget[] = [];
  /** D13=SCK, D11=MOSI, D12=MISO. An undriven MISO reads 0xFF. */
  spi: ((latched: number) => number) | null = null;
  private usart!: AVRUSART;
  private rxQueue: Uint8Array[] = []; private rxHead = 0; private rxPending = 0;
  private readonly flash: Uint8Array;
  private targetCycles = 0;
  resetHeld = false;
  /** Program-counter samples (word address → count), taken between instruction batches of varying length. Null disables sampling. */
  profile: Map<number, number> | null = null;
  private sampleSeed = 0x9e3779b9;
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
    // ATmega328P §19 and SSD1306 §8.1.3: rising-edge sampling shifts modes 1 and 2 one bit late.
    const spi = new AVRSPI(this.cpu, spiConfig, UNO_HZ);
    let previous = 0;
    spi.onByte = (value) => {
      const ordered = spi.dataOrder === "lsbFirst" ? reverseBits(value) : value;
      const latched = spi.spiMode === 0 || spi.spiMode === 3 ? ordered : ((previous & 1) << 7) | (ordered >> 1);
      previous = ordered;
      const back = this.spi?.(latched) ?? 0xff;
      this.cpu.addClockEvent(() => spi.completeTransfer(back), spi.transferCycles);
    };
    const twi = new AVRTWI(this.cpu, twiConfig, UNO_HZ);
    let current: I2cTarget[] = [];
    // ATmega328P §21.5.2: SCL = F_CPU / (16 + 2 × TWBR × prescaler). START takes one clock and each byte takes nine.
    const after = (periods: number, done: () => void) => this.cpu.addClockEvent(done, Math.max(1, Math.round(periods * UNO_HZ / twi.sclFrequency)));
    twi.eventHandler = {
      start: () => { current = []; this.i2c.forEach(d => d.start()); after(1, () => twi.completeStart()); },
      stop: () => { this.i2c.forEach(d => d.stop()); current = []; twi.completeStop(); }, // the hardware accepts a new START while STOP is on the bus
      connectToSlave: (address, write) => { current = this.i2c.filter(d => d.connect(address, write)); const ack = current.length > 0; after(9, () => twi.completeConnect(ack)); },
      writeByte: (value) => { const ack = current.map(d => d.write(value)).some(Boolean); after(9, () => twi.completeWrite(ack)); },
      readByte: () => after(9, () => twi.completeRead(0xff))
    };
    const adcWrite = this.cpu.writeHooks[0x7a];
    this.cpu.writeHooks[0x7a] = (value, old, address, mask) => {
      if ((value & 0xc0) === 0xc0 && !(this.cpu.data[0x7c] & 0xc0)) { this.unsupported("external AREF"); return true; }
      return adcWrite?.(value, old, address, mask) ?? false;
    };
    const adcRead = this.adc.onADCRead;
    this.adc.onADCRead = input => { if (!(this.cpu.data[0x7c] & 0xc0)) this.unsupported("external AREF"); else adcRead(input); };
    this.ports = { B: new AVRIOPort(this.cpu, portBConfig), C: new AVRIOPort(this.cpu, portCConfig), D: new AVRIOPort(this.cpu, portDConfig) };
    for (const port of Object.values(this.ports)) port.addListener(() => this.onGPIOChange?.());
    const usart = this.usart = new AVRUSART(this.cpu, usart0Config, UNO_HZ);
    this.rxQueue = []; this.rxHead = 0; this.rxPending = 0;
    usart.onRxComplete = () => this.pumpRx();
    usart.onByteTransmit = (b) => {
      const c = String.fromCharCode(b), buffer = this.serial + c, dropped = Math.max(0, buffer.length - 8000);
      if (dropped) { this.serialStartsLine = /[\r\n]/.test(buffer[dropped - 1]); this.serialOffset += dropped; }
      this.serial = buffer.slice(dropped); this.onSerial?.(c);
    };
  }

  /** USART bytes arrive one configured frame time apart. A disabled receiver drops them. */
  serialWrite(bytes: ArrayLike<number>) {
    const room = Math.max(0, SERIAL_QUEUE_LIMIT - this.rxPending), chunk = Uint8Array.from({ length: Math.min(room, bytes.length) }, (_, i) => bytes[i] & 0xff);
    if (chunk.length) { this.rxQueue.push(chunk); this.rxPending += chunk.length; }
    this.pumpRx();
  }
  get serialPending() { return this.rxPending; }
  /** Equal snapshots imply equal pin drive, including RESET. */
  driveSignature(mask: readonly [number, number, number]): string {
    const d = this.cpu.data;
    return `${this.resetHeld ? 1 : 0}.${(d[0x24] | d[0x25] << 8) & ~(mask[0] | mask[0] << 8)}.${(d[0x27] | d[0x28] << 8) & ~(mask[1] | mask[1] << 8)}.${(d[0x2a] | d[0x2b] << 8) & ~(mask[2] | mask[2] << 8)}`;
  }
  private pumpRx() {
    if (!this.rxPending || this.usart.rxBusy) return;
    const chunk = this.rxQueue[0], byte = chunk[this.rxHead++]; this.rxPending--;
    if (this.rxHead >= chunk.length) { this.rxQueue.shift(); this.rxHead = 0; }
    if (!this.usart.writeByte(byte)) { this.rxQueue = []; this.rxHead = 0; this.rxPending = 0; }
  }

  setReset(held: boolean) {
    if (held && !this.resetHeld) { this.resetHeld = true; this.reset(true); }
    this.resetHeld = held;
  }

  /** Wall-clock budget can stop a simulated interval early. */
  run(ms: number, budgetMs = 12): number {
    if (this.resetHeld) return this.cpu.cycles;
    this.targetCycles += UNO_HZ * Math.max(0, ms) / 1000;
    if (!(budgetMs > 0) || this.diagnostic) return this.cpu.cycles;
    const target = Math.floor(this.targetCycles);
    const stop = performance.now() + budgetMs;
    // Read the clock in batches to avoid per-instruction overhead.
    while (!this.resetHeld && !this.diagnostic && this.cpu.cycles < target && performance.now() < stop) {
      let batch = 2000;
      if (this.profile) { this.sampleSeed = (Math.imul(this.sampleSeed, 1664525) + 1013904223) >>> 0; batch = 500 + (this.sampleSeed >>> 16) % 1001; }
      for (let i = 0; i < batch && !this.resetHeld && !this.diagnostic && this.cpu.cycles < target; i++) {
        if (this.cpu.progMem[this.cpu.pc] === 0x9588 && (this.cpu.data[0x53] & 1)) { this.unsupported("AVR SLEEP"); break; }
        avrInstruction(this.cpu); this.cpu.tick();
      }
      if (this.profile) this.profile.set(this.cpu.pc, (this.profile.get(this.cpu.pc) ?? 0) + 1);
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

  /** Nano ADC-only inputs are A6 and A7. */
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
