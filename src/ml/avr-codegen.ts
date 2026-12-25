import { UNO_PINS } from "../mcu/avr-boards.ts";
import { toIntelHex } from "../hw/stk500.ts";
import { AvrAssembler } from "./avr-asm.ts";
import type { EmbeddedModel, QuantModel } from "./model.ts";

/** ATmega328P register map (datasheet §36) and Arduino UNO resources. */
const IO = { B: 0x03, C: 0x06, D: 0x09 } as const;
const SPL = 0x3d, SPH = 0x3e, ADCH = 0x79, ADCSRA = 0x7a, ADMUX = 0x7c, UCSR0A = 0xc0, UCSR0B = 0xc1, UCSR0C = 0xc2, UBRR0L = 0xc4, UBRR0H = 0xc5, UDR0 = 0xc6;
/** Application area below the 2 KiB boot section reserved by the UNO fuses (BOOTSZ, datasheet §27.8). */
export const FLASH_BYTES = 0x7800;
export const SRAM_START = 0x100, SRAM_END = 0x8ff;
/** 115 200 Bd with U2X0 and UBRR0 = 16 at 16 MHz (datasheet table 20-7, error 2.1 %). */
export const SERIAL_BAUD = 115200;
/** ADEN with a /128 prescaler keeps the ADC clock at 125 kHz (datasheet §24.4). */
const ADC_ENABLE = 0x87, ADC_START = 0xc7;

/** Word-address ranges of the generated code: setup, ADC reads, each layer and the class outputs. */
export interface CodeRegion { kind: "setup" | "inputs" | "layer" | "classes"; index: number; start: number; end: number }
export interface AvrImage { regions: CodeRegion[]; hex: string; bytes: Uint8Array; codeBytes: number; flashBytes: number; sramBytes: number; loop: number; inferStart: number; classRegister: number; inferEnd: number; buffers: { input: number; scores: number } }

const port = (pin: string) => { const p = UNO_PINS[pin]; if (!p) throw new Error(`Unknown pin ${pin}`); return { ddr: IO[p[0]] + 1, port: IO[p[0]] + 2, bit: p[1] }; };

/** Weight tables, labels and a code allowance; used to reject oversize models before calibration work. */
export function estimateFlash(model: EmbeddedModel): number {
  return 1024 + model.layers.reduce((s, l) => s + l.weights.length * (4 + l.weights[0].length), 0) + model.classes.reduce((s, c) => s + c.label.length + 3, 0);
}

