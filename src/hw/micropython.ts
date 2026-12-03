import { ByteReader, sleep, Timeout, type BytePort } from "./port.ts";

const VIEWER_BUILD = typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__;

const CTRL_A = 0x01, CTRL_B = 0x02, CTRL_C = 0x03, CTRL_D = 0x04;
export const MP_FILE_LIMIT = 1 << 20;
const enc = new TextEncoder(), dec = new TextDecoder();

export interface MpFile { name: string; dir: boolean; size: number }
export interface MpInfo { implementation: string; machine: string; release: string; uniqueId: string; freqHz: number; memFree: number; memAlloc: number; fsTotal: number; fsFree: number }

export class MicroPython {
  private readonly io: ByteReader;
  private raw = false;
  private entered = false;
  private temporaryPath = "";
  constructor(port: BytePort) { this.io = new ByteReader(port); }
  cancel() { this.io.cancelled = true; }

  async enter() {
    await this.io.write([0x0d, CTRL_C, CTRL_C]);
    await this.io.drain(150);
    this.entered = true;
    await this.io.write([0x0d, CTRL_A]);
    try { await this.io.until(enc.encode("raw REPL; CTRL-B to exit\r\n>"), 2000); }
    catch (e) { if (e instanceof Timeout) throw new Error("No MicroPython REPL on this port. Flash MicroPython first, or close Thonny or any other program using the port."); throw e; }
    this.raw = true;
  }

  async exit() {
    if (!this.entered) return;
    this.io.cancelled = false;
    try {
      if (this.temporaryPath) {
        const path = this.temporaryPath;
        this.temporaryPath = "";
        if (!this.raw) await this.enter();
        await this.remove(path);
      }
    } finally {
      try { await this.io.port.write(Uint8Array.of(0x0d, CTRL_C, CTRL_C, CTRL_B)); }
      finally { this.raw = this.entered = false; }
    }
  }

  async exec(code: string, timeoutMs = 10_000, outputLimit = 1 << 20): Promise<string> {
    if (!code.trim()) return "";
    if (/[\x00-\x04]/.test(code)) throw new Error("MicroPython code contains a raw REPL control character");
    if (!this.raw) await this.enter();
    const data = enc.encode(code);
    this.raw = false;
    for (let i = 0; i < data.length; i += 256) {
      await this.io.write(data.subarray(i, i + 256));
      await sleep(10);
    }
    await this.io.write([CTRL_D]);
    const ok = await this.io.exact(2, 2000);
    if (dec.decode(ok) !== "OK") throw new Error("The REPL refused the code");
    const out = dec.decode(await this.io.until(Uint8Array.of(CTRL_D), timeoutMs, outputLimit));
    const err = dec.decode(await this.io.until(Uint8Array.of(CTRL_D), 2000, 64 * 1024));
    if ((await this.io.exact(1, 2000))[0] !== 0x3e) throw new Error("The raw REPL prompt was missing");
    this.raw = true;
    if (err.trim()) throw new MicroPythonError(err.trim());
    return out;
  }

  async info(): Promise<MpInfo> {
    const out = await this.exec([
      "import sys, os, gc, machine, binascii",
      "u = os.uname()",
      "try:\n s = os.statvfs('/')\nexcept Exception:\n s = (0,) * 10",
      "try:\n uid = binascii.hexlify(machine.unique_id()).decode()\nexcept Exception:\n uid = ''",
      "gc.collect()",
      "print(repr((sys.implementation.name + ' ' + '.'.join(str(x) for x in sys.implementation.version[:3]), u.machine, u.release, uid, machine.freq() if not isinstance(machine.freq(), tuple) else machine.freq()[0], gc.mem_free(), gc.mem_alloc(), s[0] * s[2], s[0] * s[3])))"
    ].join("\n"));
    const v = parseTuple(out);
    if (v.length !== 9 || v.slice(0, 4).some((x) => typeof x !== "string") ||
        v.slice(4).some((x) => typeof x !== "number" || !Number.isSafeInteger(x) || x < 0)) throw new Error("Bad reply from the board");
    return { implementation: String(v[0]), machine: String(v[1]), release: String(v[2]), uniqueId: String(v[3]), freqHz: Number(v[4]), memFree: Number(v[5]), memAlloc: Number(v[6]), fsTotal: Number(v[7]), fsFree: Number(v[8]) };
  }

  async list(path = "/"): Promise<MpFile[]> {
    const out = await this.exec(`import os\nr = []\nfor e in os.ilistdir(${pyString(path)}):\n r.append((e[0], e[1] == 0x4000, e[3] if len(e) > 3 else 0))\nprint(repr(r))`);
    return parseList(out).map(([name, dir, size]) => {
      if (typeof name !== "string" || !name || /[\x00-\x1f/\\]/.test(name) || name === "." || name === ".." ||
          typeof dir !== "boolean" || typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) throw new Error("Bad file listing from the board");
      return { name, dir, size };
    }).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
  }

