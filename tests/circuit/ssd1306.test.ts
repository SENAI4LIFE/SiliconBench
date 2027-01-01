import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { I2cBitDecoder, SpiBitDecoder, Ssd1306 } from "../../src/circuit/parts/ssd1306.ts";
import { CircuitRuntime } from "../../src/circuit/runtime.ts";
import { emptyCircuit, type CircuitDoc, type PartInst } from "../../src/circuit/model.ts";
import { partDef } from "../../src/circuit/catalog.ts";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "..", "fixtures", "ssd1306", name), "utf8");
const send = (d: Ssd1306, control: number, bytes: number[]) => { d.start(); assert.ok(d.connect(0x3c, true)); d.write(control); bytes.forEach(b => d.write(b)); d.stop(); };
const cmd = (d: Ssd1306, ...bytes: number[]) => send(d, 0x00, bytes);
const dat = (d: Ssd1306, ...bytes: number[]) => send(d, 0x40, bytes);
const px = (d: Ssd1306) => { const p = d.pixels(); return (x: number, y: number) => p[y * 128 + x]; };
const unpack = (frame: string) => { const b = Buffer.from(frame, "base64"); return (x: number, y: number) => (b[(y * 128 + x) >> 3] >> (7 - ((y * 128 + x) & 7))) & 1; };

test("SSD1306 stays dark until display on and charge pump, and NACKs other addresses and reads", () => {
  const d = new Ssd1306(); cmd(d, 0xa1, 0xc8); // upright, as the Adafruit and U8g2 initialisation
  assert.equal(d.connect(0x3d, true), false);
  assert.equal(d.connect(0x3c, false), false);
  dat(d, 0xff);
  assert.equal(px(d)(0, 0), 0, "display off after reset");
  cmd(d, 0xaf); assert.equal(px(d)(0, 0), 0, "no charge pump, no panel voltage");
  cmd(d, 0x8d, 0x14); assert.equal(px(d)(0, 0), 1);
  cmd(d, 0xa7); assert.equal(px(d)(0, 0), 0); assert.equal(px(d)(1, 0), 1);
  cmd(d, 0xa6, 0xa5); assert.equal(px(d)(5, 40), 1, "entire display on");
});

test("SSD1306 page, horizontal and vertical addressing follow the datasheet pointer rules", () => {
  const d = new Ssd1306(); cmd(d, 0x8d, 0x14, 0xaf, 0xa1, 0xc8);
  cmd(d, 0xb2, 0x05, 0x11); dat(d, 0x81); // page 2, column 0x15
  assert.equal(px(d)(0x15, 16), 1); assert.equal(px(d)(0x15, 23), 1); assert.equal(px(d)(0x15, 17), 0);
  cmd(d, 0x20, 0x00, 0x21, 10, 11, 0x22, 1, 2); dat(d, 1, 2, 3, 4, 5);
  assert.deepEqual([...d.ram.subarray(128 + 10, 128 + 12), ...d.ram.subarray(256 + 10, 256 + 12), d.ram[128 + 10]], [5, 2, 3, 4, 5], "wraps within the window");
  cmd(d, 0x20, 0x01, 0x21, 20, 21, 0x22, 0, 1); dat(d, 7, 8, 9);
  assert.deepEqual([d.ram[20], d.ram[128 + 20], d.ram[21]], [7, 8, 9]);
});

test("SSD1306 remap, COM scan, offset, start line and multiplex transform the image", () => {
  const d = new Ssd1306(); cmd(d, 0x8d, 0x14, 0xaf); dat(d, 0x01); // GDDRAM column 0, line 0
  assert.equal(px(d)(127, 63), 1, "A0h/C0h after reset: the module shows the image rotated by 180 degrees");
  cmd(d, 0xa1, 0xc8); assert.equal(px(d)(0, 0), 1, "A1h/C8h, the library setting, is upright");
  cmd(d, 0xa0); assert.equal(px(d)(127, 0), 1); cmd(d, 0xc0); assert.equal(px(d)(127, 63), 1);
  cmd(d, 0xa1, 0xc8, 0x41); assert.equal(px(d)(0, 63), 1, "start line 1 moves line 0 to the last row");
  cmd(d, 0x40, 0xd3, 2); assert.equal(px(d)(0, 62), 1);
  cmd(d, 0xd3, 0, 0xa8, 31); assert.equal(px(d)(0, 0), 1); dat(d, 0xff); cmd(d, 0xa5); assert.equal(px(d)(3, 40), 0, "rows past the multiplex ratio stay dark");
});

test("control bytes switch between command and data streams (Co and D/C#)", () => {
  const d = new Ssd1306();
  d.start(); d.connect(0x3c, true);
  for (const b of [0x80, 0x8d, 0x80, 0x14, 0x80, 0xaf, 0xc0, 0x03, 0x00, 0xa7]) d.write(b);
  d.stop();
  assert.equal(d.ram[0], 0x03); assert.ok(d.lit); assert.equal(d.invert, true);
});

