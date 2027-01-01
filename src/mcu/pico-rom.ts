import type { RP2040 } from "rp2040js";
import { PICO } from "./boards.ts";

/**
 * Boot ROM of the RP2040, written for the emulator from the interface in section 2.8 of the RP2040 datasheet. The ROM of Raspberry Pi
 * cannot be shipped with an emulator: its floating-point routines are licensed for use on an RP2040 only. Each entry of the function
 * tables leads to an undefined instruction, and the emulator runs the function when the program reaches it.
 */
const ROM_BYTES = 0x4000, CODE = 0x200, VERSION = 3; // Version 3 is the ROM of the RP2040 B2.
const SRAM = 0x20000000, { flash: FLASH_SIZE, origin: FLASH } = PICO;

/** Typical times of the W25Q16JV, in seconds: 4 KB sector erase and 256-byte page program. */
const SECTOR_ERASE = 0.045, PAGE_PROGRAM = 0.0004;

const view = new DataView(new ArrayBuffer(8));
// The library has no subnormal numbers and no NaN: it takes them as zero and as infinity.
const plain = (v: number, least: number, negative = v < 0 || Object.is(v, -0)) => Number.isNaN(v) ? (negative ? -Infinity : Infinity) : Math.abs(v) < least ? (negative ? -0 : 0) : v;
const LEAST_FLOAT = 2 ** -126, LEAST_DOUBLE = 2 ** -1022;
const float = (bits: number) => { view.setUint32(0, bits); return plain(view.getFloat32(0), LEAST_FLOAT, bits >>> 31 === 1); };
const floatBits = (v: number) => { view.setFloat32(0, plain(Math.fround(v), LEAST_FLOAT)); return view.getUint32(0); };
const double = (lo: number, hi: number) => { view.setUint32(0, hi); view.setUint32(4, lo); return plain(view.getFloat64(0), LEAST_DOUBLE, hi >>> 31 === 1); };
const long = (lo: number, hi: number, signed: boolean) => { view.setUint32(0, hi); view.setUint32(4, lo); return signed ? view.getBigInt64(0) : view.getBigUint64(0); };

/** Exact ratio of an integer and a power of two, rounded to nearest, ties to even. */
function scaled(value: bigint, n: number, bits: 24 | 53): number {
  const negative = value < 0n; let m = negative ? -value : value, e = 0;
  const extra = m.toString(2).length - bits;
  if (extra > 0) {
    const half = 1n << BigInt(extra - 1), rest = m & ((half << 1n) - 1n);
    m >>= BigInt(extra); e = extra;
    if (rest > half || rest === half && m & 1n) m++;
  }
  return (negative ? -1 : 1) * Number(m) * 2 ** (e - n);
}
/** Rounds toward −∞ and limits the result to the range of the integer. */
function integer(v: number, n: number, bits: 32 | 64, signed: boolean): bigint {
  const min = signed ? -(1n << BigInt(bits - 1)) : 0n, max = (1n << BigInt(signed ? bits - 1 : bits)) - 1n;
  const x = Math.floor(v * 2 ** n);
  if (!Number.isFinite(x)) return x < 0 ? min : max;
  const whole = BigInt(x);
  return whole < min ? min : whole > max ? max : whole;
}

export interface RomHost {
  /** Time that the function takes, in clock cycles and in seconds. */
  spend(cycles: number, seconds?: number): void;
  /** The program asked for the USB boot mode. */
  usbBoot(): void;
  /** Flash content that outlives a reset. */
  flash: Uint8Array;
}
type Registers = Uint32Array;
type Call = (r: Registers, rp: RP2040, host: RomHost) => void;
/** Cycles are averages over random arguments, without the call, counted on the ROM of the chip. */
type Entry = [cycles: number, run: Call];

const setDouble = (r: Registers, v: number, at = 0) => { view.setFloat64(0, plain(v, LEAST_DOUBLE)); r[at] = view.getUint32(4); r[at + 1] = view.getUint32(0); };
const setLong = (r: Registers, v: bigint) => { r[0] = Number(v & 0xffffffffn); r[1] = Number(v >> 32n & 0xffffffffn); };
const order = (a: number, b: number) => a < b ? -1 : a > b ? 1 : 0;
/** The flags compare the order with zero. */
const flags = (rp: RP2040, a: number, b: number) => { const { core } = rp; core.N = a < b; core.Z = a === b; core.C = true; core.V = false; };
const log = (v: number) => v <= 0 ? -Infinity : Math.log(v);
const root = (v: number) => v < 0 ? -Infinity : Math.sqrt(v);

