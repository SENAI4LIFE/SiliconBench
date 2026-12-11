import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { connect } from "node:net";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ByteReader, Cancelled, WebSerialBytePort, type BytePort, type Signals } from "../../src/hw/port.ts";
import { Stk500, toIntelHex, vectorTable, usedLength } from "../../src/hw/stk500.ts";
import { EspRom, slipDecode, slipEncode } from "../../src/hw/esp-rom.ts";
import { MicroPython, MicroPythonError, parsePy, pyString } from "../../src/hw/micropython.ts";
import { encodeUf2, FAMILIES, inspectUf2, parseInfoUf2 } from "../../src/hw/uf2.ts";
import { Stm32Boot, STM32_FLASH } from "../../src/hw/stm32.ts";
import { md5 } from "../../src/hw/md5.ts";
import { c5gDevices, HwBridge, joinBridge, validBridgeUrl } from "../../src/hw/bridge.ts";
import { fpgaTarget, mcuTarget, MCU_TARGETS } from "../../src/hw/targets.ts";
import { parseHex } from "../../src/mcu/avr.ts";
import { esc } from "../../src/ui/dom.ts";
import { translationIn } from "../../src/ui/i18n.ts";
import "../../src/ui/hardware-translations.ts";
import { validateBitstream } from "../../src/core/project.ts";

const { commandFor, parseJtagconfig, CABLE } = await import(new URL("../../tools/bridges/hw-bridge.mjs", import.meta.url).href);
const { idleArg, originArg, serveLocal } = await import(new URL("../../tools/bridges/local-ws.mjs", import.meta.url).href);

class MockPort implements BytePort {
  private queue: number[] = [];
  readonly signalLog: Signals[] = [];
  private readonly device: (data: Uint8Array, reply: (bytes: ArrayLike<number>) => void) => void;
  constructor(device: (data: Uint8Array, reply: (bytes: ArrayLike<number>) => void) => void) { this.device = device; }
  async write(data: Uint8Array) { this.device(data, (b) => { this.queue.push(...Array.from(b)); }); }
  async read(timeoutMs: number) {
    if (!this.queue.length) await new Promise((ok) => setTimeout(ok, Math.min(timeoutMs, 5)));
    const out = Uint8Array.from(this.queue); this.queue = []; return out;
  }
  async signals(s: Signals) { this.signalLog.push(s); }
  async close() {}
}

function optiboot(flash: Uint8Array) {
  let buf: number[] = [], addr = 0;
  const lengths: Record<number, number> = { 0x30: 2, 0x41: 3, 0x42: 22, 0x50: 2, 0x51: 2, 0x55: 4, 0x75: 2, 0x74: 5 };
  return (data: Uint8Array, reply: (b: ArrayLike<number>) => void) => {
    buf.push(...data);
    for (;;) {
      if (!buf.length) return;
      const c = buf[0], n = c === 0x64 ? (buf.length >= 3 ? 5 + ((buf[1] << 8) | buf[2]) : Infinity) : lengths[c];
      if (n === undefined) { buf.shift(); continue; }
      if (buf.length < n) return;
      const cmd = buf.splice(0, n);
      assert.equal(cmd.at(-1), 0x20, "every STK500 command ends with Sync_CRC_EOP");
      if (c === 0x41) reply([0x14, cmd[1] === 0x81 ? 8 : 3, 0x10]);
      else if (c === 0x75) reply([0x14, 0x1e, 0x95, 0x0f, 0x10]);
      else if (c === 0x55) { addr = (cmd[1] | (cmd[2] << 8)) * 2; reply([0x14, 0x10]); }
      else if (c === 0x64) { flash.set(cmd.slice(4, -1), addr); reply([0x14, 0x10]); }
      else if (c === 0x74) { const len = (cmd[1] << 8) | cmd[2]; reply([0x14, ...flash.subarray(addr, addr + len), 0x10]); }
      else reply([0x14, 0x10]);
    }
  };
}

test("STK500: Optiboot sync, signature, upload with read-back verification and flash dump", async () => {
  const flash = new Uint8Array(0x8000).fill(0xff);
  const port = new MockPort(optiboot(flash)), avr = new Stk500(port);
  await avr.reset();
  assert.deepEqual(port.signalLog, [{ dtr: false, rts: false }, { dtr: true, rts: true }]);
  await avr.sync();
  const info = await avr.identify();
  assert.equal(info.chip, "ATmega328P");
  assert.equal(info.bootloader, "8.3");
  assert.equal(info.appLimit, 0x7800);
  const image = new Uint8Array(0x8000).fill(0xff);
  for (let i = 0; i < 300; i++) image[i] = (i * 7) & 0xff;
  image.set([0x0c, 0x94, 0x34, 0x00], 0);
  assert.equal(await avr.write(image, info.appLimit), 300);
  assert.deepEqual(flash.subarray(0, 384), image.subarray(0, 384));
  const back = await avr.read(0, 0x8000);
  assert.deepEqual(back, flash);
  assert.equal(vectorTable(back)[0].text, "jmp 0x0068");
  assert.deepEqual(parseHex(toIntelHex(back)), back);
  await assert.rejects(avr.write(new Uint8Array(0x8000).fill(0), 0x7e00), /at most 32256/);
});