test("bit decoder finds START, STOP, address, data and skips the acknowledge clock", () => {
  const d = new Ssd1306(), bus = new I2cBitDecoder(d);
  const wave: [0 | 1, 0 | 1][] = [[1, 1], [1, 0], [0, 0]];
  const byte = (v: number) => { for (let i = 7; i >= -1; i--) { const b = i < 0 ? 1 : ((v >> i) & 1) as 0 | 1; wave.push([0, b as 0 | 1], [1, b as 0 | 1], [0, b as 0 | 1]); } };
  [0x78, 0x00, 0x8d, 0x14, 0xaf].forEach(byte);
  wave.push([0, 0], [1, 0], [1, 1]);
  for (const [scl, sda] of wave) bus.sample(scl, sda);
  assert.ok(d.lit);
});

function oledCircuit(hex: string, soft: boolean): CircuitDoc {
  const part = (id: string, type: string): PartInst => ({ id, type, x: 10, y: 10 });
  const [sda, scl] = soft ? ["u:D2", "u:D3"] : ["u:A4", "u:A5"];
  return { ...emptyCircuit(), parts: [part("u", "arduino-uno-r3"), part("o", "oled-ssd1306")],
    wires: [["u:5V", "o:2"], ["u:GND_5", "o:1"], [sda, "o:4"], [scl, "o:3"]].map(([a, b], i) => ({ id: `w${i}`, a, b })), firmware: { u: hex } };
}

for (const [name, soft] of [["twi.hex", false], ["soft.hex", true]] as const) {
  test(`an Arduino sketch draws on the SSD1306 through ${soft ? "bit-banged I2C on D2/D3" : "the TWI peripheral on A4/A5"}`, () => {
    const runtime = new CircuitRuntime();
    runtime.configure(oledCircuit(fixture(name), soft));
    runtime.update({ powered: true, running: true, testing: false, pins: {} });
    for (let i = 0; i < 300; i++) runtime.advance(20, 1000); // 6 s of AVR time; the sketch finishes in well under 1 s
    const frame = new Map(runtime.packet().displays).get("o");
    assert.ok(frame, "panel lit");
    const at = unpack(frame!);
    assert.equal(at(0, 37), 1); assert.equal(at(90, 0), 1); assert.equal(at(90, 37), 0); assert.equal(at(127, 63), 0);
  });
}

test("the SSD1306 needs power and the TWI bus wiring", () => {
  const unpowered = oledCircuit(fixture("twi.hex"), false); unpowered.wires = unpowered.wires.filter(w => w.b !== "o:2");
  const crossed = oledCircuit(fixture("twi.hex"), false); crossed.wires = crossed.wires.map(w => w.b === "o:4" ? { ...w, a: "u:A5" } : w.b === "o:3" ? { ...w, a: "u:A4" } : w);
  for (const doc of [unpowered, crossed]) {
    const runtime = new CircuitRuntime(); runtime.configure(doc);
    runtime.update({ powered: true, running: true, testing: false, pins: {} });
    for (let i = 0; i < 100; i++) runtime.advance(20, 1000);
    assert.equal(new Map(runtime.packet().displays).get("o"), null);
  }
  assert.equal(partDef("oled-ssd1306")!.simulation, "simulated");
});

test("4-wire SPI: MSB first on rising SCLK, D/C# at the eighth bit, CS# high aborts the byte, RES# resets registers", () => {
  const d = new Ssd1306(), bus = new SpiBitDecoder(d);
  const byte = (v: number, dc: 0 | 1, cs: 0 | 1 = 0) => { for (let i = 7; i >= 0; i--) { const b = ((v >> i) & 1) as 0 | 1; bus.sample(0, b, cs, dc); bus.sample(1, b, cs, dc); } };
  bus.sample(0, 0, 1, 0);
  [0x8d, 0x14, 0xaf].forEach(b => byte(b, 0)); byte(0x81, 1);
  assert.ok(d.lit); assert.equal(d.ram[0], 0x81);
  bus.sample(0, 1, 0, 1); bus.sample(1, 1, 0, 1); bus.sample(0, 1, 1, 1); // one bit, then deselect
  byte(0x03, 1); assert.equal(d.ram[1], 0x03, "partial byte discarded on CS# high");
  byte(0x55, 1, 1); assert.equal(d.ram[2], 0, "ignored while deselected");
  d.hardReset(); assert.equal(d.lit, false); assert.equal(d.ram[0], 0x81, "GDDRAM kept across RES#");
});

