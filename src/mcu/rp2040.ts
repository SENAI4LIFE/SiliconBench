import { BasePeripheral, FIFO, I2CMode, RP2040, type Peripheral, type RPPIO } from "rp2040js";
import { BOOT_ROM } from "./pico-rom.ts";
import type { I2cTarget } from "./mcu.ts";

/** rp2040js 1.4.4 with what programs of the Pico need and it lacks. Register offsets and bits are those of the RP2040 datasheet. */

/** rp2040js gives a DMA transfer no time, so two channels that start each other would never end. One transfer takes one clock. */
const SHORTEST = 8;

/** Simulated nanoseconds. Alarms run in the order of their times. */
export class ChipClock {
  nanos = 0;
  /** Time of the first alarm. */
  next = Infinity;
  /** Runs after every alarm. */
  settle: () => void = () => { };
  private alarms: { at: number; run: () => void }[] = []; // the first one is at the end
  createAlarm(run: () => void) {
    const alarm = { at: Infinity, run };
    const cancel = () => {
      if (alarm.at === Infinity) return;
      this.alarms.splice(this.alarms.indexOf(alarm), 1); alarm.at = Infinity; this.next = this.alarms.at(-1)?.at ?? Infinity;
    };
    const schedule = (delta: number) => {
      cancel(); alarm.at = this.nanos + (delta > 0 ? delta : SHORTEST);
      let i = this.alarms.length; while (i > 0 && this.alarms[i - 1].at <= alarm.at) i--;
      this.alarms.splice(i, 0, alarm); this.next = this.alarms.at(-1)!.at;
    };
    return { schedule, cancel };
  }
  advance(to: number) {
    while (this.next <= to) {
      const alarm = this.alarms.pop()!;
      this.nanos = Math.max(this.nanos, alarm.at); alarm.at = Infinity; this.next = this.alarms.at(-1)?.at ?? Infinity;
      alarm.run(); this.settle();
    }
    this.nanos = Math.max(this.nanos, to);
  }
}

/** Peripheral functions of a GPIO (FUNCSEL) and the instance that each GPIO reaches. */
export const FUNCTION = { spi: 1, uart: 2, i2c: 3 };
export const spiOf = (gpio: number) => gpio >> 3 & 1, uartOf = (gpio: number) => gpio + 4 >> 3 & 1, i2cOf = (gpio: number) => gpio >> 1 & 1;

/** What the chip needs from its surroundings. */
export interface ChipHost {
  /** The program uses hardware that is not emulated. */
  unsupported(feature: string): void;
  /** The program restarts the chip through the processor. */
  restart(): void;
  uartByte(uart: number, byte: number): void;
  i2cTargets(bus: number): readonly I2cTarget[];
  /** Exchanges one frame. */
  spiFrame(bus: number, value: number, bits: number): number;
  /** The SPI starts or ends a frame, or a signal at rest changed: the pins of these functions need a new look. */
  signalsChanged(): void;
}

type Registers = Record<number, number>;
type Compute = (offset: number, value: number, all: Registers) => number;
/** Registers that keep what the program writes. */
class RegisterFile extends BasePeripheral {
  private readonly values: Registers;
  private readonly compute: Compute;
  constructor(rp: RP2040, name: string, reset: Registers = {}, compute: Compute = (_offset, value) => value) { super(rp, name); this.values = { ...reset }; this.compute = compute; }
  override readUint32(offset: number) { offset &= 0xfff; return this.compute(offset, this.values[offset] ?? 0, this.values); }
  override writeUint32(offset: number, value: number) { this.values[offset] = value; }
}
/** Runs a hook before a register write. True means that the hook took the write. */
function beforeWrite(target: { writeUint32(offset: number, value: number): void }, hook: (offset: number, value: number) => boolean | void) {
  const write = target.writeUint32.bind(target);
  target.writeUint32 = (offset, value) => { if (!hook(offset, value)) write(offset, value); };
}
function afterWrite(target: { writeUint32(offset: number, value: number): void }, hook: (offset: number) => void) {
  const write = target.writeUint32.bind(target);
  target.writeUint32 = (offset, value) => { write(offset, value); hook(offset); };
}
function onRead(target: { readUint32(offset: number): number }, hook: (offset: number) => number | undefined) {
  const read = target.readUint32.bind(target);
  target.readUint32 = offset => hook(offset) ?? read(offset);
}

