import { Avr } from "../mcu/avr.ts";
import { AVR_BOARDS, type AvrBoard } from "../mcu/avr-boards.ts";
import { buildNets } from "./nets.ts";
import { pinKey, type CircuitDoc } from "./model.ts";
import { createEvaluator } from "./incremental.ts";
import type { PartDef } from "./catalog.ts";
import type { DCResult } from "./dc.ts";
import { FailureTracker } from "./ratings.ts";
import type { SimInput } from "./sim.ts";
import type { LogicMemory } from "./parts/logic.ts";
import { DisplayBus } from "./displays.ts";

export interface CircuitInputs { powered: boolean; running: boolean; testing: boolean; pins: Record<string, number | null> }
export interface McuSnapshot { serial: string; serialPending?: number; serialOffset?: number; serialStartsLine?: boolean; pendingCycles: number; speedRatio: number; diagnostic: string | null; error?: string }
export interface CircuitPacket {
  dc?: DCResult; damage?: CircuitDoc["damage"];
  levels: [string, 0 | 1 | null][]; voltages: [string, number | null][];
  leds: [string, boolean | null][]; segments: [string, Record<string, boolean | null>][]; warnings: string[];
  mcus: [string, McuSnapshot][];
  /** One frame per display: packed 128×64 base64, "rgb565:…" or "lcd:…". Null means dark or unpowered. */
  displays?: [string, string | null][];
  /** Program-counter samples since the previous packet, as [word address, count] per sampled MCU. */
  samples?: [string, [number, number][]][];
}

