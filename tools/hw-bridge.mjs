#!/usr/bin/env node
// Local bridge from SiliconBench to programmer tools that a browser cannot drive: the Intel Quartus
// Programmer (jtagconfig, quartus_pgm) for USB-Blaster cables, and iceprog or openFPGALoader for iCE40 boards.
// The tools are installed separately; the bridge runs only those executables, with fixed argument patterns.
//
//   node tools/hw-bridge.mjs [--port 8766] [--quartus <quartus/bin64 folder>] [--iceprog <path>] [--openfpgaloader <path>]
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serveLocal, stopOnSignals } from "./local-ws.mjs";

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const PORT = Number(arg("--port") ?? "8766");
const MAX_UPLOAD = 32 * 1024 * 1024;
const RUN_LIMIT_MS = 5 * 60_000;
const exe = (n) => process.platform === "win32" ? `${n}.exe` : n;
const children = new Set();

export function quartusFolders(env = process.env, home = homedir()) {
  const roots = process.platform === "win32" ? ["C:\\intelFPGA_lite", "C:\\intelFPGA", "C:\\intelFPGA_pro", "C:\\altera_lite", "C:\\altera"] : ["/opt/intelFPGA_lite", "/opt/intelFPGA", "/opt/altera", join(home, "intelFPGA_lite"), join(home, "intelFPGA"), join(home, "altera_lite")];
  const out = [];
  if (env.QUARTUS_ROOTDIR) out.push(join(env.QUARTUS_ROOTDIR, "bin64"), join(env.QUARTUS_ROOTDIR, "bin"));
  for (const r of roots) {
    let versions = [];
    try { versions = readdirSync(r).sort().reverse(); } catch { continue; }
    for (const v of versions) out.push(join(r, v, "quartus", "bin64"), join(r, v, "quartus", "bin"), join(r, v, "qprogrammer", "bin64"), join(r, v, "qprogrammer", "bin"));
  }
  return out;
}

export function findTool(name, extra = [], env = process.env) {
  for (const dir of [...extra, ...(env.PATH ?? env.Path ?? "").split(delimiter)].filter(Boolean)) {
    const file = join(dir, exe(name));
    if (existsSync(file)) return file;
  }
  return null;
}

function tools() {
  const q = arg("--quartus"), qdirs = q ? [q] : quartusFolders();
  return {
    jtagconfig: findTool("jtagconfig", qdirs), quartus_pgm: findTool("quartus_pgm", qdirs),
    iceprog: arg("--iceprog") ?? findTool("iceprog"), openFPGALoader: arg("--openfpgaloader") ?? findTool("openFPGALoader")
  };
}

/** Parses jtagconfig output: "1) USB-Blaster [USB-1]" followed by indented "IDCODE  device" lines. */
export function parseJtagconfig(text) {
  const cables = [];
  for (const line of text.split(/\r?\n/)) {
    const c = /^\s*(\d+)\)\s+(.+?)\s*$/.exec(line);
    if (c) { cables.push({ index: Number(c[1]), name: c[2], devices: [] }); continue; }
    const d = /^\s+([0-9A-Fa-f]{8})\s+(\S.*?)\s*$/.exec(line);
    if (d && cables.length) cables.at(-1).devices.push({ idcode: d[1].toUpperCase(), name: d[2] });
  }
  return cables;
}

