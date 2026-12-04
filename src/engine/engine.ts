import { Ring } from "../core/ring.ts";
import { bitOffset, compile, type Port, type Simulation } from "../core/netlist.ts";
import { parseConstraints, type PinAssignment } from "../core/constraints.ts";
import { inputCount, type BoardDef } from "../core/board.ts";
import type { ProjectPackage } from "../core/project.ts";
import { MAX_RUN } from "../core/docs.ts";

export const MAX_TRACE_SAMPLES = 4096;

export interface EngineInfo {
  top: string;
  clock: string | null;
  registers: number;
  signals: number;
  ports: Port[];
  pins: Record<string, PinAssignment>;
  clockPort: string | null;
  warnings: string[];
}

export interface Frame {
  cycles: number;
  ratio: number;
  running: boolean;
  powered: boolean;
  lit: Record<string, boolean>;
  inputs: Record<string, number[]>;
  ports: Record<string, string>;
  trace?: Record<string, [cycle: number, value: string][]>;
  pins?: Record<string, number | null>;
}

export class Engine {
  readonly sim: Simulation;
  readonly info: EngineInfo;
  readonly hz: number;
  cycles = 0;
  cycleLimit = Number.POSITIVE_INFINITY;
  running = true;
  powered = true;
  speed = 1;
  ratio = 1;
  tracing = false;
  private fraction = 0;
  private readonly board: BoardDef;
  private readonly pins: Record<string, PinAssignment>;
  private readonly portsByName: Record<string, Port> = Object.create(null) as Record<string, Port>;
  private readonly inputPorts: Port[];
  private readonly clockMasks: Record<string, bigint> = Object.create(null) as Record<string, bigint>;
  private readonly state: Record<string, number[]> = Object.create(null) as Record<string, number[]>;
  private readonly pressedAt: Record<string, number> = Object.create(null) as Record<string, number>;
  private readonly minHold: number;
  private trace: Record<string, Ring<[number, string]>> = Object.create(null) as Record<string, Ring<[number, string]>>;
  private sent: Record<string, number> = Object.create(null) as Record<string, number>;
  private traced: Port[] = [];
  private tracedLast: (number | bigint)[] = [];
  private lastLit: Record<string, boolean> = {};
  private external: Record<string, number> = Object.create(null) as Record<string, number>;
  watch: string[] = [];

  constructor(board: BoardDef, project: ProjectPackage) {
    this.board = board;
    this.hz = project.clockHz > 0 ? project.clockHz : 1000;
    if (!project.netlist || !project.constraints) throw new Error("An FPGA project needs a netlist and constraints");
    const constraints = parseConstraints(project.constraints.name, project.constraints.text);
    this.sim = compile(project.netlist, { top: project.top || constraints.top || undefined });
    this.sim.ports.forEach((p) => { this.portsByName[p.name] = p; });
    const warnings: string[] = [];
    this.pins = {};
    for (const pin in constraints.pins) {
      const l = constraints.pins[pin], port = this.portsByName[l.port];
      const offset = port && l.bit !== null ? bitOffset(port, l.bit) : 0;
      if (port && !(Number.isInteger(offset) && offset >= 0 && offset < port.width)) warnings.push(`The constraints connect ${pin} to ${l.port}[${l.bit}], which is outside the port.`);
      else this.pins[pin] = l;
    }
    const clockPin = this.pins[board.clock.pin];
    if (!clockPin) warnings.push(`The constraints do not connect any port to the board clock (${board.clock.pin}).`);
    else if (this.sim.clock && clockPin.port !== this.sim.clock) warnings.push(`Registers use ${this.sim.clock}, but ${board.clock.pin} is connected to ${clockPin.port}.`);
    for (const pin in this.pins) if (!this.portsByName[this.pins[pin].port]) warnings.push(`The constraints connect ${pin} to ${this.pins[pin].port}, which is not a port of ${this.sim.top}.`);
    const connected = new Set(Object.values(this.pins).map((l) => l.port));
    this.sim.ports.forEach((p) => { if (!connected.has(p.name)) warnings.push(`Port ${p.name} has no pin in the constraints${p.dir === "input" ? " and stays at 0" : ""}.`); });
    const clockPort = clockPin ? clockPin.port : null;
    this.inputPorts = this.sim.ports.filter((p) => p.dir === "input");
    if (this.sim.clock !== null && this.sim.clockBit !== null) this.clockMasks[this.sim.clock] = 1n << BigInt(this.sim.clockBit);
    if (clockPin && this.portsByName[clockPin.port]?.dir === "input") {
      const offset = clockPin.bit === null ? 0 : bitOffset(this.portsByName[clockPin.port], clockPin.bit);
      this.clockMasks[clockPin.port] = (this.clockMasks[clockPin.port] ?? 0n) | (1n << BigInt(offset));
    }
    for (const i of board.inputs) this.state[i.id] = Array(inputCount(i)).fill(i.initial ?? 0);
    this.minHold = Math.max(3, Math.ceil(this.hz * 0.03));
    this.info = { top: this.sim.top, clock: this.sim.clock, registers: this.sim.registers, signals: this.sim.signals, ports: this.sim.ports, pins: this.pins, clockPort, warnings };
    this.applyInputs();
    this.resetTrace();
  }

