import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Hd44780, LCD_TIMING } from "../../src/circuit/parts/hd44780.ts";
import { CircuitRuntime } from "../../src/circuit/runtime.ts";
import { emptyCircuit, type CircuitDoc, type PartInst } from "../../src/circuit/model.ts";
import { partDef } from "../../src/circuit/catalog.ts";
import { boardViewBox, drawPart } from "../../src/ui/circuit-view.ts";
import { lcdDots, lcdLook } from "../../src/ui/lcd-drawing.ts";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "..", "fixtures", "hd44780", name), "utf8");
const say = (d: Hd44780, s: string) => { for (const c of s) d.write(c.charCodeAt(0)); };
const row = (d: Hd44780, r: number) => String.fromCharCode(...d.codes(r));
const ready = (...ops: number[]) => { const d = new Hd44780(); [0x38, 0x0c, 0x01, ...ops].forEach(op => d.command(op)); return d; };
const cell = (dots: Uint8Array, r: number, c: number) => [...dots.subarray((r * 16 + c) * 8, (r * 16 + c) * 8 + 8)];
const GLYPH_A = [0x0e, 0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0], GLYPH_F = [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10, 0];

test("HD44780 powers up blank, off, in 8-bit one-line mode and draws ROM A00 glyphs once on", () => {
  const d = new Hd44780();
  assert.deepEqual([d.on, d.eightBit, d.twoLines, d.increment, d.autoShift], [false, true, false, true, false]);
  say(d, "AF"); assert.ok(d.dots().every(v => v === 0), "display off");
  d.command(0x0c);
  assert.deepEqual(cell(d.dots(), 0, 0), GLYPH_A); assert.deepEqual(cell(d.dots(), 0, 1), GLYPH_F, "bit 4 is the left dot");
  d.command(0xc0); say(d, "A"); assert.ok(d.dots().subarray(128).every(v => v === 0), "one-line mode leaves row 2 undriven");
});

test("HD44780 two-line addressing, wrap, decrement, clear and home", () => {
  const d = ready(0x80 | 0x26); say(d, "abc");
  assert.equal(d.ddram[40], "c".charCodeAt(0), "27h is followed by 40h"); assert.equal(d.address, 0x41);
  d.command(0x80 | 0x67); say(d, "z"); assert.equal(d.address, 0);
  d.command(0x04); say(d, "y"); assert.equal(d.address, 0x67, "I/D = 0 decrements");
  d.command(0x05); d.command(0x02); assert.deepEqual([d.address, d.increment], [0, false], "home keeps the entry mode");
  d.command(0x01); assert.deepEqual([d.address, d.increment, d.autoShift], [0, true, true], "clear sets I/D and keeps S");
  assert.ok(d.ddram.every(v => v === 0x20));
  d.command(0x30); d.command(0x80 | 0x4f); say(d, "x"); assert.equal(d.address, 0, "one line runs from 00h to 4Fh");
});

test("HD44780 shifts both rows, moves the cursor and autoscrolls", () => {
  const d = ready(); say(d, "0123456789abcdefXYZ"); d.command(0xc0); say(d, "second");
  d.command(0x18); assert.deepEqual([row(d, 0), row(d, 1)], ["123456789abcdefX", "econd           "]);
  d.command(0x1c); d.command(0x1c); assert.equal(row(d, 0), " 0123456789abcde");
  d.command(0x10); assert.equal(d.address, 0x45); d.command(0x14); assert.equal(d.address, 0x46);
  const s = ready(0x07, 0x80 | 0x10); say(s, "ab"); assert.equal(s.shift, 2); assert.equal(row(s, 0), "              ab");
});

