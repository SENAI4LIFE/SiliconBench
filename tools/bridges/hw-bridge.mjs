#!/usr/bin/env node
import { spawn } from "node:child_process";
import { accessSync, constants, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { idleArg, idleNotice, serveLocal, stopOnSignals } from "./local-ws.mjs";

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const PORT = Number(arg("--port") ?? "8766");
const MAX_UPLOAD = 24 * 1024 * 1024;
const MAX_CHUNK = 192 * 1024;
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

function executable(path) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile() ? path : null;
  } catch { return null; }
}

export function findTool(name, extra = [], env = process.env) {
  for (const dir of [...extra, ...(env.PATH ?? env.Path ?? "").split(delimiter)].filter(isAbsolute)) {
    const file = executable(join(dir, exe(name)));
    if (file) return file;
  }
  return null;
}

function tools() {
  const q = arg("--quartus"), qdirs = q ? [resolve(q)] : quartusFolders();
  const iceprog = arg("--iceprog"), ofl = arg("--openfpgaloader");
  return {
    jtagconfig: findTool("jtagconfig", qdirs), quartus_pgm: findTool("quartus_pgm", qdirs),
    iceprog: iceprog ? executable(resolve(iceprog)) : findTool("iceprog"),
    openFPGALoader: ofl ? executable(resolve(ofl)) : findTool("openFPGALoader")
  };
}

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

export const CABLE = /^[A-Za-z0-9][\w .\-[\]#:()]{0,79}$/;

export function commandFor(t, m, file) {
  if (m.action === "jtag-scan") return t.jtagconfig && [t.jtagconfig, []];
  if (m.action === "quartus-program") {
    if (!t.quartus_pgm || file !== "design.sof" || typeof m.cable !== "string" || !CABLE.test(m.cable) ||
        !Number.isInteger(m.device) || m.device < 1 || m.device > 16) return null;
    return [t.quartus_pgm, ["-c", m.cable, "-m", "JTAG", "-o", "p;" + file + "@" + m.device]];
  }
  if (m.action === "iceprog-test") return t.iceprog && [t.iceprog, ["-t"]];
  if (m.action === "ofl-detect") return t.openFPGALoader && [t.openFPGALoader, ["-b", "icebreaker", "-f", "--detect"]];
  if (file !== "design.bin" || !["sram", "flash"].includes(m.target)) return null;
  if (m.action === "iceprog-program") return t.iceprog && [t.iceprog, m.target === "sram" ? ["-S", file] : [file]];
  if (m.action === "ofl-program") return t.openFPGALoader && [t.openFPGALoader, ["-b", "icebreaker", m.target === "sram" ? "-m" : "-f", file]];
  return null;
}

const TOOL = new Map(Object.entries({ "jtag-scan": "jtagconfig", "quartus-program": "quartus_pgm", "iceprog-program": "iceprog", "iceprog-test": "iceprog", "ofl-detect": "openFPGALoader", "ofl-program": "openFPGALoader" }));
const FILE = new Map(Object.entries({ "quartus-program": "design.sof", "iceprog-program": "design.bin", "ofl-program": "design.bin" }));
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function stopProgrammer(child, signal = "SIGTERM") {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const killer = spawn(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"),
      ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true });
    const fallback = () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); };
    killer.once("error", fallback);
    killer.once("close", (code) => { if (code !== 0) fallback(); });
  } else {
    try { process.kill(-child.pid, signal); }
    catch (e) { if (e.code !== "ESRCH") child.kill(signal); }
  }
}

function removeUpload(dir) {
  if (!dir) return;
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 }); }
  catch { console.error("Could not remove a temporary hardware upload folder."); }
}

