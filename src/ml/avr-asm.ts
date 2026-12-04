/** Encodings follow the AVR Instruction Set Manual (DS40002198). */

type Item = { words: number; emit: (pc: number, label: (name: string) => number) => number[] };

const reg = (r: number, lo = 0, hi = 31) => { if (!Number.isInteger(r) || r < lo || r > hi) throw new Error(`Register r${r} not allowed`); return r; };
const imm = (k: number, bits: number) => { if (!Number.isInteger(k) || k < 0 || k >= 1 << bits) throw new Error(`Immediate ${k} out of range`); return k; };
const rd = (op: number, d: number, r: number) => op | ((reg(r) & 0x10) << 5) | (reg(d) << 4) | (r & 0x0f);
const one = (op: number, d: number) => op | (reg(d) << 4);

export class AvrAssembler {
  private items: Item[] = [];
  private labels = new Map<string, number>();
  private pc = 0;

  get here() { return this.pc; }
  private push(words: number, emit: Item["emit"]) { this.items.push({ words, emit }); this.pc += words; }
  private word(w: number) { this.push(1, () => [w]); }

  label(name: string) { if (this.labels.has(name)) throw new Error(`Duplicate label ${name}`); this.labels.set(name, this.pc); }

  ldi(d: number, k: number) { reg(d, 16); imm(k, 8); this.word(0xe000 | ((k & 0xf0) << 4) | ((d - 16) << 4) | (k & 0x0f)); }
  cpi(d: number, k: number) { reg(d, 16); imm(k, 8); this.word(0x3000 | ((k & 0xf0) << 4) | ((d - 16) << 4) | (k & 0x0f)); }
  add(d: number, r: number) { this.word(rd(0x0c00, d, r)); }
  adc(d: number, r: number) { this.word(rd(0x1c00, d, r)); }
  sbc(d: number, r: number) { this.word(rd(0x0800, d, r)); }
  cp(d: number, r: number) { this.word(rd(0x1400, d, r)); }
  cpc(d: number, r: number) { this.word(rd(0x0400, d, r)); }
  and(d: number, r: number) { this.word(rd(0x2000, d, r)); }
  or(d: number, r: number) { this.word(rd(0x2800, d, r)); }
  eor(d: number, r: number) { this.word(rd(0x2400, d, r)); }
  mov(d: number, r: number) { this.word(rd(0x2c00, d, r)); }
  mul(d: number, r: number) { this.word(rd(0x9c00, d, r)); }
  mulsu(d: number, r: number) { reg(d, 16, 23); reg(r, 16, 23); this.word(0x0300 | ((d - 16) << 4) | (r - 16)); }
  clr(d: number) { this.eor(d, d); }
  lsl(d: number) { this.add(d, d); }
  tst(d: number) { this.and(d, d); }
  com(d: number) { this.word(one(0x9400, d)); }
  inc(d: number) { this.word(one(0x9403, d)); }
  lsr(d: number) { this.word(one(0x9406, d)); }
  ror(d: number) { this.word(one(0x9407, d)); }
  dec(d: number) { this.word(one(0x940a, d)); }
  lpmZPlus(d: number) { this.word(one(0x9005, d)); }
  ldXPlus(d: number) { this.word(one(0x900d, d)); }
  stYPlus(r: number) { this.word(one(0x9209, r)); }
  lds(d: number, k: number) { imm(k, 16); this.push(2, () => [one(0x9000, d), k]); }
  sts(k: number, r: number) { imm(k, 16); this.push(2, () => [one(0x9200, r), k]); }
  out(a: number, r: number) { imm(a, 6); this.word(0xb800 | ((a & 0x30) << 5) | (reg(r) << 4) | (a & 0x0f)); }
  sbi(a: number, b: number) { imm(a, 5); imm(b, 3); this.word(0x9a00 | (a << 3) | b); }
  cbi(a: number, b: number) { imm(a, 5); imm(b, 3); this.word(0x9800 | (a << 3) | b); }
  sbrc(r: number, b: number) { imm(b, 3); this.word(0xfc00 | (reg(r) << 4) | b); }
  sbrs(r: number, b: number) { imm(b, 3); this.word(0xfe00 | (reg(r) << 4) | b); }
  rjmp(target: string) {
    this.push(1, (pc, label) => { const k = label(target) - pc - 1; if (k < -2048 || k > 2047) throw new Error(`rjmp to ${target} out of range`); return [0xc000 | (k & 0x0fff)]; });
  }
  private branch(base: number, target: string) {
    this.push(1, (pc, label) => { const k = label(target) - pc - 1; if (k < -64 || k > 63) throw new Error(`Branch to ${target} out of range`); return [base | ((k & 0x7f) << 3)]; });
  }
  breq(t: string) { this.branch(0xf001, t); }
  brne(t: string) { this.branch(0xf401, t); }
  brlt(t: string) { this.branch(0xf004, t); }
  brge(t: string) { this.branch(0xf404, t); }

  /** Word address of a label. */
  address(name: string) { const a = this.labels.get(name); if (a === undefined) throw new Error(`Unknown label ${name}`); return a; }

  words(): number[] {
    const out: number[] = [];
    let pc = 0;
    for (const item of this.items) { out.push(...item.emit(pc, n => this.address(n))); pc += item.words; }
    return out;
  }
}

