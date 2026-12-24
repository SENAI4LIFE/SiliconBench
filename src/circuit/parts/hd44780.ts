/**
 * HD44780U datasheet (ADE-207-272(Z), rev. 0.0), parallel 4-bit and 8-bit interface, character ROM A00.
 * Execution times are for fOSC = 270 kHz. The 5×10 font (F = 1) is accepted and drawn as 5×8.
 */
import { ROM_A00 } from "./hd44780-rom.ts";

export const LCD_COLUMNS = 16;
export const LCD_ROWS = 2;
const LINE = 40; // DDRAM characters per line in two-line mode
/** Seconds. */
export const LCD_TIMING = { reset: 10e-3, clear: 1.52e-3, other: 37e-6, blink: 0.3792 };

export class Hd44780 {
  readonly ddram = new Uint8Array(2 * LINE).fill(0x20);
  readonly cgram = new Uint8Array(64);
  /** Address counter, shared by DDRAM and CGRAM. */
  address = 0;
  on = false; cursor = false; blink = false;
  increment = true; autoShift = false; shift = 0;
  eightBit = true; twoLines = false;
  revision = 0;
  /** Data bus bits driven during a read, or null while the bus is an input. DB3 to DB0 stay inputs in 4-bit mode. */
  output: { bits: number; mask: number } | null = null;
  private inCgram = false;
  private enable: 0 | 1 | null = null;
  private lowNibble = false; private high = 0; private latch = 0;
  private busy = LCD_TIMING.reset; private elapsed = 0; private last: number | null = null;
  private touched = false;

  get pristine() { return !this.touched; }

  /**
   * Writes latch and reads end on the falling edge of E. `now` is in seconds on the clock of the driving
   * microcontroller. Without one the controller is always ready, because no time base orders the edges.
   */
  sample(e: 0 | 1 | null, rs: 0 | 1, rw: 0 | 1, bus: number, now: number | null) {
    this.touched = true;
    this.tick(now);
    const previous = this.enable;
    this.enable = e;
    if (e === 1 && rw) {
      if (!this.lowNibble) this.latch = rs ? this.read() : (this.busy > 0 ? 0x80 : 0) | this.address;
      this.output = this.eightBit ? { bits: this.latch, mask: 0xff } : { bits: this.lowNibble ? (this.latch << 4) & 0xf0 : this.latch & 0xf0, mask: 0xf0 };
    } else this.output = null;
    if (previous !== 1 || e !== 0) return;
    if (!this.eightBit) {
      this.lowNibble = !this.lowNibble;
      if (this.lowNibble) { this.high = bus & 0xf0; return; }
      bus = this.high | (bus >> 4);
    }
    if (this.busy > 0) return; // only the busy flag can be accessed while an instruction executes
    if (rw) { if (rs) { this.step(); this.run(LCD_TIMING.other); } }
    else if (rs) this.write(bus);
    else this.command(bus);
  }

  /** A clock that restarts (microcontroller reset) keeps the remaining execution time. */
  private tick(now: number | null) {
    if (now === null) { this.busy = 0; this.last = null; return; }
    const passed = this.last === null ? 0 : Math.max(0, now - this.last);
    this.last = now; this.elapsed += passed; this.busy = Math.max(0, this.busy - passed);
  }
  private run(seconds: number) { if (this.last !== null) this.busy = seconds; }

  command(op: number) {
    this.run(op >= 1 && op <= 3 ? LCD_TIMING.clear : LCD_TIMING.other);
    if (op & 0x80) { this.address = op & 0x7f; this.inCgram = false; }
    else if (op & 0x40) { this.address = op & 0x3f; this.inCgram = true; }
    else if (op & 0x20) { this.eightBit = !!(op & 0x10); this.twoLines = !!(op & 0x08); this.lowNibble = false; }
    else if (op & 0x10) { if (op & 0x08) this.scroll(!(op & 0x04)); else this.move(!!(op & 0x04)); }
    else if (op & 0x08) { this.on = !!(op & 4); this.cursor = !!(op & 2); this.blink = !!(op & 1); }
    else if (op & 0x04) { this.increment = !!(op & 2); this.autoShift = !!(op & 1); }
    else if (op) {
      this.address = 0; this.inCgram = false; this.shift = 0;
      if (op === 1) { this.ddram.fill(0x20); this.increment = true; } // clearing keeps S
    }
    this.revision++;
  }

