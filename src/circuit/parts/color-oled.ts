/**
 * Colour OLED controllers in 4-wire SPI (MSB first, latched on the rising SCLK edge, D/C# taken with the eighth bit).
 *
 * SSD1351 (Solomon Systech datasheet rev 1.3): 128 x 128 x 18-bit GDDRAM. Commands 15h/75h set the column and row
 * window, 5Ch starts a RAM write; A0h selects the address increment, column remap, colour order, COM scan, COM split
 * and the colour depth (A[7:6] 00/01 = 65k, two bytes per pixel C4-C0 B5-B3 | B2-B0 A4-A0; 10 = 262k, three bytes of
 * 6 bits). Argument bytes follow the command; drivers send them as data (D/C# high), and command-level arguments are
 * accepted too. A1h start line, A2h offset, A4h-A7h all off / all on / normal / inverse, AEh/AFh, CAh MUX ratio and
 * FDh command lock (16h locks, 12h unlocks) are modelled; timing, contrast and gamma bytes are accepted and stored.
 *
 * SSD1331 (datasheet rev 1.2): 96 x 64 x 16-bit GDDRAM. Every command argument is sent with D/C# low; data with D/C#
 * high goes to GDDRAM inside the 15h/75h window. A0h as above but A[7:6] 00 = 256 colours (one byte C2-C0 B2-B0 A1-A0),
 * 01 = 65k, 10 = 65k format 2 (three bytes). Display modes A4h normal, A5h all on, A6h all off, A7h inverse. The
 * graphic acceleration commands 21h line, 22h rectangle (with 26h fill), 23h copy, 24h dim and 25h clear are modelled.
 *
 * Colour channels: GDDRAM fields C (5 bits), B (6) and A (5) drive the panel's red, green and blue sub-pixels in the
 * order that the Adafruit and ESPHome drivers' initialisation (SSD1351 A0h = 74h, SSD1331 A0h = 72h) shows as RGB;
 * toggling the colour-order bit swaps red and blue, and toggling the column-remap or COM-scan bit mirrors the image,
 * as on the modules. Not modelled: scrolling, grey-scale tables, contrast as brightness, and reads.
 */
export type ColorOledKind = "ssd1351" | "ssd1331";

const ARGS: Record<ColorOledKind, Record<number, number>> = {
  ssd1351: { 0x15: 2, 0x75: 2, 0xa0: 1, 0xa1: 1, 0xa2: 1, 0xab: 1, 0xb1: 1, 0xb2: 3, 0xb3: 1, 0xb4: 3, 0xb5: 1, 0xb6: 1, 0xb8: 63, 0xbb: 1, 0xbe: 1, 0xc1: 3, 0xc7: 1, 0xca: 1, 0xfd: 1, 0x96: 5 },
  ssd1331: { 0x15: 2, 0x75: 2, 0x81: 1, 0x82: 1, 0x83: 1, 0x87: 1, 0x8a: 1, 0x8b: 1, 0x8c: 1, 0xa0: 1, 0xa1: 1, 0xa2: 1, 0xa8: 1, 0xab: 5, 0xad: 1, 0xb0: 1, 0xb1: 1, 0xb3: 1, 0xb8: 32, 0xbb: 1, 0xbe: 1, 0xfd: 1, 0x12: 1,
    0x21: 7, 0x22: 10, 0x23: 6, 0x24: 4, 0x25: 4, 0x26: 1, 0x27: 5 },
};
/** A0h after reset and the value the reference drivers use for an upright, RGB-ordered image. */
const REMAP: Record<ColorOledKind, { reset: number; upright: number }> = { ssd1351: { reset: 0x00, upright: 0x74 }, ssd1331: { reset: 0x40, upright: 0x72 } };

export class ColorOled {
  readonly kind: ColorOledKind;
  readonly width: number;
  readonly height: number;
  /** 16-bit 5-6-5 cells, C in the high bits; 262k writes keep the top bits of each 6-bit field. */
  readonly ram: Uint16Array;
  on = false; mode = 0; remap = 0; startLine = 0; offset = 0; mux = 0; locked = false; fill = false;
  colStart = 0; colEnd = 0; rowStart = 0; rowEnd = 0; col = 0; row = 0;
  revision = 0;
  private op = -1; private args: number[] = []; private need = 0; private writing = false; private part: number[] = [];

