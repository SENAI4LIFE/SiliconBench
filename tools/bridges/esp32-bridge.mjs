#!/usr/bin/env node
// Local bridge between SiliconBench and Espressif QEMU (qemu-system-xtensa, GPL-2.0, installed separately).
// QEMU runs as its own process; SiliconBench only talks to it over a socket.
// Espressif QEMU emulates the UART but exposes no GPIO interface, so the bridge relays the serial port only.
//
//   node tools/bridges/esp32-bridge.mjs [--port 8765] [--qemu path/to/qemu-system-xtensa]
//
// Install QEMU with ESP-IDF:  python $IDF_PATH/tools/idf_tools.py install qemu-xtensa
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serialSink } from "./serial-flow.ts";
import { serveLocal, stopOnSignals } from "./local-ws.mjs";

const arg = (name, def) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; };
const PORT = Number(arg("--port", "8765"));
const QEMU = arg("--qemu", process.platform === "win32" ? "qemu-system-xtensa.exe" : "qemu-system-xtensa");
const PRE = arg("--qemu-script") ? [arg("--qemu-script")] : [];
const SIZES = new Set([2, 4, 8, 16].map((m) => m * 1024 * 1024));
const MAX_UPLOAD = 16 * 1024 * 1024;
const children = new Set();

function session(conn) {
  const sock = conn.sock;
  let parts = [], uploaded = 0, qemu = null, serial = null, sink = null, dir = null, gen = 0;
  const parse = () => conn.parse();
  conn.isBlocked = () => !!sink?.blocked;
  const timers = new Set();
  const later = (f, ms) => { const t = setTimeout(() => { timers.delete(t); f(); }, ms); timers.add(t); };
  const send = (o) => {
    if (sock.destroyed) return;
    if (!conn.send(o) && serial) { serial.pause(); sock.once("drain", () => serial?.resume()); }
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
        child.on("exit", (code) => { if (qemu === child) { timers.forEach(clearTimeout); timers.clear(); send({ type: "stopped", code }); qemu = null; const d = dir; dir = null; if (d) removeDir(d); sink?.dispose(); sink = null; serial?.destroy(); serial = null; parse(); } });
        const attach = (tries) => {
          if (my !== gen || qemu !== child) return;
          const s = connect(port, "127.0.0.1");
          s.on("connect", () => { if (my !== gen || qemu !== child) { s.destroy(); return; } serial = s; sink = serialSink(sock, s, parse); send({ type: "running" }); });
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
  const onMessage = (m) => {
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
  conn.onMessage = onMessage;
  send({ type: "hello", qemu: QEMU });
  return stop;
}

const bridge = serveLocal({ port: PORT, session, ready: (port, token) => {
  console.log(`SiliconBench ESP32 bridge on ws://127.0.0.1:${port}`);
  console.log(`Paste this address into the ESP32 part:  ws://127.0.0.1:${port}/?token=${token}`);
} });
stopOnSignals(() => bridge.closeAll(), children);