test("STK500: a corrupted page fails verification", async () => {
  const flash = new Uint8Array(0x8000).fill(0xff), device = optiboot(flash);
  const port = new MockPort((d, reply) => device(d, (b) => reply(Array.from(b).map((x, i, a) => a.length > 100 && i === 5 ? x ^ 1 : x))));
  const avr = new Stk500(port), image = new Uint8Array(256).fill(0x11);
  await avr.sync();
  await assert.rejects(avr.write(image, 0x7e00), /Verification failed/);
  assert.equal(usedLength(new Uint8Array([1, 2, 0xff, 0xff])), 2);
});

function espRom(readBytes = 64) {
  const flash = new Uint8Array(4 << 20).fill(0xff), regs = new Map<number, number>([[0x40001000, 0x00f01d83], [0x3ff5a004, 0x12345678], [0x3ff5a008, 0x0000a4cf]]);
  let pending: number[] = [], inFrame = false, begin = { offset: 0, size: 0 };
  const u32 = (b: Uint8Array, o: number) => new DataView(b.buffer, b.byteOffset).getUint32(o, true);
  const respond = (op: number, value: number, data: ArrayLike<number> = []) => {
    const body = [...Array.from(data), 0, 0, 0, 0], head = new Uint8Array(8), d = new DataView(head.buffer);
    head[0] = 1; head[1] = op; d.setUint16(2, body.length, true); d.setUint32(4, value >>> 0, true);
    return slipEncode(Uint8Array.from([...head, ...body]));
  };
  return {
    flash,
    device: (data: Uint8Array, reply: (b: ArrayLike<number>) => void) => {
      for (const byte of data) {
        if (byte === 0xc0) {
          if (inFrame && pending.length) {
            const p = slipDecode(Uint8Array.from(pending)), op = p[1], body = p.subarray(8);
            if (op === 0x08) { for (let i = 0; i < 8; i++) reply(respond(op, 0x552014)); }
            else if (op === 0x14) { const unsupported = respond(op, 0); unsupported[9] = 1; unsupported[10] = 5; reply(unsupported); }
            else if (op === 0x0a) { const a = u32(body, 0); reply(respond(op, a === 0x3ff42000 ? 0 : a === 0x3ff42080 ? 0x1640ef : regs.get(a) ?? 0)); }
            else if (op === 0x09) { regs.set(u32(body, 0), u32(body, 4)); reply(respond(op, 0)); }
            else if (op === 0x02) { begin = { offset: u32(body, 12), size: u32(body, 0) }; reply(respond(op, 0)); }
            else if (op === 0x03) {
              assert.equal(u32(body, 0), 0x400);
              assert.equal(u32(p, 4), body.subarray(16).reduce((sum, b) => sum ^ b, 0xef));
              const seq = u32(body, 4);
              flash.set(body.subarray(16), begin.offset + seq * 0x400);
              reply(respond(op, 0));
            }
            else if (op === 0x0e) { const a = u32(body, 0); reply(respond(op, 0, flash.subarray(a, a + readBytes))); }
            else if (op === 0x13) { const a = u32(body, 0), n = u32(body, 4); reply(respond(op, 0, new TextEncoder().encode(createHash("md5").update(flash.subarray(a, a + n)).digest("hex")))); }
            else reply(respond(op, 0));
            pending = [];
          }
          inFrame = true;
        } else if (inFrame) pending.push(byte);
      }
    }
  };
}

test("ESP32 ROM: SLIP framing escapes both special bytes", () => {
  const raw = Uint8Array.from([1, 0xc0, 2, 0xdb, 3]);
  assert.deepEqual([...slipEncode(raw)], [0xc0, 1, 0xdb, 0xdc, 2, 0xdb, 0xdd, 3, 0xc0]);
  assert.deepEqual(slipDecode(slipEncode(raw).subarray(1, -1)), raw);
  assert.throws(() => slipDecode(Uint8Array.of(0xdb)), /SLIP escape/);
});

test("ESP32 ROM: sync, chip, MAC and flash ID, then write, MD5 check and read back", async () => {
  const rom = espRom(), port = new MockPort(rom.device), esp = new EspRom(port);
  await esp.resetIntoBootloader();
  assert.deepEqual(port.signalLog.slice(0, 2), [{ dtr: false, rts: true }, { dtr: true, rts: false }]);
  await esp.sync();
  const info = await esp.identify();
  assert.equal(info.chip, "ESP32");
  assert.equal(info.mac, "a4:cf:12:34:56:78");
  assert.equal(info.flashSize, 4 << 20);
  assert.equal(info.flashMaker, "Winbond");
  const image = Uint8Array.from({ length: 2500 }, (_, i) => (i * 13) & 0xff);
  await esp.writeFlash(0x10000, image);
  assert.deepEqual(rom.flash.subarray(0x10000, 0x10000 + image.length), image);
  assert.equal(rom.flash[0x10000 + image.length], 0xff);
  assert.equal(await esp.md5(0x10000, image.length), md5(image));
  assert.deepEqual(await esp.readFlash(0x10000, 200), image.subarray(0, 200));
  await assert.rejects(esp.writeFlash(0x10001, image), /4 KB/);
  await assert.rejects(esp.writeFlash(0x400000, image), /outside/);
  await assert.rejects(esp.readFlash(0, 0), /outside/);
});