function session(conn, installed) {
  let upload = null, running = null;
  const error = (id, message, extra = {}) => conn.send({ type: "error", id, message, ...extra });
  const dropUpload = () => {
    clearTimeout(upload?.timer);
    upload = null;
  };
  const run = (m) => {
    const incoming = upload;
    dropUpload();
    if (children.size) return error(m.id, "Another programmer command is still running");
    const tool = TOOL.get(m.action), file = FILE.get(m.action);
    if (!tool) return error(m.id, "The bridge does not allow this request");
    if (!installed[tool]) return error(m.id, "The required programmer was not found", { missing: tool });
    const cmd = commandFor(installed, m, file);
    if (!cmd) return error(m.id, "The bridge does not allow this request");
    if (file ? !incoming || incoming.id !== m.id || incoming.size !== m.bytes || !incoming.size : m.bytes !== 0 || incoming) {
      return error(m.id, "The programmer upload is missing or incomplete");
    }
    let dir, child;
    try {
      if (file) {
        dir = mkdtempSync(join(resolve(tmpdir()), "sb-hw-"));
        writeFileSync(join(dir, file), Buffer.concat(incoming.parts, incoming.size), { flag: "wx", mode: 0o600 });
      }
      child = spawn(cmd[0], cmd[1], { cwd: dir, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" });
    } catch {
      removeUpload(dir);
      return error(m.id, "Could not prepare the programmer or its temporary file");
    }
    children.add(child);
    const job = { id: m.id, stop: null };
    running = job;
    let out = "", outcome = "", escalation, drain;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    const take = (data) => {
      if (m.action === "jtag-scan" && out.length + data.length > 200_000) job.stop("The JTAG scan output exceeded the limit");
      out = (out + data).slice(-200_000);
      if (!outcome) conn.send({ type: "log", id: m.id, data: data.slice(0, 8000) });
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    job.stop = (reason) => {
      if (outcome) return;
      outcome = reason;
      stopProgrammer(child);
      escalation = setTimeout(() => stopProgrammer(child, "SIGKILL"), 2000);
    };
    const limit = setTimeout(() => job.stop("The programmer timed out"), RUN_LIMIT_MS);
    child.on("error", () => { outcome ||= "Could not start the programmer"; });
    child.on("exit", () => {
      if (process.platform !== "win32") stopProgrammer(child, "SIGKILL");
      drain = setTimeout(() => {
        outcome ||= "Programmer output did not close";
        child.stdout.destroy();
        child.stderr.destroy();
      }, 2000);
    });
    child.once("close", (code) => {
      clearTimeout(limit);
      clearTimeout(escalation);
      clearTimeout(drain);
      children.delete(child);
      running = null;
      removeUpload(dir);
      if (outcome) return error(m.id, outcome);
      conn.send({ type: "done", id: m.id, code, command: [basename(cmd[0]), ...cmd[1]].join(" "), output: out,
        ...(m.action === "jtag-scan" && code === 0 ? { cables: parseJtagconfig(out) } : {}) });
    });
  };
  conn.onMessage = (m) => {
    if (!Number.isSafeInteger(m.id) || m.id <= 0) return;
    if (m.type === "hello") {
      conn.send({ type: "hello", id: m.id, tools: Object.fromEntries(Object.entries(installed).map(([k, v]) => [k, v && basename(v)])) });
    } else if (m.type === "chunk") {
      if (children.size || (upload && upload.id !== m.id) || typeof m.data !== "string" ||
          !m.data.length || m.data.length % 4 || m.data.length > MAX_CHUNK * 4 / 3 || !BASE64.test(m.data)) {
        dropUpload();
        return error(m.id, "Invalid programmer upload");
      }
      if (!upload) {
        const expired = setTimeout(() => { dropUpload(); conn.close(); }, 30_000);
        upload = { id: m.id, size: 0, parts: [], timer: expired };
      }
      const part = Buffer.from(m.data, "base64");
      if (part.toString("base64") !== m.data || upload.size + part.length > MAX_UPLOAD || upload.parts.length >= 128) {
        dropUpload();
        return error(m.id, "Invalid programmer upload");
      }
      upload.parts.push(part);
      upload.size += part.length;
    } else if (m.type === "run") run(m);
    else if (m.type === "cancel") {
      if (upload?.id === m.id) dropUpload();
      if (running?.id === m.id) running.stop("Cancelled");
    }
  };
  return () => {
    dropUpload();
    running?.stop("Cancelled");
  };
}

export function startHardwareBridge({ port = PORT, origin = arg("--origin"), idleMs = 0, onIdle, ready } = {}) {
  const installed = tools();
  if (origin !== undefined && origin !== "null" && !/^https?:\/\/[^/?#\s]+$/.test(origin)) {
    throw new Error("--origin must be an exact HTTP(S) origin or null");
  }
  return serveLocal({ port, allowFile: origin === "null", allowNoOrigin: false, idleMs, onIdle,
    extraOrigins: origin && origin !== "null" ? [origin] : [], session: (conn) => session(conn, installed),
    ready: (p, token) => ready?.(p, token, installed)
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const idleMs = idleArg();
  const bridge = startHardwareBridge({ idleMs, onIdle: () => { console.log("No connection for a while; closing the bridge."); shutdown(); }, ready: (port, token, installed) => {
    console.log("SiliconBench hardware bridge on ws://127.0.0.1:" + port);
    for (const [k, v] of Object.entries(installed)) console.log("  " + k.padEnd(15) + " " + (v ? basename(v) : "not found"));
    console.log("Paste this address into the Hardware view:  ws://127.0.0.1:" + port + "/?token=" + token);
    console.log(idleNotice(idleMs));
  } });
  const shutdown = stopOnSignals(() => bridge.closeAll(), children);
}
