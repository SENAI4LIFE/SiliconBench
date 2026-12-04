import { test } from "node:test";
import assert from "node:assert/strict";
import { AvrUno, parseHex } from "../../src/mcu/avr.ts";

const record = (addr: number, type: number, data: number[]) => {
  const b = [data.length, addr >> 8, addr & 0xff, type, ...data];
  const sum = (0x100 - (b.reduce((a, x) => a + x, 0) & 0xff)) & 0xff;
  return ":" + [...b, sum].map((x) => x.toString(16).padStart(2, "0").toUpperCase()).join("");
};
const hex = (words: number[]) => [record(0, 0, words.flatMap((w) => [w & 0xff, w >> 8])), ":00000001FF"].join("\n");

test("parseHex reads data records and rejects bad checksums", () => {
  const img = parseHex(hex([0x9a25, 0xcfff]));
  assert.deepEqual([...img.slice(0, 4)], [0x25, 0x9a, 0xff, 0xcf]);
  assert.throws(() => parseHex(":0400000025 9A2D9A00".replace(" ", "")), /checksum|Bad/);
  assert.throws(() => parseHex(""), /empty/);
});

test("a sketch drives D13 and reads D2", () => {
  // sbi DDRB,5 ; sbi PORTB,5 ; sbi PORTD,2 (pull-up on D2) ; loop: in r16,PIND ; rjmp loop
  const uno = new AvrUno(hex([0x9a25, 0x9a2d, 0x9a5a, 0xb109, 0xcffe]));
  uno.run(1);
  assert.equal(uno.pin("D13"), "high");
  assert.equal(uno.pin("D2"), "pullup");
  assert.equal(uno.pin("D12"), "input");
  uno.setInput("D2", false);
  uno.run(1);
  assert.equal(uno.cpu.data[16] & 4, 0);
  uno.setInput("D2", true);
  uno.run(1);
  assert.equal(uno.cpu.data[16] & 4, 4);
});

const BLINK = hex([0x9a25, 0x9a1d, 0xe12e, 0xe080, 0xe090, 0x9701, 0xf7f1, 0x952a, 0xf7e1, 0xcff7]);

test("a busy-wait blink toggles D13 about every half second", () => {
  const uno = new AvrUno(BLINK);
  const seen: string[] = [];
  for (let t = 0; t < 1600; t += 50) { uno.run(50, 1e9); seen.push(uno.pin("D13")!); }
  const toggles = seen.filter((s, i) => i && s !== seen[i - 1]).length;
  assert.ok(toggles >= 2 && toggles <= 4, `toggles ${toggles}: ${seen.join(",")}`);
});

test("analog pins feed the ADC", () => {
  const uno = new AvrUno(hex([0xcfff]));
  uno.setInput("A0", true);
  assert.equal((uno as unknown as { adc: { channelValues: number[] } }).adc.channelValues[0], 5);
});

test("serial snapshots expose absolute buffer offsets and leading-line boundaries", () => {
  const uno = new AvrUno(hex([0xcfff]));
  const send = (text: string) => { for (const c of text) uno.cpu.writeData(0xc6, c.charCodeAt(0)); };
  send("x:1\n" + "a".repeat(7996));
  assert.equal(uno.serialOffset, 0); assert.equal(uno.serialStartsLine, true);
  send("b"); assert.equal(uno.serialOffset, 1); assert.equal(uno.serialStartsLine, false);
  send("cde"); assert.equal(uno.serialOffset, 4); assert.equal(uno.serialStartsLine, true);
  assert.equal(uno.serial.length, 8000);
});