function rawRepl(files: Map<string, Uint8Array>) {
  let raw = false, code: number[] = [];
  const enc = new TextEncoder();
  const run = (src: string): [string, string] => {
    if (src.startsWith("raise")) return ["", "Traceback (most recent call last):\nValueError: bad"];
    if (src.includes("os.ilistdir")) return [`[${[...files].map(([n, d]) => `('${n.slice(1)}', False, ${d.length})`).join(", ")}, ('lib', True, 0)]\n`, ""];
    if (src.includes("hexlify(b)")) { const name = /open\('([^']+)'/.exec(src)![1]; return [Buffer.from(files.get(name) ?? []).toString("hex") + "\n", ""]; }
    if (src.includes("open(") && src.includes("'wb'")) {
      const path = /open\('([^']+)'/.exec(src)![1];
      files.set(path, new Uint8Array());
      return ["", ""];
    }
    if (src.includes("unhexlify")) {
      const path = /open\('([^']+)'/.exec(src)![1];
      const hex = /unhexlify\('([0-9a-f]*)'\)/.exec(src)![1];
      files.set(path, Uint8Array.from([...files.get(path)!, ...Buffer.from(hex, "hex")]));
      return ["", ""];
    }
    if (src.includes("os.rename")) {
      const [, from, to] = /os.rename\('([^']+)', '([^']+)'\)/.exec(src)!;
      files.set(to, files.get(from)!);
      files.delete(from);
      return ["", ""];
    }
    if (src.includes("sys.implementation")) return ["('micropython 1.24.1', 'Raspberry Pi Pico 2 W with RP2350', '1.24.1', 'e66164084373532b', 150000000, 480000, 12000, 1441792, 1400000)\n", ""];
    return ["", ""];
  };
  return (data: Uint8Array, reply: (b: ArrayLike<number>) => void) => {
    for (const b of data) {
      if (b === 0x01) { raw = true; code = []; reply(enc.encode("raw REPL; CTRL-B to exit\r\n>")); }
      else if (b === 0x02) { raw = false; reply(enc.encode(">>> ")); }
      else if (b === 0x04 && !raw) reply(enc.encode("MPY: soft reboot\r\n>>> "));
      else if (b === 0x04 && raw) { const [out, err] = run(new TextDecoder().decode(Uint8Array.from(code))); code = []; reply([...enc.encode("OK" + out), 4, ...enc.encode(err), 4, ...enc.encode(">")]); }
      else if (raw && b !== 0x03) code.push(b);
    }
  };
}

test("MicroPython raw REPL: board info, listing, reading and writing files, and tracebacks", async () => {
  const files = new Map([["/main.py", new TextEncoder().encode("print('hi')\n")]]);
  const mp = new MicroPython(new MockPort(rawRepl(files)));
  const info = await mp.info();
  assert.equal(info.machine, "Raspberry Pi Pico 2 W with RP2350");
  assert.equal(info.freqHz, 150_000_000);
  const list = await mp.list("/");
  assert.deepEqual(list.map((f) => [f.name, f.dir]), [["lib", true], ["main.py", false]]);
  assert.equal(new TextDecoder().decode(await mp.read("/main.py")), "print('hi')\n");
  const data = Uint8Array.from({ length: 700 }, (_, i) => i & 0xff);
  await mp.write("/blob.bin", data);
  assert.deepEqual(files.get("/blob.bin"), data);
  await assert.rejects(mp.exec("raise ValueError('bad')"), (e) => e instanceof MicroPythonError && /ValueError/.test(e.message));
  await mp.softReset();
  assert.equal(pyString("it's\n"), "'it\\'s\\n'");
  assert.deepEqual(parsePy("[('a\\x41', True, 3), None, -2]"), [["aA", true, 3], null, -2]);
  assert.throws(() => parsePy("(1, __import__('os'))"), /Bad reply/);
});