/** rp2040js runs the state machines from a timer of the host, ignores their clock dividers, runs the disabled ones and does not join their FIFOs. */
function completePio(rp: RP2040, clock: ChipClock, pio: RPPIO) {
  const CTRL = 0, TXF0 = 0x10, SM0 = 0xc8, STRIDE = 0x18, SHIFTCTRL = 8;
  const { machines } = pio, due = machines.map(() => Infinity); // time of the next instruction of each machine
  const period = (i: number) => ((machines[i].clockDivInt || 0x10000) + machines[i].clockDivFrac / 256) * 1e9 / rp.clkSys;
  const ahead: ({ counter: "x" | "y"; period: number } | null)[] = machines.map(() => null);
  /** An instruction "jmp x--" or "jmp y--" that leads to itself is a delay: its iterations run at once. */
  const skipDelay = (i: number, pc: number, period: number) => {
    const machine = machines[i], code = pio.instructions[pc], condition = code >>> 5 & 7, counter = condition === 2 ? "x" : "y";
    if (machine.pc !== pc || code >>> 13 || (code & 31) !== pc || condition !== 2 && condition !== 4 || !machine[counter]) return;
    due[i] += machine[counter] * period; machine[counter] = 0; ahead[i] = { counter, period };
  };
  /** Gives back the iterations that are still to come, before the program changes the machines. */
  const takeBack = () => ahead.forEach((skipped, i) => {
    if (!skipped) return;
    const left = Math.max(0, Math.ceil((due[i] - clock.nanos) / skipped.period) - 1);
    machines[i][skipped.counter] += left; due[i] -= left * skipped.period; ahead[i] = null;
  });
  let running = -1;
  const reschedule = () => { const next = Math.min(...due); if (next < Infinity) alarm.schedule(next - clock.nanos); else alarm.cancel(); };
  const alarm = clock.createAlarm(() => {
    for (let i = 0; i < due.length; i++) if (due[i] <= clock.nanos) {
      const machine = machines[i], { cycles, pc } = machine;
      ahead[i] = null; running = i; machine.step(); running = -1;
      const time = (machine.cycles - cycles) * period(i);
      due[i] = machine.waiting ? Infinity : due[i] + time;
      if (!machine.waiting) skipDelay(i, pc, time);
    }
    pio.checkChangedPins(); reschedule();
  });
  machines.forEach((machine, i) => {
    const check = machine.checkWait.bind(machine);
    machine.checkWait = () => {
      const { waiting, cycles } = machine; check();
      if (waiting && !machine.waiting && running !== i && machine.enabled) { due[i] = clock.nanos + (1 + machine.cycles - cycles) * period(i); reschedule(); }
    };
  });
  pio.run = () => { };
  beforeWrite(pio, (offset, value) => {
    const at = offset - SM0;
    if (offset < TXF0 || offset > TXF0 + 12) takeBack();
    if (at < 0 || at >= 4 * STRIDE || at % STRIDE !== SHIFTCTRL) return;
    const machine = machines[Math.floor(at / STRIDE)] as unknown as { txFIFO: FIFO; rxFIFO: FIFO; shiftCtrl: number; updateDMATx(): void; updateDMARx(): void };
    if (((value ^ machine.shiftCtrl) >>> 30) === 0) return;
    const joinTx = value >>> 30 & 1, joinRx = value >>> 31; // a change of the join bits empties both FIFOs
    machine.txFIFO = new FIFO(joinRx ? 0 : joinTx ? 8 : 4); machine.rxFIFO = new FIFO(joinTx ? 0 : joinRx ? 8 : 4);
    machine.updateDMATx(); machine.updateDMARx();
  });
  afterWrite(pio, offset => {
    if (offset === CTRL) {
      machines.forEach((machine, i) => { if (machine.enabled) machine.checkWait(); due[i] = !machine.enabled || machine.waiting ? Infinity : Math.min(due[i], clock.nanos + period(i)); });
      reschedule();
    }
    pio.checkChangedPins(); // an instruction written to SMn_INSTR runs at once
  });
}

