import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../../tools/mcp/server.ts";
import type { Context } from "../../tools/mcp/tools.ts";
import { encodeUf2, FAMILIES } from "../../src/hw/uf2.ts";
import { parseHex } from "../../src/mcu/avr.ts";
import { PICO } from "../../src/mcu/boards.ts";

const root = join(import.meta.dirname, "..", "..");
const example = join(root, "public", "examples", "tinyml", "joystick.sbproj");
const work = mkdtempSync(join(tmpdir(), "siliconbench-bench-"));
const handle = createServer({ root, allow: [work] } as Context, "0.0.0");
const call = <T = Record<string, any>>(name: string, args: object): T => {
  const r = handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })!.result as { isError?: boolean; content: { text: string }[]; structuredContent?: unknown };
  if (r.isError) throw new Error(r.content[0].text);
  return r.structuredContent as T;
};
test.after(() => rmSync(work, { recursive: true, force: true }));

test("an agent moves the joystick and reads the classifier output through the bench tools", () => {
  const open = call("bench_open", { circuit: example });
  const session = open.session as string;
  assert.ok(open.parts.some((p: { id: string; firmware?: boolean }) => p.id === "u" && p.firmware));
  const look = (x: number, y: number) => {
    call("bench_set", { session, part: "px", prop: "position", value: String(x) });
    call("bench_set", { session, part: "py", prop: "position", value: String(y) });
    call("bench_read", { session });
    return call("bench_run", { session, ms: 5, pins: ["u:D2", "u:D3", "u:D4", "u:D5", "u:D6", "px:2"] });
  };
  const up = look(50, 95);
  assert.match(up.serial.u.text, /up\r\n/);
  assert.equal(up.pins["u:D3"].level, 1);
  assert.ok(Math.abs(up.pins["px:2"].volts - 2.5) < 0.01);
  assert.equal(up.leds.d1, true);
  const right = look(95, 50);
  assert.match(right.serial.u.text, /right\r\n/);
  assert.doesNotMatch(right.serial.u.text, /up\r\n/, "serial reads return only new output");
  assert.equal(right.pins["u:D6"].level, 1);
  assert.equal(right.pins["u:D3"].level, 0);
  assert.equal(right.timeMs, 10);
  assert.throws(() => call("bench_set", { session, part: "px", prop: "colour", value: "x" }), /no property/);
  assert.throws(() => call("bench_set", { session, part: "px", pressed: true }), /not a push button/);
  assert.throws(() => call("bench_run", { session, ms: 0 }), /ms must be/);
  assert.throws(() => call("bench_read", { session, pins: ["u:NOPE"] }), /Unknown pin/);
  assert.deepEqual(call("bench_close", { session }), { closed: true });
  assert.throws(() => call("bench_read", { session }), /Unknown session/);
});

test("compile_model writes Intel HEX inside the allowed folders only", () => {
  const model = join(root, "public", "examples", "tinyml", "joystick.model.json"), out = join(work, "joystick.hex");
  const r = call("compile_model", { model, out });
  assert.equal(r.report.matches, r.report.samples);
  assert.match(readFileSync(out, "utf8"), /^:10000000/);
  assert.throws(() => call("compile_model", { model, out: join(tmpdir(), "elsewhere.hex") }), /outside the folders/);
  assert.throws(() => call("compile_model", { model, out: join(work, "x.bin") }), /\.hex/);
});

test("bench_open loads a model as firmware for an Arduino part", () => {
  const open = call("bench_open", { circuit: example, firmware: { u: join(root, "public", "examples", "tinyml", "joystick.model.json") } });
  assert.equal(open.models.u.matches, open.models.u.samples);
  assert.throws(() => call("bench_open", { circuit: example, firmware: { px: "x.hex" } }), /not an Arduino/);
  call("bench_close", { session: open.session });
});