const f1 = (cycles: number, f: (a: number) => number): Entry => [cycles, r => { r[0] = floatBits(f(float(r[0]))); }];
const f2 = (cycles: number, f: (a: number, b: number) => number): Entry => [cycles, r => { r[0] = floatBits(f(float(r[0]), float(r[1]))); }];
const d1 = (cycles: number, f: (a: number) => number): Entry => [cycles, r => setDouble(r, f(double(r[0], r[1])))];
const d2 = (cycles: number, f: (a: number, b: number) => number): Entry => [cycles, r => setDouble(r, f(double(r[0], r[1]), double(r[2], r[3])))];
/** Conversions take the position of the binary point after the number. */
const fTo = (cycles: number, bits: 32 | 64, signed: boolean, fixed: boolean): Entry => [cycles, r => { const v = integer(float(r[0]), fixed ? r[1] | 0 : 0, bits, signed); if (bits === 64) setLong(r, v); else r[0] = Number(v); }];
const dTo = (cycles: number, bits: 32 | 64, signed: boolean, fixed: boolean): Entry => [cycles, r => { const v = integer(double(r[0], r[1]), fixed ? r[2] | 0 : 0, bits, signed); if (bits === 64) setLong(r, v); else r[0] = Number(v); }];
const fFrom = (cycles: number, bits: 32 | 64, signed: boolean, fixed: boolean): Entry => [cycles, r => {
  r[0] = floatBits(scaled(bits === 64 ? long(r[0], r[1], signed) : BigInt(signed ? r[0] | 0 : r[0]), fixed ? r[bits / 32] | 0 : 0, 24));
}];
const dFrom = (cycles: number, bits: 32 | 64, signed: boolean, fixed: boolean): Entry => [cycles, r => {
  setDouble(r, scaled(bits === 64 ? long(r[0], r[1], signed) : BigInt(signed ? r[0] | 0 : r[0]), fixed ? r[bits / 32] | 0 : 0, 53));
}];

/** Tables "SF" and "SD" have the same 32 functions, for float and for double. */
const SOFT_FLOAT: Entry[] = [
  f2(69, (a, b) => a + b), f2(72, (a, b) => a - b), f2(55, (a, b) => a * b), f2(68, (a, b) => a / b),
  [13, r => { r[0] = order(float(r[0]), float(r[1])); }], [14, (r, rp) => flags(rp, float(r[0]), float(r[1]))], f1(63, root),
  fTo(38, 32, true, false), fTo(37, 32, true, true), fTo(34, 32, false, false), fTo(33, 32, false, true),
  fFrom(119, 32, true, false), fFrom(121, 32, true, true), fFrom(123, 32, false, false), fFrom(120, 32, false, true),
  f1(582, Math.cos), f1(573, Math.sin), f1(647, Math.tan), [590, r => { const v = float(r[0]); r[0] = floatBits(Math.sin(v)); r[1] = floatBits(Math.cos(v)); }],
  f1(519, Math.exp), f1(782, log), [25, r => { r[0] = order(float(r[0]), float(r[1])); }], f2(648, Math.atan2),
  fFrom(87, 64, true, false), fFrom(84, 64, true, true), fFrom(90, 64, false, false), fFrom(87, 64, false, true),
  fTo(50, 64, true, false), fTo(49, 64, true, true), fTo(23, 64, false, false), fTo(24, 64, false, true),
  [15, r => setDouble(r, float(r[0]))]
];
const SOFT_DOUBLE: Entry[] = [
  d2(87, (a, b) => a + b), d2(93, (a, b) => a - b), d2(154, (a, b) => a * b), d2(182, (a, b) => a / b),
  [25, r => { r[0] = order(double(r[0], r[1]), double(r[2], r[3])); }], [25, (r, rp) => flags(rp, double(r[0], r[1]), double(r[2], r[3]))], d1(168, root),
  dTo(69, 32, true, false), dTo(68, 32, true, true), dTo(39, 32, false, false), dTo(36, 32, false, true),
  dFrom(91, 32, true, false), dFrom(86, 32, true, true), dFrom(87, 32, false, false), dFrom(82, 32, false, true),
  d1(1607, Math.cos), d1(1612, Math.sin), d1(1881, Math.tan), [1640, r => { const v = double(r[0], r[1]); setDouble(r, Math.sin(v)); setDouble(r, Math.cos(v), 2); }],
  d1(795, Math.exp), d1(902, log), [37, r => { r[0] = order(double(r[0], r[1]), double(r[2], r[3])); }], d2(2160, Math.atan2),
  dFrom(84, 64, true, false), dFrom(83, 64, true, true), dFrom(82, 64, false, false), dFrom(82, 64, false, true),
  dTo(60, 64, true, false), dTo(59, 64, true, true), dTo(30, 64, false, false), dTo(29, 64, false, true),
  [24, r => { r[0] = floatBits(double(r[0], r[1])); }]
];