  private applyInputs() {
    const level: Record<string, number> = {};
    for (const pin in this.external) level[pin] = this.external[pin];
    for (const i of this.board.inputs) (i.pins ?? []).forEach((p, k) => { level[p] = this.state[i.id][k] ? (i.active ?? 1) : 1 - (i.active ?? 1); });
    for (const port of this.inputPorts) {
      const clockMask = this.clockMasks[port.name] ?? 0n;
      let value = BigInt(this.sim.read(port.name)) & clockMask;
      for (const pin in this.pins) {
        const l = this.pins[pin];
        if (l.port !== port.name || !(pin in level)) continue;
        const bit = 1n << BigInt(l.bit === null ? 0 : bitOffset(port, l.bit));
        if (level[pin] && !(bit & clockMask)) value |= bit;
      }
      this.sim.write(port.name, this.sim.wide ? value : Number(value));
    }
    this.sim.settle();
  }

  setExternal(levels: Record<string, number | null>) {
    for (const pin in levels) {
      const v = levels[pin];
      if (v === null) delete this.external[pin]; else this.external[pin] = v ? 1 : 0;
    }
    this.applyInputs();
    this.sample();
  }

  pinLevel(pin: string): number | null {
    const l = this.pins[pin];
    const port = l && this.portsByName[l.port];
    if (!port || port.dir !== "output") return null;
    const v = this.sim.read(port.name);
    const bit = l.bit === null ? 0 : bitOffset(port, l.bit);
    return typeof v === "bigint" ? Number((v >> BigInt(bit)) & 1n) : Math.floor(v / 2 ** bit) % 2;
  }

  inputLevel(pin: string): number | null {
    for (const i of this.board.inputs) { const k = i.pins?.indexOf(pin) ?? -1; if (k >= 0) return this.state[i.id][k] ? (i.active ?? 1) : 1 - (i.active ?? 1); }
    return null;
  }

  pinState(pin: string): number | null {
    return this.inputLevel(pin) ?? this.pinLevel(pin);
  }

  lit(): Record<string, boolean> {
    const out: Record<string, boolean> = { "power:0:0": this.powered };
    for (const o of this.board.outputs) {
      const groups = o.kind === "segments" ? o.groups ?? [] : [o.pins ?? []];
      groups.forEach((g, h) => {
        const en = o.enable?.[h];
        const enabled = en ? this.state[en[0]][en[1]] : 1;
        g.forEach((pin, k) => { out[o.kind === "segments" ? `${o.id}:${h}:${k}` : `${o.id}:${k}:0`] = !!(this.powered && enabled && this.pinLevel(pin) === o.active); });
      });
    }
    return out;
  }

  inputs(): Record<string, number[]> {
    const r: Record<string, number[]> = {};
    for (const id in this.state) r[id] = this.state[id].slice();
    return r;
  }

  run(n: number) {
    if (!Number.isSafeInteger(n) || n < 0 || n > MAX_RUN) throw new Error(`Run must be a finite whole number of cycles from 0 to ${MAX_RUN}`);
    if (n === 0) return;
    if (this.cycles + n > this.cycleLimit) throw new Error(`The run needs more than ${this.cycleLimit} clock cycles`);
    if (!this.tracing) { this.sim.step(n); this.cycles += n; return; }
    for (let k = 0; k < n; k++) { this.sim.step(1); this.cycles++; this.sample(); }
  }

