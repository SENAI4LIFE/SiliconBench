/**
 * SSD1306 128 x 64 OLED controller, I2C interface (Solomon Systech SSD1306 datasheet rev 1.1).
 * Modelled: the command set of section 9 (fundamental, scrolling setup, addressing, hardware
 * configuration, timing and charge pump), the three GDDRAM addressing modes of section 10.1.3,
 * segment remap, COM scan direction, display offset, start line, multiplex ratio, inversion,
 * entire-display-on and display on/off. The I2C framing follows section 8.1.5: a control byte
 * (Co, D/C#) precedes each command or data stream.
 * 4-wire SPI (section 8.1.3): SDIN is shifted in MSB first on each rising SCLK edge while CS# is low, and D/C# is
 * sampled with the eighth bit. RES# low returns the registers to their reset values (section 8.9); GDDRAM is kept.
 * Not modelled: scrolling motion (the setup bytes are accepted and ignored), contrast and
 * pre-charge levels (stored, not rendered as brightness), fade/blink, reads, and 3-wire SPI/8080/6800 modes.
 */
import type { I2cTarget } from "../../mcu/avr.ts";

export const SSD1306_WIDTH = 128;
export const SSD1306_HEIGHT = 64;

/** Bytes that follow each command opcode, from the command table (section 9). */
function argCount(op: number): number {
  if ([0x81, 0x20, 0xa8, 0xd3, 0xd5, 0xd9, 0xda, 0xdb, 0x8d, 0xa3].includes(op)) return 1;
  if (op === 0x21 || op === 0x22) return 2;
  if (op === 0x26 || op === 0x27) return 6;
  if (op === 0x29 || op === 0x2a) return 5;
  return 0;
}

export class Ssd1306 {
  readonly ram = new Uint8Array(SSD1306_WIDTH * 8);
  on = false; invert = false; entireOn = false; contrast = 0x7f;
  mode: 0 | 1 | 2 = 2; // 0 horizontal, 1 vertical, 2 page (reset value)
  colStart = 0; colEnd = 127; pageStart = 0; pageEnd = 7;
  col = 0; page = 0;
  segRemap = false; comReverse = false; offset = 0; startLine = 0; multiplex = 63; chargePump = false;
  /** Bumped on every change that affects the rendered image. */
  revision = 0;
  private pending: number[] = [];
  private need = 0;
  /** RES# (section 8.9): registers back to their reset values; GDDRAM content is not cleared. */
  hardReset() {
    Object.assign(this, { on: false, invert: false, entireOn: false, contrast: 0x7f, mode: 2, colStart: 0, colEnd: 127, pageStart: 0, pageEnd: 7, col: 0, page: 0,
      segRemap: false, comReverse: false, offset: 0, startLine: 0, multiplex: 63, chargePump: false, pending: [], need: 0, addressed: false, control: "control" });
    this.revision++;
  }
  /** One SPI byte with the D/C# level sampled at its eighth bit (1 = display data). */
  spiByte(byte: number, dc: 0 | 1) { if (dc) this.data(byte); else this.command(byte); }
  // I2C transaction state
  private addressed = false;
  private control: "control" | "command" | "data" = "control";
  private continuation = false;

  readonly address: number;
  constructor(address = 0x3c) { this.address = address; }

  /** I2C START or repeated START. */
  start() { this.addressed = false; this.control = "control"; }
  stop() { this.addressed = false; }
  /** Address phase; returns ACK. Reads (R/W# = 1) are not supported and are NACKed. */
  connect(address: number, write: boolean): boolean {
    this.addressed = write && address === this.address;
    this.control = "control";
    return this.addressed;
  }
  /** One byte after the address; returns ACK. */
  write(byte: number): boolean {
    if (!this.addressed) return false;
    if (this.control === "control") {
      this.continuation = (byte & 0x80) === 0;
      this.control = byte & 0x40 ? "data" : "command";
      return true;
    }
    if (this.control === "data") this.data(byte); else this.command(byte);
    if (!this.continuation) this.control = "control";
    return true;
  }

  command(byte: number) {
    if (this.need) {
      this.pending.push(byte);
      if (--this.need === 0) this.apply(this.pending[0], this.pending.slice(1));
      return;
    }
    const n = argCount(byte);
    if (n) { this.pending = [byte]; this.need = n; return; }
    this.apply(byte, []);
  }

  private apply(op: number, a: number[]) {
    const before = this.signature();
    if (op === 0x81) this.contrast = a[0];
    else if (op === 0xa4 || op === 0xa5) this.entireOn = op === 0xa5;
    else if (op === 0xa6 || op === 0xa7) this.invert = op === 0xa7;
    else if (op === 0xae || op === 0xaf) this.on = op === 0xaf;
    else if (op === 0x20) this.mode = Math.min(2, a[0] & 3) as 0 | 1 | 2;
    else if (op === 0x21) { this.colStart = a[0] & 0x7f; this.colEnd = a[1] & 0x7f; this.col = this.colStart; }
    else if (op === 0x22) { this.pageStart = a[0] & 7; this.pageEnd = a[1] & 7; this.page = this.pageStart; }
    else if (op <= 0x0f) this.col = (this.col & 0xf0) | op;
    else if (op <= 0x1f) this.col = ((op & 0x07) << 4) | (this.col & 0x0f);
    else if (op >= 0xb0 && op <= 0xb7) this.page = op & 7;
    else if (op >= 0x40 && op <= 0x7f) this.startLine = op & 0x3f;
    else if (op === 0xa0 || op === 0xa1) this.segRemap = op === 0xa1;
    else if (op === 0xa8) this.multiplex = Math.max(15, a[0] & 0x3f);
    else if (op === 0xc0 || op === 0xc8) this.comReverse = op === 0xc8;
    else if (op === 0xd3) this.offset = a[0] & 0x3f;
    else if (op === 0x8d) this.chargePump = (a[0] & 0x14) === 0x14;
    // 0x26/0x27/0x29/0x2a/0x2e/0x2f/0xa3 scrolling, 0xd5/0xd9/0xda/0xdb timing and pins, 0xe3 NOP: accepted, not rendered.
    if (this.signature() !== before) this.revision++;
  }