/** The part of a memory range that lies in SRAM, or null. */
const inSram = (rp: RP2040, at: number, n: number) => at >= SRAM && at + n <= SRAM + rp.sram.length ? at - SRAM : null;
function fill(r: Registers, rp: RP2040, host: RomHost) {
  const [to, value, n] = r, at = inSram(rp, to, n);
  host.spend(n / 2);
  if (at !== null) rp.sram.fill(value, at, at + n);
  else for (let i = 0; i < n; i++) rp.writeUint8(to + i, value & 0xff);
}
function copy(r: Registers, rp: RP2040, host: RomHost, word: boolean) {
  const [to, from, n] = r, at = inSram(rp, to, n), source = inSram(rp, from, n);
  host.spend(n * ((to ^ from) & 3 ? 7 : 0.8)); // bytes or blocks of words
  if (at !== null && source !== null) rp.sram.copyWithin(at, source, source + n);
  else if (at !== null && from >= FLASH && from + n <= FLASH + rp.flash.length) rp.sram.set(rp.flash.subarray(from - FLASH, from - FLASH + n), at);
  else {
    let i = 0;
    if (word) for (; i + 4 <= n; i += 4) rp.writeUint32(to + i, rp.readUint32(from + i));
    for (; i < n; i++) rp.writeUint8(to + i, rp.readUint8(from + i));
  }
}
function popcount(v: number) { let n = 0; for (; v; v &= v - 1) n++; return n; }
function reverse(v: number) { let out = 0; for (let i = 0; i < 32; i++) out = out << 1 | v >>> i & 1; return out; }
/** Erases to ones, or clears bits. Only the 2 MB of the chip exist. */
function program(r: Registers, rp: RP2040, host: RomHost) {
  const [to, from, n] = r;
  for (let i = 0; i < n; i++) { const at = (to + i) % FLASH_SIZE; rp.flash[at] = host.flash[at] &= rp.readUint8(from + i); }
  host.spend(0, Math.ceil(n / 256) * PAGE_PROGRAM);
}
function erase(r: Registers, rp: RP2040, host: RomHost) {
  const [from, n] = r, end = Math.min(FLASH_SIZE, from + n);
  rp.flash.fill(0xff, from, end); host.flash.fill(0xff, from, end);
  host.spend(0, Math.ceil(n / 4096) * SECTOR_ERASE);
}
/** The emulated flash is always readable, so switching between its modes does nothing. */
const nothing: Entry = [0, () => { }];

const FUNCTIONS: Record<string, Entry> = {
  P3: [22, r => { r[0] = popcount(r[0]); }], R3: [24, r => { r[0] = reverse(r[0]); }],
  L3: [12, r => { r[0] = Math.clz32(r[0]); }], T3: [13, r => { r[0] = r[0] ? 31 - Math.clz32(r[0] & -r[0]) : 32; }],
  MS: [30, fill], S4: [30, fill], MC: [30, (r, rp, host) => copy(r, rp, host, false)], C4: [30, (r, rp, host) => copy(r, rp, host, true)],
  UB: [0, (_r, _rp, host) => host.usbBoot()],
  IF: nothing, EX: nothing, FC: nothing, CX: nothing, RE: [0, erase], RP: [0, program]
};
/** Searches a table of 16-bit codes and pointers that ends with a zero. */
const lookup: Entry = [13, (r, rp, host) => {
  let at = r[0], found = 0;
  for (let code = rp.readUint16(at); code && !found; code = rp.readUint16(at += 4)) { if (code === r[1]) found = rp.readUint16(at + 2); host.spend(11); }
  r[0] = found;
}];

const CALLS: Entry[] = [lookup, ...Object.values(FUNCTIONS), ...SOFT_FLOAT, ...SOFT_DOUBLE];
const entry = (index: number) => CODE + 4 * index;

export const BOOT_ROM: Uint32Array = (() => {
  const rom = new DataView(new ArrayBuffer(ROM_BYTES)), half = (at: number, v: number) => rom.setUint16(at, v, true), code = (at: number, name: string) => { rom.setUint8(at, name.charCodeAt(0)); rom.setUint8(at + 1, name.charCodeAt(1)); };
  CALLS.forEach((_, i) => half(entry(i), 0xde00 | i)); // UDF #i
  rom.setUint32(0x10, 0x01754d | VERSION << 24, true); // "Mu", interface 1, version
  let at = 0x20;
  const names = Object.keys(FUNCTIONS), functions = at;
  names.forEach((name, i) => { code(at, name); half(at + 2, entry(i + 1) | 1); at += 4; });
  at += 4;
  const data = at, first = names.length + 1, tables: [string, number][] = [["SF", first], ["SD", first + SOFT_FLOAT.length]];
  at += 4 * tables.length + 4;
  tables.forEach(([name, index], t) => {
    at += 4; rom.setUint8(at - 2, SOFT_FLOAT.length); // the length in words stands before each table
    code(data + 4 * t, name); half(data + 4 * t + 2, at);
    for (let i = 0; i < SOFT_FLOAT.length; i++, at += 4) rom.setUint32(at, entry(index + i) | 1, true);
  });
  half(0x14, functions); half(0x16, data); half(0x18, entry(0) | 1);
  return new Uint32Array(rom.buffer);
})();

/** Runs the ROM function behind an undefined instruction. False means that the instruction belongs to the program. */
export function callRom(rp: RP2040, index: number, host: RomHost): boolean {
  const { core } = rp, call = CALLS[index];
  if (core.PC - 2 !== entry(index) || !call) return false;
  const [cycles, run] = call, back = core.LR;
  host.spend(cycles); run(core.registers, rp, host);
  core.PC = back & ~1;
  return true;
}
