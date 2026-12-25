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

test("the flags of the serial port follow the data in UDR0, not the writes to its control registers", () => {
  const UCSR0A = 0xc0, UCSR0B = 0xc1, UDR0 = 0xc6, RXC0 = 0x80, TXC0 = 0x40, UDRE0 = 0x20, RXEN0 = 0x10, TXEN0 = 8, U2X0 = 2;
  const uno = new AvrUno(hex([0xcfff])), { cpu } = uno, flags = () => cpu.data[UCSR0A] & (RXC0 | TXC0 | UDRE0);
  cpu.writeData(UCSR0B, RXEN0 | TXEN0);
  uno.serialWrite([65]); uno.run(1, 1000);
  // The same writes as a second Serial.begin().
  cpu.writeData(UCSR0A, U2X0); assert.equal(flags(), RXC0 | UDRE0);
  cpu.writeData(UCSR0B, RXEN0 | TXEN0); assert.equal(flags(), RXC0 | UDRE0);
  assert.equal(cpu.readData(UDR0), 65); assert.equal(flags(), UDRE0);
  cpu.writeData(UDR0, 66); assert.equal(flags(), 0);
  uno.run(1, 1000); assert.equal(flags(), TXC0 | UDRE0);
  cpu.writeData(UCSR0A, U2X0); assert.equal(flags(), TXC0 | UDRE0);
  cpu.writeData(UCSR0A, U2X0 | TXC0); assert.equal(flags(), UDRE0);
  uno.serialWrite([67]); uno.run(1, 1000); assert.equal(flags(), RXC0 | UDRE0);
  cpu.writeData(UCSR0B, TXEN0); assert.equal(flags(), UDRE0);
});

test("the transmit interrupt repeats until UDR0 is written or it is disabled, one instruction of the program apart", () => {
  // rjmp main ; USART_UDRE: inc r16 ; reti ; main: sei ; loop: inc r17 ; rjmp loop
  const uno = new AvrUno(hex(Object.assign(Array(0x2b).fill(0), { 0: 0xc027, 0x26: 0x9503, 0x27: 0x9518, 0x28: 0x9478, 0x29: 0x9513, 0x2a: 0xcffe })));
  const { cpu } = uno, UCSR0B = 0xc1, UDR0 = 0xc6, TXEN0 = 8, UDRIE0 = 0x20, count = () => { const before = [cpu.data[16], cpu.data[17]]; uno.run(0.01, 1000); return [16, 17].map((r, i) => (cpu.data[r] - before[i]) & 0xff); };
  assert.equal(count()[0], 0);
  cpu.writeData(UCSR0B, TXEN0 | UDRIE0);
  const [interrupts, steps] = count(); assert.ok(interrupts > 10 && Math.abs(interrupts / 2 - steps) <= 1, `${interrupts} interrupts, ${steps} steps`);
  cpu.writeData(0xc4, 0xff); cpu.writeData(UDR0, 66); assert.ok(count()[0] <= 1);
  uno.run(3, 1000); assert.ok(count()[0] > 10);
  cpu.writeData(UCSR0B, TXEN0); assert.ok(count()[0] <= 1);
  cpu.writeData(UCSR0B, TXEN0 | UDRIE0); assert.ok(count()[0] > 10);
});
