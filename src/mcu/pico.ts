import { RP2040, USBCDC, type GPIOPin } from "rp2040js";
import { parseHex } from "./avr.ts";
import { PICO, PICO_GPIO } from "./boards.ts";
import { Mcu, risingEdge, type I2cBus, type McuPinState, type SpiBus } from "./mcu.ts";
import { callRom, type RomHost } from "./pico-rom.ts";
import { ChipClock, createChip, FUNCTION, i2cOf, spiBusy, spiMode, spiOf, type ChipHost } from "./rp2040.ts";

const SRAM = 0x20000000, BOOT2 = 0x20041f00, WATCHDOG = 0x40058;
const ON_HEADER = PICO_GPIO.reduce((bits, n) => bits | 1 << n, 0);
const LED = 25, VBUS_SENSE = 24;

/** A program behind real time runs slower instead of catching up later. In nanoseconds. */
const BACKLOG = 50e6;
/** VSYS with USB power: 5 V less the typical drop of the Schottky diode D1. */
const USB_VSYS = 4.7;
/** Output of the temperature sensor at 27 °C. */
const TEMPERATURE = 0.706;

/** CRC-32 of the boot ROM: polynomial 0x04c11db7, most significant bit first, without a final inversion. */
function bootCrc(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) { crc ^= byte << 24; for (let i = 0; i < 8; i++) crc = crc << 1 ^ (crc & 0x80000000 ? 0x04c11db7 : 0); }
  return crc >>> 0;
}
/** Overrides of IO_BANK0: the signal, its inverse, 0 or 1. */
const override = (kind: number, signal: boolean) => kind === 0 ? signal : kind === 1 ? !signal : kind === 3;

export class Pico extends Mcu {
  readonly board = PICO;
  rp!: RP2040;
  private clock!: ChipClock;
  private usb!: USBCDC;
  /** The computer opened the USB serial port. Until then the serial monitor shows UART0, as an adapter on GP0 and GP1 would. */
  private usbOpen = false;
  private readonly image: Uint8Array;
  readonly i2cBuses: I2cBus[] = [0, 1].map(() => ({ sda: [], scl: [], targets: [] }));
  readonly spiBuses: SpiBus[] = [0, 1].map(() => ({ sck: [], mosi: [], receive: null }));
  private readonly lastFrame = [0, 0];
  /** Header pins by state, one bit per GPIO. */
  private high = 0; private low = 0; private up = 0; private down = 0;
  private functions = "";
  private readonly functionOf = new Int8Array(30);
  private changed = false;
  /** The instruction did more than use clock cycles: it changed a pin, took extra time or stopped the processor. */
  private notable = false;
  /** Nanoseconds: before the last restart of the chip, and the end of the requested interval. */
  private past = 0; private target = 0;
  private asked = 0; private done = 0;
  /** Nanoseconds that the current instruction takes beyond its clock cycles. */
  private extra = 0;
  /** The processor stopped for good; the peripherals go on. */
  private locked = false;
  private stopped = false;
  private restart: (() => void) | null = null;
  private readonly analog: Record<string, number | null> = {};
  private uartFree = true;

  constructor(hex: string) {
    super();
    this.image = parseHex(hex, PICO.flash, PICO.origin);
    if (bootCrc(this.image.subarray(0, 252)) !== new DataView(this.image.buffer).getUint32(252, true)) throw new Error("The firmware has no RP2040 boot sector");
    this.boot();
  }

  private readonly host: ChipHost & RomHost = {
    unsupported: feature => { this.diagnostic ??= feature; this.stopped = this.notable = true; },
    restart: () => { const sram = this.rp.sram.slice(); this.notable = true; this.restart = () => this.boot(sram); },
    uartByte: (uart, byte) => { if (uart === 0 && !this.usbOpen && this.rp.gpio[0].functionSelect === FUNCTION.uart) this.print(byte); },
    i2cTargets: bus => this.i2cBuses[bus].targets,
    spiFrame: (bus, value, bits) => {
      const { receive } = this.spiBuses[bus], miso = this.rp.gpio.find(pin => pin.functionSelect === FUNCTION.spi && spiOf(pin.index) === bus && (pin.index & 3) === 0);
      const open = miso?.inputValue ? 2 ** bits - 1 : 0;
      const sampled = risingEdge(value, this.lastFrame[bus], bits, spiMode(this.rp, bus)); this.lastFrame[bus] = value;
      if (!receive) return open;
      if (bits === 8) return receive(sampled);
      if (bits === 16) return receive(sampled >> 8) << 8 | receive(sampled & 0xff);
      this.host.unsupported("SPI frame size"); return open;
    },
    signalsChanged: () => { for (const pin of this.rp.gpio) if (pin.functionSelect === FUNCTION.spi) this.look(pin); },
    spend: (cycles, seconds = 0) => { this.notable = true; this.extra += (cycles / this.rp.clkSys + seconds) * 1e9; },
    usbBoot: () => this.lock("USB boot mode"),
    flash: null as unknown as Uint8Array
  };

