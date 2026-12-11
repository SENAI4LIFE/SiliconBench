#!/usr/bin/env node
// Local bridge between SiliconBench and Espressif QEMU (qemu-system-xtensa, GPL-2.0, installed separately).
// Espressif QEMU exposes UART only.
//   node tools/bridges/esp32-bridge.mjs [--port 8765] [--origin https://host] [--qemu path/to/qemu-system-xtensa]
// Install QEMU with ESP-IDF:  python $IDF_PATH/tools/idf_tools.py install qemu-xtensa
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serialSink } from "./serial-flow.ts";
import { idleArg, idleNotice, originArg, serveLocal, stopOnSignals } from "./local-ws.mjs";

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
  const send = (o) => {
    if (sock.destroyed) return;
    if (!conn.send(o) && serial) { const out = serial.stdout; out.pause(); sock.once("drain", () => out.resume()); }
    if (sock.writableLength > 8 * 1024 * 1024) sock.destroy();
  };
  const removeDir = (d) => { let tries = 0; const go = () => { try { rmSync(d, { recursive: true, force: true }); } catch { if (++tries < 20) setTimeout(go, 250); } }; go(); };
  const stop = () => {
    gen++;
    sink?.dispose(); sink = null;
    parts = []; uploaded = 0;
    serial = null;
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
    const child = spawn(QEMU, [...PRE, "-nographic", "-machine", "esp32", "-drive", `file=${file},if=mtd,format=raw`, "-serial", "stdio", "-monitor", "none"], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    qemu = child;
    child.on("error", (e) => { if (qemu === child) { send({ type: "error", message: `Could not start ${QEMU}: ${e.message}` }); qemu = null; sink?.dispose(); sink = null; serial = null; const d = dir; dir = null; if (d) removeDir(d); } });
    child.stdin.on("error", () => { if (qemu === child) { send({ type: "error", message: "QEMU stopped reading its serial input" }); stop(); } });
    child.stderr.on("data", (d) => { if (qemu === child) send({ type: "log", data: String(d).slice(0, 2000) }); });
    child.stdout.on("data", (d) => { if (qemu === child) send({ type: "serial", data: d.toString("latin1") }); });
    child.on("close", (code) => { if (qemu === child) { send({ type: "stopped", code }); qemu = null; const d = dir; dir = null; if (d) removeDir(d); sink?.dispose(); sink = null; serial = null; parse(); } });
    child.once("spawn", () => { if (my !== gen || qemu !== child) return; serial = child; sink = serialSink(sock, child.stdin, parse); send({ type: "running" }); });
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

const IDLE_MS = idleArg();
const bridge = serveLocal({ port: PORT, extraOrigins: originArg(), idleMs: IDLE_MS, onIdle: () => { console.log("No connection for a while; closing the bridge."); shutdown(); }, session, ready: (port, token) => {
  console.log(`SiliconBench ESP32 bridge on ws://127.0.0.1:${port}`);
  console.log(`Paste this address into the ESP32 part:  ws://127.0.0.1:${port}/?token=${token}`);
  console.log(idleNotice(IDLE_MS));
} });
const shutdown = stopOnSignals(() => bridge.closeAll(), children);
