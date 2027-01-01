import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CATALOG, partDef } from "../../src/circuit/catalog.ts";
import { CircuitRuntime } from "../../src/circuit/runtime.ts";
import { emptyCircuit, readCircuit, type CircuitDoc, type PartInst } from "../../src/circuit/model.ts";
import { boardLedState } from "../../src/circuit/boards.ts";
import { encodeUf2, FAMILIES, uf2ToHex } from "../../src/hw/uf2.ts";
import { parseHex } from "../../src/mcu/avr.ts";
import { AVR_BOARDS } from "../../src/mcu/avr-boards.ts";
import { MCU_BOARDS, PICO } from "../../src/mcu/boards.ts";
import { Pico } from "../../src/mcu/pico.ts";

const HEX = readFileSync(new URL("../fixtures/pico/pico.hex", import.meta.url), "utf8");
const bytes = (text: string) => new TextEncoder().encode(text);

/** Sends commands to the test firmware and returns the lines that it prints until the last one matches. */
function ask(pico: Pico, commands: string, last: RegExp, limitMs = 200): string[] {
  const from = pico.serialOffset + pico.serial.length, lines = () => pico.serial.slice(from - pico.serialOffset).split("\r\n").slice(0, -1);
  pico.serialWrite(bytes(commands));
  for (let ms = 0; ms < limitMs && !pico.diagnostic && !last.test(lines().at(-1) ?? ""); ms++) pico.run(1, 2000);
  return lines();
}
function boot(hex = HEX): Pico { const pico = new Pico(hex); assert.deepEqual(ask(pico, "", /ready/), ["ready 0 0"]); return pico; }

test("the serial monitor shows UART0 until the program opens the USB serial port", () => {
  const pico = new Pico(HEX); pico.serialWrite(bytes("ab"));
  for (let ms = 0; ms < 5; ms++) pico.run(1, 2000);
  assert.equal(pico.serial, "uart a\r\nuart b\r\n");
  assert.match(ask(pico, "", /ready/).join(), /ready 0 0/);
  assert.equal(pico.serialPending, 0); assert.equal(pico.speedRatio, 1);
});

test("the Pico reads its pins, its pull resistors and the levels of the circuit", () => {
  const pico = boot();
  for (const [name, high] of [["GP3", true], ["GP4", false], ["GP5", true]] as const) pico.setInput(name, high);
  assert.deepEqual(ask(pico, "g", /pins/), ["pins 1 1 0 1"]);
  assert.deepEqual(["GP2", "GP3", "GP4", "GP5"].map(name => pico.pin(name)), ["high", "pullup", "pulldown", "input"]);
  pico.setInput("GP3", false); pico.setInput("GP4", true); pico.setInput("GP2", false);
  assert.deepEqual(ask(pico, "g", /pins/), ["pins 1 0 1 1"]);
  assert.equal(pico.pin("GP25"), null); assert.equal(pico.pin("RUN"), null);
});

/** Times in microseconds at which a pin changed to high and to low. */
function edges(pico: Pico, names: string[], ms: number) {
  const out = names.map(() => ({ high: [] as number[], low: [] as number[] })), state = names.map(name => pico.pin(name));
  pico.onGPIOChange = () => names.forEach((name, i) => { const now = pico.pin(name); if (now !== state[i] && (now === "high" || now === "low")) out[i][now].push(pico.seconds * 1e6); state[i] = now; });
  for (let i = 0; i < ms; i++) pico.run(1, 2000);
  pico.onGPIOChange = null;
  return out.map(({ high, low }) => { const start = high.at(-2)!, period = high.at(-1)! - start, end = low.find(time => time > start)!; return { period: Math.round(period * 100) / 100, high: Math.round((end - start) * 100) / 100 }; });
}
test("PWM and PIO outputs have the timing of their clock dividers", () => {
  const pico = boot();
  assert.deepEqual(ask(pico, "wp", /pio/), ["pwm 128", "pio edcba987"]);
  assert.deepEqual(edges(pico, ["GP14", "GP15"], 4), [{ period: 1000, high: 750 }, { period: 1000, high: 250 }]);
  assert.deepEqual(edges(pico, ["GP16"], 1), [{ period: 40, high: 10 }]);
});

