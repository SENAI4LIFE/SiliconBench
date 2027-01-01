/** Each I²C phase returns true for ACK. */
export interface I2cTarget { start(): void; stop(): void; connect(address: number, write: boolean): boolean; write(byte: number): boolean }
/** A serial bus of the microcontroller, on the header pins where its program put the signals. An empty I²C bus NACKs all addresses. */
export interface I2cBus { sda: readonly string[]; scl: readonly string[]; targets: I2cTarget[] }
/** An undriven MISO reads ones. */
export interface SpiBus { sck: readonly string[]; mosi: readonly string[]; receive: ((byte: number) => number) | null }

export type McuPinState = "high" | "low" | "input" | "pullup" | "pulldown";

/** A board as the circuit sees it: the clock, and the port and bit behind each header pin. */
export interface McuBoard {
  hz: number;
  /** Bytes of program memory, and its address in the firmware file. */
  flash: number; origin: number;
  pins: Readonly<Record<string, readonly [port: string, bit: number]>>;
  /** Header pin that holds the microcontroller in reset while it is low. */
  reset: string;
  /** Output voltage of a high pin. */
  volts: number;
  /** Header pins whose voltage the microcontroller measures. */
  analog: RegExp;
  /** Highest low and lowest high input voltage, for a net whose voltage is known but not its logic level. Without them it reads low. */
  thresholds?: readonly [low: number, high: number];
}

/** Bits that a receiver latches on the rising edge of SCK (SSD1306 §8.1.3). In the modes 1 and 2 it sees them one bit late. */
export const risingEdge = (value: number, previous: number, bits: number, mode: number) => mode === 0 || mode === 3 ? value : (previous & 1) << bits - 1 | value >> 1;

/** The host serial buffer fits a few seconds of RGB565 video. */
export const SERIAL_QUEUE_LIMIT = 16 << 20;
/** Characters kept for the serial monitor. */
const SERIAL_LOG = 8000;

/** An emulated microcontroller in a circuit. */
export abstract class Mcu {
  abstract readonly board: McuBoard;
  serial = "";
  serialOffset = 0;
  serialStartsLine = true;
  onSerial: ((s: string) => void) | null = null;
  onGPIOChange: (() => void) | null = null;
  resetHeld = false;
  /** Why the program stopped: a feature that is not emulated, or a fault of the program. */
  diagnostic: string | null = null;
  /** Program-counter samples (half of the address → count), taken between instruction batches of varying length. Null disables sampling. */
  profile: Map<number, number> | null = null;
  private sampleSeed = 0x9e3779b9;
  private rxQueue: Uint8Array[] = []; private rxHead = 0; private rxPending = 0;

  abstract readonly i2cBuses: readonly I2cBus[];
  abstract readonly spiBuses: readonly SpiBus[];
  /** Simulated time since the last power-on. */
  abstract get seconds(): number;
  abstract get pendingCycles(): number;
  abstract get speedRatio(): number;
  abstract reset(): void;
  abstract setReset(held: boolean): void;
  /** Runs for simulated milliseconds. A wall-clock budget can end the interval early. */
  abstract run(ms: number, budgetMs?: number): void;
  abstract pin(name: string): McuPinState | null;
  abstract setInput(name: string, high: boolean, volts?: number): void;
  /** Voltage of a header pin, for the analog inputs and references. Null means unknown. */
  abstract setVoltage(name: string, volts: number | null): void;
  /** Equal snapshots imply equal drive, including reset, on the pins outside the mask (bits by port). */
  abstract driveSignature(mask: Readonly<Record<string, number>>): string;
  /** The receiver can take the next byte of serialWrite. */
  protected abstract pumpRx(): void;

  serialWrite(bytes: ArrayLike<number>) {
    const room = Math.max(0, SERIAL_QUEUE_LIMIT - this.rxPending), chunk = Uint8Array.from({ length: Math.min(room, bytes.length) }, (_, i) => bytes[i] & 0xff);
    if (chunk.length) { this.rxQueue.push(chunk); this.rxPending += chunk.length; }
    this.pumpRx();
  }
  get serialPending() { return this.rxPending; }
  protected takeRx(): number {
    const chunk = this.rxQueue[0], byte = chunk[this.rxHead++]; this.rxPending--;
    if (this.rxHead >= chunk.length) { this.rxQueue.shift(); this.rxHead = 0; }
    return byte;
  }
  protected clearRx() { this.rxQueue = []; this.rxHead = 0; this.rxPending = 0; }
  protected print(byte: number) {
    const c = String.fromCharCode(byte), buffer = this.serial + c, dropped = Math.max(0, buffer.length - SERIAL_LOG);
    if (dropped) { this.serialStartsLine = /[\r\n]/.test(buffer[dropped - 1]); this.serialOffset += dropped; }
    this.serial = buffer.slice(dropped); this.onSerial?.(c);
  }
  /** Length of the next instruction batch. A fixed length would sample the same places of a loop. */
  protected nextBatch(): number {
    if (!this.profile) return 2000;
    this.sampleSeed = (Math.imul(this.sampleSeed, 1664525) + 1013904223) >>> 0;
    return 500 + (this.sampleSeed >>> 16) % 1001;
  }
  protected sample(address: number) { this.profile?.set(address, (this.profile.get(address) ?? 0) + 1); }
}
