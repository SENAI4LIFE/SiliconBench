import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ColorOled } from "../../src/circuit/parts/color-oled.ts";
import { CircuitRuntime } from "../../src/circuit/runtime.ts";
import { emptyCircuit, type CircuitDoc } from "../../src/circuit/model.ts";
import { partDef } from "../../src/circuit/catalog.ts";

const send = (d: ColorOled, op: number, args: number[], argDc: 0 | 1) => { d.spiByte(op, 0); args.forEach(a => d.spiByte(a, argDc)); };
const px = (d: ColorOled) => { const p = d.pixels(); return (x: number, y: number) => p[y * d.width + x]; };

test("SSD1351: Adafruit initialisation, 15h/75h window, 5Ch write, RGB565 high byte first, arguments as data", () => {
  const d = new ColorOled("ssd1351");
  for (const [op, a] of [[0xfd, [0x12]], [0xfd, [0xb1]], [0xa0, [0x74]], [0xca, [0x7f]], [0xc1, [0xc8, 0x80, 0xc8]], [0xaf, []]] as [number, number[]][]) send(d, op, a, 1);
  send(d, 0x15, [10, 11], 1); send(d, 0x75, [20, 21], 1); d.spiByte(0x5c, 0);
  for (const v of [0xf800, 0x07e0, 0x001f, 0xffff, 0x1234]) { d.spiByte(v >> 8, 1); d.spiByte(v & 255, 1); }
  const at = px(d);
  assert.deepEqual([at(11, 20), at(10, 21), at(11, 21)], [0x07e0, 0x001f, 0xffff]);
  assert.equal(at(10, 20), 0x1234, "the fifth pixel wraps to the window start");
});

test("SSD1351: colour order, remap, display modes, 262k depth and command lock", () => {
  const d = new ColorOled("ssd1351"); send(d, 0xa0, [0x74], 1); send(d, 0xaf, [], 1);
  send(d, 0x15, [0, 127], 1); send(d, 0x75, [0, 127], 1); d.spiByte(0x5c, 0); d.spiByte(0xf8, 1); d.spiByte(0x00, 1);
  assert.equal(px(d)(0, 0), 0xf800);
  send(d, 0xa0, [0x70], 1); assert.equal(px(d)(0, 0), 0x001f, "A0h bit 2 swaps red and blue");
  send(d, 0xa0, [0x76], 1); assert.equal(px(d)(127, 0), 0xf800, "bit 1 mirrors the columns");
  send(d, 0xa0, [0x64], 1); assert.equal(px(d)(0, 127), 0xf800, "bit 4 reverses the COM scan");
  send(d, 0xa0, [0x74], 1); send(d, 0xa7, [], 1); assert.equal(px(d)(0, 0), 0x07ff); send(d, 0xa4, [], 1); assert.equal(px(d)(0, 0), 0); send(d, 0xa6, [], 1);
  send(d, 0xa0, [0xb4], 1); send(d, 0x15, [5, 5], 1); send(d, 0x75, [5, 5], 1); d.spiByte(0x5c, 0); [63, 0, 63].forEach(b => d.spiByte(b, 1));
  assert.equal(d.ram[5 * 128 + 5], 0xf81f, "262k: three 6-bit fields");
  send(d, 0xfd, [0x16], 1); send(d, 0xae, [], 1); assert.equal(d.on, true, "locked: commands ignored"); send(d, 0xfd, [0x12], 1); send(d, 0xae, [], 1); assert.equal(d.on, false);
});

test("SSD1331: arguments with D/C# low, 65k and 256-colour data, line, rectangle with fill, copy and clear", () => {
  const d = new ColorOled("ssd1331");
  send(d, 0xa0, [0x72], 0); send(d, 0xaf, [], 0);
  send(d, 0x15, [0, 95], 0); send(d, 0x75, [0, 63], 0); d.spiByte(0xf8, 1); d.spiByte(0x00, 1);
  assert.equal(px(d)(0, 0), 0xf800);
  send(d, 0xa0, [0x32], 0); d.spiByte(0xe0, 1); assert.equal(d.ram[1], 0xf800, "256 colours: RRRGGGBB expanded");
  send(d, 0x21, [0, 10, 9, 10, 0, 63, 0], 0); assert.equal(px(d)(5, 10), 0x07e0, "green line");
  send(d, 0x26, [1], 0); send(d, 0x22, [20, 20, 24, 24, 62, 0, 0, 0, 0, 62], 0);
  assert.equal(px(d)(20, 22), 0xf800, "red outline"); assert.equal(px(d)(22, 22), 0x001f, "blue fill");
  send(d, 0x23, [20, 20, 24, 24, 40, 30], 0); assert.equal(px(d)(42, 32), 0x001f, "copied block");
  send(d, 0x25, [0, 0, 95, 63], 0); assert.equal(px(d)(42, 32), 0, "clear window");
  d.hardReset(); assert.equal(d.lit, false);
});

test("an Arduino sketch drives the SSD1351 over hardware SPI and streams RGB565 video from serial at 2 Mbaud", () => {
  const hex = readFileSync(join(import.meta.dirname, "..", "fixtures", "color-oled", "rgbvideo.hex"), "utf8");
  const wires = [["u:5V", "o:1"], ["u:GND_5", "o:2"], ["u:D11", "o:3"], ["u:D13", "o:4"], ["u:GND_t", "o:5"], ["u:SDA", "o:6"], ["u:SCL", "o:7"]];
  const doc: CircuitDoc = { ...emptyCircuit(), parts: [{ id: "u", type: "arduino-uno-r3", x: 2, y: 8 }, { id: "o", type: "oled-ssd1351", x: 34, y: 3 }], wires: wires.map(([a, b], i) => ({ id: `w${i}`, a, b })), firmware: { u: hex } };
  const runtime = new CircuitRuntime(); runtime.configure(doc); runtime.update({ powered: true, running: true, testing: false, pins: {} });
  for (let i = 0; i < 50; i++) runtime.advance(2, 1000);
  const frame = () => { const f = new Map(runtime.packet().displays).get("o")!; const b = Buffer.from(f.split(":")[3], "base64"); return (x: number, y: number) => b.readUInt16LE(2 * (y * 128 + x)); };
  assert.deepEqual([8, 24, 40, 56, 72, 88, 104, 120].map(x => frame()(x, 10)), [0xffff, 0xffe0, 0x07ff, 0x07e0, 0xf81f, 0xf800, 0x001f, 0x0000], "colour bars");
  const red = new Uint8Array(18432); for (let i = 0; i < red.length; i += 2) red[i] = 0xf8;
  runtime.serial("u", red);
  runtime.advance(50, 1000);
  const pending = runtime.packet().mcus.find(([id]) => id === "u")![1].serialPending!;
  assert.ok(pending > 7000 && pending < 9000, `10 bits per byte at 2 Mbaud: ${pending} bytes left after 50 ms`);
  for (let i = 0; i < 10; i++) runtime.advance(10, 1000);
  assert.equal(frame()(0, 28), 0xf800); assert.equal(frame()(127, 99), 0xf800); assert.equal(frame()(0, 110), 12 << 5 | 31, "rows outside the window keep the gradient");
  assert.equal(frame()(8, 10), 0xffff);
  assert.equal(partDef("oled-ssd1351")!.simulation, "simulated");
});
