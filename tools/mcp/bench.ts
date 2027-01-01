import { lstatSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { partDef, runsFirmware } from "../../src/circuit/catalog.ts";
import { readCircuit, pinKey, type CircuitDoc } from "../../src/circuit/model.ts";
import { buildNets, type Nets } from "../../src/circuit/nets.ts";
import { CircuitRuntime } from "../../src/circuit/runtime.ts";
import { uf2ToHex } from "../../src/hw/uf2.ts";
import { parseHex } from "../../src/mcu/avr.ts";
import { runsModels } from "../../src/mcu/avr-boards.ts";
import { MCU_BOARDS } from "../../src/mcu/boards.ts";
import { compileModel } from "../../src/ml/compile.ts";
import { allowed, type Context, type Tool } from "./tools.ts";

const MAX_FILE = 8 * 1024 * 1024;
const MAX_SESSIONS = 8;
const MAX_RUN_MS = 10_000;
const MAX_CYCLES = 200_000_000;
const MAX_FIRMWARE = 4;
const MAX_SERIAL_QUEUE = 1 << 20;
const SERIAL_TAIL = 4000;
const IDLE_MS = 30 * 60_000;
const PICO = "raspberry-pi-pico";

interface Session { doc: CircuitDoc; runtime: CircuitRuntime; nets: Nets; ms: number; read: Map<string, number>; used: number }
const stores = new WeakMap<Context, Map<string, Session>>();
let counter = 0;
const store = (ctx: Context) => { let s = stores.get(ctx); if (!s) stores.set(ctx, s = new Map()); return s; };

/** Refuses links at the target, which the folder check cannot see when they dangle. */
function writeInside(ctx: Context, path: string, text: string): string {
  const full = allowed(ctx, path);
  let link = false;
  try { link = lstatSync(full).isSymbolicLink(); } catch { }
  if (link) throw new Error(`${path} is a link; give a plain file path`);
  writeFileSync(full, text);
  return full;
}

function readFile(ctx: Context, path: string): Buffer {
  const full = allowed(ctx, path), st = statSync(full);
  if (!st.isFile() || st.size > MAX_FILE) throw new Error(`${path} must be a file up to ${MAX_FILE >> 20} MB`);
  return readFileSync(full);
}
const readJson = (ctx: Context, path: string) => { try { return JSON.parse(readFile(ctx, path).toString("utf8")); } catch (e) { throw new Error(`${path}: ${e instanceof Error ? e.message : String(e)}`); } };

function expire(sessions: Map<string, Session>) { const now = Date.now(); for (const [id, s] of sessions) if (now - s.used > IDLE_MS) sessions.delete(id); }
function session(ctx: Context, id: unknown): Session {
  const sessions = store(ctx);
  expire(sessions);
  const s = typeof id === "string" ? sessions.get(id) : undefined;
  if (!s) throw new Error(`Unknown session ${String(id)}. Open one with bench_open; sessions close after 30 minutes without calls.`);
  s.used = Date.now();
  return s;
}

function firmwareFor(ctx: Context, path: string, type: string): { hex: string; report?: unknown } {
  if (/\.json$/i.test(path)) {
    if (!runsModels(type)) throw new Error(`Models compile to ATmega328P firmware; ${type} needs a ${type === PICO ? ".uf2 or .hex" : ".hex"} file`);
    const { image, report } = compileModel(readJson(ctx, path)); return { hex: image.hex, report };
  }
  const data = readFile(ctx, path), hex = type === PICO && /\.uf2$/i.test(path) ? uf2ToHex(data) : data.toString("utf8"), { flash, origin } = MCU_BOARDS.get(type)!;
  parseHex(hex, flash, origin); return { hex };
}

const allPins = (s: Session) => s.doc.parts.flatMap(part => (partDef(part.type, s.doc.customParts)?.pins ?? []).map(pin => pinKey(part.id, pin.id)));
function checkPins(s: Session, pins?: string[]) {
  if (!pins) return;
  const known = new Set(allPins(s));
  for (const k of pins) if (!known.has(k)) throw new Error(`Unknown pin ${k}; use part:pin`);
}

function state(s: Session, pins?: string[]) {
  checkPins(s, pins);
  const p = s.runtime.packet(), levels = new Map(p.levels), voltages = new Map(p.voltages), all = allPins(s);
  const pinState = Object.fromEntries((pins ?? all).flatMap(k => { const n = s.nets.net(k); return pins || levels.has(n) ? [[k, { level: levels.get(n) ?? null, volts: voltages.get(n) ?? null }]] : []; }));
  const serial = Object.fromEntries(p.mcus.map(([id, m]) => {
    const end = (m.serialOffset ?? 0) + m.serial.length, from = Math.max(s.read.get(id) ?? 0, m.serialOffset ?? 0, end - SERIAL_TAIL);
    s.read.set(id, end);
    return [id, { text: m.serial.slice(from - (m.serialOffset ?? 0)), diagnostic: m.diagnostic, error: m.error ?? null }];
  }));
  return { timeMs: s.ms, pins: pinState, leds: Object.fromEntries(p.leds), serial, damage: p.damage ?? {}, warnings: [...new Set(p.warnings.filter(w => !w.startsWith("dc:")))].slice(0, 20) };
}

const sid = { type: "string", description: "Session id from bench_open" };

export const benchTools: Tool[] = [
  {
    name: "compile_model",
    description: "Quantise a siliconbench-model (.json) to int8 and compile it to ATmega328P firmware. Returns flash, SRAM and inference cycles measured on the emulated CPU; writes Intel HEX when out is given.",
    inputSchema: { type: "object", properties: { model: { type: "string", description: "Path of the model .json" }, out: { type: "string", description: "Optional output .hex" } }, required: ["model"], additionalProperties: false },
    run: (a, ctx) => {
      const { image, report } = compileModel(readJson(ctx, String(a.model)));
      if (typeof a.out !== "string") return { report };
      if (!/\.hex$/i.test(a.out)) throw new Error("out must end in .hex");
      return { report, out: writeInside(ctx, a.out, image.hex) };
    }
  },
  {
    name: "bench_open",
    description: "Open a circuit (.sbproj, project package or circuit .json) as a headless bench session that an agent can observe and operate. firmware maps the part id of an Arduino to a .hex file, or to a model .json on an UNO or Nano, and that of a Raspberry Pi Pico to a .uf2 or .hex file. It replaces the stored program.",
    inputSchema: { type: "object", properties: { circuit: { type: "string" }, firmware: { type: "object", description: "{ partId: path }" } }, required: ["circuit"], additionalProperties: false },
    run: (a, ctx) => {
      const sessions = store(ctx);
      expire(sessions);
      if (sessions.size >= MAX_SESSIONS) throw new Error(`At most ${MAX_SESSIONS} sessions; close one with bench_close`);
      const raw = readJson(ctx, String(a.circuit)), doc = readCircuit(raw?.format === "siliconbench-circuit" ? raw : raw?.circuit);
      if (!doc.parts.length) throw new Error("The file holds no circuit");
      const reports: Record<string, unknown> = {}, entries = Object.entries((a.firmware ?? {}) as Record<string, unknown>);
      if (entries.length > MAX_FIRMWARE) throw new Error(`At most ${MAX_FIRMWARE} firmware files per session`);
      for (const [id, path] of entries) {
        const part = doc.parts.find(p => p.id === id);
        if (!part || !runsFirmware(partDef(part.type, doc.customParts)?.role)) throw new Error(`${id} is not an Arduino or a Raspberry Pi Pico in the circuit`);
        if (typeof path !== "string") throw new Error("firmware paths must be strings");
        const f = firmwareFor(ctx, path, part.type); (doc.firmware ??= {})[id] = f.hex; if (f.report) reports[id] = f.report;
      }
      const runtime = new CircuitRuntime();
      runtime.configure(doc); runtime.update({ powered: true, running: true, testing: false, pins: {} });
      const id = `bench-${++counter}`, s: Session = { doc, runtime, nets: buildNets(doc), ms: 0, read: new Map(), used: Date.now() };
      sessions.set(id, s);
      const fpga = doc.parts.some(p => partDef(p.type, doc.customParts)?.role === "fpga");
      return {
        session: id, models: reports,
        parts: doc.parts.map(p => { const d = partDef(p.type, doc.customParts); return { id: p.id, type: p.type, role: d?.role, props: p.props ?? {}, ...(d?.role === "button" ? { pressed: !!p.pressed } : {}), ...(d?.role === "switch" ? { position: p.pos ?? 0 } : {}), ...(doc.firmware?.[p.id] ? { firmware: true } : {}) }; }),
        ...(fpga ? { note: "FPGA header pins are not driven in bench sessions; use simulate for the HDL design." } : {})
      };
    }
  },
  {
    name: "bench_run",
    description: "Advance simulated time. Microcontrollers execute every cycle of the interval and the circuit is solved after each millisecond. Returns the state at the end.",
    inputSchema: { type: "object", properties: { session: sid, ms: { type: "number", description: `1 to ${MAX_RUN_MS} ms` }, pins: { type: "array", items: { type: "string" }, description: "Pin keys part:pin to report; all pins when omitted" } }, required: ["session", "ms"], additionalProperties: false },
    run: (a, ctx) => {
      const s = session(ctx, a.session), ms = Math.round(Number(a.ms));
      const hz = s.doc.parts.reduce((sum, p) => sum + (s.doc.firmware?.[p.id] ? MCU_BOARDS.get(p.type)?.hz ?? 0 : 0), 0);
      const limit = Math.floor(Math.min(MAX_RUN_MS, MAX_CYCLES * 1000 / hz)); // a circuit without firmware has the limit MAX_RUN_MS
      if (!(ms >= 1 && ms <= limit)) throw new Error(`ms must be 1 to ${limit} (${MAX_CYCLES} MCU cycles per call)`);
      checkPins(s, a.pins as string[] | undefined);
      for (let i = 0; i < ms; i++) s.runtime.advance(1, 1e9);
      s.ms += ms;
      return state(s, a.pins as string[] | undefined);
    }
  },
  {
    name: "bench_read",
    description: "Read pin levels and voltages, LEDs, damage and the serial output written since the last read, without advancing time.",
    inputSchema: { type: "object", properties: { session: sid, pins: { type: "array", items: { type: "string" } } }, required: ["session"], additionalProperties: false },
    run: (a, ctx) => state(session(ctx, a.session), a.pins as string[] | undefined)
  },
  {
    name: "bench_set",
    description: "Operate a part: press or release a push button, move a slide switch (0 or 1), or change a property such as a potentiometer wiper (position, % from CCW) or a resistor value.",
    inputSchema: { type: "object", properties: { session: sid, part: { type: "string" }, pressed: { type: "boolean" }, position: { type: "number", enum: [0, 1] }, prop: { type: "string" }, value: { type: "string" } }, required: ["session", "part"], additionalProperties: false },
    run: (a, ctx) => {
      const s = session(ctx, a.session), p = s.doc.parts.find(x => x.id === a.part), d = p && partDef(p.type, s.doc.customParts);
      if (!p || !d) throw new Error(`Unknown part ${String(a.part)}`);
      if (a.pressed !== undefined && d.role !== "button") throw new Error(`${p.id} is not a push button`);
      if (a.position !== undefined && d.role !== "switch") throw new Error(`${p.id} is not a slide switch`);
      const prop = a.prop === undefined ? null : String(a.prop), value = String(a.value ?? "");
      if (prop !== null) {
        if (!d.props || !Object.hasOwn(d.props, prop)) throw new Error(`${p.id} has no property ${prop}. Properties: ${Object.keys(d.props ?? {}).join(", ") || "none"}`);
        const def = d.props[prop];
        if (value.length > 24 || (def.kind === "select" && !def.options!.includes(value))) throw new Error(`Invalid value for ${prop}`);
      }
      if (a.pressed !== undefined) p.pressed = a.pressed as boolean;
      if (a.position !== undefined) p.pos = a.position as 0 | 1;
      if (prop !== null) (p.props ??= {})[prop] = value;
      s.runtime.configure(s.doc); s.nets = buildNets(s.doc);
      return state(s);
    }
  },
  {
    name: "bench_serial",
    description: "Queue text for the serial port of a microcontroller board: the RXD of an Arduino, or the USB serial port of a Raspberry Pi Pico (UART0 on GP1 until the program opens USB). UART bytes enter one frame time apart and are dropped while the receiver is disabled. Run the bench afterwards to let the firmware read it.",
    inputSchema: { type: "object", properties: { session: sid, part: { type: "string" }, text: { type: "string" } }, required: ["session", "part", "text"], additionalProperties: false },
    run: (a, ctx) => {
      const s = session(ctx, a.session), mcu = new Map(s.runtime.packet().mcus).get(String(a.part));
      if (!s.doc.firmware?.[String(a.part)] || !mcu) throw new Error(`${String(a.part)} has no firmware`);
      if (mcu.error) throw new Error(`${String(a.part)} firmware did not load: ${mcu.error}`);
      const bytes = new TextEncoder().encode(String(a.text));
      if (bytes.length > 65536) throw new Error("At most 64 KiB per call");
      if ((mcu.serialPending ?? 0) + bytes.length > MAX_SERIAL_QUEUE) throw new Error("The serial input queue is full; run the bench first");
      s.runtime.serial(String(a.part), bytes);
      return { queued: bytes.length, pending: new Map(s.runtime.packet().mcus).get(String(a.part))?.serialPending ?? 0 };
    }
  },
  {
    name: "bench_close",
    description: "Close a bench session.",
    inputSchema: { type: "object", properties: { session: sid }, required: ["session"], additionalProperties: false },
    run: (a, ctx) => ({ closed: store(ctx).delete(String(a.session)) })
  }
];
