import { expectedValue, type ScenarioStep } from "../core/docs.ts";
import { decodeDigit, inputStates, levelsAt, type Expectation, type TestScenario, type TestSuite } from "../core/tests.ts";
import type { Workbench } from "./workbench.ts";

export interface CheckResult { pass: boolean; text: string }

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
    const b = this.bench, f = b.frame, def = b.board.def;
    if (!f) return { pass: false, text: "?" };
    if ("display" in x) {
      const o = def.outputs.find((q) => q.id === x.display)!;
      const groups = o.groups ?? [];
      let got = "";
      for (let g = groups.length - 1; g >= 0; g--) got += decodeDigit(groups[g].map((_, k) => !!b.litState[`${o.id}:${g}:${k}`]));
      const want = x.value.toUpperCase();
      return { pass: got === want, text: `${x.display} ${got}${got === want ? "" : ` ≠ ${want}`}` };
    }
    if ("leds" in x) {
      const got = x.indices.map((i) => (b.litState[`${x.leds}:${i}:0`] ? "1" : "0")).join("");
      return { pass: got === x.value, text: `${x.leds} ${got}${got === x.value ? "" : ` ≠ ${x.value}`}` };
    }
    const v = "pin" in x ? b.pinState(x.pin) : f.ports[x.port] === undefined ? null : BigInt(f.ports[x.port]);
    const want = expectedValue(x.value);
    const got = v === null ? null : BigInt(v);
    const name = "pin" in x ? x.pin : x.port;
    return { pass: got !== null && got === want, text: `${name}=${got === null ? "?" : "0x" + got.toString(16).toUpperCase()}${got === want ? "" : ` ≠ ${String(x.value)}`}` };
  }

  private async start(reset: boolean) {
    if (busy) throw new Error("Another test is running");
    busy = true;
    this.cancelled = false;
    try {
      this.bench.host.send({ type: "running", value: false });
      if (reset) this.bench.host.send({ type: "reset" });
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