test("the ADC measures GP26 to GP28, VSYS and the temperature sensor against ADC_VREF", () => {
  const pico = boot();
  pico.setVoltage("GP26", 0.825); pico.setVoltage("GP27", 1.65); pico.setVoltage("GP28", 5);
  const [all, robin] = ask(pico, "a", /robin/).map(line => line.split(" ").slice(1).map(Number));
  assert.deepEqual(all.slice(0, 3), [1024, 2048, 4095]); assert.ok(Math.abs(all[3] - 1944) < 2); assert.ok(Math.abs(all[4] - 876) < 2);
  assert.deepEqual(robin, [1024, 2048, 4095, 1024, 2048]);
  pico.setVoltage("ADC_VREF", 3); pico.setVoltage("GP28", null);
  assert.deepEqual(ask(pico, "a", /robin/)[1], "robin 1126 2252 0 1126 2252");
});

test("timers, pin interrupts and a paced DMA channel follow the simulated clock", () => {
  const pico = boot();
  pico.setInput("GP3", true); assert.deepEqual(ask(pico, "i", /irq/), ["irq 10 edges 0"]);
  pico.serialWrite(bytes("i")); for (let i = 0; i < 10; i++) pico.run(1, 2000);
  pico.setInput("GP3", false); pico.run(1, 2000); pico.setInput("GP3", true);
  assert.deepEqual(ask(pico, "", /irq/), ["irq 10 edges 101"]);
  assert.match(ask(pico, "d", /dma/)[0], /^dma 361 (19|20) us$/); // hundreds of microseconds
});

test("the floating-point functions of the boot ROM replacement are exact to single and double precision", () => {
  const [line] = ask(boot(), "m", /maths/), values = line.split(" ").slice(1).map(Number), x = 1.25, y = -3.5;
  [x / 3, Math.sin(x), Math.sqrt(x), Math.exp(y), y / 7, -3500].forEach((expected, i) => assert.ok(Math.abs(values[i] - expected) < (i < 3 ? 2e-6 : 1e-9), `${i}: ${values[i]}`));
});

test("the flash keeps what the program writes, and the watchdog and RUN restart the program", () => {
  const pico = boot();
  assert.deepEqual(ask(pico, "f", /flash/), ["flash 255 1 255"]);
  assert.deepEqual(ask(pico, "r", /ready/), ["ready 1 7"]);
  assert.deepEqual(ask(pico, "f", /flash/), ["flash 1 2 255"]);
  const before = pico.seconds; pico.setReset(true); pico.run(5);
  assert.equal(pico.seconds, before); assert.equal(pico.pin("GP25"), null); assert.equal(pico.led, false);
  pico.setReset(false); assert.deepEqual(ask(pico, "", /ready/), ["ready 0 0"]); assert.equal(pico.led, true);
  pico.reset(); assert.equal(pico.seconds, 0);
  assert.deepEqual(ask(pico, "", /ready/), ["ready 0 0"]);
  assert.deepEqual(ask(pico, "f", /flash/), ["flash 2 3 255"]);
});

test("a program that stops or asks for what is not emulated says so", () => {
  for (const [command, diagnostic] of [["c", "second core"], ["x", "hard fault"], ["e", "breakpoint"], ["u", "USB boot mode"]]) {
    const pico = boot(); ask(pico, command, /never/, 30);
    assert.equal(pico.diagnostic, diagnostic); pico.run(400, 1);
    if (diagnostic === "second core") assert.equal(pico.pendingCycles, 0, "a program that stopped is not late");
    pico.reset(); assert.equal(pico.diagnostic, null); assert.deepEqual(ask(pico, "", /ready/), ["ready 0 0"]);
  }
});

test("a program behind real time runs slower and does not catch up later", () => {
  const pico = boot(); pico.run(400, 0.01);
  assert.ok(pico.speedRatio < 1); assert.ok(pico.pendingCycles > 0.3 * PICO.hz);
  pico.run(1, 0); assert.ok(pico.pendingCycles < 0.06 * PICO.hz);
});