  constructor(kind: ColorOledKind) {
    this.kind = kind; [this.width, this.height] = kind === "ssd1351" ? [128, 128] : [96, 64];
    this.ram = new Uint16Array(this.width * this.height);
    this.hardReset();
  }

  /** RES# low: registers to their reset values; GDDRAM content is kept. */
  hardReset() {
    Object.assign(this, { on: false, mode: this.kind === "ssd1351" ? 0xa6 : 0xa4, remap: REMAP[this.kind].reset, startLine: 0, offset: 0, mux: this.height - 1, locked: false, fill: false,
      colStart: 0, colEnd: this.width - 1, rowStart: 0, rowEnd: this.height - 1, col: 0, row: 0, op: -1, args: [], need: 0, writing: false, part: [] });
    this.revision++;
  }

  get lit() { return this.on; }

  spiByte(byte: number, dc: 0 | 1) {
    if (this.need) { this.args.push(byte); if (--this.need === 0) this.apply(this.op, this.args); return; }
    if (dc === 0) { this.command(byte); return; }
    if (this.kind === "ssd1331" || this.writing) this.data(byte);
  }

  private command(op: number) {
    this.writing = false; this.part = [];
    if (this.locked && op !== 0xfd) return;
    const n = ARGS[this.kind][op] ?? 0;
    if (n) { this.op = op; this.args = []; this.need = n; return; }
    this.apply(op, []);
  }

  private apply(op: number, a: number[]) {
    const before = this.signature(), w = this.width - 1, h = this.height - 1;
    if (op === 0x15) { this.colStart = Math.min(a[0] & 0x7f, w); this.colEnd = Math.min(a[1] & 0x7f, w); this.col = this.colStart; }
    else if (op === 0x75) { this.rowStart = Math.min(a[0] & 0x7f, h); this.rowEnd = Math.min(a[1] & 0x7f, h); this.row = this.rowStart; }
    else if (op === 0x5c && this.kind === "ssd1351") { this.writing = true; this.col = this.colStart; this.row = this.rowStart; }
    else if (op === 0xa0) this.remap = a[0];
    else if (op === 0xa1) this.startLine = a[0] & h;
    else if (op === 0xa2) this.offset = a[0] & h;
    else if (op >= 0xa4 && op <= 0xa7) this.mode = op;
    else if (op === 0xae || op === 0xaf) this.on = op === 0xaf;
    else if (op === (this.kind === "ssd1351" ? 0xca : 0xa8)) this.mux = Math.max(15, Math.min(h, a[0] & 0x7f));
    else if (op === 0xfd) { if (this.kind === "ssd1351") { if (a[0] === 0x16) this.locked = true; else if (a[0] === 0x12) this.locked = false; } else this.locked = (a[0] & 4) !== 0; }
    else if (this.kind === "ssd1331") this.accelerate(op, a);
    if (this.signature() !== before) this.revision++;
  }

