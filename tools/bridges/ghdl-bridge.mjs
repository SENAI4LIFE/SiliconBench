#!/usr/bin/env node
// Local bridge between SiliconBench and GHDL (GPL-2.0, installed separately).
// Analyse VHDL in source order and keep it on the local machine.
//   node tools/bridges/ghdl-bridge.mjs [--port 8767] [--origin https://host] [--ghdl path/to/ghdl]
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { MAX_FRAME, idleArg, idleNotice, killTree, originArg, serveLocal, stopOnSignals } from "./local-ws.mjs";

const arg = (name, def) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; };
const PORT = Number(arg("--port", "8767"));
const GHDL_ARG = arg("--ghdl", process.env.GHDL || (process.platform === "win32" ? "ghdl.exe" : "ghdl"));
const GHDL = /[\\/]/.test(GHDL_ARG) ? resolve(GHDL_ARG) : GHDL_ARG;
const STEP_LIMIT_MS = Number(arg("--timeout-ms", "120000"));
const LIMITS = { count: 32, fileBytes: 1024 * 1024, totalBytes: 4 * 1024 * 1024, log: 64 * 1024 };
const NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,122}\.(vhd|vhdl)$/i;
const TOP = /^[A-Za-z][A-Za-z0-9_]{0,127}$/;
const GENERIC = /^[A-Za-z][A-Za-z0-9_]{0,63}=[A-Za-z0-9_.'"+-]{1,64}$/;
const STANDARDS = new Set(["08", "93c", "87"]);
const children = new Set();

/** Validate again at the bridge trust boundary. */
function checkRequest(m) {
  if (!Array.isArray(m.files) || m.files.length < 1 || m.files.length > LIMITS.count) return "Send between 1 and 32 VHDL files";
  const names = new Set();
  let total = 0;
  for (const f of m.files) {
    if (!f || typeof f.name !== "string" || typeof f.text !== "string" || !NAME.test(f.name) || f.name.includes("..")) return `Invalid source filename: ${String(f?.name).slice(0, 130)}`;
    if (names.has(f.name.toLowerCase())) return `Duplicate source filename: ${f.name}`;
    names.add(f.name.toLowerCase());
    const bytes = Buffer.byteLength(f.text);
    if (bytes > LIMITS.fileBytes) return `Source exceeds 1 MiB: ${f.name}`;
    if ((total += bytes) > LIMITS.totalBytes) return "Sources exceed 4 MiB in total";
  }
  if (typeof m.top !== "string" || !TOP.test(m.top)) return "Top entity must be a VHDL identifier of at most 128 characters";
  if (!STANDARDS.has(m.std)) return "VHDL standard must be 08, 93c or 87";
  if (!Array.isArray(m.generics) || m.generics.length > 32 || !m.generics.every((g) => typeof g === "string" && GENERIC.test(g))) return "Generics must be NAME=VALUE pairs";
  return null;
}

function run(args, cwd, onChild) {
  return new Promise((resolve) => {
    let out = "", err = "", settled = false;
    const child = spawn(GHDL, args, { cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" });
    children.add(child);
    onChild(child);
    const done = (result) => { if (!settled) { settled = true; clearTimeout(timer); resolve(result); } };
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child); setTimeout(() => killTree(child, "SIGKILL"), 5000).unref(); }, STEP_LIMIT_MS);
    child.stdout.on("data", (d) => { if (out.length < 64 * 1024 * 1024) out += d; });
    child.stderr.on("data", (d) => { if (err.length < LIMITS.log) err += d; });
    child.on("error", (e) => { children.delete(child); done({ code: null, out, err: `Could not start ${GHDL}: ${e.message}. Install GHDL or pass --ghdl.` }); });
    child.on("close", (code) => { children.delete(child); done(timedOut ? { code: null, out, err: err + "\nGHDL timed out" } : { code, out, err }); });
  });
}

function session(conn) {
  let busy = false, current = null, closed = false;
  const send = (o) => { if (!closed) conn.send(o); };
  const onMessage = async (m) => {
    if (m.type !== "synth") return;
    if (busy) { send({ type: "error", id: m.id, message: "A synthesis is already running" }); return; }
    const problem = checkRequest(m);
    if (problem) { send({ type: "error", id: m.id, message: problem }); return; }
    busy = true;
    let log = "", dir = null;
    try {
      dir = mkdtempSync(join(tmpdir(), "sb-ghdl-"));
      for (const f of m.files) writeFileSync(join(dir, f.name), f.text);
      const base = [`--std=${m.std}`, "--workdir=."];
      for (const f of m.files) {
        const r = await run(["-a", ...base, f.name], dir, (c) => { current = c; });
        log += r.err;
        if (r.code !== 0) { send({ type: "error", id: m.id, message: `ghdl -a ${f.name} failed`, log: log.slice(-LIMITS.log) }); return; }
      }
      const r = await run(["--synth", ...base, "--out=verilog", ...m.generics.map((g) => `-g${g}`), m.top], dir, (c) => { current = c; });
      log += r.err;
      if (r.code !== 0 || !/\bmodule\b/.test(r.out)) { send({ type: "error", id: m.id, message: "ghdl --synth failed", log: log.slice(-LIMITS.log) }); return; }
      const result = { type: "result", id: m.id, netlist: r.out, log: log.slice(-LIMITS.log) };
      if (Buffer.byteLength(JSON.stringify(result)) > MAX_FRAME) { send({ type: "error", id: m.id, message: `The synthesised netlist is larger than ${MAX_FRAME / 1024 / 1024} MB`, log: log.slice(-LIMITS.log) }); return; }
      send(result);
    } catch (e) {
      send({ type: "error", id: m.id, message: e instanceof Error ? e.message : String(e), log: log.slice(-LIMITS.log) });
    } finally {
      busy = false; current = null;
      if (dir) try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { }
    }
  };
  conn.onMessage = onMessage;
  send({ type: "hello", tool: "ghdl" });
  return () => { closed = true; if (current) { const c = current; killTree(c); setTimeout(() => killTree(c, "SIGKILL"), 2000).unref(); } };
}

const IDLE_MS = idleArg();
const bridge = serveLocal({ port: PORT, extraOrigins: originArg(), idleMs: IDLE_MS, onIdle: () => { console.log("No connection for a while; closing the bridge."); shutdown(); }, maxSessions: 2, session, ready: (port, token) => {
  console.log(`SiliconBench GHDL bridge on ws://127.0.0.1:${port} using ${GHDL}`);
  console.log(`Paste this address into the HDL editor:  ws://127.0.0.1:${port}/?token=${token}`);
  console.log(idleNotice(IDLE_MS));
} });
const shutdown = stopOnSignals(() => bridge.closeAll(), children);