/** AVR instructions and their dependent electrical inputs execute on one thread. */
export class CircuitRuntime {
  readonly mcus = new Map<string, { hex: string; board: AvrBoard; avr: Avr | null; error?: string }>();
  private nets!: ReturnType<typeof buildNets>;
  private evaluator!: ReturnType<typeof createEvaluator>;
  private inputs: CircuitInputs = { powered: true, running: false, testing: false, pins: {} };
  private resolving = false;
  private turn = 0;
  private doc!: CircuitDoc;
  private failures = new FailureTracker();
  private electricalInput: SimInput = {};
  private readonly logicState: LogicMemory = new Map();
  private mappings: { id: string; role: string; board?: AvrBoard; pins: { id: string; name: string; fpga?: string }[] }[] = [];
  private readonly displays = new DisplayBus();
  private readonly avrs = new Map<string, Avr>();
  private readonly profiled = new Set<string>();
  configure(doc: CircuitDoc, extra: PartDef[] = []) {
    const previousDefs = this.nets?.defs;
    this.doc = doc; this.failures = new FailureTracker();
    this.nets = buildNets(doc, extra);
    for (const id of this.logicState.keys()) if (!doc.parts.some(p => p.id === id && this.nets.defs.get(id)?.logic) || previousDefs?.get(id)?.type !== this.nets.defs.get(id)?.type) this.logicState.delete(id);
    this.evaluator = createEvaluator(doc, this.nets, this.logicState);
    this.displays.configure(doc, this.nets);
    this.mappings = doc.parts.map(p => {
      const def = this.nets.defs.get(p.id);
      return { id: p.id, role: def?.role ?? "", board: def && AVR_BOARDS.get(def.type), pins: (def?.pins ?? []).map(q => ({ id: q.id, name: q.label ?? q.id, fpga: q.fpga })) };
    });
    for (const [id, m] of this.mcus) if (doc.firmware?.[id] !== m.hex || this.mappings.find(p => p.id === id)?.board !== m.board) this.mcus.delete(id);
    for (const { id, board } of this.mappings) if (board && doc.firmware?.[id] && !this.mcus.has(id)) {
      const hex = doc.firmware[id];
      try { const avr = new Avr(hex, board); if (this.profiled.has(id)) avr.profile = new Map(); avr.onGPIOChange = () => this.gpio(id, avr); this.mcus.set(id, { hex, board, avr }); }
      catch (error) { this.mcus.set(id, { hex, board, avr: null, error: String(error) }); }
    }
    this.avrs.clear(); for (const [k, m] of this.mcus) if (m.avr) this.avrs.set(k, m.avr);
    this.resolve();
  }
  update(input: CircuitInputs) { this.inputs = input; if (!input.testing) this.resolve(); }
  reset(id: string) { this.mcus.get(id)?.avr?.reset(); this.resolve(); }
  profile(id: string, on: boolean) {
    if (on) this.profiled.add(id); else this.profiled.delete(id);
    const avr = this.mcus.get(id)?.avr;
    if (avr) avr.profile = on ? avr.profile ?? new Map() : null;
  }
  takeSamples(): [string, [number, number][]][] {
    const out: [string, [number, number][]][] = [];
    for (const id of this.profiled) { const avr = this.mcus.get(id)?.avr; if (avr?.profile?.size) { out.push([id, [...avr.profile]]); avr.profile.clear(); } }
    return out;
  }
  /** RXD (D0) input is paced at the AVR baud rate. */
  serial(id: string, bytes: ArrayLike<number>) { this.mcus.get(id)?.avr?.serialWrite(bytes); }
  advance(ms: number, budget = 12) {
    if (this.inputs.testing) return false;
    let changed = false;
    if (this.evaluator?.state.dc && this.failures.update(this.doc, this.nets, this.evaluator.state.dc, ms / 1000, this.electricalInput)) {
      this.evaluator = createEvaluator(this.doc, this.nets, this.logicState); this.resolve(); changed = true;
    }
    if (!this.inputs.running || !this.mcus.size) return changed;
    const stop = performance.now() + budget, list = [...this.mcus].filter(([id]) => !this.doc.damage?.[id] && !this.doc.damage?.[`${id}:polyfuse`]).map(([, m]) => m), first = this.turn++ % Math.max(1, list.length);
    for (let i = 0; i < list.length; i++) list[(first + i) % list.length].avr?.run(ms, Math.max(0, stop - performance.now()) / (list.length - i));
    this.resolve();
    return true;
  }
  /** An LCD answers a read only after it sees E high, so its data bus outputs take a second pass. */
  resolve(pass = 0) {
    if (!this.evaluator || this.resolving || this.inputs.testing) return;
    this.resolving = true;
    let again = false;
    try {
      const drive = new Map<string, 0 | 1>(), weak = new Map<string, 0 | 1>(), voltages = new Map<string, number>(), unpowered = new Set<string>();
      for (const p of this.mappings) {
        if (p.role === "fpga") {
          if (!this.inputs.powered) { unpowered.add(p.id); continue; }
          for (const pin of p.pins) { const v = this.inputs.pins[pin.fpga ?? ""]; if (v === 0 || v === 1) { drive.set(pinKey(p.id, pin.id), v); voltages.set(pinKey(p.id, pin.id), v ? 3.3 : 0); } }
        }
        if (!p.board) continue;
        const avr = this.mcus.get(p.id)?.avr;
        for (const pin of p.pins) {
          const key = pinKey(p.id, pin.id);
          if (pin.name === "RESET") weak.set(key, 1);
          if (!avr || !Object.hasOwn(p.board.pins, pin.name)) continue;
          const state = avr.pin(pin.name);
          if (state === "high" || state === "low") drive.set(key, state === "high" ? 1 : 0);
          if (state === "pullup") weak.set(key, 1);
        }
      }
      for (const [key, bit] of this.displays.outputs) weak.set(key, bit);
      this.electricalInput = { drive, weak, voltages, unpowered };
      let st = this.evaluator.update(this.electricalInput).state;
      // Sample every GPIO edge because a safe interval breaks continuous overload.
      if (st.dc && this.failures.update(this.doc, this.nets, st.dc, 0, this.electricalInput)) {
        this.evaluator = createEvaluator(this.doc, this.nets, this.logicState); st = this.evaluator.update(this.electricalInput).state;
      }
      let resetChanged = false;
      for (const p of this.mappings) {
        const avr = this.mcus.get(p.id)?.avr, reset = p.pins.find(q => q.name === "RESET");
        if (avr && reset) { const held = st.level(pinKey(p.id, reset.id)) === 0; resetChanged ||= held !== avr.resetHeld; avr.setReset(held); }
      }
      if (resetChanged) {
        for (const p of this.mappings) { const avr = this.mcus.get(p.id)?.avr; if (!avr) continue; for (const pin of p.pins) if (Object.hasOwn(avr.board.pins, pin.name)) { const key = pinKey(p.id, pin.id); drive.delete(key); weak.delete(key); const value = avr.pin(pin.name); if (value === "pullup") weak.set(key, 1); if (value === "high" || value === "low") drive.set(key, value === "high" ? 1 : 0); } }
        st = this.evaluator.update({ drive, weak, voltages, unpowered }).state;
      }
      for (const p of this.mappings) {
        const avr = this.mcus.get(p.id)?.avr; if (!avr) continue;
        const aref = p.pins.find(q => q.name === "AREF");
        avr.setReferences(5, aref ? st.voltage(pinKey(p.id, aref.id)) : null);
        for (const pin of p.pins) {
          const key = pinKey(p.id, pin.id), value = avr.pin(pin.name);
          if (value === "input" || value === "pullup") avr.setInput(pin.name, st.level(key) === 1, st.voltage(key) ?? 0);
          if (/^A\d+$/.test(pin.name)) avr.setAnalog(Number(pin.name.slice(1)), st.voltage(key) ?? 0);
        }
      }
      again = this.serviceDisplays(st);
    } finally { this.resolving = false; }
    if (again && pass < 4) this.resolve(pass + 1);
  }
  private gpio(id: string, avr: Avr) {
    if (this.resolving || this.inputs.testing) return;
    if (this.displays.size) {
      this.resolving = true;
      try { if (this.displays.fast(id, avr, this.avrs)) return; } finally { this.resolving = false; }
    }
    this.resolve();
  }
  private serviceDisplays(st: { level(key: string): 0 | 1 | null; voltage(key: string): number | null }): boolean {
    if (!this.displays.size) return false;
    const avrs = new Map<string, Avr>(), pins = new Map<string, { name: string; key: string }[]>();
    for (const p of this.mappings) { const avr = this.mcus.get(p.id)?.avr; if (avr) { avrs.set(p.id, avr); pins.set(p.id, p.pins.map(q => ({ name: q.name, key: pinKey(p.id, q.id) }))); } }
    return this.displays.service(k => st.level(k), k => st.voltage(k), id => !!this.doc.damage?.[id], avrs, pins);
  }
  packet(): CircuitPacket {
    const state = this.evaluator.state, levels = new Map<string, 0 | 1 | null>(), voltages = new Map<string, number | null>();
    for (const p of this.mappings) for (const pin of p.pins) { const key = pinKey(p.id, pin.id), net = this.nets.net(key); if (!levels.has(net)) { levels.set(net, state.level(key)); voltages.set(net, state.voltage(key)); } }
    return { dc: state.dc, damage: this.doc.damage ?? {}, levels: [...levels], voltages: [...voltages], leds: [...state.leds], segments: [...state.segments], warnings: state.warnings,
      displays: this.displays.frames(),
      mcus: [...this.mcus].map(([id, m]) => [id, { serial: m.avr?.serial ?? "", serialOffset: m.avr?.serialOffset ?? 0, serialStartsLine: m.avr?.serialStartsLine ?? true, pendingCycles: m.avr?.pendingCycles ?? 0, serialPending: m.avr?.serialPending ?? 0, speedRatio: m.avr?.speedRatio ?? 1, diagnostic: m.avr?.diagnostic ?? null, error: m.error }]) };
  }
}
