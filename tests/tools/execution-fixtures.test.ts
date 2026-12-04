import { checkCounter, checkAvr } from "../helpers/execution-checks.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Esp32Link } from "../../src/mcu/esp32-link.ts";

const fixture = (path: string) => readFileSync(new URL("../fixtures/execution/" + path, import.meta.url), "utf8");


test("mandatory offline C5G structural compiler fixture executes through pin mapping", () => checkCounter(fixture("structural.v")));
test("mandatory offline UNO and Nano firmware fixture drives each board's D13 pin", () => checkAvr(fixture("gpio.hex")));
test("mandatory offline ESP32 UART transport fixture uploads bytes and closes its socket", () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "WebSocket"), sent: string[] = [];
  let socket: any, closed = 0;
  Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: class {
    readyState = 1; bufferedAmount = 0; onopen?: () => void; onmessage?: (event: { data: string }) => void;
    constructor() { socket = this; }
    send(value: string) { sent.push(value); }
    close() { closed++; }
    static OPEN = 1;
  } });
  try {
    const link = new Esp32Link(); link.start("ws://localhost:8765/?token=test", new ArrayBuffer(4)); socket.onopen();
    socket.onmessage({ data: JSON.stringify({ type: "serial", data: "SB_UART_OK\n" }) });
    assert.equal(link.serial, "SB_UART_OK\n"); assert.ok(sent.some(value => JSON.parse(value).type === "flash"));
    link.stop(); assert.equal(closed, 1);
  } finally { if (old) Object.defineProperty(globalThis, "WebSocket", old); else Reflect.deleteProperty(globalThis, "WebSocket"); }
});