test("HD44780 custom characters and underline cursor", () => {
  const d = ready(0x40 | 0x08); [1, 2, 4, 8, 16, 0xff, 0, 0].forEach(v => d.write(v));
  d.command(0x80); d.write(1); d.write(9);
  assert.deepEqual(cell(d.dots(), 0, 0), [1, 2, 4, 8, 16, 31, 0, 0]); assert.deepEqual(cell(d.dots(), 0, 1), cell(d.dots(), 0, 0), "codes 08h to 0Fh repeat 00h to 07h");
  d.command(0x0e); assert.deepEqual(cell(d.dots(), 0, 2), [0, 0, 0, 0, 0, 0, 0, 31]);
  d.command(0x40); assert.deepEqual(cell(d.dots(), 0, 2), Array(8).fill(0), "no cursor while CGRAM is addressed");
});

/** Drives the bus pins with an explicit clock. */
function bus(d: Hd44780) {
  let now = 0;
  const at = (e: 0 | 1, rs: 0 | 1, rw: 0 | 1, data: number) => d.sample(e, rs, rw, data, now);
  return {
    wait(s: number) { now += s; at(0, 0, 0, 0); },
    write(data: number, rs: 0 | 1 = 0) { at(0, rs, 0, data); at(1, rs, 0, data); at(0, rs, 0, data); },
    read(rs: 0 | 1 = 0) { at(0, rs, 1, 0xff); at(1, rs, 1, 0xff); const out = d.output; at(0, rs, 1, 0xff); assert.equal(d.output, null, "bus released with E low"); return out; },
    restart() { now = 0; }
  };
}

test("HD44780 is busy for 10 ms after power-on, 37 µs per instruction and 1.52 ms for clear, and ignores writes meanwhile", () => {
  const d = new Hd44780(), b = bus(d);
  b.wait(0); b.write(0x38); assert.equal(d.twoLines, false, "ignored during the internal reset");
  b.wait(0.0099); assert.equal(b.read()!.bits, 0x80); b.wait(0.0002); assert.equal(b.read()!.bits, 0);
  b.write(0x38); assert.equal(d.twoLines, true); b.write(0x0c); assert.equal(d.on, false, "second instruction came too soon");
  b.wait(38e-6); b.write(0x0c); assert.equal(d.on, true);
  b.wait(38e-6); b.write(0x01); b.wait(1.5e-3); b.write(0x41, 1); assert.equal(d.ddram[0], 0x20);
  b.wait(0.03e-3); b.write(0x41, 1); assert.equal(d.ddram[0], 0x41);
  b.restart(); assert.equal(b.read()!.bits, 0x81, "a microcontroller reset does not end the instruction");
  b.wait(38e-6); assert.equal(b.read()!.bits, 0x01);
});

test("HD44780 4-bit transfers send the high nibble first, reads use DB7 to DB4 and data reads advance the address", () => {
  const d = new Hd44780(), b = bus(d), us = () => b.wait(2e-3);
  b.wait(0); b.wait(0.011);
  b.write(0x2f); us(); assert.equal(d.eightBit, false); // DB3 to DB0 are not connected and read high
  for (const [v, rs] of [[0x28, 0], [0x0c, 0], [0x41, 1], [0x42, 1], [0x80, 0]] as [number, 0 | 1][]) { b.write(v, rs); b.write(v << 4 & 0xff, rs); us(); }
  assert.equal(row(d, 0), "AB".padEnd(16));
  assert.deepEqual([b.read(1), b.read(1)], [{ bits: 0x40, mask: 0xf0 }, { bits: 0x10, mask: 0xf0 }]); us();
  assert.equal(d.address, 1); assert.deepEqual([b.read()!.bits, b.read()!.bits], [0x00, 0x10]);
  // The LiquidCrystal start sequence recovers the nibble phase after half a transfer.
  b.write(0x40, 1); for (const v of [0x30, 0x30, 0x30, 0x20]) { b.write(v); us(); }
  b.write(0x20); b.write(0x80); us(); assert.deepEqual([d.eightBit, d.twoLines], [false, true]);
});

test("the cursor cell blinks every 379.2 ms", () => {
  const d = ready(0x0d), b = bus(d); b.wait(0);
  assert.deepEqual(cell(d.dots(), 0, 0), Array(8).fill(0)); const before = d.view;
  b.wait(LCD_TIMING.blink * 1.5); assert.deepEqual(cell(d.dots(), 0, 0), Array(8).fill(31)); assert.notEqual(d.view, before);
  b.wait(LCD_TIMING.blink); assert.deepEqual(cell(d.dots(), 0, 0), Array(8).fill(0));
});