test("UF2: blocks carry the family ID, address and payload from the format specification", () => {
  const bin = Uint8Array.from({ length: 600 }, (_, i) => i & 0xff), uf2 = encodeUf2(bin, FAMILIES["RP2350 Arm Secure"]);
  assert.equal(uf2.length, 3 * 512);
  const d = new DataView(uf2.buffer);
  assert.equal(d.getUint32(0, true), 0x0a324655);
  assert.equal(d.getUint32(512 + 12, true), 0x10000100);
  assert.equal(d.getUint32(28, true), 0xe48bff59);
  assert.equal(d.getUint32(508, true), 0x0ab16f30);
  assert.equal(uf2[2 * 512 + 32 + 88], 0xff);
  assert.deepEqual(inspectUf2(uf2), { blocks: 3, bytes: 768, families: ["RP2350 Arm Secure"], start: 0x10000000, end: 0x10000300, workaround: false });
  assert.throws(() => inspectUf2(new Uint8Array(512)), /invalid UF2 block/i);
  assert.deepEqual(parseInfoUf2("UF2 Bootloader v1.0\r\nModel: Raspberry Pi RP2\r\nBoard-ID: RPI-RP2\r\n"), { "UF2 Bootloader v1.0": "", Model: "Raspberry Pi RP2", "Board-ID": "RPI-RP2" });
});

function an3155(flash: Uint8Array) {
  let buf: number[] = [], state: "cmd" | "addr" | "len" | "data" | "erase" = "cmd", op = 0, addr = 0;
  return (data: Uint8Array, reply: (b: ArrayLike<number>) => void) => {
    buf.push(...data);
    for (;;) {
      if (state === "cmd") {
        if (buf[0] === 0x7f) { buf.shift(); reply([0x79]); continue; }
        if (buf.length < 2) return;
        const [c, x] = buf.splice(0, 2);
        assert.equal(c ^ x, 0xff);
        op = c;
        if (c === 0x00) reply([0x79, 6, 0x22, 0x00, 0x02, 0x11, 0x21, 0x31, 0x43, 0x79]);
        else if (c === 0x02) reply([0x79, 1, 0x04, 0x10, 0x79]);
        else if (c === 0x43) { reply([0x79]); state = "erase"; }
        else { reply([0x79]); state = "addr"; }
      } else if (state === "addr") {
        if (buf.length < 5) return;
        const a = buf.splice(0, 5);
        assert.equal(a[0] ^ a[1] ^ a[2] ^ a[3], a[4]);
        addr = ((a[0] << 24) | (a[1] << 16) | (a[2] << 8) | a[3]) >>> 0;
        reply([0x79]);
        state = op === 0x11 ? "len" : op === 0x31 ? "data" : "cmd";
      } else if (state === "len") {
        if (buf.length < 2) return;
        const [n] = buf.splice(0, 2), o = addr - STM32_FLASH;
        reply([0x79, ...flash.subarray(o, o + n + 1)]);
        state = "cmd";
      } else if (state === "data") {
        if (!buf.length || buf.length < buf[0] + 3) return;
        const n = buf[0] + 1, block = buf.splice(0, n + 2), payload = block.slice(1, n + 1);
        assert.equal(block.slice(0, n + 1).reduce((x, y) => x ^ y, 0), block[n + 1]);
        flash.set(payload, addr - STM32_FLASH);
        reply([0x79]); state = "cmd";
      } else {
        if (buf.length < 2) return;
        buf.splice(0, 2); flash.fill(0xff); reply([0x79]); state = "cmd";
      }
    }
  };
}

test("STM32 AN3155: identify, global erase, write and read back", async () => {
  const flash = new Uint8Array(0x10000).fill(0), stm = new Stm32Boot(new MockPort(an3155(flash)));
  await stm.init();
  const info = await stm.identify();
  assert.equal(info.pid, 0x410);
  assert.equal(info.version, "2.2");
  await stm.eraseAll();
  assert.equal(flash[100], 0xff);
  const image = Uint8Array.from({ length: 1030 }, (_, i) => (i * 3) & 0xff);
  await stm.write(STM32_FLASH, image);
  assert.deepEqual(await stm.read(STM32_FLASH, image.length), image);
});

test("MD5 matches RFC 1321 test vectors", () => {
  const e = new TextEncoder();
  assert.equal(md5(e.encode("")), "d41d8cd98f00b204e9800998ecf8427e");
  assert.equal(md5(e.encode("The quick brown fox jumps over the lazy dog")), "9e107d9d372bb6826bd81d3542a419d6");
  assert.equal(md5(new Uint8Array(1000).fill(9)), createHash("md5").update(Buffer.alloc(1000, 9)).digest("hex"));
});

const JTAGCONFIG = "1) USB-BlasterII [USB-1]\n  02B020DD   5CGX(BC5|FC5)/5CGTFC5/..\n\n2) USB-Blaster [USB-2]\n  020F30DD   10M50DA(.|ES)/10M50DC\n";

test("Bridge: jtagconfig parsing and the C5G device lookup", () => {
  const cables = parseJtagconfig(JTAGCONFIG);
  assert.deepEqual(cables.map((c: { name: string }) => c.name), ["USB-BlasterII [USB-1]", "USB-Blaster [USB-2]"]);
  assert.equal(cables[0].devices[0].idcode, "02B020DD");
  const [hit] = c5gDevices(cables);
  assert.equal(hit?.cable.name, "USB-BlasterII [USB-1]");
  assert.equal(hit?.device, 1);
  assert.equal(c5gDevices(cables.slice(1)).length, 0);
  assert.equal(c5gDevices([...cables, cables[0]]).length, 2);
});

