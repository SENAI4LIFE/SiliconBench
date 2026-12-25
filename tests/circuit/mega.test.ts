import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CATALOG, partDef } from "../../src/circuit/catalog.ts";
import { emptyCircuit, readCircuit, type CircuitDoc, type PartInst } from "../../src/circuit/model.ts";
import { CircuitRuntime } from "../../src/circuit/runtime.ts";
import { Avr, AvrUno, parseHex } from "../../src/mcu/avr.ts";
import { AVR_BOARDS, MEGA, UNO } from "../../src/mcu/avr-boards.ts";

const fixture = (...path: string[]) => readFileSync(join(import.meta.dirname, "..", "fixtures", ...path), "utf8");
const HEX = fixture("mega2560", "mega.hex");
const start = () => { const mega = new Avr(HEX, MEGA); mega.run(1, 1000); return mega; };

const bytes = (text: string) => [...text].map(c => c.charCodeAt(0));
/** Runs one test of the firmware and returns its answer. */
function ask(mega: Avr, command: string): string {
  const from = mega.serial.length;
  mega.serialWrite(bytes(command));
  for (let ms = 0; ms < 100 && !mega.serial.includes("\n", from); ms++) mega.run(1, 1000);
  assert.ok(mega.serial.includes("\n", from), `no answer to ${command}: ${mega.diagnostic}`);
  return mega.serial.slice(from).trim();
}
const numbers = (line: string) => line.split(" ").map(Number);

/** Level changes of the header pins over an interval, as [cycle, high]. */
function edges(mega: Avr, ms: number): Record<string, [number, boolean][]> {
  const names = Object.keys(MEGA.pins), out: Record<string, [number, boolean][]> = {}, from = mega.cpu.cycles;
  const sample = () => { for (const name of names) { const high = mega.pin(name) === "high", list = out[name] ??= [[0, high]]; if (list.at(-1)![1] !== high) list.push([mega.cpu.cycles - from, high]); } };
  sample(); mega.onGPIOChange = sample; mega.run(ms, 1000); mega.onGPIOChange = null;
  return out;
}
/** High share of a pin between its first and its last rising edge. */
function duty(list: [number, boolean][]): number {
  const rising = list.flatMap(([at, high], i) => high && at ? [i] : []), first = rising[0], last = rising.at(-1)!;
  let high = 0;
  for (let i = first; i < last; i += 2) high += list[i + 1][0] - list[i][0];
  return high / (list[last][0] - list[first][0]);
}
/** The emulator moves a pin at the end of an instruction, up to 4 cycles late in a period of 510 or more. */
const near = (actual: number, expected: number, message: string) => assert.ok(Math.abs(actual - expected) < 0.01, `${message}: ${actual} instead of ${expected}`);

test("each port bit of the ATmega2560 drives its header pin", () => {
  // Header pins of bits 0 to 7, the inverse of the pin table of the Arduino AVR core.
  const ports: Record<string, string> = {
    A: "D22 D23 D24 D25 D26 D27 D28 D29", B: "D53 D52 D51 D50 D10 D11 D12 D13", C: "D37 D36 D35 D34 D33 D32 D31 D30", D: "D21 D20 D19 D18 - - - D38",
    E: "D0 D1 - D5 D2 D3 - -", F: "A0 A1 A2 A3 A4 A5 A6 A7", G: "D41 D40 D39 - - D4 - -", H: "D17 D16 - D6 D7 D8 D9 -", J: "D15 D14 - - - - - -",
    K: "A8 A9 A10 A11 A12 A13 A14 A15", L: "D49 D48 D47 D46 D45 D44 D43 D42"
  };
  const expected = Object.fromEntries(Object.entries(ports).flatMap(([port, names]) => names.split(" ").flatMap((name, bit) => name === "-" ? [] : [[name, port + bit]])));
  const mega = start(), seen: Record<string, string> = {};
  mega.setInput("D53", true); mega.run(1, 1000); // keeps D22 low between tests
  mega.onGPIOChange = () => { const bit = mega.cpu.data[0x3e]; for (const name in MEGA.pins) if (mega.pin(name) === "high") seen[name] = "ABCDEFGHJKL"[bit >> 4] + (bit & 15); };
  ask(mega, "p");
  assert.deepEqual(seen, expected);
  assert.equal(Object.keys(expected).length, 70);
});

