import { inputCount } from "../core/board.ts";
import type { ScenarioStep } from "../core/docs.ts";
import { evaluateExpectation, inputStates, levelsAt, type CheckResult, type Expectation, type TestScenario, type TestSuite } from "../core/tests.ts";
import type { Workbench } from "./workbench.ts";

let busy = false;
export const runnerBusy = () => busy;

export class Cancelled extends Error {}

export interface Pace { ms: number; step: boolean }

export class TestRunner {
  private cancelled = false;
  private wake: (() => void) | null = null;
  private resume: (() => void) | null = null;
  /** Wall-clock pause after each step, and optionally a wait for Next; simulated time is unaffected. */
  pace: Pace = { ms: 0, step: false };
  onWaiting: ((waiting: boolean) => void) | null = null;
  private readonly bench: Workbench;
  constructor(bench: Workbench) { this.bench = bench; }

  get wasCancelled() { return this.cancelled; }
  cancel() { this.cancelled = true; this.wake?.(); }
  next() { this.resume?.(); }

  private async hold() {
    if (this.pace.ms > 0) { await this.wait(this.pace.ms); this.guard(); }
    if (!this.pace.step) return;
    this.onWaiting?.(true);
    try {
      await new Promise<void>((resolve) => { this.resume = this.wake = () => { this.resume = this.wake = null; resolve(); }; });
    } finally { this.onWaiting?.(false); }
    this.guard();
  }

  private guard() { if (this.cancelled) throw new Cancelled("Stopped"); }

  evaluate(x: Expectation): CheckResult {
    const b = this.bench, f = b.frame;
    if (!f || !b.board) return { pass: false, text: "?" };
    return evaluateExpectation(x, b.board.def, {
      lit: (key) => !!b.litState[key],
      port: (name) => (f.ports[name] === undefined ? null : BigInt(f.ports[name])),
      pin: (pin) => b.pinState(pin)
    });
  }

  private async start(reset: boolean) {
    if (busy) throw new Error("Another test is running");
    busy = true;
    this.cancelled = false;
    try {
      const { host, board } = this.bench;
      if (!host || !board) throw new Error("Not applicable without an FPGA board.");
      this.bench.testExecution = true;
      host.send({ type: "external", levels: Object.fromEntries(Object.keys(this.bench.info?.pins ?? {}).map(k => [k, null])) });
      host.send({ type: "running", value: false });
      if (reset) {
        host.send({ type: "power", value: true });
        for (const i of board.def.inputs) for (let k = 0; k < inputCount(i); k++) host.send({ type: "input", id: i.id, index: k, value: i.initial ?? 0, force: true });
        host.send({ type: "reset" });
      }
      await this.bench.settled(); this.guard();
    } catch (e) { this.finish(); throw e; }
  }

  private async pause() { await new Promise((r) => setTimeout(r, 0)); }

  private wait(ms: number): Promise<void> {
    this.guard();
    return new Promise(resolve => {
      const done = () => { clearTimeout(timer); this.wake = null; resolve(); };
      const timer = setTimeout(done, ms);
      this.wake = done;
    });
  }

  private finish() { busy = false; this.bench.testExecution = false; this.bench.circuit?.resumeAfterTest(); this.bench.redraw(); }

  private async runCycles(cycles: number, realTime: boolean, durationMs?: number) {
    let left = cycles;
    while (left > 0) {
      this.guard();
      const speed = this.bench.speed(), hz = this.bench.project.clockHz;
      const n = Math.min(left, 4096, realTime ? Math.max(1, Math.floor(hz * speed * 0.033)) : 4096);
      const start = performance.now();
      this.bench.host!.send({ type: "run", cycles: n });
      await this.bench.settled(); this.guard();
      if (realTime) { await this.wait(Math.max(0, (durationMs === undefined ? n / hz * 1000 : n / cycles * durationMs) / speed - (performance.now() - start))); this.guard(); }
      else { await this.pause(); this.guard(); }
      left -= n;
    }
  }

  async runSteps(steps: ScenarioStep[], onStep: (i: number, results: CheckResult[] | null) => void, reset = false, realTime = false) {
    await this.start(reset);
    try {
      for (let i = 0; i < steps.length; i++) {
        this.guard();
        const s = steps[i], h = this.bench.host!;
        for (const [input, index, value] of s.set ?? []) h.send({ type: "input", id: input, index, value });
        if (s.press) { h.send({ type: "input", id: s.press[0], index: s.press[1], value: 1 }); h.send({ type: "input", id: s.press[0], index: s.press[1], value: 0 }); }
        if (s.run) await this.runCycles(s.run, realTime);
        await this.bench.settled(); this.guard();
        onStep(i, s.expect?.length ? s.expect.map((x) => this.evaluate(x as Expectation)) : null);
        if (i < steps.length - 1) await this.hold();
      }
    } finally { this.finish(); }
  }

  async runReplay(suite: TestSuite, sc: TestScenario, realTime: boolean, onCheck: (i: number, results: CheckResult[]) => void, onTime?: (ms: number) => void) {
    await this.start(true);
    const b = this.bench, h = b.host!, def = b.board!.def, perMs = b.project.clockHz / 1000;
    try {
      for (const [input, levels] of levelsAt(suite, sc.from!)) inputStates(def, input, levels).forEach((v, i) => h.send({ type: "input", id: input, index: i, value: v, force: true }));
      const events = (suite.stimulus ?? []).filter(([t]) => t > sc.from! && t <= sc.to!);
      const checks = [...(sc.checks ?? [])].map((c, i) => ({ c, i })).sort((a, z) => a.c.at - z.c.at);
      const from = sc.from!, to = sc.to!;
      const times = [...new Set([from, to, ...events.map(([t]) => t), ...checks.map(({ c }) => c.at)])].sort((a, b) => a - b);
      let e = 0, k = 0, cycles = 0, previousTime = from;
      for (const time of times) {
        this.guard();
        const target = Math.floor((time - from) * perMs);
        const started = performance.now(), speed = b.speed();
        await this.runCycles(target - cycles, realTime, time - previousTime); this.guard(); cycles = target;
        if (realTime) { await this.wait(Math.max(0, (time - previousTime) / speed - (performance.now() - started))); this.guard(); }
        previousTime = time;
        await b.settled(); this.guard();
        // Checks sample the boundary before stimulus at the same timestamp.
        while (k < checks.length && checks[k].c.at === time) {
          this.guard(); onCheck(checks[k].i, checks[k].c.expect.map(x => this.evaluate(x))); k++;
          if (k < checks.length) await this.hold();
        }
        while (e < events.length && events[e][0] === time) { const [, input, levels] = events[e++]; inputStates(def, input, levels).forEach((v, i) => h.send({ type: "input", id: input, index: i, value: v, force: true })); }
        onTime?.(time - from);
      }
      await b.settled(); this.guard();
    } finally { this.finish(); }
  }
}
