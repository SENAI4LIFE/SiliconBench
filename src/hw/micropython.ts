import { ByteReader, Timeout, type BytePort } from "./port.ts";

// MicroPython raw REPL (docs.micropython.org, "The MicroPython Interactive Interpreter Mode" and pyboard.py).
const CTRL_A = 0x01, CTRL_B = 0x02, CTRL_C = 0x03, CTRL_D = 0x04;
const enc = new TextEncoder(), dec = new TextDecoder();

export interface MpFile { name: string; dir: boolean; size: number }
export interface MpInfo { implementation: string; machine: string; release: string; uniqueId: string; freqHz: number; memFree: number; memAlloc: number; fsTotal: number; fsFree: number }

export class MicroPython {
  private readonly io: ByteReader;
  private raw = false;
  constructor(port: BytePort) { this.io = new ByteReader(port); }
  cancel() { this.io.cancelled = true; }

  async enter() {
    await this.io.write([0x0d, CTRL_C, CTRL_C]);
    await this.io.drain(150);
    await this.io.write([0x0d, CTRL_A]);
    try { await this.io.until(enc.encode("raw REPL; CTRL-B to exit\r\n>"), 2000); }
    catch (e) { if (e instanceof Timeout) throw new Error("No MicroPython REPL on this port. Flash MicroPython first, or close Thonny or any other program using the port."); throw e; }
    this.raw = true;
  }

  async exit() { if (this.raw) { await this.io.write([CTRL_B]); this.raw = false; await this.io.drain(100); } }

  /** Runs code in the raw REPL; returns stdout and raises the board's traceback. */
  async exec(code: string, timeoutMs = 10_000): Promise<string> {
    if (!this.raw) await this.enter();
    const data = enc.encode(code);
    for (let i = 0; i < data.length; i += 256) await this.io.write(data.subarray(i, i + 256));
    await this.io.write([CTRL_D]);
    const ok = await this.io.exact(2, 2000);
    if (dec.decode(ok) !== "OK") throw new Error(`The REPL refused the code: ${dec.decode(ok)}`);
    const out = dec.decode(await this.io.until(Uint8Array.of(CTRL_D), timeoutMs));
    const err = dec.decode(await this.io.until(Uint8Array.of(CTRL_D), 2000));
    await this.io.until(enc.encode(">"), 2000);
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
    return { implementation: String(v[0]), machine: String(v[1]), release: String(v[2]), uniqueId: String(v[3]), freqHz: Number(v[4]), memFree: Number(v[5]), memAlloc: Number(v[6]), fsTotal: Number(v[7]), fsFree: Number(v[8]) };
  }

  async list(path = "/"): Promise<MpFile[]> {
    const out = await this.exec(`import os\nr = []\nfor e in os.ilistdir(${pyString(path)}):\n r.append((e[0], e[1] == 0x4000, e[3] if len(e) > 3 else 0))\nprint(repr(r))`);
    return parseList(out).map(([name, dir, size]) => ({ name: String(name), dir: dir === true, size: Number(size) })).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
  }

  async read(path: string, limit = 1 << 20): Promise<Uint8Array> {
    const out = await this.exec(`import binascii\nwith open(${pyString(path)}, 'rb') as f:\n while True:\n  b = f.read(512)\n  if not b: break\n  print(binascii.hexlify(b).decode())`, 60_000);
    const hex = out.replace(/\s+/g, "");
    if (hex.length / 2 > limit) throw new Error("The file is larger than the viewer limit");
    return Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));
  }

  async write(path: string, data: Uint8Array) {
    await this.exec(`f = open(${pyString(path)}, 'wb')\nimport binascii`);
    try {
      for (let i = 0; i < data.length; i += 256) {
        const hex = [...data.subarray(i, i + 256)].map((b) => b.toString(16).padStart(2, "0")).join("");
        await this.exec(`f.write(binascii.unhexlify('${hex}'))`);
      }
    } finally { await this.exec("f.close()"); }
  }

  remove(path: string) { return this.exec(`import os\nos.remove(${pyString(path)})`); }
  mkdir(path: string) { return this.exec(`import os\nos.mkdir(${pyString(path)})`); }

  /** Leaves the raw REPL and soft-resets, which restarts main.py like Thonny's Stop/Restart. */
  async softReset() { await this.exit(); await this.io.write([CTRL_D]); return new TextDecoder().decode(await this.io.drain(800)); }

  async interrupt() { await this.io.write([CTRL_C, CTRL_C]); }
}

export class MicroPythonError extends Error {}

export const pyString = (s: string) => "'" + s.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n").replace(/\r/g, "\\r") + "'";

type PyValue = string | number | boolean | null | PyValue[];

/** Parses the repr() of tuples and lists of str, int, bool and None. */
export function parsePy(text: string): PyValue {
  let i = 0;
  const s = text.trim();
  const ws = () => { while (/\s/.test(s[i] ?? "")) i++; };
  const value = (): PyValue => {
    ws();
    const c = s[i];
    if (c === "(" || c === "[") {
      const close = c === "(" ? ")" : "]", out: PyValue[] = [];
      i++; ws();
      while (s[i] !== close) { out.push(value()); ws(); if (s[i] === ",") { i++; ws(); } else if (s[i] !== close) throw new Error("Bad reply from the board"); }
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
    const m = /^(True|False|None|-?\d+(\.\d+)?)/.exec(s.slice(i));
    if (!m) throw new Error("Bad reply from the board");
    i += m[0].length;
    return m[0] === "True" ? true : m[0] === "False" ? false : m[0] === "None" ? null : Number(m[0]);
  };
  return value();
}

const parseTuple = (text: string) => { const v = parsePy(text); if (!Array.isArray(v)) throw new Error("Bad reply from the board"); return v; };
const parseList = (text: string) => parseTuple(text).map((e) => { if (!Array.isArray(e)) throw new Error("Bad reply from the board"); return e; });