export const CABLE = /^[\w .\-[\]#:()]{1,80}$/;

/** Argument lists for each allowed action; nothing here passes through a shell. */
export function commandFor(t, m, file) {
  if (m.action === "jtag-scan") return t.jtagconfig && [t.jtagconfig, []];
  if (m.action === "quartus-program") {
    if (!t.quartus_pgm || !CABLE.test(String(m.cable)) || !Number.isInteger(m.device) || m.device < 1 || m.device > 16) return null;
    return [t.quartus_pgm, ["-c", m.cable, "-m", "JTAG", "-o", `p;${file}@${m.device}`]];
  }
  if (m.action === "iceprog-program") return t.iceprog && [t.iceprog, m.target === "sram" ? ["-S", file] : [file]];
  if (m.action === "iceprog-test") return t.iceprog && [t.iceprog, ["-t"]];
  if (m.action === "ofl-detect") return t.openFPGALoader && [t.openFPGALoader, ["--detect"]];
  if (m.action === "ofl-program") return t.openFPGALoader && [t.openFPGALoader, ["-b", "icebreaker", ...(m.target === "sram" ? [] : ["-f"]), file]];
  return null;
}

const TOOL = { "jtag-scan": "jtagconfig", "quartus-program": "quartus_pgm", "iceprog-program": "iceprog", "iceprog-test": "iceprog", "ofl-detect": "openFPGALoader", "ofl-program": "openFPGALoader" };
const EXT = { "quartus-program": ".sof", "iceprog-program": ".bin", "ofl-program": ".bin" };

function session(conn) {
  let parts = [], size = 0, running = null, dir = null;
  const removeDir = () => { const d = dir; dir = null; if (d) { let n = 0; const go = () => { try { rmSync(d, { recursive: true, force: true }); } catch { if (++n < 20) setTimeout(go, 250); } }; go(); } };
  const run = (m, data) => {
    const t = tools(), needsFile = m.action in EXT;
    let file = "";
    if (needsFile) {
      if (!data?.length) { conn.send({ type: "error", id: m.id, message: "No file was sent" }); return; }
      dir = mkdtempSync(join(tmpdir(), "sb-hw-"));
      file = join(dir, "design" + EXT[m.action]);
      writeFileSync(file, data);
    }
    const cmd = commandFor(t, m, file);
    if (!cmd) {
      removeDir();
      const tool = TOOL[m.action];
      conn.send({ type: "error", id: m.id, ...(tool && !t[tool] ? { missing: tool } : {}), message: tool && !t[tool] ? `${tool} was not found on this computer. Install it (the Intel Quartus Programmer for jtagconfig and quartus_pgm), or start the bridge with --quartus <folder>.` : "The bridge does not allow this request" });
      return;
    }
    const child = spawn(cmd[0], cmd[1], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, shell: false });
    running = child; children.add(child);
    let out = "";
    const take = (d) => { const s = String(d); out = (out + s).slice(-200_000); conn.send({ type: "log", id: m.id, data: s.slice(0, 8000) }); };
    child.stdout.on("data", take); child.stderr.on("data", take);
    const limit = setTimeout(() => child.kill(), RUN_LIMIT_MS);
    child.on("error", (e) => { clearTimeout(limit); children.delete(child); running = null; removeDir(); conn.send({ type: "error", id: m.id, message: `Could not start ${cmd[0]}: ${e.message}` }); });
    child.on("close", (code) => {
      clearTimeout(limit); children.delete(child); if (running === child) running = null; removeDir();
      conn.send({ type: "done", id: m.id, code, command: [cmd[0], ...cmd[1].map((a) => file ? a.replace(file, "<file>") : a)].join(" "), output: out, ...(m.action === "jtag-scan" ? { cables: parseJtagconfig(out) } : {}) });
    });
  };
  conn.onMessage = (m) => {
    if (m.type === "hello") { conn.send({ type: "hello", id: m.id, tools: tools(), platform: process.platform }); return; }
    if (m.type === "chunk" && typeof m.data === "string") {
      const chunk = Buffer.from(m.data, "base64");
      size += chunk.length;
      if (size > MAX_UPLOAD || parts.length > 1024) { parts = []; size = 0; conn.send({ type: "error", id: m.id, message: "The file is larger than 32 MB" }); return; }
      parts.push(chunk);
      return;
    }
    if (m.type === "run" && typeof m.action === "string") {
      if (running) { conn.send({ type: "error", id: m.id, message: "Another programmer command is still running" }); return; }
      const data = Buffer.concat(parts); parts = []; size = 0;
      run(m, data);
    }
    if (m.type === "cancel" && running) running.kill();
  };
  return () => { parts = []; if (running) running.kill(); };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const bridge = serveLocal({ port: PORT, session, ready: (port, token) => {
    const t = tools();
    console.log(`SiliconBench hardware bridge on ws://127.0.0.1:${port}`);
    for (const [k, v] of Object.entries(t)) console.log(`  ${k.padEnd(15)} ${v ?? "not found"}`);
    console.log(`Paste this address into the Hardware view:  ws://127.0.0.1:${port}/?token=${token}`);
  } });
  stopOnSignals(() => bridge.closeAll(), children);
}