test("the six timers drive the 15 PWM pins of the Mega", () => {
  const mega = start(); ask(mega, "c");
  const seen = edges(mega, 5), compare = { D2: 10, D3: 26, D4: 42, D5: 58, D6: 74, D7: 90, D8: 106, D9: 122, D10: 138, D11: 154, D12: 170, D13: 186, D44: 202, D45: 218, D46: 234 };
  for (const [name, value] of Object.entries(compare)) near(duty(seen[name]), value / 255, name);
  for (const name in seen) if (!(name in compare)) assert.equal(seen[name].length, 1, `${name} is steady`);
});

test("channel C of a 16-bit timer has the waveform of channels A and B in fast PWM", () => {
  const mega = start(); ask(mega, "f");
  const seen = edges(mega, 2);
  for (const [timer, a, b, c] of [[1, "D11", "D12", "D13"], [3, "D5", "D2", "D3"], [4, "D6", "D7", "D8"], [5, "D46", "D45", "D44"]] as const) {
    near(duty(seen[a]), timer / 10, `timer ${timer}`);
    assert.ok(seen[a].length > 60, `timer ${timer}: ${seen[a].length} edges in 2 ms`);
    assert.deepEqual(seen[b], seen[a], `OC${timer}B`); assert.deepEqual(seen[c], seen[a], `OC${timer}C`);
  }
});

test("the compare channels interrupt, and writing one to a flag clears only that flag", () => {
  // Five and a half periods of 250 counts, with compares at 249, 100 and 200. TIFR3 holds OCF3A, OCF3B and OCF3C, then loses C
  // and A. Enabling OCIE3C after its flag interrupts once.
  assert.deepEqual(numbers(ask(start(), "t")), [5, 6, 5, 5, 6, 5, 5, 6, 5, 5, 6, 5, 0b1110, 0b0110, 0b0100, 1]);
});

test("external and pin change interrupts belong to the pins of the Mega", () => {
  const mega = start(), hits = () => numbers(ask(mega, "i")), only = (i: number) => Array.from({ length: 9 }, (_, k) => Number(k === i));
  assert.deepEqual(hits(), only(-1));
  for (const [i, name] of ["D21", "D20", "D19", "D18", "D2", "D3"].entries()) { // INT0 to INT5, rising
    mega.setInput(name, true); assert.deepEqual(hits(), only(i), `INT${i} on ${name}`);
    mega.setInput(name, false); assert.deepEqual(hits(), only(-1), `${name} falling`);
  }
  for (const [i, names] of ["D53 D52 D51 D50 D10 D11 D12 D13", "D0 D15 D14", "A8 A9 A10 A11 A12 A13 A14 A15"].entries()) for (const name of names.split(" ")) for (const high of [true, false]) {
    mega.setInput(name, high); assert.deepEqual(hits(), only(6 + i), `PCINT group ${i} on ${name}`);
  }
  ask(mega, "k");
  for (const [name, group] of [["D0", -1], ["D15", 7], ["D14", -1]] as const) { mega.setInput(name, true); assert.deepEqual(hits(), only(group), `PCINT9 alone, ${name}`); }
});

test("the timers, SPI, TWI, ADC, EEPROM and serial ports use their interrupt vectors", () => {
  // Timers 0 and 2 (compare A, compare B, overflow), overflow of timers 1, 3, 4 and 5, SPI, TWI, ADC, EEPROM ready,
  // data register empty and transmit complete of the four USARTs, receive complete of USART0.
  assert.deepEqual(numbers(ask(start(), "v.")), [21, 22, 23, 13, 14, 15, 20, 35, 45, 50, 24, 39, 29, 30, 26, 27, 37, 38, 52, 53, 55, 56, 25]);
});

test("the ADC reads A0 to A15 and its internal references", () => {
  const mega = start(), code = (volts: number, reference: number) => Math.min(1023, Math.floor(volts / reference * 1024));
  for (let i = 0; i < 16; i++) mega.setAnalog(i, 0.25 * (i + 1));
  const inputs = Array.from({ length: 16 }, (_, i) => code(0.25 * (i + 1), 5));
  assert.deepEqual(numbers(ask(mega, "a")), [...inputs, inputs[8], code(1.1, 5), 0, 1023, code(2.25, 2.56)]);
});