test("only an image with an RP2040 boot sector loads, from HEX or UF2", () => {
  const image = parseHex(HEX, PICO.flash, PICO.origin); let used = image.length; while (image[used - 1] === 0xff) used--;
  const uf2 = encodeUf2(image.subarray(0, used), FAMILIES.RP2040), hex = uf2ToHex(uf2);
  assert.deepEqual(parseHex(hex, PICO.flash, PICO.origin), image); boot(hex);
  assert.throws(() => uf2ToHex(encodeUf2(image.subarray(0, 512), FAMILIES["RP2350 Arm Secure"])), /family/);
  const ram = encodeUf2(image.subarray(0, 256), FAMILIES.RP2040); new DataView(ram.buffer).setUint32(12, 0x20000000, true);
  assert.throws(() => uf2ToHex(ram), /runs from RAM/);
  assert.throws(() => new Pico(":020000041000EA\n:0400000001020304F2\n:00000001FF"), /no RP2040 boot sector/);
  assert.throws(() => new Pico(":0400000001020304F2\n:00000001FF"), /does not fit/);
  assert.throws(() => new Pico(""), /empty/);
});

const PARTS = partDef("raspberry-pi-pico")!, pin = (type: string, label: string) => partDef(type)!.pins.find(p => (p.label ?? p.id) === label)!.id, gp = (label: string) => `p:${pin(PARTS.type, label)}`;
const part = (id: string, type: string, x: number, props?: Record<string, string>): PartInst => ({ id, type, x, y: 10, ...(props ? { props } : {}) });
const circuit = (parts: PartInst[], wires: [string, string][]): CircuitDoc => ({ ...emptyCircuit(), parts: [part("p", PARTS.type, 0), ...parts], wires: wires.map(([a, b], i) => ({ id: `w${i}`, a, b })), firmware: { p: HEX } });
function bench(doc: CircuitDoc) {
  const runtime = new CircuitRuntime(); runtime.configure(doc);
  runtime.update({ powered: true, running: true, testing: false, pins: {} });
  const mcu = () => new Map(runtime.packet().mcus).get("p")!;
  const send = (commands: string, last: RegExp, limitMs = 200) => {
    const from = mcu().serial.length, lines = () => mcu().serial.slice(from).split("\r\n").slice(0, -1);
    runtime.serial("p", bytes(commands));
    for (let ms = 0; ms < limitMs && !last.test(lines().at(-1) ?? ""); ms++) runtime.advance(1, 2000);
    return lines();
  };
  assert.deepEqual(send("", /ready/), ["ready 0 0"]);
  return { runtime, mcu, send };
}

test("the board table of the Pico matches its pins, and other boards keep their emulator", () => {
  assert.deepEqual(CATALOG.filter(d => d.role === "rp2040").map(d => d.type), [...MCU_BOARDS.keys()].filter(type => !AVR_BOARDS.has(type)));
  const labels = PARTS.pins.map(p => p.label!);
  assert.deepEqual(labels.filter(l => /^GP/.test(l)).sort(), Object.keys(PICO.pins).sort());
  for (const name of [PICO.reset, "ADC_VREF", "VSYS"]) assert.ok(labels.includes(name), name);
});

test("a Pico lights an LED, reads a button and a potentiometer, and restarts from RUN", () => {
  const doc = circuit([part("r", "resistor", 50, { value: "220" }), part("d", "led", 60), part("b", "button", 70), part("v", "potentiometer", 80, { position: "75" }), part("s", "button", 90)],
    [[gp("GP2"), "r:1"], ["r:2", "d:A"], ["d:K", gp("GND")], [gp("GP3"), "b:1"], ["b:3", gp("GND")], [gp("ADC_VREF"), "v:3"], [gp("GP27"), "v:2"], [gp("AGND"), "v:1"], [gp("RUN"), "s:1"], ["s:3", gp("GND")]]);
  const { runtime, mcu, send } = bench(doc), press = (id: string, pressed: boolean) => { doc.parts.find(p => p.id === id)!.pressed = pressed; runtime.configure(doc); };
  assert.equal(mcu().led, true); assert.deepEqual(send("lg", /pins/), ["pins 1 1 0 0"]); assert.equal(mcu().led, false);
  const packet = runtime.packet(), current = packet.dc!.parts.d.current!;
  assert.equal(new Map(packet.leds).get("d"), true); assert.ok(current > 0.004 && current < 0.006, `${current} A`);
  assert.equal(send("a", /robin/)[0].split(" ")[2], "3072");
  press("b", true); assert.deepEqual(send("g", /pins/), ["pins 1 0 0 0"]);
  press("s", true); runtime.advance(5, 2000); assert.equal(new Map(runtime.packet().leds).get("d"), false);
  press("s", false); assert.deepEqual(send("", /ready/), ["ready 0 0"]);
});