/** Registers: r2 zero, r3 sign, r8–r13 product or best score, r16–r17 operands, r18 inner count, r19 outer count, r20–r23 accumulator, r24 class, r25 index or multiplier high, X input, Y output, Z flash. */
export function generateAvr(q: QuantModel): AvrImage {
  const { model, layers } = q, a = new AvrAssembler(), fixups: { index: number; table?: number; label?: number }[] = [];
  const preflight = estimateFlash(q.model);
  if (preflight > FLASH_BYTES) throw new Error(`Model needs about ${preflight} bytes of flash; ${FLASH_BYTES} are available below the bootloader`);
  const width = Math.max(model.inputs.length, ...layers.map(l => l.outputs));
  const bufA = SRAM_START, bufB = bufA + width, scores = bufB + width, sramBytes = scores + 4 * layers.at(-1)!.outputs - SRAM_START;
  const outputs = [...model.classes.flatMap(c => c.pin ? [c.pin] : []), ...(model.busyPin ? [model.busyPin] : [])];
  const pointer = (lo: number, hi: number, address: number) => { a.ldi(lo, address & 0xff); a.ldi(hi, address >> 8); };
  const loopBack = (counter: number, target: string, end: string) => { a.dec(counter); a.breq(end); a.rjmp(target); a.label(end); };

  a.clr(2);
  a.ldi(16, SRAM_END >> 8); a.out(SPH, 16); a.ldi(16, SRAM_END & 0xff); a.out(SPL, 16);
  for (const pin of outputs) { const p = port(pin); a.sbi(p.ddr, p.bit); }
  a.ldi(16, 0x02); a.sts(UCSR0A, 16); a.sts(UBRR0H, 2); a.ldi(16, 16); a.sts(UBRR0L, 16);
  a.ldi(16, 0x08); a.sts(UCSR0B, 16); a.ldi(16, 0x06); a.sts(UCSR0C, 16);
  a.ldi(16, ADC_ENABLE); a.sts(ADCSRA, 16);

  a.label("loop");
  const busy = model.busyPin ? port(model.busyPin) : null;
  if (busy) a.sbi(busy.port, busy.bit);
  pointer(28, 29, bufA);
  model.inputs.forEach((input, k) => {
    a.ldi(16, 0x60 | Number(input.pin.slice(1))); a.sts(ADMUX, 16);
    a.ldi(16, ADC_START); a.sts(ADCSRA, 16);
    a.label(`adc${k}`); a.lds(16, ADCSRA); a.sbrc(16, 6); a.rjmp(`adc${k}`);
    a.lds(16, ADCH); a.stYPlus(16);
  });
  a.label("inferStart");

  const tables: number[][] = [];
  layers.forEach((l, k) => {
    const input = k % 2 ? bufB : bufA, output = l.relu ? (k % 2 ? bufA : bufB) : scores, n = `L${k}`;
    a.label(`${n}start`);
    const data: number[] = [];
    for (let j = 0; j < l.outputs; j++) {
      const b = l.bias[j];
      data.push(b & 0xff, (b >> 8) & 0xff, (b >> 16) & 0xff, (b >>> 24) & 0xff);
      for (let i = 0; i < l.inputs; i++) data.push(l.weights[j * l.inputs + i] & 0xff);
    }
    tables.push(data);
    a.ldi(30, 0); a.ldi(31, 0); fixups.push({ index: a.here - 2, table: tables.length - 1 });
    pointer(28, 29, output);
    a.ldi(19, l.outputs);
    if (!l.relu) { a.ldi(24, 0); a.ldi(25, 0); a.clr(8); a.clr(9); a.clr(10); a.ldi(16, 0x80); a.mov(11, 16); }
    a.label(`${n}neuron`);
    for (let r = 20; r <= 23; r++) a.lpmZPlus(r);
    pointer(26, 27, input);
    a.ldi(18, l.inputs);
    a.label(`${n}inner`);
    a.lpmZPlus(16); a.ldXPlus(17); a.mulsu(16, 17);
    a.mov(3, 1); a.lsl(3); a.sbc(3, 3);
    a.add(20, 0); a.adc(21, 1); a.adc(22, 3); a.adc(23, 3);
    a.dec(18); a.brne(`${n}inner`);
    if (l.relu) {
      a.sbrc(23, 7); a.rjmp(`${n}zero`);
      a.ldi(24, l.multiplier & 0xff); a.ldi(25, l.multiplier >> 8);
      for (let r = 8; r <= 13; r++) a.clr(r);
      for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) {
        const p = 8 + i + j;
        a.mul(20 + i, 24 + j); a.add(p, 0); a.adc(p + 1, 1);
        for (let c = p + 2; c <= 13; c++) a.adc(c, 2);
      }
      const bit = l.shift - 1, at = 8 + (bit >> 3);
      a.ldi(16, 1 << (bit & 7)); a.add(at, 16);
      for (let c = at + 1; c <= 13; c++) a.adc(c, 2);
      a.ldi(18, l.shift);
      a.label(`${n}shift`);
      a.lsr(13); for (let r = 12; r >= 8; r--) a.ror(r);
      a.dec(18); a.brne(`${n}shift`);
      a.mov(16, 9); for (let r = 10; r <= 13; r++) a.or(16, r);
      a.breq(`${n}fits`);
      a.ldi(16, 0xff); a.rjmp(`${n}store`);
      a.label(`${n}fits`); a.mov(16, 8); a.rjmp(`${n}store`);
      a.label(`${n}zero`); a.clr(16);
      a.label(`${n}store`); a.stYPlus(16);
    } else {
      for (let r = 20; r <= 23; r++) a.stYPlus(r);
      a.cp(8, 20); a.cpc(9, 21); a.cpc(10, 22); a.cpc(11, 23); a.brge(`${n}keep`);
      a.mov(8, 20); a.mov(9, 21); a.mov(10, 22); a.mov(11, 23); a.mov(24, 25);
      a.label(`${n}keep`); a.inc(25);
    }
    loopBack(19, `${n}neuron`, `${n}done`);
  });
  a.label("inferEnd");

  model.classes.forEach((c, j) => {
    if (!c.pin) return;
    const p = port(c.pin);
    a.cpi(24, j); a.brne(`off${j}`); a.sbi(p.port, p.bit); a.rjmp(`pin${j}`);
    a.label(`off${j}`); a.cbi(p.port, p.bit); a.label(`pin${j}`);
  });
  if (busy) a.cbi(busy.port, busy.bit);
  const labels = model.classes.map(c => [...c.label, "\r", "\n"].map(ch => ch.charCodeAt(0)).concat(0));
  model.classes.forEach((_, j) => {
    a.cpi(24, j); a.brne(`name${j}`);
    a.ldi(30, 0); a.ldi(31, 0); fixups.push({ index: a.here - 2, label: j });
    a.rjmp("print"); a.label(`name${j}`);
  });
  a.rjmp("loop");
  a.label("print");
  a.lpmZPlus(16); a.tst(16); a.breq("printed");
  a.label("udre"); a.lds(17, UCSR0A); a.sbrs(17, 5); a.rjmp("udre");
  a.sts(UDR0, 16); a.rjmp("print");
  a.label("printed"); a.rjmp("loop");

  const code = a.words(), codeBytes = code.length * 2, at0 = (name: string) => a.address(name);
  const regions: CodeRegion[] = [
    { kind: "setup", index: 0, start: 0, end: at0("loop") }, { kind: "inputs", index: 0, start: at0("loop"), end: at0("inferStart") },
    ...layers.map((_, k): CodeRegion => ({ kind: "layer", index: k, start: at0(`L${k}start`), end: k + 1 < layers.length ? at0(`L${k + 1}start`) : at0("inferEnd") })),
    { kind: "classes", index: 0, start: at0("inferEnd"), end: code.length }
  ];
  const blobs = [...tables, ...labels], offsets: number[] = [];
  let at = codeBytes;
  for (const b of blobs) { offsets.push(at); at += b.length; }
  if (at > FLASH_BYTES) throw new Error(`Model needs ${at} bytes of flash; ${FLASH_BYTES} are available below the bootloader`);
  if (SRAM_START + sramBytes > SRAM_END - 32) throw new Error("Model activations do not fit in SRAM");
  for (const f of fixups) {
    const address = offsets[f.table ?? tables.length + f.label!];
    code[f.index] = 0xe000 | ((address & 0xf0) << 4) | ((30 - 16) << 4) | (address & 0x0f);
    code[f.index + 1] = 0xe000 | (((address >> 8) & 0xf0) << 4) | ((31 - 16) << 4) | ((address >> 8) & 0x0f);
  }
  const bytes = new Uint8Array(at);
  code.forEach((w, i) => { bytes[2 * i] = w & 0xff; bytes[2 * i + 1] = w >> 8; });
  blobs.forEach((b, i) => bytes.set(b, offsets[i]));
  return { regions, hex: toIntelHex(bytes, bytes.length), bytes, codeBytes, flashBytes: at, sramBytes, loop: a.address("loop"), inferStart: a.address("inferStart"), classRegister: 24, inferEnd: a.address("inferEnd"), buffers: { input: bufA, scores } };
}