test("the four serial ports, 4 KB of EEPROM and the flash above 128 KB work", () => {
  const mega = start();
  assert.equal(ask(mega, "u"), "123");
  assert.deepEqual(numbers(ask(mega, "e")), [0x5a, 0xc3]);
  assert.equal(mega.eeprom.readMemory(4095), 0x5a);
  assert.equal(ask(mega, "m"), "far 1", "ELPM and a return to word address 0x10000");
});

test("hardware of the ATmega2560 that is not emulated stops the sketch with its name", () => {
  for (const [command, feature] of [["x", "external memory interface"], ["d", "differential ADC input"]]) {
    const mega = start(); mega.serialWrite(bytes(command)); mega.run(5, 1000);
    assert.equal(mega.diagnostic, feature); assert.equal(mega.serial, "");
  }
});

test("an external reset keeps the SRAM of the ATmega2560 and clears the registers below it", () => {
  const mega = start(); ask(mega, "c");
  const { data } = mega.cpu;
  assert.equal(data.length, 0x2200); assert.equal(data[0x101], 0x78, "DDRH drives the PWM pins");
  data[0x200] = 0xa5; data[0x21ff] = 0x5a;
  mega.setReset(true);
  assert.deepEqual([mega.cpu.data[0x101], mega.cpu.data[0x200], mega.cpu.data[0x21ff]], [0, 0xa5, 0x5a]);
});

test("a program is limited by the flash of its board, and a circuit stores 256 KB of it", () => {
  const record = (address: number, type: number, data: number[]) => { const bytes = [data.length, address >> 8, address & 255, type, ...data]; return ":" + [...bytes, -bytes.reduce((a, b) => a + b, 0) & 255].map(b => b.toString(16).padStart(2, "0").toUpperCase()).join("") + "\r\n"; };
  const program = (size: number) => { let text = ""; for (let at = 0; at < size; at += 16) { if (!(at & 0xffff)) text += record(0, 4, [0, at >> 16]); text += record(at & 0xffff, 0, Array.from({ length: 16 }, (_, i) => at + i & 255)); } return text + record(0, 1, []); };
  const full = program(0x40000);
  assert.equal(new Avr(full, MEGA).cpu.progBytes[0x3ffff], 0xff);
  assert.throws(() => new Avr(program(0x40010), MEGA), /does not fit/);
  assert.throws(() => new AvrUno(program(0x8010)), /does not fit/); assert.throws(() => parseHex(full), /does not fit/);
  const doc = { ...emptyCircuit(), parts: [{ id: "m", type: "arduino-mega-2560", x: 0, y: 0 }], firmware: { m: full } };
  assert.equal(readCircuit(doc).firmware?.m, full);
});

test("every Arduino board that runs sketches has its emulator table", () => {
  assert.deepEqual(CATALOG.filter(d => d.role === "avr").map(d => d.type).sort(), [...AVR_BOARDS.keys()].sort());
  for (const [type, board] of AVR_BOARDS) {
    const labels = partDef(type)!.pins.map(p => p.label ?? p.id);
    assert.deepEqual(labels.filter(l => /^D\d+$/.test(l)).sort(), Object.keys(board.pins).filter(n => n[0] === "D").sort(), type);
    for (const name of [...Object.keys(board.pins), ...Object.values(board.bus).map(names => names[0])]) assert.ok(labels.includes(name), `${type} ${name}`);
  }
});

const part = (id: string, type: string, x: number, props?: Record<string, string>): PartInst => ({ id, type, x, y: 10, ...(props ? { props } : {}) });
const circuit = (hex: string, parts: PartInst[], wires: [string, string][]): CircuitDoc => ({ ...emptyCircuit(), parts: [part("m", "arduino-mega-2560", 0), ...parts], wires: wires.map(([a, b], i) => ({ id: `w${i}`, a, b })), firmware: { m: hex } });
function run(doc: CircuitDoc): CircuitRuntime {
  const runtime = new CircuitRuntime(); runtime.configure(doc);
  runtime.update({ powered: true, running: true, testing: false, pins: {} });
  return runtime;
}

