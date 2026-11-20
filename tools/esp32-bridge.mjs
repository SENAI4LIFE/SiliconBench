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
import { serialSink } from "./serial-flow.ts";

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

const MAX_UPLOAD = 16 * 1024 * 1024;
const MAX_FRAME = 4 * 1024 * 1024;
const MAX_SESSIONS = 2;
const sessions = new Set();
const children = new Set();

function closeFrame(sock) { if (!sock.destroyed) sock.end(Buffer.from([0x88, 0])); }

function session(sock, initial) {
  let buf = initial, parts = [], uploaded = 0, qemu = null, serial = null, sink = null, dir = null, gen = 0;
  const timers = new Set();
  const later = (f, ms) => { const t = setTimeout(() => { timers.delete(t); f(); }, ms); timers.add(t); };
  const send = (o) => {
    if (sock.destroyed) return;
    if (!sock.write(frame(JSON.stringify(o))) && serial) { serial.pause(); sock.once("drain", () => serial?.resume()); }
    if (sock.writableLength > 8 * 1024 * 1024) sock.destroy();
  };
  const removeDir = (d) => { let tries = 0; const go = () => { try { rmSync(d, { recursive: true, force: true }); } catch { if (++tries < 20) setTimeout(go, 250); } }; go(); };
  const stop = () => {
    gen++;
    sink?.dispose(); sink = null;
    timers.forEach(clearTimeout); timers.clear();
    parts = []; uploaded = 0;
    serial?.destroy(); serial = null;
    const child = qemu, d = dir;
    qemu = null; dir = null;
    if (child && child.exitCode === null && child.pid !== undefined && !child.killed) { children.add(child); child.once("close", () => { children.delete(child); if (d) removeDir(d); }); child.kill(); setTimeout(() => { if (child.exitCode === null) child.kill("SIGKILL"); }, 2000).unref(); }
    else if (d) removeDir(d);
  };
  const start = (bin) => {
    stop();
    const my = gen;
    if (!SIZES.has(bin.length)) { send({ type: "error", message: "The flash image must be 2, 4, 8 or 16 MB. Make it with: esptool.py --chip esp32 merge_bin --fill-flash-size 4MB -o flash_image.bin @flash_args" }); return; }
    dir = mkdtempSync(join(tmpdir(), "sb-esp32-"));
    const file = join(dir, "flash.bin");
    writeFileSync(file, bin);
    const srv = createServer().listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => {
        if (my !== gen) return;
        const child = spawn(QEMU, [...PRE, "-nographic", "-machine", "esp32", "-drive", `file=${file},if=mtd,format=raw`, "-serial", `tcp:127.0.0.1:${port},server=on,wait=on`, "-monitor", "none"], { stdio: ["ignore", "ignore", "pipe"] });
        qemu = child;
        child.on("error", (e) => { if (qemu === child) { send({ type: "error", message: `Could not start ${QEMU}: ${e.message}` }); qemu = null; const d = dir; dir = null; if (d) removeDir(d); } });
        child.stderr.on("data", (d) => { if (qemu === child) send({ type: "log", data: String(d).slice(0, 2000) }); });
        child.on("exit", (code) => { if (qemu === child) { send({ type: "stopped", code }); qemu = null; sink?.dispose(); sink = null; serial?.destroy(); serial = null; parse(); } });
        const attach = (tries) => {
          if (my !== gen) return;
          const s = connect(port, "127.0.0.1");
          s.on("connect", () => { if (my !== gen) { s.destroy(); return; } serial = s; sink = serialSink(sock, s, parse); send({ type: "running" }); });
          s.on("close", () => { if (serial === s) { sink?.dispose(); sink = null; serial = null; parse(); } });
          s.on("data", (d) => send({ type: "serial", data: d.toString("latin1") }));
          s.on("error", () => {
            if (qemu !== child) return;
            if (tries > 0) later(() => attach(tries - 1), 200);
            else { send({ type: "error", message: "Could not connect to the QEMU serial port" }); stop(); }
          });
        };
        later(() => attach(25), 300);
      });
    });
  };
  const onMessage = (text) => {
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (!m || typeof m !== "object") return;
    if (m.type === "flash" && typeof m.chunk === "string") {
      const chunk = Buffer.from(m.chunk, "base64");
      if ((!chunk.length && m.last !== true) || parts.length >= 256) { parts = []; uploaded = 0; send({ type: "error", message: "Bad flash upload" }); return; }
      uploaded += chunk.length;
      if (uploaded > MAX_UPLOAD) { parts = []; uploaded = 0; send({ type: "error", message: "The flash image is larger than 16 MB" }); return; }
      parts.push(chunk);
      if (m.last === true) { const bin = Buffer.concat(parts); parts = []; uploaded = 0; start(bin); }
    } else if (m.type === "input" && typeof m.data === "string") sink?.write(Buffer.from(m.data.slice(0, 4096), "latin1"));
    else if (m.type === "stop") stop();
  };
  const parse = () => {
    while (buf.length >= 2 && !sink?.blocked && !sock.destroyed) {
      const fin = buf[0] & 128, op = buf[0] & 15, masked = buf[1] & 128;
      let len = buf[1] & 127, off = 2;
      if (!masked || !fin || op === 0) { closeFrame(sock); return; }
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; const big = buf.readBigUInt64BE(2); if (big > BigInt(MAX_FRAME)) { sock.destroy(); return; } len = Number(big); off = 10; }
      if (len > MAX_FRAME) { sock.destroy(); return; }
      if (buf.length < off + 4 + len) return;
      const mask = buf.subarray(off, off + 4), data = Buffer.from(buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
      buf = buf.subarray(off + 4 + len);
      if (op === 8) { closeFrame(sock); return; }
      if (op === 9) { if (data.length < 126) sock.write(Buffer.concat([Buffer.from([0x8a, data.length]), data])); continue; }
      if (op === 1) onMessage(data.toString());
    }
  };
  sock.on("data", (d) => { buf = Buffer.concat([buf, d]); if (buf.length > MAX_FRAME + 16) { sock.destroy(); return; } parse(); });
  const end = () => { stop(); sessions.delete(end); };
  sessions.add(end);
  sock.on("close", end);
  sock.on("error", end);
  send({ type: "hello", qemu: QEMU });
  parse();
}