  write(byte: number) {
    this.run(LCD_TIMING.other);
    if (this.inCgram) this.cgram[this.address & 0x3f] = byte;
    else {
      const i = this.index(this.address);
      if (i !== null) this.ddram[i] = byte;
      if (this.autoShift) this.scroll(this.increment);
    }
    this.step();
    this.revision++;
  }

  private read() {
    if (this.inCgram) return this.cgram[this.address & 0x3f];
    const i = this.index(this.address);
    return i === null ? 0x20 : this.ddram[i];
  }

  /** DDRAM is 00h–4Fh with one line, and 00h–27h plus 40h–67h with two. */
  private index(address: number): number | null {
    if (!this.twoLines) return address < 2 * LINE ? address : null;
    const column = address & 0x3f;
    return column < LINE ? (address & 0x40 ? LINE : 0) + column : null;
  }

  private step() { this.move(this.increment); this.revision++; }
  private move(forward: boolean) {
    if (this.inCgram) { this.address = (this.address + (forward ? 1 : -1)) & 0x3f; return; }
    const i = this.index(this.address);
    if (i === null) { this.address = (this.address + (forward ? 1 : -1)) & 0x7f; return; }
    const next = (i + (forward ? 1 : -1) + 2 * LINE) % (2 * LINE);
    this.address = this.twoLines && next >= LINE ? 0x40 + next - LINE : next;
  }
  private scroll(left: boolean) {
    const length = this.twoLines ? LINE : 2 * LINE;
    this.shift = (this.shift + (left ? 1 : -1) + length) % length;
  }

  /** The glass is wired for two lines, so one-line mode leaves the second row undriven. */
  private cell(row: number, column: number): number | null {
    if (!this.twoLines) return row ? null : (column + this.shift) % (2 * LINE);
    return row * LINE + (column + this.shift) % LINE;
  }

  private get blinkPhase() { return this.on && this.blink ? Math.floor(this.elapsed / LCD_TIMING.blink) & 1 : 0; }
  /** Equal keys mean equal dots. */
  get view() { return this.revision * 2 + this.blinkPhase; }

  /** Character codes on the glass, whether or not the display is on. */
  codes(row: number): number[] {
    return Array.from({ length: LCD_COLUMNS }, (_, c) => { const i = this.cell(row, c); return i === null ? 0x20 : this.ddram[i]; });
  }

  /** Eight bytes per character, row by row, top dot row first. Bit 4 is the leftmost dot. */
  dots(): Uint8Array {
    const out = new Uint8Array(LCD_ROWS * LCD_COLUMNS * 8);
    if (!this.on) return out;
    const at = this.inCgram ? null : this.index(this.address);
    for (let row = 0; row < LCD_ROWS; row++) for (let column = 0; column < LCD_COLUMNS; column++) {
      const i = this.cell(row, column); if (i === null) continue;
      const code = this.ddram[i], o = (row * LCD_COLUMNS + column) * 8;
      for (let y = 0; y < 8; y++) out[o + y] = code < 0x10 ? this.cgram[(code & 7) * 8 + y] & 0x1f : code < 0x20 ? 0 : ROM_A00[(code - 0x20) * 8 + y];
      if (i !== at) continue;
      if (this.cursor) out[o + 7] = 0x1f;
      if (this.blinkPhase) out.fill(0x1f, o, o + 8);
    }
    return out;
  }
}