test("a sketch on the Mega reads a button and a potentiometer and lights an LED in the circuit", () => {
  const doc = circuit(HEX, [part("r", "resistor", 50), part("d", "led", 60), part("b", "button", 70), part("p", "potentiometer", 80, { position: "75" })],
    [["m:D22", "r:1"], ["r:2", "d:A"], ["d:K", "m:GND_a"], ["m:D53", "b:1"], ["b:3", "m:GND_b"], ["m:5V_a", "p:3"], ["m:A15", "p:2"], ["m:GND_t", "p:1"]]);
  const runtime = run(doc), lit = () => new Map(runtime.packet().leds).get("d");
  runtime.advance(5, 1000); assert.equal(lit(), false);
  doc.parts.find(p => p.id === "b")!.pressed = true; runtime.configure(doc);
  runtime.advance(5, 1000); assert.equal(lit(), true);
  const current = runtime.packet().dc!.parts.d.current!;
  assert.ok(current > 0.005 && current < 0.015, `${current} A`);
  runtime.serial("m", bytes("a")); runtime.advance(10, 1000);
  const reading = numbers(new Map(runtime.packet().mcus).get("m")!.serial.trim())[15];
  assert.ok(Math.abs(reading - 768) <= 2, `A15 reads ${reading}`);
});

test("changing the board of a part replaces its emulator although the firmware is the same", () => {
  const doc = circuit(fixture("ssd1306", "twi.hex"), [], []);
  doc.parts[0].type = "arduino-uno-r3";
  const runtime = run(doc), board = () => runtime.mcus.get("m")!.avr!.board;
  assert.equal(board(), UNO);
  doc.parts[0].type = "arduino-mega-2560"; runtime.configure(doc);
  assert.equal(board(), MEGA);
});

const lines = (frame: string | null | undefined) => { assert.ok(frame, "panel lit"); const bits = Buffer.from(frame, "base64"), at = (x: number, y: number) => bits[(y * 128 + x) >> 3] >> (7 - (x & 7)) & 1; return [at(0, 37), at(90, 0), at(90, 37), at(127, 63)]; };
const oled = (name: string, sda: string, scl: string) => {
  const runtime = run(circuit(fixture("ssd1306", name), [part("o", "oled-ssd1306", 50)], [["m:5V_p", "o:2"], ["m:GND_5", "o:1"], [`m:${sda}`, "o:4"], [`m:${scl}`, "o:3"]]));
  for (let i = 0; i < 10; i++) runtime.advance(20, 1000);
  return new Map(runtime.packet().displays).get("o");
};
test("the Mega draws on the SSD1306 through the TWI peripheral on D20/D21, and not with SDA and SCL exchanged", () => {
  assert.deepEqual(lines(oled("mega-twi.hex", "D20", "D21")), [1, 1, 0, 0]);
  assert.deepEqual(lines(oled("mega-twi.hex", "SDA", "SCL")), [1, 1, 0, 0]);
  assert.equal(oled("mega-twi.hex", "D21", "D20"), null);
});

test("the Mega draws on the SSD1306 through bit-banged I2C on port L", () => {
  assert.deepEqual(lines(oled("mega-soft.hex", "D47", "D46")), [1, 1, 0, 0]);
});

test("the Mega draws on the SSD1306 through the SPI peripheral on D51/D52", () => {
  const pins = partDef("oled-ssd1306-spi")!.pins, wires = { "5V_p": "VCC", "GND_5": "GND", D52: "D0", D51: "D1", D53: "CS", D10: "DC", D11: "RES" };
  const runtime = run(circuit(fixture("ssd1306", "mega-spi.hex"), [part("o", "oled-ssd1306-spi", 50)], Object.entries(wires).map(([a, b]) => [`m:${a}`, `o:${pins.find(p => p.label === b)!.id}`])));
  for (let i = 0; i < 5; i++) runtime.advance(20, 1000);
  assert.deepEqual(lines(new Map(runtime.packet().displays).get("o")), [1, 1, 0, 0]);
});