/** rp2040js sends every byte at once: no FIFO, no BUSY flag and no DMA request for received bytes. */
function completeUart(rp: RP2040, clock: ChipClock, index: number, host: ChipHost) {
  const DR = 0, LCR_H = 0x2c, CR = 0x30, TX = 0x20, uart = rp.uart[index], state = uart as unknown as { lineCtrlRegister: number; interruptStatus: number; interruptMask: number; rxFIFO: FIFO };
  const queue: number[] = [];
  let sending = -1;
  const capacity = () => uart.fifosEnabled ? 32 : 1;
  const update = () => {
    rp.setInterrupt(uart.irq, !!(state.interruptStatus & state.interruptMask));
    if (uart.enabled && queue.length < capacity()) rp.dma.setDREQ(uart.dreq.tx); else rp.dma.clearDREQ(uart.dreq.tx);
    if (state.rxFIFO.empty) rp.dma.clearDREQ(uart.dreq.rx); else rp.dma.setDREQ(uart.dreq.rx);
  };
  const next = () => {
    if (sending >= 0 || !queue.length || !uart.enabled || !uart.txEnabled) return;
    sending = queue.shift()!;
    if (queue.length === (uart.fifosEnabled ? 16 : 0)) state.interruptStatus |= TX; // the interrupt reports the passage of the level
    const control = state.lineCtrlRegister; // start, data, parity and stop bits
    done.schedule((6 + (control >> 5 & 3) + (control >> 1 & 1) + (control >> 3 & 1 ? 2 : 1)) * 1e9 / uart.baudRate);
  };
  const done = clock.createAlarm(() => { const byte = sending; sending = -1; host.uartByte(index, byte); next(); update(); });
  uart.checkInterrupts = update;
  Object.defineProperty(uart, "flags", { get: () => (queue.length ? 0 : 0x80) | (state.rxFIFO.full ? 0x40 : 0) | (queue.length >= capacity() ? 0x20 : 0) | (state.rxFIFO.empty ? 0x10 : 0) | (sending >= 0 || queue.length ? 8 : 0) });
  beforeWrite(uart, (offset, value) => {
    if (offset === CR && value & 0xc000) host.unsupported("UART flow control");
    if (offset === LCR_H && uart.fifosEnabled && !(value & 0x10)) queue.length = 0;
    if (offset !== DR) return;
    if (queue.length < capacity()) queue.push(value & 0xff);
    if (queue.length > 16 || !uart.fifosEnabled) state.interruptStatus &= ~TX;
    next(); update();
    return true;
  });
  afterWrite(uart, offset => { if (offset === CR) { next(); update(); } });
}

/** rp2040js has no DMA requests of the I²C, and a program that waits for TX_EMPTY after an address without an answer would never end. */
function completeI2c(rp: RP2040, clock: ChipClock, index: number, host: ChipHost) {
  const TX_EMPTY = 0x10, ENABLE = 0x6c, DREQ = 32 + 2 * index, i2c = rp.i2c[index];
  const state = i2c as unknown as { txFIFO: FIFO; rxFIFO: FIFO; abort(reason: number): void; setInterrupts(mask: number): void; pushRX(value: number): void; nextCommand(): void };
  const request = () => {
    if (i2c.enable & 1 && !state.txFIFO.full) rp.dma.setDREQ(DREQ); else rp.dma.clearDREQ(DREQ);
    if (state.rxFIFO.empty) rp.dma.clearDREQ(DREQ + 1); else rp.dma.setDREQ(DREQ + 1);
  };
  const abort = state.abort.bind(i2c);
  state.abort = reason => { abort(reason); state.setInterrupts(TX_EMPTY); };
  afterWrite(i2c, offset => { if (offset === ENABLE && i2c.enable & 1 && state.txFIFO.empty) state.setInterrupts(TX_EMPTY); request(); });
  const read = i2c.readUint32.bind(i2c);
  i2c.readUint32 = offset => { const value = read(offset); if (offset === 0x10) request(); return value; };
  // START takes one clock of the bus and each byte takes nine.
  let current: I2cTarget[] = [], then: () => void = () => { };
  const wait = clock.createAlarm(() => { then(); request(); });
  const after = (clocks: number, done: () => void) => { then = done; wait.schedule(clocks * (i2c.sclHighPeriod + i2c.sclLowPeriod) * 1e9 / rp.clkSys); };
  i2c.onStart = () => { current = []; for (const target of host.i2cTargets(index)) target.start(); after(1, () => i2c.completeStart()); };
  i2c.onConnect = (address, mode) => { current = host.i2cTargets(index).filter(target => target.connect(address, mode === I2CMode.Write)); after(9, () => i2c.completeConnect(current.length > 0)); };
  i2c.onWriteByte = value => { const ack = current.map(target => target.write(value)).some(Boolean); after(9, () => i2c.completeWrite(ack)); };
  i2c.onReadByte = () => after(9, () => i2c.completeRead(0xff));
  i2c.onStop = () => { for (const target of host.i2cTargets(index)) target.stop(); current = []; after(1, () => i2c.completeStop()); };
}