  private signature() {
    return [this.on, this.invert, this.entireOn, this.segRemap, this.comReverse, this.offset, this.startLine, this.multiplex, this.chargePump].join();
  }

  data(byte: number) {
    const i = this.page * SSD1306_WIDTH + this.col;
    if (this.ram[i] !== byte) { this.ram[i] = byte; this.revision++; }
    if (this.mode === 2) { this.col = this.col >= 127 ? 0 : this.col + 1; return; }
    if (this.mode === 0) {
      if (this.col < this.colEnd) this.col++;
      else { this.col = this.colStart; this.page = this.page < this.pageEnd ? this.page + 1 : this.pageStart; }
    } else {
      if (this.page < this.pageEnd) this.page++;
      else { this.page = this.pageStart; this.col = this.col < this.colEnd ? this.col + 1 : this.colStart; }
    }
  }

  /** Whether the panel emits light at all: display ON and the charge pump enabled (section 2.1, application note). */
  get lit() { return this.on && this.chargePump; }

  /** Rendered panel, row-major, 1 = pixel lit, after remap, scan direction, offset, start line and multiplex. */
  pixels(): Uint8Array {
    const out = new Uint8Array(SSD1306_WIDTH * SSD1306_HEIGHT);
    if (!this.lit) return out;
    const rows = this.multiplex + 1;
    for (let y = 0; y < SSD1306_HEIGHT; y++) {
      // Modules mount the panel so that SEG127/COM63 face the top-left corner: the Adafruit and U8g2 initialisation
      // (A1h segment remap, C8h COM scan decrement) shows an upright image; A0h/C0h show it rotated by 180 degrees.
      const com = this.comReverse ? y : SSD1306_HEIGHT - 1 - y;
      if (com >= rows) continue;
      const line = (com + this.offset + this.startLine) % 64;
      for (let x = 0; x < SSD1306_WIDTH; x++) {
        const column = this.segRemap ? x : 127 - x;
        let on = this.entireOn || ((this.ram[(line >> 3) * SSD1306_WIDTH + column] >> (line & 7)) & 1) === 1;
        if (this.invert) on = !on;
        out[y * SSD1306_WIDTH + x] = on ? 1 : 0;
      }
    }
    return out;
  }

  /** Compact transport form: 1024 bytes of packed rows (MSB = leftmost pixel), base64. */
  frame(): string {
    const px = this.pixels(), packed = new Uint8Array(px.length / 8);
    for (let i = 0; i < px.length; i++) if (px[i]) packed[i >> 3] |= 0x80 >> (i & 7);
    let s = "";
    for (const b of packed) s += String.fromCharCode(b);
    return btoa(s);
  }
}

/**
 * Bit-level I2C receiver for software (bit-banged) masters, fed with the SCL/SDA levels after each
 * electrical update. START/STOP follow the I2C-bus specification (UM10204) section 3.1.4; data is
 * sampled on SCL rising edges, MSB first, with the ninth clock as the acknowledge slot.
 */
export class I2cBitDecoder {
  private scl: 0 | 1 | null = null;
  private sda: 0 | 1 | null = null;
  private bits = 0; private value = 0; private first = true; private active = false;

  private readonly target: I2cTarget;
  constructor(target: I2cTarget) { this.target = target; }

  sample(scl: 0 | 1 | null, sda: 0 | 1 | null) {
    const pscl = this.scl, psda = this.sda;
    this.scl = scl; this.sda = sda;
    if (scl === null || sda === null || pscl === null || psda === null) return;
    if (scl === 1 && pscl === 1 && psda !== sda) {
      if (sda === 0) { this.active = true; this.first = true; this.bits = 0; this.value = 0; this.target.start(); }
      else { this.active = false; this.target.stop(); }
      return;
    }
    if (!this.active || pscl !== 0 || scl !== 1) return;
    if (this.bits === 8) { this.bits = 0; this.value = 0; return; } // acknowledge clock
    this.value = (this.value << 1) | sda;
    if (++this.bits === 8) {
      if (this.first) { this.first = false; this.target.connect(this.value >> 1, (this.value & 1) === 0); }
      else this.target.write(this.value);
    }
  }
}

/** Bit-level 4-wire SPI receiver for software (shiftOut) masters: SSD1306 datasheet section 8.1.3, figure 8-5. */
export interface SpiTarget { spiByte(byte: number, dc: 0 | 1): void }
export class SpiBitDecoder {
  private sck: 0 | 1 | null = null;
  private bits = 0; private value = 0;
  private readonly dev: SpiTarget;
  constructor(dev: SpiTarget) { this.dev = dev; }
  sample(sck: 0 | 1 | null, mosi: 0 | 1 | null, cs: 0 | 1 | null, dc: 0 | 1 | null) {
    const rising = this.sck === 0 && sck === 1;
    this.sck = sck;
    if (cs !== 0) { this.bits = 0; this.value = 0; return; }
    if (!rising || mosi === null) return;
    this.value = ((this.value << 1) | mosi) & 0xff;
    if (++this.bits === 8) { this.bits = 0; if (dc !== null) this.dev.spiByte(this.value, dc); }
  }
}
