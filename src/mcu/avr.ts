import { ADCMuxInputType, AVREEPROM, EEPROMMemoryBackend, AVRADC, avrInstruction, AVRIOPort, AVRSPI, AVRTimer, AVRTWI, AVRUSART, CPU, PinState, type AVRTimerConfig } from "avr8js";
import { UNO, type AvrBoard } from "./avr-boards.ts";
import { Mcu, risingEdge, type I2cBus, type I2cTarget, type McuPinState, type SpiBus } from "./mcu.ts";

export const UNO_HZ = UNO.hz;

/** Reads a memory image of `size` bytes that starts at the address `origin`. */
export function parseHex(text: string, size = UNO.flash, origin = 0): Uint8Array {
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
      for (let i = 0; i < n; i++) { const a = base + addr + i - origin; if (a < 0 || a >= size) throw new Error("The program does not fit in the flash memory"); out[a] = bytes[4 + i]; }
    } else if (type === 1) ended = true;
    else if (type === 2) base = ((bytes[4] << 8) | bytes[5]) * 16;
    else if (type === 4) base = ((bytes[4] << 8) | bytes[5]) * 65536;
  }
  if (records && !ended) throw new Error("HEX file has no EOF");
  if (!records) throw new Error("The HEX file is empty");
  return out;
}

type Interrupt = Parameters<CPU["setInterruptFlag"]>[0];

/** RXCn and UDREn are read-only and follow the data in UDRn. avr8js 0.21.1 clears UDREn when its interrupt runs, RXCn on a write to UCSRnB, and both on a write to UCSRnA. */
function keepSerialFlags(cpu: CPU, usart: AVRUSART, { UCSRA, UCSRB }: AvrBoard["usarts"][number]) {
  const { RXC, UDRE } = usart as unknown as Record<"RXC" | "UDRE", Interrupt>, writeA = cpu.writeHooks[UCSRA], writeB = cpu.writeHooks[UCSRB];
  UDRE.constant = true;
  cpu.writeHooks[UCSRA] = (value, old, address, mask) => { writeA(value, old, address, mask); cpu.data[UCSRA] |= old & 0xfc & ~(value & 0x40); return true; }; // writing one clears TXCn
  cpu.writeHooks[UCSRB] = (value, old, address, mask) => {
    const unread = cpu.data[UCSRA] & 0x80;
    writeB(value, old, address, mask);
    if (!(value & 0x10)) cpu.clearInterrupt(RXC); else if (unread) cpu.setInterruptFlag(RXC); // turning RXENn off drops the byte
    return true;
  };
}

/** Private state of avr8js 0.21.1 that channel C needs. */
interface TimerState extends Record<"OVF" | "OCFA" | "OCFB" | "OCFC", Interrupt> { tcnt: number; divider: number; lastCycle: number; timerMode: number; compC: number; updateCompPin(mode: number, channel: "C", bottom: boolean): void }
const FAST_PWM = 3;

/** avr8js compares channel C, but fast PWM does not set OCnC at BOTTOM and writes to TIFRn and TIMSKn leave its interrupt as it was. */
function completeChannelC(cpu: CPU, timer: AVRTimer, { TIFR, TIMSK }: AVRTimerConfig) {
  const state = timer as unknown as TimerState, { count } = timer, enable = cpu.writeHooks[TIMSK];
  timer.count = (reschedule = true, external = false) => {
    const { tcnt, divider, lastCycle, compC } = state, steps = external ? 1 : divider ? Math.floor((cpu.cycles - lastCycle) / divider) : 0;
    const bottom = compC > 0 && steps > 0 && state.timerMode === FAST_PWM && tcnt + steps > timer.TOP;
    count(reschedule, external);
    if (bottom) state.updateCompPin(compC, "C", true);
  };
  cpu.writeHooks[TIFR] = value => { for (const flag of [state.OVF, state.OCFA, state.OCFB, state.OCFC]) cpu.clearInterruptByFlag(flag, value); return true; };
  cpu.writeHooks[TIMSK] = (value, old, address, mask) => { cpu.updateInterruptEnable(state.OCFC, value); return enable(value, old, address, mask); };
}

const reverseBits = (v: number) => { let r = 0; for (let i = 0; i < 8; i++) r |= ((v >> i) & 1) << (7 - i); return r; };