const ORIGIN = /^(https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?|tauri:\/\/localhost|https?:\/\/tauri\.localhost|https:\/\/[\w-]+\.github\.io)$/;
const server = createServer((sock) => {
  let head = Buffer.alloc(0);
  sock.setTimeout(10000, () => { if (!head.length || head.indexOf("\r\n\r\n") < 0) sock.destroy(); });
  const onHead = (d) => {
    head = Buffer.concat([head, d]);
    const end = head.indexOf("\r\n\r\n");
    if (end < 0) { if (head.length > 8192) sock.destroy(); return; }
    sock.off("data", onHead);
    sock.setTimeout(0);
    const req = head.subarray(0, end).toString("latin1"), rest = head.subarray(end + 4);
    const path = /^GET (\S+) HTTP\/1\.1\r\n/.exec(req)?.[1] ?? "";
    const key = /\r\nSec-WebSocket-Key: *([A-Za-z0-9+/=]{16,64})\r?$/im.exec(req)?.[1];
    const origin = /\r\nOrigin: *(\S+)/i.exec(req)?.[1] ?? "";
    let token = null;
    try { token = new URL(path, "http://localhost").searchParams.get("token"); } catch { token = null; }
    if (!key || token !== TOKEN || !(origin === "" || origin === "null" || ORIGIN.test(origin))) { sock.end("HTTP/1.1 403 Forbidden\r\n\r\n"); return; }
    if (sessions.size >= MAX_SESSIONS) { sock.end("HTTP/1.1 503 Service Unavailable\r\n\r\n"); return; }
    const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    session(sock, rest);
  };
  sock.on("data", onHead);
  sock.on("error", () => sock.destroy());
});
server.listen(PORT, "127.0.0.1", () => {
  console.log(`SiliconBench ESP32 bridge on ws://127.0.0.1:${PORT}`);
  console.log(`Paste this address into the ESP32 part:  ws://127.0.0.1:${PORT}/?token=${TOKEN}`);
});
let stopping = false;
const shutdown = () => {
  if (stopping) return;
  stopping = true;
  sessions.forEach((end) => end());
  server.close();
  const done = () => { if (!children.size) process.exit(0); };
  children.forEach((c) => c.once("close", done));
  setTimeout(() => { children.forEach((c) => c.kill("SIGKILL")); setTimeout(() => process.exit(0), 300); }, 2500).unref();
  done();
};
// SIGHUP is a closed terminal window (also on Windows) and SIGBREAK is Ctrl+Break: both must stop QEMU too.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.on(signal, shutdown);