  /** SSD1331 graphic acceleration (datasheet section 9.2): colour bytes C, B, A with C and A in bits 5:1. */
  private accelerate(op: number, a: number[]) {
    const colour = (c: number, b: number, aa: number) => ((c >> 1) & 31) << 11 | (b & 63) << 5 | ((aa >> 1) & 31);
    const clampX = (x: number) => Math.min(x & 0x7f, this.width - 1), clampY = (y: number) => Math.min(y & 0x3f, this.height - 1);
    const box = () => { const x0 = clampX(a[0]), y0 = clampY(a[1]), x1 = clampX(a[2]), y1 = clampY(a[3]); return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)]; };
    const put = (x: number, y: number, v: number) => { const i = y * this.width + x; if (this.ram[i] !== v) { this.ram[i] = v; this.revision++; } };
    if (op === 0x26) this.fill = (a[0] & 1) === 1;
    else if (op === 0x21) {
      let x0 = clampX(a[0]), y0 = clampY(a[1]); const x1 = clampX(a[2]), y1 = clampY(a[3]), v = colour(a[4], a[5], a[6]);
      const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1; let err = dx + dy;
      for (;;) { put(x0, y0, v); if (x0 === x1 && y0 === y1) break; const e2 = 2 * err; if (e2 >= dy) { err += dy; x0 += sx; } if (e2 <= dx) { err += dx; y0 += sy; } }
    } else if (op === 0x22) {
      const [x0, y0, x1, y1] = box(), line = colour(a[4], a[5], a[6]), inner = colour(a[7], a[8], a[9]);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const edge = x === x0 || x === x1 || y === y0 || y === y1;
        if (edge) put(x, y, line); else if (this.fill) put(x, y, inner);
      }
    } else if (op === 0x23) {
      const [x0, y0, x1, y1] = box(), nx = clampX(a[4]), ny = clampY(a[5]), copy: number[] = [];
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) copy.push(this.ram[y * this.width + x]);
      let k = 0;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++, k++) { const tx = nx + x - x0, ty = ny + y - y0; if (tx < this.width && ty < this.height) put(tx, ty, copy[k]); }
    } else if (op === 0x24 || op === 0x25) {
      const [x0, y0, x1, y1] = box();
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) put(x, y, op === 0x25 ? 0 : (this.ram[y * this.width + x] >> 1) & 0x7bef);
    }
  }

  private data(byte: number) {
    const depth = this.remap >> 6;
    this.part.push(byte);
    let value: number;
    if (this.kind === "ssd1331" && depth === 0) { // 256 colours: C2-C0 B2-B0 A1-A0, expanded as in figure 11
      const c = byte >> 5, b = (byte >> 2) & 7, a = byte & 3;
      value = (c << 2 | c >> 1) << 11 | (b << 3 | b) << 5 | (a << 3 | a << 1 | a >> 1);
    } else if ((this.kind === "ssd1351" && depth >= 2) || (this.kind === "ssd1331" && depth === 2)) {
      if (this.part.length < 3) return;
      const [c, b, a] = this.part; // SSD1351: three 6-bit fields; SSD1331 format 2: C and A in bits 5:1, B in 5:0
      value = (c >> 1 & 31) << 11 | (b & 63) << 5 | (a >> 1 & 31);
    } else {
      if (this.part.length < 2) return;
      value = this.part[0] << 8 | this.part[1];
    }
    this.part = [];
    const i = this.row * this.width + this.col;
    if (this.ram[i] !== value) { this.ram[i] = value; this.revision++; }
    const vertical = (this.remap & 1) === 1;
    if (!vertical) {
      if (this.col < this.colEnd) this.col++; else { this.col = this.colStart; this.row = this.row < this.rowEnd ? this.row + 1 : this.rowStart; }
    } else if (this.row < this.rowEnd) this.row++; else { this.row = this.rowStart; this.col = this.col < this.colEnd ? this.col + 1 : this.colStart; }
  }

  private signature() { return [this.on, this.mode, this.remap, this.startLine, this.offset, this.mux].join(); }

  /** Rendered panel as RGB565 (red in the high bits), row-major, after remap, scan, start line, offset, MUX and display mode. */
  pixels(): Uint16Array {
    const out = new Uint16Array(this.width * this.height);
    if (!this.on) return out;
    const upright = REMAP[this.kind].upright, mirrorX = ((this.remap ^ upright) & 2) !== 0, mirrorY = ((this.remap ^ upright) & 16) !== 0, swap = ((this.remap ^ upright) & 4) !== 0;
    const allOn = 0xa5, allOff = this.kind === "ssd1351" ? 0xa4 : 0xa6;
    if (this.mode === allOff) return out;
    for (let y = 0; y < this.height; y++) {
      const com = mirrorY ? this.height - 1 - y : y;
      if (com > this.mux) continue;
      const line = (com + this.startLine + this.offset) % this.height;
      for (let x = 0; x < this.width; x++) {
        let v = this.mode === allOn ? 0xffff : this.ram[line * this.width + (mirrorX ? this.width - 1 - x : x)];
        if (swap) v = (v & 31) << 11 | (v & 0x07e0) | v >> 11;
        if (this.mode === 0xa7) v ^= 0xffff;
        out[y * this.width + x] = v;
      }
    }
    return out;
  }

  /** Transport form: "rgb565:<width>:<height>:" followed by base64 of the little-endian pixel words. */
  frame(): string {
    const px = this.pixels(), bytes = new Uint8Array(px.buffer);
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `rgb565:${this.width}:${this.height}:${btoa(s)}`;
  }
}