export class Avr extends Mcu {
  readonly board: AvrBoard;
  cpu!: CPU;
  private ports!: Record<string, AVRIOPort>;
  private adc!: AVRADC;
  readonly eeprom: EEPROMMemoryBackend;
  readonly i2cBuses: [I2cBus];
  readonly spiBuses: [SpiBus];
  private usart!: AVRUSART;
  private readonly flash: Uint8Array;
  private targetCycles = 0;
  get seconds() { return this.cpu.cycles / this.board.hz; }
  get pendingCycles() { return Math.max(0, this.targetCycles - this.cpu.cycles); }
  get speedRatio() { return this.targetCycles ? Math.min(1, this.cpu.cycles / this.targetCycles) : 1; }

  constructor(hex: string, board: AvrBoard) {
    super();
    const { sda, scl, sck, mosi } = board.bus;
    this.i2cBuses = [{ sda, scl, targets: [] }]; this.spiBuses = [{ sck, mosi, receive: null }];
    this.board = board; this.eeprom = new EEPROMMemoryBackend(board.eeprom); this.flash = parseHex(hex, board.flash); this.reset();
  }

  reset(external = false) {
    const { board } = this, [ram, ramEnd] = board.sram;
    const retained = external ? this.cpu?.data.slice(ram) : undefined;
    const cause = external ? (this.cpu?.data[0x54] ?? 0) | 2 : 1;
    this.diagnostic = null;
    this.cpu = new CPU(new Uint16Array(this.flash.buffer), ramEnd + 1 - 0x100); // avr8js adds 0x100 bytes of registers
    if (retained) this.cpu.data.set(retained, ram);
    this.cpu.data[0x54] = cause;
    this.targetCycles = 0;
    new AVREEPROM(this.cpu, this.eeprom, board.eepromRegisters);
    for (const registers of board.timers) { const timer = new AVRTimer(this.cpu, registers); if (registers.OCRC) completeChannelC(this.cpu, timer, registers); }
    this.adc = new AVRADC(this.cpu, board.adc);
    const spi = new AVRSPI(this.cpu, board.spi, board.hz);
    let previous = 0;
    spi.onByte = (value) => {
      const ordered = spi.dataOrder === "lsbFirst" ? reverseBits(value) : value;
      const latched = risingEdge(ordered, previous, 8, spi.spiMode);
      previous = ordered;
      const back = this.spiBuses[0].receive?.(latched) ?? 0xff;
      this.cpu.addClockEvent(() => spi.completeTransfer(back), spi.transferCycles);
    };
    const twi = new AVRTWI(this.cpu, board.twi, board.hz);
    let current: I2cTarget[] = [];
    // ATmega328P §21.5.2: SCL = F_CPU / (16 + 2 × TWBR × prescaler). START takes one clock and each byte takes nine.
    const after = (periods: number, done: () => void) => this.cpu.addClockEvent(done, Math.max(1, Math.round(periods * board.hz / twi.sclFrequency)));
    twi.eventHandler = {
      start: () => { current = []; this.i2cBuses[0].targets.forEach(d => d.start()); after(1, () => twi.completeStart()); },
      stop: () => { this.i2cBuses[0].targets.forEach(d => d.stop()); current = []; twi.completeStop(); }, // the hardware accepts a new START while STOP is on the bus
      connectToSlave: (address, write) => { current = this.i2cBuses[0].targets.filter(d => d.connect(address, write)); const ack = current.length > 0; after(9, () => twi.completeConnect(ack)); },
      writeByte: (value) => { const ack = current.map(d => d.write(value)).some(Boolean); after(9, () => twi.completeWrite(ack)); },
      readByte: () => after(9, () => twi.completeRead(0xff))
    };
    const adcWrite = this.cpu.writeHooks[0x7a];
    this.cpu.writeHooks[0x7a] = (value, old, address, mask) => {
      if ((value & 0xc0) === 0xc0 && !(this.cpu.data[0x7c] & 0xc0)) { this.unsupported("external AREF"); return true; }
      return adcWrite?.(value, old, address, mask) ?? false;
    };
    const adcRead = this.adc.onADCRead;
    this.adc.onADCRead = input => {
      if (!(this.cpu.data[0x7c] & 0xc0)) this.unsupported("external AREF");
      else if (input.type === ADCMuxInputType.Differential) this.unsupported("differential ADC input");
      else adcRead(input);
    };
    for (const { register, mask, feature } of board.refused ?? []) this.cpu.writeHooks[register] = value => { if (value & mask) this.unsupported(feature); };
    this.ports = Object.fromEntries(Object.entries(board.ports).map(([name, registers]) => [name, new AVRIOPort(this.cpu, registers)]));
    for (const port of Object.values(this.ports)) port.addListener(() => this.onGPIOChange?.());
    const [usart] = board.usarts.map(registers => { const usart = new AVRUSART(this.cpu, registers, board.hz); keepSerialFlags(this.cpu, usart, registers); return usart; });
    this.usart = usart;
    this.clearRx();
    usart.onRxComplete = () => this.pumpRx();
    usart.onByteTransmit = b => this.print(b);
  }