test("bench_open runs a Mega 2560 sketch with the memory of its board and refuses a model there", () => {
  const circuit = join(work, "mega.json"), hex = join(root, "tests", "fixtures", "mega2560", "mega.hex");
  writeFileSync(circuit, JSON.stringify({ format: "siliconbench-circuit", version: 3, parts: [{ id: "m", type: "arduino-mega-2560", x: 0, y: 0 }], wires: [], joints: [] }));
  const { session } = call("bench_open", { circuit, firmware: { m: hex } });
  call("bench_run", { session, ms: 1 }); // the firmware enables its receiver
  call("bench_serial", { session, part: "m", text: "m" });
  assert.equal(call("bench_run", { session, ms: 5 }).serial.m.text, "far 1 \n");
  call("bench_close", { session });
  assert.throws(() => call("bench_open", { circuit, firmware: { m: join(root, "public", "examples", "tinyml", "joystick.model.json") } }), /arduino-mega-2560 needs a \.hex file/);
  assert.throws(() => call("bench_open", { circuit: example, firmware: { u: hex } }), /does not fit/);
});

test("bench_open runs a UF2 file on a Raspberry Pi Pico and limits the cycles of a run by its clock", () => {
  const circuit = join(work, "pico.json"), hex = join(root, "tests", "fixtures", "pico", "pico.hex"), uf2 = join(work, "pico.uf2");
  writeFileSync(circuit, JSON.stringify({ format: "siliconbench-circuit", version: 3, parts: [{ id: "p", type: "raspberry-pi-pico", x: 0, y: 0 }, { id: "u", type: "arduino-uno-r3", x: 0, y: 0 }], wires: [], joints: [] }));
  writeFileSync(uf2, encodeUf2(parseHex(readFileSync(hex, "utf8"), PICO.flash, PICO.origin).subarray(0, 64 * 1024), FAMILIES.RP2040));
  const { session } = call("bench_open", { circuit, firmware: { p: uf2 } });
  assert.match(call("bench_run", { session, ms: 30 }).serial.p.text, /ready 0 0/);
  call("bench_serial", { session, part: "p", text: "g" });
  const { serial, pins } = call("bench_run", { session, ms: 5, pins: ["p:P4"] });
  assert.equal(serial.p.text, "pins 1 1 0 0\r\n"); assert.equal(pins["p:P4"].level, 1);
  assert.throws(() => call("bench_run", { session, ms: 1601 }), /ms must be 1 to 1600 /);
  call("bench_close", { session });
  assert.throws(() => call("bench_open", { circuit, firmware: { u: uf2 } }), /HEX/);
  assert.throws(() => call("bench_open", { circuit, firmware: { p: join(root, "public", "examples", "tinyml", "joystick.model.json") } }), /raspberry-pi-pico needs a \.uf2 or \.hex file/);
});

test("bench sessions are private to their server, validate before advancing and cap MCU cycles", () => {
  const session = call("bench_open", { circuit: example }).session as string;
  const other = createServer({ root, allow: [work] } as Context, "0.0.0");
  const r = other({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "bench_read", arguments: { session } } })!.result as { isError?: boolean };
  assert.equal(r.isError, true, "another server cannot read this session");
  assert.throws(() => call("bench_run", { session, ms: 5, pins: ["u:NOPE"] }), /Unknown pin/);
  assert.equal(call("bench_read", { session }).timeMs, 0, "a rejected run does not advance time");
  assert.throws(() => call("bench_run", { session, ms: 20_000 }), /ms must be 1 to 10000/);
  assert.throws(() => call("bench_set", { session, part: "px", pressed: true, prop: "position", value: "10" }), /not a push button/);
  assert.equal(call("bench_run", { session, ms: 2, pins: ["px:2"] }).pins["px:2"].volts.toFixed(2), "2.50", "a rejected set changes nothing");
  assert.equal(call("bench_serial", { session, part: "u", text: "hi" }).queued, 2);
  assert.throws(() => call("bench_serial", { session, part: "px", text: "x" }), /no firmware/);
  call("bench_close", { session });
});