const FOUR = [["u:D12", "RS"], ["u:GND_t", "RW"], ["u:D11", "E"], ["u:D5", "D4"], ["u:D4", "D5"], ["u:D3", "D6"], ["u:D2", "D7"]];
const POLL = [["u:D8", "RS"], ["u:D9", "RW"], ["u:D10", "E"], ...Array.from({ length: 8 }, (_, i) => [`u:D${i}`, `D${i}`])];
const POWER = [["u:GND_5", "VSS"], ["u:5V", "VDD"], ["u:GND_6", "VO"], ["u:5V", "A"], ["u:GND_5", "K"]];
const part = (id: string, type: string, props?: Record<string, string>): PartInst => ({ id, type, x: 10, y: 10, ...(props ? { props } : {}) });
const def = partDef("lcd-16x2")!, pin = (label: string) => `l:${def.pins.find(p => p.label === label)!.id}`;
function lcdCircuit(hex: string, signals: string[][], power = POWER): CircuitDoc {
  return { ...emptyCircuit(), parts: [part("u", "arduino-uno-r3"), part("l", "lcd-16x2")],
    wires: [...power, ...signals].map(([a, label], i) => ({ id: `w${i}`, a, b: pin(label) })), firmware: { u: fixture(hex) } };
}
function run(doc: CircuitDoc, ms = 120) {
  const runtime = new CircuitRuntime(); runtime.configure(doc); runtime.update({ powered: true, running: true, testing: false, pins: {} });
  for (let i = 0; i < ms; i += 5) runtime.advance(5, 10_000);
  return runtime;
}
const frame = (runtime: CircuitRuntime) => new Map(runtime.packet().displays).get("l") ?? null;
const shown = (f: string | null) => { const [kind, contrast, light, data] = f!.split(":"); assert.equal(kind, "lcd"); return { contrast: Number(contrast), light, dots: Uint8Array.from(Buffer.from(data, "base64")) }; };
const expected = (first: string, second: string, setup?: (d: Hd44780) => void) => { const d = ready(); setup?.(d); d.command(0x80); say(d, first); d.command(0xc0); say(d, second); return d.dots(); };
const heart = (d: Hd44780) => { d.command(0x40); [0, 0x0a, 0x1f, 0x1f, 0x0e, 0x04, 0, 0].forEach(v => d.write(v)); };
const GREETING = expected("SiliconBench \0", "Hello, 16x2!", heart);

test("an Arduino sketch with LiquidCrystal timing writes both rows over the 4-bit bus with R/W tied to ground", () => {
  const f = shown(frame(run(lcdCircuit("four.hex", FOUR))));
  assert.deepEqual([f.contrast, f.light], [100, "1"]); assert.deepEqual(f.dots, GREETING);
});

test("the full evaluation gives the same text when a resistor on E rules out the fast path", () => {
  const doc = lcdCircuit("four.hex", FOUR.filter(([, label]) => label !== "E"));
  doc.parts.push(part("r", "resistor", { value: "1k" }), part("p", "resistor", { value: "10k" }));
  doc.wires.push({ id: "e", a: "u:D11", b: pin("E") }, { id: "p1", a: "p:1", b: pin("E") }, { id: "p2", a: "p:2", b: "u:GND_5" });
  assert.deepEqual(shown(frame(run(doc))).dots, GREETING);
});

test("an Arduino sketch polls the busy flag and reads DDRAM back over the 8-bit bus", () => {
  assert.deepEqual(shown(frame(run(lcdCircuit("poll.hex", POLL)))).dots, expected("Busy flag", "Busy"));
  const slow = lcdCircuit("poll.hex", POLL); slow.parts.push(part("p", "resistor", { value: "10k" }));
  slow.wires.push({ id: "p1", a: "p:1", b: pin("E") }, { id: "p2", a: "p:2", b: "u:GND_5" });
  assert.deepEqual(shown(frame(run(slow))).dots, expected("Busy flag", "Busy"), "reads also resolve through the full evaluation");
});