test("Bridge: only fixed argument lists for installed tools, never shell strings", () => {
  const t = { jtagconfig: "jtagconfig", quartus_pgm: "quartus_pgm", iceprog: null, openFPGALoader: null };
  assert.deepEqual(commandFor(t, { action: "quartus-program", cable: "USB-BlasterII [USB-1]", device: 1 }, "design.sof"), ["quartus_pgm", ["-c", "USB-BlasterII [USB-1]", "-m", "JTAG", "-o", "p;design.sof@1"]]);
  for (const cable of ['-option', "a;b", "a|b", "x".repeat(81)]) { assert.equal(CABLE.test(cable), false); assert.equal(commandFor(t, { action: "quartus-program", cable, device: 1 }, "design.sof"), null); }
  for (const device of [0, 17, 1.5, "1"]) assert.equal(commandFor(t, { action: "quartus-program", cable: "USB-Blaster [USB-1]", device }, "design.sof"), null);
  assert.equal(commandFor(t, { action: "iceprog-program" }, "f"), null);
  assert.equal(commandFor(t, { action: "unknown" }, "f"), null);
  assert.equal(commandFor(t, { action: "quartus-program", cable: ["USB-Blaster"], device: 1 }, "design.sof"), null);
  assert.equal(commandFor(t, { action: "quartus-program", cable: "USB-Blaster", device: 1 }, "elsewhere/design.sof"), null);
  const ice = { ...t, iceprog: "iceprog", openFPGALoader: "openFPGALoader" };
  assert.deepEqual(commandFor(ice, { action: "ofl-detect" }), ["openFPGALoader", ["-b", "icebreaker", "-f", "--detect"]]);
  assert.deepEqual(commandFor(ice, { action: "ofl-program", target: "sram" }, "design.bin"), ["openFPGALoader", ["-b", "icebreaker", "-m", "design.bin"]]);
  assert.equal(commandFor(ice, { action: "iceprog-program", target: "other" }, "design.bin"), null);
});