  driveSignature(mask: Readonly<Record<string, number>>): string {
    const { data } = this.cpu, { ports } = this.board;
    let signature = this.resetHeld ? "1" : "0";
    for (const name in ports) { const keep = ~(mask[name] ?? 0); signature += `.${data[ports[name].DDR] & keep | (data[ports[name].PORT] & keep) << 8}`; }
    return signature;
  }
  /** USART bytes arrive one configured frame time apart. A disabled receiver drops them. */
  protected pumpRx() { if (this.serialPending && !this.usart.rxBusy && !this.usart.writeByte(this.takeRx())) this.clearRx(); }

  setReset(held: boolean) {
    if (held && !this.resetHeld) { this.resetHeld = true; this.reset(true); }
    this.resetHeld = held;
  }

  /** Wall-clock budget can stop a simulated interval early. */
  run(ms: number, budgetMs = 12): number {
    if (this.resetHeld) return this.cpu.cycles;
    this.targetCycles += this.board.hz * Math.max(0, ms) / 1000;
    if (!(budgetMs > 0) || this.diagnostic) return this.cpu.cycles;
    const target = Math.floor(this.targetCycles);
    const stop = performance.now() + budgetMs;
    // Read the clock in batches to avoid per-instruction overhead.
    while (!this.resetHeld && !this.diagnostic && this.cpu.cycles < target && performance.now() < stop) {
      const batch = this.nextBatch();
      for (let i = 0; i < batch && !this.resetHeld && !this.diagnostic && this.cpu.cycles < target; i++) {
        const { cpu } = this, opcode = cpu.progMem[cpu.pc];
        if (opcode === 0x9588 && (cpu.data[0x53] & 1)) { this.unsupported("AVR SLEEP"); break; }
        avrInstruction(cpu);
        // avr8js 0.21.1 returns to 0 instead of 0x10000: RET and RETI lose the third byte of an address whose lower word is zero.
        if (cpu.pc === 0 && cpu.pc22Bits && (opcode === 0x9508 || opcode === 0x9518)) cpu.pc = cpu.data[cpu.SP - 2] << 16;
        // ATmega328P, "Reset and Interrupt Handling": one instruction runs after RETI before the next interrupt.
        if (opcode === 0x9518) { cpu.data[0x5f] &= 0x7f; cpu.tick(); cpu.data[0x5f] |= 0x80; } else cpu.tick();
      }
      this.sample(this.cpu.pc);
    }
    return this.cpu.cycles;
  }

  pin(name: string): McuPinState | null {
    const p = this.board.pins[name];
    if (!p) return null;
    if (this.resetHeld) return "input";
    const s = this.ports[p[0]].pinState(p[1]);
    return s === PinState.High ? "high" : s === PinState.Low ? "low" : s === PinState.InputPullUp ? "pullup" : "input";
  }

  /** Pin An is ADC channel n. A6 and A7 of the Nano are inputs of the ADC only. */
  setAnalog(channel: number, volts: number) { if (channel >= 0 && channel < this.board.adc.numChannels) this.adc.channelValues[channel] = volts; }

  private unsupported(feature: string) { this.diagnostic ??= feature; }

  setVoltage(name: string, volts: number | null) {
    if (name === "AREF") this.setReferences(5, volts); else this.setAnalog(Number(name.slice(1)), volts ?? 0);
  }

  setReferences(avcc: number, aref: number | null) { this.adc.avcc = avcc; this.adc.aref = aref ?? NaN; }

  setInput(name: string, high: boolean, volts = high ? 5 : 0) {
    const p = this.board.pins[name];
    if (!p) return;
    this.ports[p[0]].setPin(p[1], high);
    if (name[0] === "A") this.setAnalog(Number(name.slice(1)), volts);
  }
}

export class AvrUno extends Avr { constructor(hex: string) { super(hex, UNO); } }