test("a voltage divider on a Pico input is read by its voltage, and 5 V on a pin gives a warning", () => {
  const divider = (ohms: string) => circuit([part("a", "resistor", 50, { value: "10k" }), part("b", "resistor", 60, { value: ohms })], [[gp("VBUS"), "a:1"], ["a:2", gp("GP5")], [gp("GP5"), "b:1"], ["b:2", gp("GND")]]);
  for (const [ohms, level] of [["15k", 1], ["1k", 0]] as const) {
    const { runtime, send } = bench(divider(ohms));
    assert.deepEqual(send("g", /pins/), [`pins 1 1 0 ${level}`]); assert.ok(!runtime.packet().warnings.some(w => /5 V tolerant/.test(w)));
  }
  assert.ok(bench(divider("100k")).runtime.packet().warnings.some(w => /5 V tolerant/.test(w)));
});

test("the outputs of the Pico share a limit of 50 mA", () => {
  const load = (ohms: string) => { const { runtime, send } = bench(circuit([part("r", "resistor", 50, { value: ohms })], [[gp("GP2"), "r:1"], ["r:2", gp("GND")]])); send("g", /pins/); runtime.advance(1, 2000); return runtime; };
  const safe = load("100").packet(); assert.deepEqual(safe.damage, {});
  const over = load("10"); for (let i = 0; i < 21; i++) over.advance(100, 1);
  const { damage } = over.packet(); assert.equal(damage!.p.cause, "rp2040"); assert.equal(damage!.p.limit, 50);
  assert.deepEqual(readCircuit({ ...circuit([], []), damage }).damage, damage);
});

const rows = (frame: string | null | undefined) => { assert.ok(frame, "panel lit"); const bits = Buffer.from(frame, "base64"); return Array.from({ length: 128 }, (_, x) => Array.from({ length: 8 }, (_, y) => (bits[(y * 128 + x) >> 3] >> (7 - (x & 7)) & 1) << y).reduce((a, b) => a | b)); };
test("the Pico draws on SSD1306 displays through its I2C and SPI peripherals, and bit-banged I2C sees the acknowledge bit", () => {
  const wire = (id: string, type: string, pins: Record<string, string>) => Object.entries(pins).map(([label, to]) => [`${id}:${pin(type, label)}`, gp(to)] as [string, string]), supply = { VCC: "3V3(OUT)", GND: "GND" };
  const doc = circuit([part("i", "oled-ssd1306", 50), part("s", "oled-ssd1306-spi", 70)], [
    ...wire("i", "oled-ssd1306", { ...supply, SDA: "GP4", SCL: "GP5" }), ...wire("s", "oled-ssd1306-spi", { ...supply, D0: "GP18", D1: "GP19", CS: "GP17", DC: "GP20", RES: "GP21" })]);
  const { runtime, send } = bench(doc), [scan, row] = send("2", /row/);
  assert.match(scan, /: 3c$/);
  assert.ok(Math.abs(Number(row.split(" ")[1]) - 130 * 9 / 0.4) < 60, row); // 130 bytes of nine clocks at 400 kHz
  assert.equal(send("s", /spi/)[0], "spi 7812500"); for (let i = 0; i < 2; i++) runtime.advance(1, 2000);
  const frames = new Map(runtime.packet().displays);
  assert.deepEqual(rows(frames.get("i")), Array.from({ length: 128 }, (_, x) => x));
  assert.deepEqual(rows(frames.get("s")), Array.from({ length: 128 }, (_, x) => 255 - x));
  assert.deepEqual(send("b", /soft/), ["soft 1 0 1"]);
});

test("a circuit keeps the firmware of a Pico, and the LED on GP25 has no circuit net", () => {
  assert.equal(readCircuit(circuit([], [])).firmware?.p, HEX);
  const led = PARTS.style!.components!.find(c => c.ref === "D2")!;
  assert.equal(boardLedState(PARTS, led, () => 1, () => 3.3), null);
});