function handshake(port: number, path: string, origin: string): Promise<string> {
  return new Promise((ok, fail) => {
    const s = connect(port, "127.0.0.1", () => s.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n${origin ? `Origin: ${origin}\r\n` : ""}\r\n`));
    s.once("data", (d) => { ok(String(d).split("\r\n")[0]); s.destroy(); });
    s.on("error", fail);
  });
}

test("Bridge: loopback server needs the token and rejects foreign origins", async () => {
  const ready = new Promise<[number, string]>((ok) => {
    const srv = serveLocal({ port: 0, session: () => () => {}, ready: (port: number, token: string) => ok([port, token]) });
    after.push(() => srv.closeAll());
  });
  const [port, token] = await ready;
  assert.match(await handshake(port, "/?token=wrong", "null"), /403/);
  assert.match(await handshake(port, `/?token=${token}`, "https://evil.example"), /403/);
  assert.match(await handshake(port, `/?token=${token}`, "null"), /101/);
  assert.match(await handshake(port, `/?token=${token}`, "http://localhost:5173"), /101/);
  assert.match(await handshake(port, `/?token=${token}`, "https://example.github.io"), /403/);
});

test("Bridge: --origin admits one exact hosted origin", async () => {
  assert.deepEqual(originArg(undefined), []);
  assert.deepEqual(originArg("https://lab.example"), ["https://lab.example"]);
  for (const bad of ["https://lab.example/", "lab.example", "https://a.example/path", "javascript:x"]) assert.throws(() => originArg(bad), /exact/);
  const ready = new Promise<[number, string]>((ok) => {
    const srv = serveLocal({ port: 0, extraOrigins: originArg("https://lab.example"), session: () => () => {}, ready: (port: number, token: string) => ok([port, token]) });
    after.push(() => srv.closeAll());
  });
  const [port, token] = await ready;
  assert.match(await handshake(port, `/?token=${token}`, "https://lab.example"), /101/);
  assert.match(await handshake(port, `/?token=${token}`, "https://other.example"), /403/);
});
const after: (() => void)[] = [];
test.after(() => after.forEach((f) => f()));

test("Bridge: closes its port after the idle time without a session", async () => {
  assert.equal(idleArg("0"), 0);
  assert.equal(idleArg("10"), 600_000);
  for (const bad of ["-1", "x", "1441"]) assert.throws(() => idleArg(bad), /idle-minutes/);
  let idled = 0;
  const [port, token] = await new Promise<[number, string]>((ok) => {
    const s = serveLocal({ port: 0, idleMs: 150, onIdle: () => { idled++; s.closeAll(); }, session: () => () => {}, ready: (p: number, t: string) => ok([p, t]) });
    after.push(() => s.closeAll());
  });
  const held = await new Promise<import("node:net").Socket>((ok) => {
    const s = connect(port, "127.0.0.1", () => s.write(`GET /?token=${token} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`));
    s.once("data", () => ok(s));
  });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(idled, 0);
  held.end();
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(idled, 1);
  const refused = await new Promise<string>((ok) => { const s = connect(port, "127.0.0.1", () => { s.destroy(); ok("open"); }); s.on("error", (e: NodeJS.ErrnoException) => ok(e.code ?? "error")); });
  assert.equal(refused, "ECONNREFUSED");
});

test("Project bitstream: a named .sof with its SHA-256 and bounded reports", () => {
  const data = Buffer.from("sof"), ok = { name: "c5g_base.sof", sha256: createHash("sha256").update(data).digest("hex"), base64: data.toString("base64"), reports: [{ name: "Fitter", text: "Logic utilization : 1 %" }] };
  assert.deepEqual(validateBitstream(ok), ok);
  assert.throws(() => validateBitstream({ ...ok, name: "../x.sof" }), /\.sof/);
  assert.throws(() => validateBitstream({ ...ok, name: "x.exe" }), /\.sof/);
  assert.throws(() => validateBitstream({ ...ok, sha256: "zz" }), /SHA-256/);
  for (const base64 of ["<script>", "YQ", "YR==", "YWJ=", "YQ======"]) {
    assert.throws(() => validateBitstream({ ...ok, base64 }), /base64/);
  }
  assert.equal(validateBitstream({ ...ok, base64: "YQ==" }).base64, "YQ==");
  assert.throws(() => validateBitstream({ ...ok, reports: Array(9).fill(ok.reports[0]) }), /reports/);
});

test("Targets: every board that can be programmed states what its protocol cannot do", () => {
  for (const [type, t] of Object.entries(MCU_TARGETS)) assert.ok(t.limits.length > 0, type);
  assert.deepEqual(mcuTarget("U1", "raspberry-pi-pico-2-w", "Pico 2 W")?.family, FAMILIES["RP2350 Arm Secure"]);
  assert.deepEqual(mcuTarget("U1", "raspberry-pi-pico", "Pico")?.family, FAMILIES.RP2040);
  assert.equal(mcuTarget("R1", "resistor", "R"), null);
  assert.deepEqual(fpgaTarget({ id: "c5g", name: "C5G", vendor: "Terasic", device: { family: "Cyclone V GX", part: "5CGXFC5C6F27C7N" } })?.protocols, ["quartus", "serial"]);
  assert.equal(fpgaTarget({ id: "x", name: "X", vendor: "Lattice", device: { family: "iCE40", part: "UP5K" } }), null);
});

test("Bridge: the exported script runs independently and restricts origin access", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sb-bridge-test-")), file = join(dir, "siliconbench-hw-bridge.mjs");
  const read = (f: string) => readFileSync(new URL("../../tools/bridges/" + f, import.meta.url), "utf8");
  writeFileSync(file, joinBridge(read("local-ws.mjs"), read("hw-bridge.mjs")));
  try {
    const { startHardwareBridge } = await import(pathToFileURL(file).href);
    const boot = (origin?: string) => new Promise<[number, string]>((resolve) => {
      const bridge = startHardwareBridge({ port: 0, origin, ready: (port: number, token: string) => resolve([port, token]) });
      after.push(() => bridge.closeAll());
    });
    const [port, token] = await boot();
    const path = "/?token=" + token;
    assert.match(await handshake(port, path, "http://localhost:5173"), /101/);
    assert.match(await handshake(port, path, "null"), /403/);
    assert.match(await handshake(port, path, "https://example.github.io"), /403/);
    assert.match(await handshake(port, path, ""), /403/);
    const [exportPort, exportToken] = await boot("null");
    assert.match(await handshake(exportPort, "/?token=" + exportToken, "null"), /101/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("Bridge: a message split into continuation frames, as browsers send large uploads, arrives whole", async () => {
  const got: unknown[] = [];
  const [port, token] = await new Promise<[number, string]>((ok) => {
    const srv = serveLocal({ port: 0, session: (conn: { onMessage: (m: unknown) => void }) => { conn.onMessage = (m) => got.push(m); return () => {}; }, ready: (p: number, t: string) => ok([p, t]) });
    after.push(() => srv.closeAll());
  });
  const frameOf = (op: number, fin: boolean, payload: Buffer) => {
    const mask = Buffer.from([1, 2, 3, 4]), body = Buffer.from(payload.map((b, i) => b ^ mask[i & 3]));
    const head = payload.length < 126 ? Buffer.from([(fin ? 128 : 0) | op, 128 | payload.length]) : Buffer.from([(fin ? 128 : 0) | op, 128 | 126, payload.length >> 8, payload.length & 255]);
    return Buffer.concat([head, mask, body]);
  };
  const text = Buffer.from(JSON.stringify({ type: "chunk", data: "x".repeat(300) }));
  await new Promise<void>((ok, fail) => {
    const s = connect(port, "127.0.0.1", () => s.write(`GET /?token=${token} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`));
    s.once("data", () => {
      s.write(Buffer.concat([frameOf(1, false, text.subarray(0, 100)), frameOf(0, false, text.subarray(100, 250)), frameOf(9, true, Buffer.from("p")), frameOf(0, true, text.subarray(250))]));
      setTimeout(() => { s.destroy(); ok(); }, 200);
    });
    s.on("error", fail);
  });
  assert.deepEqual(got, [JSON.parse(String(text))]);
});

test("Bridge: a rejected async message handler closes only that session", async () => {
  const [port, token] = await new Promise<[number, string]>((ok) => {
    const srv = serveLocal({ port: 0, session: (conn: { onMessage: (m: unknown) => unknown }) => { conn.onMessage = async () => { throw new Error("bad request"); }; return () => {}; }, ready: (p: number, t: string) => ok([p, t]) });
    after.push(() => srv.closeAll());
  });
  const payload = Buffer.from("{}"), mask = Buffer.from([1, 2, 3, 4]);
  const frame = Buffer.concat([Buffer.from([0x81, 0x80 | payload.length]), mask, Buffer.from(payload.map((b, i) => b ^ mask[i & 3]))]);
  const closeCode = await new Promise<number>((ok, fail) => {
    const s = connect(port, "127.0.0.1", () => s.write(`GET /?token=${token} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`));
    let seen = Buffer.alloc(0), upgraded = false;
    s.on("data", (d) => {
      seen = Buffer.concat([seen, d]);
      if (!upgraded) { const end = seen.indexOf("\r\n\r\n"); if (end < 0) return; upgraded = true; seen = seen.subarray(end + 4); s.write(frame); }
      if (seen.length >= 4 && (seen[0] & 15) === 8) { ok(seen.readUInt16BE(2)); s.destroy(); }
    });
    s.on("error", fail);
  });
  assert.equal(closeCode, 1011);
  assert.match(await handshake(port, `/?token=${token}`, "null"), /101/);
});

test("ATmega328P signature guard prevents programming a different AVR", async () => {
  const commands: number[] = [];
  const avr = new Stk500(new MockPort((data, reply) => {
    commands.push(data[0]);
    reply([0x14, 0x1e, 0x98, 0x01, 0x10]);
  }));
  await assert.rejects(avr.identify(), /Expected an ATmega328P signature/);
  assert.deepEqual(commands, [0x75]);
});

test("ESP32 ROM reads reject short responses instead of returning zero-filled bytes", async () => {
  const esp = new EspRom(new MockPort(espRom(8).device));
  await esp.identify();
  await assert.rejects(esp.readFlash(0, 64), /response length/);
});

test("ESP32-S3 identification reads the chip ID from the security-info payload", async () => {
  const esp = new EspRom(new MockPort((data, reply) => {
    const request = slipDecode(data.subarray(1, -1));
    assert.equal(request[1], 0x14);
    const response = new Uint8Array(32);
    response.set([1, 0x14, 24, 0]);
    response[8 + 12] = 9;
    reply(slipEncode(response));
  }));
  assert.equal((await esp.identify()).chip, "ESP32-S3");
});

test("UF2 recognizes an SDK-style E10 block without treating it as firmware", () => {
  const program = encodeUf2(new Uint8Array([0x11]), FAMILIES["RP2350 Arm Non-secure"]);
  const uf2 = new Uint8Array(1024), d = new DataView(uf2.buffer);
  uf2.set(program, 0);
  uf2.set(program, 512);
  d.setUint32(8, 0xa000, true);
  d.setUint32(12, 0x10ffff00, true);
  d.setUint32(24, 2, true);
  d.setUint32(28, FAMILIES["RP2xxx absolute"], true);
  uf2.fill(0xef, 32, 32 + 256);
  d.setUint32(32 + 256, 0x9957e304, true);
  const summary = inspectUf2(uf2, FAMILIES["RP2350 Arm Secure"]);
  assert.equal(summary.workaround, true);
  assert.deepEqual(summary.families, ["RP2350 Arm Non-secure"]);
  assert.equal(summary.end, 0x10000100);
  assert.throws(() => inspectUf2(uf2, FAMILIES.RP2040), /UF2 family/);
  assert.throws(() => inspectUf2(uf2.slice(0, 512)), /missing programming blocks/);
  assert.throws(() => encodeUf2(new Uint8Array(0), FAMILIES.RP2040), /range/);
});

test("Web Serial cancels blocked reads, clears data on reopen, and releases reader and writer locks", async (t) => {
  let input: ReadableStreamDefaultController<Uint8Array>;
  const streams: ReadableStream<Uint8Array>[] = [];
  const writes: Uint8Array[] = [];
  const writable = new WritableStream<Uint8Array>({ write: (data) => { writes.push(data); } });
  let closes = 0;
  const raw = {
    getInfo: () => ({}),
    readable: null as ReadableStream<Uint8Array> | null,
    writable,
    async open() {
      this.readable = new ReadableStream<Uint8Array>({ start(controller) { input = controller; } });
      streams.push(this.readable);
    },
    async close() { closes++; },
  };
  const prior = Object.getOwnPropertyDescriptor(globalThis.navigator, "serial");
  Object.defineProperty(globalThis.navigator, "serial", { configurable: true, value: { requestPort: async () => raw } });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis.navigator, "serial", prior);
    else Reflect.deleteProperty(globalThis.navigator, "serial");
  });
  const port = await WebSerialBytePort.request({ baudRate: 115200 });
  const pending = port.read(1000);
  await assert.rejects(port.read(10), /Another serial read/);
  input!.enqueue(Uint8Array.of(1));
  assert.deepEqual(await pending, Uint8Array.of(1));
  input!.enqueue(Uint8Array.of(2));
  await port.reopen({ baudRate: 115200, parity: "even" });
  assert.equal((await port.read(1)).length, 0);
  await port.write(Uint8Array.of(3));
  assert.deepEqual(writes, [Uint8Array.of(3)]);
  const disconnected = assert.rejects(port.read(1000), /disconnected/);
  input!.close();
  await disconnected;
  await Promise.all([port.close(), port.close()]);
  assert.equal(closes, 2);
  assert.ok(streams.every((stream) => !stream.locked));
  assert.equal(writable.locked, false);
});

test("ByteReader checks cancellation and bounds bytes preceding a delimiter", async () => {
  const io = new ByteReader(new MockPort((_data, reply) => reply([1, 2, 3, 4, 5])));
  await io.write([]);
  await assert.rejects(io.until(Uint8Array.of(4), 100, 2), /larger than expected/);
  io.cancelled = true;
  await assert.rejects(io.exact(1, 100), Cancelled);
});

test("Bridge client ties upload chunks to their run request and enforces one active request", async () => {
  const received: { type: string; id: number; data: string; bytes: number }[] = [];
  const [port, token] = await new Promise<[number, string]>((resolve) => {
    const bridge = serveLocal({ port: 0, ready: (p: number, key: string) => resolve([p, key]),
      session: (conn: { onMessage: (m: typeof received[number]) => void; send: (m: object) => void }) => {
        conn.onMessage = (m) => {
          if (m.type === "hello") conn.send({ type: "hello", id: m.id, tools: { jtagconfig: null, quartus_pgm: null, iceprog: null, openFPGALoader: null } });
          else {
            received.push(m);
            if (m.type === "run") conn.send({ type: "done", id: m.id, code: 0, command: "mock", output: "" });
          }
        };
      } });
    after.push(() => bridge.closeAll());
  });
  const url = "ws://127.0.0.1:" + port + "/?token=" + token;
  assert.ok(validBridgeUrl(url));
  assert.equal(validBridgeUrl(url + "&token=second"), false);
  assert.equal(validBridgeUrl(url.replace("127.0.0.1", "example.test")), false);
  const hw = new HwBridge();
  try {
    await hw.connect(url);
    const data = new Uint8Array(400_000).map((_, i) => i & 255);
    const pending = hw.run("iceprog-program", { target: "sram" }, data);
    await assert.rejects(hw.run("jtag-scan"), /still running/);
    assert.equal((await pending).code, 0);
    const run = received.at(-1)!;
    assert.equal(run.bytes, data.length);
    assert.ok(received.every((m) => m.id === run.id));
    assert.deepEqual(Buffer.concat(received.slice(0, -1).map((m) => Buffer.from(m.data, "base64"))), Buffer.from(data));
  } finally { hw.close(); }
});

test("Hardware labels and errors in Portuguese, and safe HTML text and attributes", () => {
  assert.equal(translationIn("Physical board", "pt"), "Placa física");
  assert.notEqual(translationIn("UF2 is missing programming blocks", "pt"), "UF2 is missing programming blocks");
  assert.equal(esc("\"'&<>"), "&quot;&#39;&amp;&lt;&gt;");
});

test("Bridge closes a connection when a client frame is missing its required mask", async () => {
  const [port, token] = await new Promise<[number, string]>((resolve) => {
    const bridge = serveLocal({ port: 0, session: () => {}, ready: (p: number, t: string) => resolve([p, t]) });
    after.push(() => bridge.closeAll());
  });
  await new Promise<void>((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(
      "GET /?token=" + token + " HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"));
    socket.setTimeout(2000, () => { socket.destroy(); reject(new Error("No WebSocket close frame")); });
    socket.on("error", reject);
    socket.once("data", (head) => {
      if (!head.toString().startsWith("HTTP/1.1 101")) { socket.destroy(); reject(new Error("No WebSocket upgrade")); return; }
      socket.write(Buffer.from([0x81, 0]));
      let reply = Buffer.alloc(0);
      socket.on("data", (chunk) => {
        reply = Buffer.concat([reply, chunk]);
        if (reply.length < 4) return;
        socket.destroy();
        try {
          assert.deepEqual(reply, Buffer.from([0x88, 2, 0x03, 0xea]));
          resolve();
        } catch (e) { reject(e); }
      });
    });
  });
});