test("a sketch that skips the datasheet delays loses text", () => {
  assert.notDeepEqual(shown(frame(run(lcdCircuit("early.hex", FOUR)))).dots, GREETING);
});

test("an open R/W reads high, so nothing is written", () => {
  assert.ok(shown(frame(run(lcdCircuit("four.hex", FOUR.filter(([, label]) => label !== "RW"))))).dots.every(v => v === 0));
});

test("VDD, VO and the backlight pins set what the module shows", () => {
  const without = (...labels: string[]) => POWER.filter(([, label]) => !labels.includes(label));
  assert.equal(frame(run(lcdCircuit("four.hex", FOUR, without("VDD", "A")))), null, "unpowered");
  const unlit = shown(frame(run(lcdCircuit("four.hex", FOUR, without("A"))))); assert.deepEqual([unlit.light, unlit.contrast], ["0", 100]);
  const only = shown(frame(run(lcdCircuit("four.hex", FOUR, without("VDD"))))); assert.equal(only.light, "1"); assert.ok(only.dots.every(v => v === 0));
  assert.equal(shown(frame(run(lcdCircuit("four.hex", FOUR, without("VO"))))).contrast, 0, "VO open");
  const contrast = (position: string) => {
    const doc = lcdCircuit("four.hex", FOUR, without("VO", "A")); doc.parts.push(part("p", "potentiometer", { value: "10k", position }), part("r", "resistor", { value: "220" }));
    doc.wires.push({ id: "p1", a: "u:GND_5", b: "p:1" }, { id: "p2", a: pin("VO"), b: "p:2" }, { id: "p3", a: "u:5V", b: "p:3" }, { id: "r1", a: "u:5V", b: "r:1" }, { id: "r2", a: "r:2", b: pin("A") });
    const f = shown(frame(run(doc))); assert.equal(f.light, "1", "lit through a series resistor"); assert.deepEqual(f.dots, GREETING); return f.contrast;
  };
  assert.equal(contrast("5"), 100); assert.equal(contrast("50"), 0); const middle = contrast("25"); assert.ok(middle > 40 && middle < 60, String(middle));
});

test("removing power clears the text and the next power-on starts from the reset state", () => {
  const doc = lcdCircuit("four.hex", FOUR), runtime = run(doc);
  runtime.configure({ ...doc, wires: doc.wires.filter(w => w.b !== pin("VDD")) }); runtime.configure(doc);
  assert.ok(shown(frame(runtime)).dots.every(v => v === 0));
  runtime.reset("u"); for (let i = 0; i < 24; i++) runtime.advance(5, 10_000);
  assert.deepEqual(shown(frame(runtime)).dots, GREETING);
});

test("the module drawing fits its thumbnail, keeps the header holes and paints the frame", () => {
  assert.equal(def.simulation, "simulated");
  assert.deepEqual(def.pins.map(p => [p.x, p.y]), Array.from({ length: 16 }, (_, i) => [i, 1]), "saved circuits keep their breadboard holes");
  const [x, y, w, h] = boardViewBox(def).split(" ").map(Number);
  assert.ok(x < -3.1 && y < 0 && x + w > 28.3 && y + h > 14.1);
  assert.match(drawPart(def, part("l", "lcd-16x2")), /data-lcd-glass.*data-lcd-dots/);
  assert.equal(lcdDots([0, 0x11]).split("M").length - 1, 2);
  const dots = Buffer.from(GREETING).toString("base64"), blue = lcdLook(`lcd:50:1:${dots}`), dark = lcdLook(`lcd:50:0:${dots}`), green = lcdLook(`lcd:50:1:${dots}`, "Yellow-green");
  assert.equal(blue.opacity, 0.5); assert.equal(blue.dots, dark.dots); assert.notEqual(blue.glass, dark.glass); assert.notEqual(blue.ink, green.ink);
  assert.equal(lcdLook(null).dots, "");
});