  advance(elapsedMs: number, budgetMs = 25) {
    if (!this.running || !this.powered) { this.fraction = 0; return; }
    const exact = Math.min((elapsedMs / 1000) * this.hz * this.speed + this.fraction, Math.ceil(this.hz * this.speed * 0.25) + 1);
    const wanted = Math.floor(exact);
    this.fraction = exact - wanted;
    const limit = performance.now() + budgetMs;
    let done = 0;
    while (done < wanted) {
      const n = this.tracing ? Math.min(256, wanted - done) : Math.min(4096, wanted - done);
      this.run(n);
      done += n;
      if (performance.now() > limit) break;
    }
    if (wanted > 0) this.ratio = this.ratio * 0.8 + 0.2 * (done / wanted);
  }

  setInput(id: string, index: number, value: number) {
    const def = this.board.inputs.find((i) => i.id === id);
    if (!def || !(id in this.state) || index < 0 || index >= this.state[id].length) return;
    const v = value ? 1 : 0;
    if (def.mode === "momentary") {
      const key = `${id}:${index}`;
      if (this.state[id][index] === v) return;
      if (!v && this.pressedAt[key] !== undefined) this.run(Math.max(0, this.minHold - (this.cycles - this.pressedAt[key])));
      if (v) this.pressedAt[key] = this.cycles;
    }
    this.state[id][index] = v;
    this.applyInputs();
    this.sample();
  }

  forceInput(id: string, index: number, value: number) {
    if (!(id in this.state) || index < 0 || index >= this.state[id].length) return;
    this.state[id][index] = value ? 1 : 0;
    this.applyInputs();
    this.sample();
  }

  reset() {
    this.sim.reset();
    for (const k in this.pressedAt) { const [id, index] = k.split(":"); if (this.state[id]?.[Number(index)]) this.pressedAt[k] = 0; else delete this.pressedAt[k]; }
    this.cycles = 0;
    this.fraction = 0;
    this.applyInputs();
    this.resetTrace();
  }

  setPower(on: boolean) {
    if (on && !this.powered) this.reset();
    this.powered = on;
  }

  private tracedPorts() {
    return this.sim.ports.filter((p) => p.name !== this.info.clockPort);
  }

  resetTrace() {
    this.trace = Object.create(null) as Record<string, Ring<[number, string]>>;
    this.sent = Object.create(null) as Record<string, number>;
    this.traced = this.tracedPorts();
    this.tracedLast = this.traced.map((p) => this.sim.read(p.name));
    if (!this.tracing) return;
    for (const p of this.traced) { this.trace[p.name] = new Ring(MAX_TRACE_SAMPLES); this.trace[p.name].push([this.cycles, String(this.sim.read(p.name))]); this.sent[p.name] = 0; }
  }

  private sample() {
    if (!this.tracing) return;
    for (let i = 0; i < this.traced.length; i++) {
      const p = this.traced[i], raw = this.sim.read(p.name);
      if (raw === this.tracedLast[i] && this.trace[p.name]) continue;
      this.tracedLast[i] = raw;
      const v = String(raw), h = this.trace[p.name] ??= new Ring(MAX_TRACE_SAMPLES);
      if (h.last?.[1] !== v) { if (h.length === MAX_TRACE_SAMPLES) this.sent[p.name] = Math.max(0, (this.sent[p.name] ?? 0) - 1); h.push([this.cycles, v]); }
    }
  }

  frame(full = false): Frame {
    const lit = this.lit();
    const changed: Record<string, boolean> = {};
    for (const k in lit) if (full || this.lastLit[k] !== lit[k]) changed[k] = lit[k];
    this.lastLit = lit;
    const ports = Object.create(null) as Record<string, string>;
    for (const p of this.sim.ports) ports[p.name] = String(this.sim.read(p.name));
    const f: Frame = { cycles: this.cycles, ratio: this.ratio, running: this.running, powered: this.powered, lit: changed, inputs: this.inputs(), ports };
    if (this.watch.length) { const p: Record<string, number | null> = {}; for (const pin of this.watch) p[pin] = this.powered ? this.pinLevel(pin) : null; f.pins = p; }
    if (this.tracing) {
      const t = Object.create(null) as Record<string, [number, string][]>;
      for (const n in this.trace) {
        const h = this.trace[n];
        t[n] = h.ordered().slice(this.sent[n]);
        h.keepLast();
        this.sent[n] = 1;
      }
      f.trace = t;
    }
    return f;
  }
}
