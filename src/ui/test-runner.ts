import { inputCount } from "../core/board.ts";
import type { ScenarioStep } from "../core/docs.ts";
import { evaluateExpectation, inputStates, levelsAt, type CheckResult, type Expectation, type TestScenario, type TestSuite } from "../core/tests.ts";
import type { Workbench } from "./workbench.ts";

let busy = false;
export const runnerBusy = () => busy;

export class Cancelled extends Error {}

export class TestRunner {
  private cancelled = false;
  private readonly bench: Workbench;
  constructor(bench: Workbench) { this.bench = bench; }

  cancel() { this.cancelled = true; }

  private guard() { if (this.cancelled) throw new Cancelled("Stopped"); }

  evaluate(x: Expectation): CheckResult {
    const b = this.bench, f = b.frame;
    if (!f) return { pass: false, text: "?" };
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
      const host = this.bench.host;
      host.send({ type: "running", value: false });
      if (reset) {
        host.send({ type: "power", value: true });
        for (const i of this.bench.board.def.inputs) for (let k = 0; k < inputCount(i); k++) host.send({ type: "input", id: i.id, index: k, value: i.initial ?? 0, force: true });
        host.send({ type: "reset" });
      }
      await this.bench.settled();
    } catch (e) { busy = false; throw e; }
  }

  private async pause() { await new Promise((r) => setTimeout(r, 0)); }

  private finish() { busy = false; this.bench.redraw(); }

  async runSteps(steps: ScenarioStep[], onStep: (i: number, results: CheckResult[] | null) => void, reset = false) {
    await this.start(reset);
    try {
      for (let i = 0; i < steps.length; i++) {
        this.guard();
        const s = steps[i], h = this.bench.host;
        for (const [input, index, value] of s.set ?? []) h.send({ type: "input", id: input, index, value });
        if (s.press) { h.send({ type: "input", id: s.press[0], index: s.press[1], value: 1 }); h.send({ type: "input", id: s.press[0], index: s.press[1], value: 0 }); }
        if (s.run) h.send({ type: "run", cycles: s.run });
        await this.bench.settled();
        onStep(i, s.expect?.length ? s.expect.map((x) => this.evaluate(x as Expectation)) : null);
      }
    } finally { this.finish(); }
  }

  async runReplay(suite: TestSuite, sc: TestScenario, realTime: boolean, onCheck: (i: number, results: CheckResult[]) => void, onTime?: (ms: number) => void) {
    await this.start(true);
    const b = this.bench, h = b.host, def = b.board.def, perMs = b.project.clockHz / 1000;
    try {
      for (const [input, levels] of levelsAt(suite, sc.from!)) inputStates(def, input, levels).forEach((v, i) => h.send({ type: "input", id: input, index: i, value: v, force: true }));
      const events = (suite.stimulus ?? []).filter(([t]) => t > sc.from! && t <= sc.to!);
      const checks = [...(sc.checks ?? [])].map((c, i) => ({ c, i })).sort((a, z) => a.c.at - z.c.at);
      let t = Math.floor(sc.from!), e = 0, k = 0, carry = 0, last = performance.now();
      const t0 = t;
      if (k < checks.length && checks[k].c.at < t + 0.5) {
        await b.settled();
        while (k < checks.length && checks[k].c.at < t + 0.5) { onCheck(checks[k].i, checks[k].c.expect.map((x) => this.evaluate(x))); k++; }
      }
      while (t <= sc.to!) {
        this.guard();
        let budget = Number.POSITIVE_INFINITY;
        if (realTime) {
          await new Promise((r) => setTimeout(r, 33));
          const now = performance.now(), speed = b.speed();
          budget = (now - last) * speed + carry;
          last = now;
          carry = budget % 1;
          budget = Math.floor(budget);
        }
        let done = 0;
        while (t <= sc.to! && done < budget) {
          while (e < events.length && events[e][0] <= t + 0.5) { const [, input, levels] = events[e++]; inputStates(def, input, levels).forEach((v, i) => h.send({ type: "input", id: input, index: i, value: v, force: true })); }
          const cycles = Math.floor((t + 1 - t0) * perMs) - Math.floor((t - t0) * perMs);
          if (cycles > 0) h.send({ type: "run", cycles });
          t++; done++;
          if (k < checks.length && checks[k].c.at < t + 0.5) {
            await b.settled();
            while (k < checks.length && checks[k].c.at < t + 0.5) { onCheck(checks[k].i, checks[k].c.expect.map((x) => this.evaluate(x))); k++; }
            this.guard();
          }
          if (!realTime && done % 500 === 0) { await b.settled(); await this.pause(); this.guard(); onTime?.(t - sc.from!); }
        }
        if (realTime) { await b.settled(); onTime?.(t - sc.from!); }
      }
      await b.settled();
    } finally { this.finish(); }
  }
}
