import type { BoardDef } from "../core/board.ts";
import { MAX_RUN, type ScenarioStep } from "../core/docs.ts";
import type { ProjectPackage } from "../core/project.ts";
import { evaluateExpectation, inputStates, levelsAt, readDisplay, validateTests, type CheckResult, type Expectation, type Probe, type TestScenario, type TestSuite } from "../core/tests.ts";
import { Engine } from "./engine.ts";

export interface CheckReport { label: string; pass: boolean; results: CheckResult[] }

export interface ScenarioReport {
  suite: string;
  scenario: string;
  cycles: number;
  passed: number;
  total: number;
  checks: CheckReport[];
  status?: "not-applicable";
}

export interface Snapshot {
  cycles: number;
  displays: Record<string, string>;
  leds: Record<string, string>;
  ports: Record<string, string>;
}

export function probeOf(engine: Engine): Probe {
  const lit = engine.lit();
  const ports = new Set(engine.info.ports.map((p) => p.name));
  return {
    lit: (key) => !!lit[key],
    port: (name) => (ports.has(name) ? BigInt(engine.sim.read(name)) : null),
    pin: (pin) => engine.pinState(pin)
  };
}

export function snapshot(engine: Engine, board: BoardDef): Snapshot {
  const probe = probeOf(engine);
  const displays: Record<string, string> = {}, leds: Record<string, string> = {}, ports = Object.create(null) as Record<string, string>;
  for (const o of board.outputs) {
    if (o.kind === "segments") displays[o.id] = readDisplay(board, o.id, probe.lit) ?? "";
    else leds[o.id] = (o.pins ?? []).map((_, k) => (probe.lit(`${o.id}:${k}:0`) ? "1" : "0")).reverse().join("");
  }
  for (const p of engine.info.ports) ports[p.name] = "0x" + BigInt(engine.sim.read(p.name)).toString(16).toUpperCase();
  return { cycles: engine.cycles, displays, leds, ports };
}

export function applyStep(engine: Engine, step: ScenarioStep) {
  for (const [input, index, value] of step.set ?? []) engine.setInput(input, index, value);
  if (step.press) { engine.setInput(step.press[0], step.press[1], 1); engine.setInput(step.press[0], step.press[1], 0); }
  if (step.run) engine.run(step.run);
}

const evaluate = (engine: Engine, board: BoardDef, expect: Expectation[]) => { const probe = probeOf(engine); return expect.map((x) => evaluateExpectation(x, board, probe)); };

function runSteps(engine: Engine, board: BoardDef, steps: ScenarioStep[]): CheckReport[] {
  const out: CheckReport[] = [];
  for (const s of steps) {
    applyStep(engine, s);
    if (!s.expect?.length) continue;
    const results = evaluate(engine, board, s.expect as Expectation[]);
    out.push({ label: s.label, pass: results.every((r) => r.pass), results });
  }
  return out;
}

function runReplay(engine: Engine, board: BoardDef, hz: number, suite: TestSuite, sc: TestScenario): CheckReport[] {
  const from = sc.from!, to = sc.to!, perMs = hz / 1000;
  const force = (input: string, levels: string) => inputStates(board, input, levels).forEach((v, i) => engine.forceInput(input, i, v));
  for (const [input, levels] of levelsAt(suite, from)) force(input, levels);
  const events = (suite.stimulus ?? []).filter(([t]) => t > from && t <= to);
  const checks = (sc.checks ?? []).map((c, i) => ({ c, i })).sort((a, z) => a.c.at - z.c.at);
  const out: CheckReport[] = [];
  let e = 0, k = 0, cycles = 0;
  const times = [...new Set([from, to, ...events.map(([t]) => t), ...checks.map(({ c }) => c.at)])].sort((a, b) => a - b);
  for (const t of times) {
    const target = Math.floor((t - from) * perMs);
    let left = target - cycles;
    if (engine.cycles + left > engine.cycleLimit) throw new Error(`The run needs more than ${engine.cycleLimit} clock cycles`);
    while (left > 0) { const n = Math.min(left, MAX_RUN); engine.run(n); left -= n; }
    cycles = target;
    while (k < checks.length && checks[k].c.at === t) {
      const results = evaluate(engine, board, checks[k].c.expect);
      out[checks[k].i] = { label: checks[k].c.label, pass: results.every((r) => r.pass), results };
      k++;
    }
    while (e < events.length && events[e][0] === t) { force(events[e][1], events[e][2]); e++; }
  }
  return out;
}

export function runScenario(board: BoardDef | undefined, project: ProjectPackage, suite: TestSuite, sc: TestScenario, cycleLimit = Number.POSITIVE_INFINITY): ScenarioReport {
  if (!project.board) return { suite: suite.name, scenario: sc.name, cycles: 0, passed: 0, total: 0, checks: [], status: "not-applicable" };
  if (!board) throw new Error("An FPGA project needs a board definition");
  validateTests([{ ...suite, scenarios: [sc] }], board);
  const engine = new Engine(board, project);
  engine.reset();
  engine.cycleLimit = cycleLimit;
  const checks = sc.checks ? runReplay(engine, board, engine.hz, suite, sc) : runSteps(engine, board, sc.steps ?? []);
  return { suite: suite.name, scenario: sc.name, cycles: engine.cycles, passed: checks.filter((c) => c.pass).length, total: checks.length, checks };
}

export function runTests(board: BoardDef | undefined, project: ProjectPackage, suites: TestSuite[] = project.tests ?? [], cycleLimit = Number.POSITIVE_INFINITY): ScenarioReport[] {
  validateTests(suites, project.board ? board : undefined);
  let left = cycleLimit;
  return suites.flatMap((suite) => suite.scenarios.map((sc) => { const r = runScenario(board, project, suite, sc, left); left -= r.cycles; return r; }));
}
