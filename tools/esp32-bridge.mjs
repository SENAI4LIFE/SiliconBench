#!/usr/bin/env node
// Local bridge between SiliconBench and Espressif QEMU (qemu-system-xtensa, GPL-2.0, installed separately).
// QEMU runs as its own process; SiliconBench only talks to it over a socket.
// Espressif QEMU emulates the UART but exposes no GPIO interface, so the bridge relays the serial port only.
//
//   node tools/esp32-bridge.mjs [--port 8765] [--qemu path/to/qemu-system-xtensa]
//
// Install QEMU with ESP-IDF:  python $IDF_PATH/tools/idf_tools.py install qemu-xtensa
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const arg = (name, def) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; };
const PORT = Number(arg("--port", "8765"));
const QEMU = arg("--qemu", process.platform === "win32" ? "qemu-system-xtensa.exe" : "qemu-system-xtensa");
const PRE = arg("--qemu-script") ? [arg("--qemu-script")] : [];
const TOKEN = randomBytes(9).toString("base64url");
const SIZES = new Set([2, 4, 8, 16].map((m) => m * 1024 * 1024));

function frame(text) {
  const data = Buffer.from(text);
  const head = data.length < 126 ? Buffer.from([0x81, data.length]) : data.length < 65536 ? Buffer.from([0x81, 126, data.length >> 8, data.length & 255]) : Buffer.concat([Buffer.from([0x81, 127, 0, 0, 0, 0]), Buffer.from([(data.length >>> 24) & 255, (data.length >>> 16) & 255, (data.length >>> 8) & 255, data.length & 255])]);
  return Buffer.concat([head, data]);
}

function session(sock) {
  let buf = Buffer.alloc(0), parts = [], qemu = null, serial = null, dir = null;
  const send = (o) => { if (!sock.destroyed) sock.write(frame(JSON.stringify(o))); };
  const stop = () => { serial?.destroy(); serial = null; qemu?.kill(); qemu = null; if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* still in use */ } dir = null; } };
  const start = (bin) => {
    stop();
    if (!SIZES.has(bin.length)) { send({ type: "error", message: "The flash image must be 2, 4, 8 or 16 MB. Make it with: esptool.py --chip esp32 merge_bin --fill-flash-size 4MB -o flash_image.bin @flash_args" }); return; }
    dir = mkdtempSync(join(tmpdir(), "sb-esp32-"));
    const file = join(dir, "flash.bin");
    writeFileSync(file, bin);
    const srv = createServer().listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => {
        qemu = spawn(QEMU, [...PRE, "-nographic", "-machine", "esp32", "-drive", `file=${file},if=mtd,format=raw`, "-serial", `tcp:127.0.0.1:${port},server,nowait`, "-monitor", "none"], { stdio: ["ignore", "ignore", "pipe"] });
        qemu.on("error", (e) => send({ type: "error", message: `Could not start ${QEMU}: ${e.message}` }));
        qemu.stderr.on("data", (d) => send({ type: "log", data: String(d).slice(0, 2000) }));
        qemu.on("exit", (code) => { send({ type: "stopped", code }); qemu = null; });
        const attach = (tries) => {
          const s = connect(port, "127.0.0.1");
          s.on("connect", () => { serial = s; send({ type: "running" }); });
          s.on("data", (d) => send({ type: "serial", data: d.toString("latin1") }));
          s.on("error", () => { if (tries > 0 && qemu) setTimeout(() => attach(tries - 1), 200); });
        };
        setTimeout(() => attach(25), 300);
      });
    });
  };
  const onMessage = (text) => {
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (m.type === "flash" && typeof m.chunk === "string") { parts.push(Buffer.from(m.chunk, "base64")); if (m.last) { const bin = Buffer.concat(parts); parts = []; start(bin); } }
    else if (m.type === "input" && typeof m.data === "string") serial?.write(Buffer.from(m.data.slice(0, 4096), "latin1"));
    else if (m.type === "stop") stop();
  };
  sock.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 2) {
      const op = buf[0] & 15, masked = buf[1] & 128;
      let len = buf[1] & 127, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (len > 64 * 1024 * 1024) { sock.destroy(); return; }
      if (!masked || buf.length < off + 4 + len) return;
      const mask = buf.subarray(off, off + 4), data = Buffer.from(buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
      buf = buf.subarray(off + 4 + len);
      if (op === 8) { sock.end(); return; }
      if (op === 9) { sock.write(Buffer.concat([Buffer.from([0x8a, data.length]), data])); continue; }
      if (op === 1) onMessage(data.toString());
    }
  });
  sock.on("close", stop);
  sock.on("error", stop);
  send({ type: "hello", qemu: QEMU });
}

const server = createServer((sock) => {
  sock.once("data", (d) => {
    const req = d.toString("latin1");
    const path = /^GET (\S+) HTTP/.exec(req)?.[1] ?? "";
    const key = /Sec-WebSocket-Key: *(\S+)/i.exec(req)?.[1];
    const origin = /Origin: *(\S+)/i.exec(req)?.[1] ?? "";
    const okOrigin = origin === "" || origin === "null" || /^(https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?|tauri:\/\/localhost|https?:\/\/tauri\.localhost|https:\/\/[\w-]+\.github\.io)$/.test(origin);
    if (!key || new URL(path, "http://x").searchParams.get("token") !== TOKEN || !okOrigin) { sock.end("HTTP/1.1 403 Forbidden\r\n\r\n"); return; }
    const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    session(sock);
  });
});
server.listen(PORT, "127.0.0.1", () => {
  console.log(`SiliconBench ESP32 bridge on ws://127.0.0.1:${PORT}`);
  console.log(`Paste this address into the ESP32 part:  ws://127.0.0.1:${PORT}/?token=${TOKEN}`);
});