/** SPI mode 0 to 3. SPO is its bit 1, the level of SCK between frames. rp2040js exchanges the modes 2 and 3. */
export const spiMode = (rp: RP2040, bus: number) => { const { control0 } = rp.spi[bus] as unknown as { control0: number }; return (control0 >> 6 & 1) << 1 | control0 >> 7 & 1; };
export const spiBusy = (rp: RP2040, bus: number) => (rp.spi[bus] as unknown as { busy: boolean }).busy;
function completeSpi(rp: RP2040, clock: ChipClock, index: number, host: ChipHost) {
  const spi = rp.spi[index], state = spi as unknown as { control0: number; control1: number };
  let value = 0;
  const done = clock.createAlarm(() => { const back = host.spiFrame(index, value, spi.dataBits); spi.completeTransmit(back); host.signalsChanged(); });
  spi.onTransmit = frame => {
    if (state.control0 & 0x30) host.unsupported("SPI frame format"); // TI and Microwire
    if (state.control1 & 4) host.unsupported("SPI slave");
    value = frame; done.schedule(spi.dataBits * 1e9 / (spi.clockFrequency || rp.clkPeri)); host.signalsChanged();
  };
  afterWrite(spi, offset => { if (offset === 0) host.signalsChanged(); });
}

/** rp2040js reads the enable bits of all slices as zero, never counts the edges of the B pins, and leaves the DMA request of a wrap on. */
function completePwm(rp: RP2040) {
  const EN = 0xa0, { pwm } = rp;
  onRead(pwm, offset => offset === EN ? pwm.channels.reduce((bits, slice) => bits | (slice.csr & 1) << slice.index, 0) : undefined);
  pwm.gpioOnInput = gpio => { if (!(pwm.gpioDirection >> gpio & 1)) for (const slice of pwm.channels) if (slice.pinB1 === gpio || slice.pinB2 === gpio) slice.gpioBChanged(); };
  const wrap = pwm.channelInterrupt.bind(pwm);
  pwm.channelInterrupt = slice => { wrap(slice); rp.dma.clearDREQ(24 + slice); };
}

/** rp2040js selects wrong channels in round-robin mode. */
function completeAdc(rp: RP2040) {
  const { adc } = rp;
  Object.defineProperty(adc, "activeChannel", { get: () => adc.cs >> 12 & 7, set: (channel: number) => { adc.cs = adc.cs & ~0x7000 | channel << 12; } });
}

/** rp2040js ignores RESETS. A reset of the ADC, an I²C, an SPI or a UART writes the reset values of these registers and empties the FIFOs. */
function completeResets(rp: RP2040) {
  type Values = [offset: number, value: number][];
  const i2c: Values = [[0x6c, 0], [0, 0x65], [0x30, 0x8ff], [0x38, 0], [0x3c, 0]], spi: Values = [[4, 0], [0, 0], [0x10, 0], [0x14, 0], [0x24, 0]];
  const uart: Values = [[0x30, 0x300], [0x2c, 0], [0x24, 0], [0x28, 0], [0x38, 0], [0x44, 0x7ff]], adc: Values = [[0, 0], [8, 0xc00], [0x10, 0], [0x18, 0], [0x1c, 0]];
  const blocks: [bit: number, block: Peripheral, values: Values][] = [
    [0, rp.adc, adc], [3, rp.i2c[0], i2c], [4, rp.i2c[1], i2c], [16, rp.spi[0], spi], [17, rp.spi[1], spi], [22, rp.uart[0], uart], [23, rp.uart[1], uart]];
  const resets = rp.peripherals[0x4000c];
  let held = 0;
  beforeWrite(resets, (offset, value) => {
    if (offset !== 0) return;
    for (const [bit, block, values] of blocks) if ((value & ~held) >>> bit & 1) {
      for (const [at, initial] of values) block.writeUint32(at, initial);
      const { fifo, rxFIFO, txFIFO } = block as { fifo?: FIFO; rxFIFO?: FIFO; txFIFO?: FIFO };
      for (const queue of [fifo, rxFIFO, txFIFO]) queue?.reset();
    }
    held = value;
  });
  onRead(resets, offset => offset === 8 ? ~held & 0x1ffffff : undefined); // RESET_DONE
}