  async read(path: string): Promise<Uint8Array> {
    const out = await this.exec(`import binascii\nwith open(${pyString(path)}, 'rb') as f:\n remaining = ${MP_FILE_LIMIT + 1}\n while remaining:\n  b = f.read(min(512, remaining))\n  if not b: break\n  remaining -= len(b)\n  print(binascii.hexlify(b).decode())`, 300_000, 2 * MP_FILE_LIMIT + 8192);
    const hex = out.replace(/\s+/g, "");
    if (hex.length / 2 > MP_FILE_LIMIT) throw new Error("The file is larger than the MicroPython limit of 1 MiB");
    if (hex.length % 2 || /[^0-9a-f]/i.test(hex)) throw new Error("Bad file data from the board");
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return bytes;
  }

  async write(path: string, data: Uint8Array, progress?: (done: number, total: number) => void) {
    if (VIEWER_BUILD) throw new Error("This operation requires the editor");
    if (data.length > MP_FILE_LIMIT) throw new Error("The file is larger than the MicroPython limit of 1 MiB");
    const suffix = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
    const tmp = `${path.slice(0, path.lastIndexOf("/") + 1)}.sb-${suffix}.tmp`;
    this.temporaryPath = tmp;
    await this.exec(`with open(${pyString(tmp)}, 'wb'): pass`);
    for (let i = 0; i < data.length; i += 1024) {
      const chunk = data.subarray(i, i + 1024);
      const hex = Array.from(chunk, (b) => b.toString(16).padStart(2, "0")).join("");
      await this.exec(`import binascii\nwith open(${pyString(tmp)}, 'ab') as f:\n if f.write(binascii.unhexlify('${hex}')) != ${chunk.length}: raise OSError('short write')`);
      progress?.(i + chunk.length, data.length);
    }
    await this.exec(`import os\nos.rename(${pyString(tmp)}, ${pyString(path)})`);
    this.temporaryPath = "";
  }

  remove(path: string) { return this.exec(`import os\nos.remove(${pyString(path)})`); }

  async softReset() {
    if (VIEWER_BUILD) throw new Error("This operation requires the editor");
    await this.enter();
    await this.io.write([CTRL_B]);
    this.raw = this.entered = false;
    await this.io.until(enc.encode(">>> "), 2000);
    await this.io.write([CTRL_D]);
    await this.io.until(enc.encode("soft reboot"), 3000);
  }

  async interrupt() { await this.io.write([0x0d, CTRL_C, CTRL_C]); }

}

export class MicroPythonError extends Error {}

export const pyString = (s: string) => "'" + s.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/[\x00-\x1f\x7f]/g, (c) => "\\x" + c.charCodeAt(0).toString(16).padStart(2, "0")) + "'";

type PyValue = string | number | boolean | null | PyValue[];

export function parsePy(text: string): PyValue {
  let i = 0;
  const s = text.trim();
  const primitive = /(True|False|None|-?\d+(\.\d+)?)/y;
  const ws = () => { while (/\s/.test(s[i] ?? "")) i++; };
  const value = (depth = 0): PyValue => {
    if (depth > 8) throw new Error("Bad reply from the board");
    ws();
    const c = s[i];
    if (c === "(" || c === "[") {
      const close = c === "(" ? ")" : "]", out: PyValue[] = [];
      i++; ws();
      while (s[i] !== close) { out.push(value(depth + 1)); ws(); if (s[i] === ",") { i++; ws(); } else if (s[i] !== close) throw new Error("Bad reply from the board"); }
      i++;
      return out;
    }
    if (c === "'" || c === '"') {
      let out = ""; i++;
      while (s[i] !== c) {
        if (i >= s.length) throw new Error("Bad reply from the board");
        if (s[i] === "\\") { const n = s[++i]; if (n === "x") { out += String.fromCharCode(parseInt(s.slice(i + 1, i + 3), 16)); i += 2; } else out += ({ n: "\n", r: "\r", t: "\t" } as Record<string, string>)[n] ?? n; }
        else out += s[i];
        i++;
      }
      i++;
      return out;
    }
    primitive.lastIndex = i;
    const m = primitive.exec(s);
    if (!m) throw new Error("Bad reply from the board");
    i = primitive.lastIndex;
    return m[0] === "True" ? true : m[0] === "False" ? false : m[0] === "None" ? null : Number(m[0]);
  };
  const result = value();
  ws();
  if (i !== s.length) throw new Error("Bad reply from the board");
  return result;
}

const parseTuple = (text: string) => { const v = parsePy(text); if (!Array.isArray(v)) throw new Error("Bad reply from the board"); return v; };
const parseList = (text: string) => parseTuple(text).map((e) => { if (!Array.isArray(e)) throw new Error("Bad reply from the board"); return e; });