  private lock(reason: string) { this.diagnostic ??= reason; this.locked = this.notable = true; }

  /** Power-on without arguments. RUN, the watchdog and a software reset keep the SRAM. */
  private boot(sram?: Uint8Array, runPin = false, watchdog?: { scratch: Uint32Array; reason: number }) {
    this.past += this.clock?.nanos ?? 0;
    this.restart = null; this.locked = false; this.stopped = false; this.diagnostic = null; this.extra = 0; this.usbOpen = false; this.uartFree = true; this.clearRx();
    this.host.flash = this.image;
    const clock = this.clock = new ChipClock(), rp = this.rp = createChip(clock, this.host, runPin), { core } = rp;
    clock.settle = () => this.settle();
    rp.flash.set(this.image); if (sram) rp.sram.set(sram);
    const fault = (source: string) => { if (source === "RP2040" || source === "CortexM0Core") this.lock("hard fault"); };
    rp.logger = { debug() { }, info() { }, warn: fault, error: fault };
    rp.onBreak = code => { if (!callRom(rp, code, this.host)) this.lock("breakpoint"); };
    this.usb = new USBCDC(rp.usbCtrl);
    this.usb.onDeviceConnected = () => { this.usbOpen = true; };
    this.usb.onSerialData = data => { for (const byte of data) this.print(byte); };
    for (const pin of rp.gpio) pin.checkForUpdates = () => this.look(pin);
    this.high = this.low = this.up = this.down = 0; this.functionOf.fill(-1);
    for (const pin of rp.gpio) this.look(pin);
    rp.gpio[VBUS_SENSE].setInputValue(true);
    this.convert();
    const dog = rp.peripherals[WATCHDOG] as unknown as { scratchData: Uint32Array; reason: number; onWatchdogTrigger: () => void };
    dog.onWatchdogTrigger = () => { const kept = rp.sram.slice(), { scratchData: scratch, reason } = dog; this.notable = true; this.restart = () => this.boot(kept, false, { scratch, reason }); };
    if (watchdog) { dog.scratchData.set(watchdog.scratch); dog.reason = watchdog.reason; }
    // The boot ROM continues at an address that the program left for it, or copies the first 256 bytes of the flash to SRAM and starts them.
    const [, , , , magic, check, sp, pc] = dog.scratchData;
    if (watchdog && magic === 0xb007c0d3 && (check ^ pc) >>> 0 === -0xb007c0d3 >>> 0) { dog.scratchData[4] = 0; core.SP = sp; core.PC = pc & ~1; }
    else { rp.sram.set(this.image.subarray(0, 256), BOOT2 - SRAM); core.SP = BOOT2; core.PC = BOOT2; }
    core.LR = 0;
  }

  reset() { this.past = this.target = this.asked = this.done = 0; this.clock.nanos = 0; this.boot(); }
  setReset(held: boolean) {
    if (held && !this.resetHeld) { this.resetHeld = true; this.boot(this.rp.sram.slice(), true); }
    this.resetHeld = held;
  }

  private get nanos() { return this.past + this.clock.nanos; }
  get seconds() { return this.nanos / 1e9; }
  get pendingCycles() { return this.stopped ? 0 : Math.max(0, this.target - this.nanos) * this.rp.clkSys / 1e9; }
  get speedRatio() { return this.asked ? Math.min(1, this.done / this.asked) : 1; }

  run(ms: number, budgetMs = 12) {
    if (this.resetHeld || this.stopped) return;
    const from = this.nanos;
    if (ms > 0) this.target = Math.min(this.target, from + BACKLOG) + ms * 1e6;
    const stop = performance.now() + budgetMs;
    while (budgetMs > 0 && !this.resetHeld && !this.stopped && this.nanos < this.target) {
      this.pumpRx();
      this.batch(this.nextBatch());
      this.sample(this.rp.core.PC >>> 1);
      this.restart?.();
      if (performance.now() >= stop) break;
    }
    this.asked += Math.max(0, ms) * 1e6; this.done += this.nanos - from;
    if (this.asked > 2e9) { this.asked /= 2; this.done /= 2; } // the speed of the last seconds
  }
  private batch(count: number) {
    const { rp, clock } = this, { core } = rp, end = this.target - this.past;
    for (let i = 0; i < count && clock.nanos < end; i++) {
      if (core.waiting || this.locked) {
        if (!this.locked && core.pendingInterrupts & core.enabledInterrupts && core.checkForInterrupts()) core.waiting = false;
        else clock.advance(Math.min(clock.next, end));
      } else {
        const cycles = core.executeInstruction(), to = clock.nanos + cycles * 1e9 / rp.clkSys;
        if (clock.next > to && !this.notable) { clock.nanos = to; continue; }
        clock.advance(to + this.extra); this.extra = 0;
      }
      this.notable = false; this.settle();
      if (this.restart || this.stopped || this.resetHeld) break;
    }
  }
  private settle() { if (this.changed) { this.changed = false; this.onGPIOChange?.(); } }