/** rp2040js has no second core and no FIFO between the cores. Core 1 announces itself with a zero after its reset. */
function completeCores(rp: RP2040, host: ChipHost) {
  const FIFO_ST = 0x50, FIFO_WR = 0x54, FIFO_RD = 0x58, FRCE_OFF = 4, PROC1 = 1 << 16;
  const psm = rp.peripherals[0x40010];
  let announced = false;
  onRead(rp.sio, offset => { if (offset === FIFO_ST) return announced ? 3 : 2; if (offset === FIFO_RD) { announced = false; return 0; } return undefined; });
  beforeWrite(rp.sio, offset => { if (offset === FIFO_WR) host.unsupported("second core"); return offset === FIFO_ST || offset === FIFO_WR; });
  beforeWrite(psm, (offset, value) => { if (offset === FRCE_OFF) announced ||= !(value & PROC1) && !!(psm.readUint32(FRCE_OFF) & PROC1); });

  // With interrupts masked by PRIMASK, an interrupt ends WFI but its handler waits. rp2040js runs the handler.
  const { core } = rp, check = core.checkForInterrupts.bind(core);
  core.checkForInterrupts = () => core.waiting && core.PM && !core.pendingNMI ? !!(core.pendingInterrupts & core.enabledInterrupts) || core.pendingPendSV || core.pendingSystick : check();
  beforeWrite(rp.ppb, (offset, value) => { if (offset === 0xd0c && value >>> 16 === 0x05fa && value & 4) { host.restart(); return true; } return undefined; }); // AIRCR, SYSRESETREQ
}

/** Peripherals of the chip that rp2040js leaves out. */
function addPeripherals(rp: RP2040, runPin: boolean) {
  const pads = 1 << 17; // INFROMPAD
  let seed = 0x2545f491;
  const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 31; };
  const add = (key: number, name: string, reset?: Registers, compute?: Compute) => { rp.peripherals[key] = new RegisterFile(rp, name, reset, compute); };
  add(0x14000, "XIP_CTRL", { 0: 3 }, (offset, value) => offset === 8 ? 3 : offset === 4 ? 0 : value); // the cache is always ready
  add(0x40018, "IO_QSPI", {}, (offset, value) => offset < 0x30 && !(offset & 4) ? pads : value);
  add(0x40060, "ROSC", { 0: 0xfabaa0, 0x10: 0xaa0 }, (offset, value, all) => offset === 0x18 ? all[0] >>> 12 === 0xd1e ? 0 : 0x80001000 : offset === 0x1c ? random() : value);
  add(0x40064, "VREG_AND_CHIP_RESET", { 0: 0xb1, 4: 0x91 }, (offset, value) => offset === 0 ? value | 0x1000 : offset === 8 ? (runPin ? 1 << 16 : 1 << 8) : value);
}

const REFUSED: readonly [peripheral: number, offset: number, mask: number, feature: string][] = [
  [0x4005c, 0x10, 1 << 28, "RTC alarm"],
  [0x40024, 0x08, 0xffffffff, "dormant mode"],
  [0x40060, 0x0c, 0xffffffff, "dormant mode"]
];

/** A chip after its reset, at the first instruction of the boot ROM. */
export function createChip(clock: ChipClock, host: ChipHost, runPin = false): RP2040 {
  const rp = new RP2040(clock);
  addPeripherals(rp, runPin);
  for (const [key, offset, mask, feature] of REFUSED) beforeWrite(rp.peripherals[key] as Peripheral, (at, value) => { if (at === offset && value & mask) host.unsupported(feature); });
  for (const pin of [...rp.gpio, ...rp.qspi]) { pin.padValue = 0x56; pin.irqStatus = 1; } // rp2040js leaves the input buffers off; a pin starts low
  rp.qspi[1].setInputValue(true); // BOOTSEL is not pressed
  for (const pio of rp.pio) completePio(rp, clock, pio);
  for (const i of [0, 1]) { completeUart(rp, clock, i, host); completeI2c(rp, clock, i, host); completeSpi(rp, clock, i, host); }
  completePwm(rp); completeAdc(rp); completeResets(rp); completeCores(rp, host);
  const find = rp.findPeripheral.bind(rp); // rp2040js looks for a peripheral at every write to the SRAM
  rp.findPeripheral = address => address >>> 28 === 2 ? undefined! : find(address);
  rp.bootrom.set(BOOT_ROM);
  return rp;
}
