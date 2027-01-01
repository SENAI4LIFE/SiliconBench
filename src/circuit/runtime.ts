import { Avr } from "../mcu/avr.ts";
import type { AvrBoard } from "../mcu/avr-boards.ts";
import { MCU_BOARDS, PICO } from "../mcu/boards.ts";
import type { Mcu, McuBoard } from "../mcu/mcu.ts";
import { Pico } from "../mcu/pico.ts";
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
export interface McuSnapshot { serial: string; serialPending?: number; serialOffset?: number; serialStartsLine?: boolean; pendingCycles: number; speedRatio: number; diagnostic: string | null; error?: string; /** LED on a pin without a header contact. */ led?: boolean }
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

const createMcu = (hex: string, board: McuBoard): Mcu => board === PICO ? new Pico(hex) : new Avr(hex, board as AvrBoard);

/** Instructions and their dependent electrical inputs execute on one thread. */
export class CircuitRuntime {
  readonly mcus = new Map<string, { hex: string; board: McuBoard; mcu: Mcu | null; error?: string }>();
  private nets!: ReturnType<typeof buildNets>;
  private evaluator!: ReturnType<typeof createEvaluator>;
  private inputs: CircuitInputs = { powered: true, running: false, testing: false, pins: {} };
  private resolving = false;
  private turn = 0;
  private doc!: CircuitDoc;
  private failures = new FailureTracker();
  private electricalInput: SimInput = {};
  private readonly logicState: LogicMemory = new Map();
  private mappings: { id: string; role: string; board?: McuBoard; pins: { id: string; name: string; fpga?: string }[] }[] = [];
  private readonly displays = new DisplayBus();
  private readonly running = new Map<string, Mcu>();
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
      return { id: p.id, role: def?.role ?? "", board: def && MCU_BOARDS.get(def.type), pins: (def?.pins ?? []).map(q => ({ id: q.id, name: q.label ?? q.id, fpga: q.fpga })) };
    });
    for (const [id, m] of this.mcus) if (doc.firmware?.[id] !== m.hex || this.mappings.find(p => p.id === id)?.board !== m.board) this.mcus.delete(id);
    for (const { id, board } of this.mappings) if (board && doc.firmware?.[id] && !this.mcus.has(id)) {
      const hex = doc.firmware[id];
      try { const mcu = createMcu(hex, board); if (this.profiled.has(id)) mcu.profile = new Map(); mcu.onGPIOChange = () => this.gpio(id, mcu); this.mcus.set(id, { hex, board, mcu }); }
      catch (error) { this.mcus.set(id, { hex, board, mcu: null, error: String(error) }); }
    }
    this.running.clear(); for (const [k, m] of this.mcus) if (m.mcu) this.running.set(k, m.mcu);
    this.resolve();
  }
  update(input: CircuitInputs) { this.inputs = input; if (!input.testing) this.resolve(); }
  reset(id: string) { this.running.get(id)?.reset(); this.resolve(); }
  profile(id: string, on: boolean) {
    if (on) this.profiled.add(id); else this.profiled.delete(id);
    const mcu = this.running.get(id);
    if (mcu) mcu.profile = on ? mcu.profile ?? new Map() : null;
  }
  takeSamples(): [string, [number, number][]][] {
    const out: [string, [number, number][]][] = [];
    for (const id of this.profiled) { const mcu = this.running.get(id); if (mcu?.profile?.size) { out.push([id, [...mcu.profile]]); mcu.profile.clear(); } }
    return out;
  }
  /** Input of the serial monitor: the microcontroller takes it at the speed of its serial port. */
  serial(id: string, bytes: ArrayLike<number>) { this.running.get(id)?.serialWrite(bytes); }
  advance(ms: number, budget = 12) {
    if (this.inputs.testing) return false;
    let changed = false;
    if (this.evaluator?.state.dc && this.failures.update(this.doc, this.nets, this.evaluator.state.dc, ms / 1000, this.electricalInput)) {
      this.evaluator = createEvaluator(this.doc, this.nets, this.logicState); this.resolve(); changed = true;
    }
    if (!this.inputs.running || !this.mcus.size) return changed;
    const stop = performance.now() + budget, list = [...this.mcus].filter(([id]) => !this.doc.damage?.[id] && !this.doc.damage?.[`${id}:polyfuse`]).map(([, m]) => m), first = this.turn++ % Math.max(1, list.length);
    for (let i = 0; i < list.length; i++) list[(first + i) % list.length].mcu?.run(ms, Math.max(0, stop - performance.now()) / (list.length - i));
    this.resolve();
    return true;
  }
  /** Puts the pin states of a microcontroller in the electrical input. The evaluation takes 5 V for a level without a voltage. */
  private drivePins(p: { id: string; pins: { id: string; name: string }[] }, mcu: Mcu, { drive, weak, voltages }: Required<Pick<SimInput, "drive" | "weak" | "voltages">>) {
    const { pins, volts } = mcu.board;
    for (const pin of p.pins) {
      if (!Object.hasOwn(pins, pin.name)) continue;
      const key = pinKey(p.id, pin.id), state = mcu.pin(pin.name);
      drive.delete(key); weak.delete(key); voltages.delete(key);
      if (state === "input" || state === null) continue;
      const level = state === "high" || state === "pullup" ? 1 : 0;
      (state === "high" || state === "low" ? drive : weak).set(key, level);
      if (volts !== 5) voltages.set(key, level * volts);
    }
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
        const mcu = this.running.get(p.id);
        for (const pin of p.pins) if (pin.name === p.board.reset) { weak.set(pinKey(p.id, pin.id), 1); voltages.set(pinKey(p.id, pin.id), p.board.volts); }
        if (mcu) this.drivePins(p, mcu, { drive, weak, voltages });
      }
      for (const [key, bit] of this.displays.outputs) weak.set(key, bit);
      for (const key of this.displays.openDrains) if (![...drive].some(([k, bit]) => bit && this.nets.net(k) === this.nets.net(key))) drive.set(key, 0);
      this.electricalInput = { drive, weak, voltages, unpowered };
      let st = this.evaluator.update(this.electricalInput).state;
      // Sample every GPIO edge because a safe interval breaks continuous overload.
      if (st.dc && this.failures.update(this.doc, this.nets, st.dc, 0, this.electricalInput)) {
        this.evaluator = createEvaluator(this.doc, this.nets, this.logicState); st = this.evaluator.update(this.electricalInput).state;
      }
      let resetChanged = false;
      for (const p of this.mappings) {
        const mcu = this.running.get(p.id), reset = p.pins.find(q => q.name === p.board?.reset);
        if (mcu && reset) { const held = st.level(pinKey(p.id, reset.id)) === 0; resetChanged ||= held !== mcu.resetHeld; mcu.setReset(held); }
      }
      if (resetChanged) {
        for (const p of this.mappings) { const mcu = this.running.get(p.id); if (mcu) this.drivePins(p, mcu, { drive, weak, voltages }); }
        st = this.evaluator.update({ drive, weak, voltages, unpowered }).state;
      }
      for (const p of this.mappings) {
        const mcu = this.running.get(p.id); if (!mcu) continue;
        const { analog, thresholds } = mcu.board;
        for (const pin of p.pins) {
          const key = pinKey(p.id, pin.id), value = mcu.pin(pin.name), level = st.level(key), volts = st.voltage(key);
          if (value !== "high" && value !== "low") {
            if (level !== null || volts === null || !thresholds) mcu.setInput(pin.name, level === 1);
            else if (volts <= thresholds[0] || volts >= thresholds[1]) mcu.setInput(pin.name, volts >= thresholds[1]); // between them the input keeps its value
          }
          if (analog.test(pin.name)) mcu.setVoltage(pin.name, volts);
        }
      }
      again = this.serviceDisplays(st);
    } finally { this.resolving = false; }
    if (again && pass < 4) this.resolve(pass + 1);
  }
  private gpio(id: string, mcu: Mcu) {
    if (this.resolving || this.inputs.testing) return;
    if (this.displays.size) {
      this.resolving = true;
      try { if (this.displays.fast(id, mcu, this.running)) return; } finally { this.resolving = false; }
    }
    this.resolve();
  }
  private serviceDisplays(st: { level(key: string): 0 | 1 | null; voltage(key: string): number | null }): boolean {
    if (!this.displays.size) return false;
    const pins = new Map<string, { name: string; key: string }[]>();
    for (const p of this.mappings) if (this.running.has(p.id)) pins.set(p.id, p.pins.map(q => ({ name: q.name, key: pinKey(p.id, q.id) })));
    return this.displays.service(k => st.level(k), k => st.voltage(k), id => !!this.doc.damage?.[id], this.running, pins);
  }
  packet(): CircuitPacket {
    const state = this.evaluator.state, levels = new Map<string, 0 | 1 | null>(), voltages = new Map<string, number | null>();
    for (const p of this.mappings) for (const pin of p.pins) { const key = pinKey(p.id, pin.id), net = this.nets.net(key); if (!levels.has(net)) { levels.set(net, state.level(key)); voltages.set(net, state.voltage(key)); } }
    return { dc: state.dc, damage: this.doc.damage ?? {}, levels: [...levels], voltages: [...voltages], leds: [...state.leds], segments: [...state.segments], warnings: state.warnings,
      displays: this.displays.frames(),
      mcus: [...this.mcus].map(([id, { mcu, error }]) => [id, { serial: mcu?.serial ?? "", serialOffset: mcu?.serialOffset ?? 0, serialStartsLine: mcu?.serialStartsLine ?? true, pendingCycles: mcu?.pendingCycles ?? 0, serialPending: mcu?.serialPending ?? 0, speedRatio: mcu?.speedRatio ?? 1, diagnostic: mcu?.diagnostic ?? null, error, ...(mcu instanceof Pico ? { led: mcu.led } : {}) }]) };
  }
}