  /** UART, I²C and SPI pins rest at the idle level of their signal: rp2040js does not draw the signals. */
  private look(pin: GPIOPin) {
    const { rp } = this, n = pin.index, bit = 1 << n, fn = pin.functionSelect, role = n & 3;
    let driven = pin.rawOutputEnable, level = pin.rawOutputValue;
    if (fn === FUNCTION.uart) { driven = role === 0 || role === 3; level = true; }
    else if (fn === FUNCTION.spi) { driven = role !== 0; level = role === 1 ? !spiBusy(rp, spiOf(n)) : role === 2 && spiMode(rp, spiOf(n)) >= 2; }
    driven = override(pin.outputEnableOverride, driven) && !pin.outputDisable; level = override(pin.outputOverride, level);
    if (driven && this.input(pin) !== level) pin.setInputValue(level); // a pin reads its own output
    const keep = pin.pullupEnabled && pin.pulldownEnabled, held = this.input(pin);
    const state = driven ? level ? "high" : "low" : keep ? held ? "up" : "down" : pin.pullupEnabled ? "up" : pin.pulldownEnabled ? "down" : null;
    for (const name of ["high", "low", "up", "down"] as const) {
      const bits = name === state ? this[name] | bit : this[name] & ~bit;
      if (bits !== this[name]) { this[name] = bits; if (ON_HEADER & bit) this.changed = this.notable = true; }
    }
    if (this.functionOf[n] !== fn) { this.functionOf[n] = fn; this.route(); }
  }
  private input(pin: GPIOPin) { return (pin as unknown as { rawInputValue: boolean }).rawInputValue; }
  /** Finds the pins of the serial buses again after the program changed the function of a pin. */
  private route() {
    this.functions = this.functionOf.join(); this.changed = this.notable = true;
    const names = (fn: number, wanted: (n: number) => boolean) => PICO_GPIO.filter(n => this.rp.gpio[n].functionSelect === fn && wanted(n)).map(n => `GP${n}`);
    for (const i of [0, 1]) {
      this.i2cBuses[i].sda = names(FUNCTION.i2c, n => i2cOf(n) === i && !(n & 1)); this.i2cBuses[i].scl = names(FUNCTION.i2c, n => i2cOf(n) === i && !!(n & 1));
      this.spiBuses[i].sck = names(FUNCTION.spi, n => spiOf(n) === i && (n & 3) === 2); this.spiBuses[i].mosi = names(FUNCTION.spi, n => spiOf(n) === i && (n & 3) === 3);
    }
  }

  pin(name: string): McuPinState | null {
    const p = this.board.pins[name]; if (!p) return null;
    const bit = 1 << p[1];
    return this.high & bit ? "high" : this.low & bit ? "low" : this.up & bit ? "pullup" : this.down & bit ? "pulldown" : "input";
  }
  /** The LED on the board is on GP25. */
  get led() { return !!(this.high & 1 << LED); }
  driveSignature(mask: Readonly<Record<string, number>>): string {
    const keep = ~(mask.GP ?? 0);
    return `${this.resetHeld ? 1 : 0}.${this.high & keep}.${this.low & keep}.${this.up & keep}.${this.down & keep}.${this.functions}`;
  }

  setInput(name: string, high: boolean, volts?: number) {
    const p = this.board.pins[name]; if (!p) return;
    const pin = this.rp.gpio[p[1]];
    if (this.input(pin) !== high) { pin.setInputValue(high); if (pin.pullupEnabled && pin.pulldownEnabled) this.look(pin); }
    if (volts !== undefined && this.board.analog.test(name)) this.setVoltage(name, volts);
  }
  setVoltage(name: string, volts: number | null) { if (this.analog[name] !== volts) { this.analog[name] = volts; this.convert(); } }
  /** GP26 to GP28 are the channels 0 to 2, and GP29 measures a third of VSYS. ADC_VREF gets 3.3 V from the board. */
  private convert() {
    const reference = this.analog.ADC_VREF ?? 3.3;
    [this.analog.GP26 ?? 0, this.analog.GP27 ?? 0, this.analog.GP28 ?? 0, (this.analog.VSYS ?? USB_VSYS) / 3, TEMPERATURE].forEach((volts, i) => {
      this.rp.adc.channelValues[i] = Math.max(0, Math.min(4095, Math.floor(4096 * volts / reference)));
    });
  }

  /** Bytes wait until the program opens the USB port or UART0, and reach UART0 one frame time apart. */
  protected pumpRx() {
    if (!this.serialPending) return;
    if (this.usbOpen) { while (this.serialPending && this.usb.txFIFO.itemCount < this.usb.txFIFO.size) this.usb.sendSerialByte(this.takeRx()); return; }
    const uart = this.rp.uart[0];
    if (!this.uartFree || !uart.enabled || !uart.rxEnabled || this.rp.gpio[1].functionSelect !== FUNCTION.uart) return;
    this.uartFree = false; uart.feedByte(this.takeRx());
    this.clock.createAlarm(() => { this.uartFree = true; this.pumpRx(); }).schedule(10e9 / uart.baudRate);
  }
}