function spiCircuit(hex: string): CircuitDoc {
  const part = (id: string, type: string): PartInst => ({ id, type, x: 10, y: 10 });
  const def = partDef("oled-ssd1306-spi")!, pin = (label: string) => `o:${def.pins.find(q => q.label === label)!.id}`;
  return { ...emptyCircuit(), parts: [part("u", "arduino-uno-r3"), part("o", "oled-ssd1306-spi")],
    wires: [["u:5V", "VCC"], ["u:GND_5", "GND"], ["u:D13", "D0"], ["u:D11", "D1"], ["u:D10", "CS"], ["u:D9", "DC"], ["u:D8", "RES"]].map(([a, b], i) => ({ id: `w${i}`, a, b: pin(b) })), firmware: { u: hex } };
}

for (const name of ["spi.hex", "softspi.hex"]) {
  test(`an Arduino sketch draws on the SSD1306 through ${name === "spi.hex" ? "the SPI peripheral (mode 0, 8 MHz)" : "bit-banged SPI"}`, () => {
    const runtime = new CircuitRuntime();
    runtime.configure(spiCircuit(fixture(name)));
    runtime.update({ powered: true, running: true, testing: false, pins: {} });
    for (let i = 0; i < 100; i++) runtime.advance(20, 1000);
    const frame = new Map(runtime.packet().displays).get("o");
    assert.ok(frame, "panel lit");
    const at = unpack(frame!);
    assert.equal(at(0, 37), 1); assert.equal(at(90, 0), 1); assert.equal(at(90, 37), 0); assert.equal(at(127, 63), 0);
    assert.equal(runtime.packet().mcus.find(([id]) => id === "u")![1].diagnostic, null);
  });
}

test("bytes sent from the PC reach the sketch over USART at the 115200 baud character time and draw a frame", () => {
  const runtime = new CircuitRuntime();
  runtime.configure(oledCircuit(fixture("serial.hex"), false));
  runtime.update({ powered: true, running: true, testing: false, pins: {} });
  for (let i = 0; i < 10; i++) runtime.advance(2, 1000); // receiver enabled, panel initialised
  const image = Array.from({ length: 1024 }, (_, i) => (i & 127) === 0 ? 0xff : i < 128 ? 0x01 : 0x00);
  runtime.serial("u", image);
  const pending = () => runtime.packet().mcus.find(([id]) => id === "u")![1].serialPending!;
  runtime.advance(44, 1000); // about half of 1024 x 10 bits / 115200 baud = 88.9 ms
  assert.ok(pending() > 400 && pending() < 600, `paced arrival, ${pending()} pending`);
  for (let i = 0; i < 10; i++) runtime.advance(10, 1000);
  assert.equal(pending(), 0);
  const at = unpack(new Map(runtime.packet().displays).get("o")!);
  assert.equal(at(0, 37), 1); assert.equal(at(0, 63), 1); assert.equal(at(90, 0), 1); assert.equal(at(90, 37), 0); assert.equal(at(127, 63), 0, "no byte lost or shifted");
});

test("TWI at 400 kHz takes the I2C bus time: about 9 SCL periods (22.5 us) per byte", () => {
  const runtime = new CircuitRuntime();
  runtime.configure(oledCircuit(fixture("twi.hex"), false));
  runtime.update({ powered: true, running: true, testing: false, pins: {} });
  const bottomLeft = () => { const f = new Map(runtime.packet().displays).get("o"); return f ? unpack(f)(0, 63) : 0; };
  // Column 0 of page 7 is data byte 896; with 1 ms of start-up delay and about 35 framing/setup bytes it is sent near
  // 1 + (896 + 35) x 9 x 2.5 us = 22 ms. Without bus timing the whole frame would complete in under 3 ms.
  for (let i = 0; i < 20; i++) runtime.advance(1, 1000);
  assert.equal(bottomLeft(), 0, "not reached after 20 ms");
  for (let i = 0; i < 5; i++) runtime.advance(1, 1000);
  assert.equal(bottomLeft(), 1, "reached by 25 ms");
});

test("a bit-banged I2C byte gets its acknowledge bit from the addressed display only", () => {
  for (const [address, expected] of [[0x3c, true], [0x3d, false]] as const) {
    const bus = new I2cBitDecoder(new Ssd1306());
    const send = (byte: number) => {
      for (let i = 7; i >= 0; i--) { const bit = (byte >> i & 1) as 0 | 1; bus.sample(0, bit); assert.equal(bus.ack, false); bus.sample(1, bit); }
      assert.equal(bus.ack, false, "SDA belongs to the controller until the clock falls");
      bus.sample(0, 1); const low = bus.ack; bus.sample(1, 1); assert.equal(bus.ack, low); bus.sample(0, 1); assert.equal(bus.ack, false);
      return low;
    };
    bus.sample(1, 1); bus.sample(1, 0); // START
    assert.equal(send(address << 1), expected);
    if (expected) assert.equal(send(0x00), true);
    assert.equal(send(0xae), expected);
  }
});
