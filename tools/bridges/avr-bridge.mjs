#!/usr/bin/env node
// Local bridge between SiliconBench and arduino-cli (installed separately) for UNO, Nano and Mega 2560 sketches.
//   node tools/bridges/avr-bridge.mjs [--port 8768] [--origin https://host] [--arduino-cli path] [--objdump path/to/avr-objdump]
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { MAX_FRAME, idleArg, idleNotice, killTree, originArg, serveLocal, stopOnSignals } from "./local-ws.mjs";

const arg = (name, def) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; };
const PORT = Number(arg("--port", "8768"));
const tool = (value) => (/[\\/]/.test(value) ? resolve(value) : value);
const CLI = tool(arg("--arduino-cli", process.env.ARDUINO_CLI || "arduino-cli"));
const OBJDUMP = arg("--objdump", process.env.AVR_OBJDUMP || "");
const TIMEOUT_MS = Number(arg("--timeout-ms", "300000"));
const FQBN = { uno: "arduino:avr:uno", nano: "arduino:avr:nano:cpu=atmega328", mega: "arduino:avr:mega:cpu=atmega2560" };
const LOG = 64 * 1024;
const children = new Set();

function run(command, args, onChild) {
  const [exe, pre] = /\.m?js$/i.test(command) ? [process.execPath, [command]] : [command, []];
  return new Promise((done) => {
    let out = "", err = "", settled = false, timedOut = false;
    const child = spawn(exe, [...pre, ...args], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" });
    children.add(child); onChild(child);
    const finish = (r) => { if (!settled) { settled = true; clearTimeout(timer); children.delete(child); done(r); } };
    const timer = setTimeout(() => { timedOut = true; killTree(child); setTimeout(() => killTree(child, "SIGKILL"), 5000).unref(); }, TIMEOUT_MS);
    child.stdout.on("data", (d) => { if (out.length < 16 * 1024 * 1024) out += d; });
    child.stderr.on("data", (d) => { if (err.length < LOG) err += d; });
    child.on("error", (e) => finish({ code: null, out, err: `Could not start ${command}: ${e.message}` }));
    child.on("close", (code) => finish({ code: timedOut ? null : code, out, err: timedOut ? err + "\nTimed out" : err }));
  });
}

async function objdumpPath(fqbn, sketch, onChild) {
  if (OBJDUMP) return tool(OBJDUMP);
  const r = await run(CLI, ["compile", "--fqbn", fqbn, "--show-properties", sketch], onChild);
  const dir = /^runtime\.tools\.avr-gcc\.path=(.+)$/m.exec(r.out)?.[1]?.trim();
  if (!dir) return null;
  const exe = join(dir, "bin", process.platform === "win32" ? "avr-objdump.exe" : "avr-objdump");
  return existsSync(exe) ? exe : null;
}

function session(conn) {
  let busy = false, current = null, closed = false;
  const send = (o) => { if (!closed) conn.send(o); };
  conn.onMessage = async (m) => {
    if (m.type !== "compile") return;
    if (busy) { send({ type: "error", id: m.id, message: "A build is already running" }); return; }
    if (typeof m.sketch !== "string" || Buffer.byteLength(m.sketch) > 512 * 1024) { send({ type: "error", id: m.id, message: "The sketch must be text up to 512 KiB" }); return; }
    if (!Object.hasOwn(FQBN, m.board)) { send({ type: "error", id: m.id, message: `Board must be one of: ${Object.keys(FQBN).join(", ")}` }); return; }
    busy = true;
    let dir = null, log = "";
    const onChild = (c) => { current = c; };
    try {
      dir = mkdtempSync(join(tmpdir(), "sb-avr-"));
      const sketch = join(dir, "sketch"), out = join(dir, "out");
      mkdirSync(sketch);
      writeFileSync(join(sketch, "sketch.ino"), m.sketch);
      const r = await run(CLI, ["compile", "--fqbn", FQBN[m.board], "--output-dir", out, "--warnings", "default", sketch], onChild);
      log = (r.out + r.err).slice(-LOG);
      if (r.code !== 0) { send({ type: "error", id: m.id, message: "Compilation failed", log }); return; }
      const hex = readFileSync(join(out, "sketch.ino.hex"), "utf8");
      const objdump = await objdumpPath(FQBN[m.board], sketch, onChild);
      const d = objdump ? await run(objdump, ["--dwarf=decodedline", join(out, "sketch.ino.elf")], onChild) : null;
      let lines = d?.code === 0 ? d.out : null;
      const result = () => ({ type: "result", id: m.id, hex, lines, log, ...(lines === null ? { note: objdump ? "avr-objdump could not read the line table" : "avr-objdump was not found; pass --objdump" } : {}) });
      if (Buffer.byteLength(JSON.stringify(result())) > MAX_FRAME) { lines = null; send({ ...result(), note: "The line table exceeds the bridge message limit" }); return; }
      send(result());
    } catch (e) {
      send({ type: "error", id: m.id, message: e instanceof Error ? e.message : String(e), log });
    } finally {
      busy = false; current = null;
      if (dir) try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { }
    }
  };
  send({ type: "hello", tool: "arduino-cli" });
  return () => { closed = true; if (current) { const c = current; killTree(c); setTimeout(() => killTree(c, "SIGKILL"), 2000).unref(); } };
}

const IDLE_MS = idleArg();
const bridge = serveLocal({ port: PORT, extraOrigins: originArg(), idleMs: IDLE_MS, onIdle: () => { console.log("No connection for a while; closing the bridge."); shutdown(); }, maxSessions: 2, session, ready: (port, token) => {
  console.log(`SiliconBench AVR bridge on ws://127.0.0.1:${port} using ${CLI}`);
  console.log(`Paste this address into the code editor:  ws://127.0.0.1:${port}/?token=${token}`);
  console.log(idleNotice(IDLE_MS));
} });
const shutdown = stopOnSignals(() => bridge.closeAll(), children);
