import type { BoardDef } from "./board.ts";
import { expectedValue, MAX_RUN, type ScenarioStep } from "./docs.ts";

export type Expectation =
  | { port: string; value: number | string }
  | { pin: string; value: number | string }
  | { display: string; value: string }
  | { leds: string; indices: number[]; value: string };

export interface Checkpoint { at: number; label: string; expect: Expectation[] }

export interface TestScenario {
  name: string;
  description?: string;
  steps?: ScenarioStep[];
  from?: number;
  to?: number;
  checks?: Checkpoint[];
}

export interface TestSuite {
  name: string;
  description?: string;
  stimulus?: [ms: number, input: string, levels: string][];
  scenarios: TestScenario[];
}

export const MAX_TIME_MS = 1e12;

export const SEGMENTS: Record<string, string> = {
  "0": "0111111", "1": "0000110", "2": "1011011", "3": "1001111", "4": "1100110", "5": "1101101", "6": "1111101", "7": "0000111",
  "8": "1111111", "9": "1101111", A: "1110111", B: "1111100", C: "0111001", D: "1011110", E: "1111001", F: "1110001", " ": "0000000", "-": "1000000"
};

export function decodeDigit(lit: boolean[]): string {
  const key = lit.slice(0, 7).map((b) => (b ? "1" : "0")).reverse().join("");
  for (const ch in SEGMENTS) if (SEGMENTS[ch] === key) return ch;
  return "?";
}

export interface CheckResult { pass: boolean; text: string }

export interface Probe {
  lit(key: string): boolean;
  port(name: string): bigint | null;
  pin(pin: string): number | null;
}

export function readDisplay(board: BoardDef, id: string, lit: (key: string) => boolean): string | null {
  const o = board.outputs.find((q) => q.id === id && q.kind === "segments");
  if (!o) return null;
  const groups = o.groups ?? [];
  let text = "";
  for (let g = groups.length - 1; g >= 0; g--) text += decodeDigit(groups[g].map((_, k) => lit(`${o.id}:${g}:${k}`)));
  return text;
}

export function evaluateExpectation(x: Expectation, board: BoardDef, probe: Probe): CheckResult {
  if ("display" in x) {
    const got = readDisplay(board, x.display, probe.lit), want = x.value.toUpperCase();
    return { pass: got === want, text: `${x.display} ${got ?? "?"}${got === want ? "" : ` ≠ ${want}`}` };
  }
  if ("leds" in x) {
    const output = board.outputs.find((o) => o.id === x.leds && o.kind === "led");
    if (!output || x.indices.some((i) => !Number.isInteger(i) || i < 0 || i >= (output.pins?.length ?? 0))) return { pass: false, text: `${x.leds}: missing LED output or index` };
    const got = x.indices.map((i) => (probe.lit(`${x.leds}:${i}:0`) ? "1" : "0")).join("");
    return { pass: got === x.value, text: `${x.leds} ${got}${got === x.value ? "" : ` ≠ ${x.value}`}` };
  }
  const name = "pin" in x ? x.pin : x.port;
  const level = "pin" in x ? probe.pin(x.pin) : null;
  const got = "pin" in x ? (level === null ? null : BigInt(level)) : probe.port(x.port);
  const want = expectedValue(x.value);
  return { pass: got !== null && got === want, text: `${name}=${got === null ? "?" : "0x" + got.toString(16).toUpperCase()}${got === want ? "" : ` ≠ ${String(x.value)}`}` };
}

export function validateTests(raw: unknown, board?: BoardDef): TestSuite[] {
  if (!Array.isArray(raw)) throw new Error("Tests must be an array of suites");
  const inputs = board ? new Set(board.inputs.map((i) => i.id)) : null;
  const outputs = board ? new Map(board.outputs.map((o) => [o.id, o])) : null;
  const sizes = board ? new Map(board.inputs.map((i) => [i.id, i.count ?? i.pins?.length ?? 0])) : null;
  return raw.map((s, i) => {
    const suite = s as TestSuite;
    const where = `Suite ${i + 1}`;
    if (!suite || typeof suite.name !== "string" || !suite.name.trim()) throw new Error(`${where}: name is required`);
    if (suite.stimulus !== undefined) {
      if (!Array.isArray(suite.stimulus)) throw new Error(`${where}: stimulus must be an array`);
      suite.stimulus.forEach((e, k) => {
        if (!Array.isArray(e) || !Number.isFinite(e[0]) || e[0] < 0 || e[0] > MAX_TIME_MS || typeof e[1] !== "string" || typeof e[2] !== "string" || !/^[01]+$/.test(e[2])) throw new Error(`${where}, stimulus ${k + 1}: expected [ms, input, bit string]`);
        if (inputs && !inputs.has(e[1])) throw new Error(`${where}, stimulus ${k + 1}: unknown input ${e[1]}`);
        if (k && e[0] < suite.stimulus![k - 1][0]) throw new Error(`${where}: stimulus must be sorted by time`);
      });
    }
    if (!Array.isArray(suite.scenarios) || !suite.scenarios.length) throw new Error(`${where}: scenarios must be a non-empty array`);
    suite.scenarios.forEach((sc, k) => {
      const at = `${where}, scenario ${k + 1}`;
      if (!sc || typeof sc.name !== "string") throw new Error(`${at}: name is required`);
      const replay = sc.from !== undefined || sc.to !== undefined || sc.checks !== undefined;
      if (replay) {
        if (!suite.stimulus) throw new Error(`${at}: a replay scenario needs the suite stimulus`);
        if (!(Number.isFinite(sc.from) && Number.isFinite(sc.to) && sc.from! >= 0 && sc.from! <= MAX_TIME_MS && sc.to! > sc.from! && sc.to! - sc.from! <= 3_600_000)) throw new Error(`${at}: from and to must be times in ms, at most one hour apart`);
        if (!Array.isArray(sc.checks)) throw new Error(`${at}: checks must be an array`);
        sc.checks.forEach((c, n) => {
          if (!Number.isFinite(c.at) || c.at < sc.from! || c.at > sc.to! || typeof c.label !== "string" || !Array.isArray(c.expect)) throw new Error(`${at}, check ${n + 1}: needs at (inside from..to), label and expect`);
          c.expect.forEach((x) => checkExpectation(x, `${at}, check ${n + 1}`, outputs));
        });
      } else {
        if (!Array.isArray(sc.steps) || !sc.steps.length) throw new Error(`${at}: needs steps, or from, to and checks`);
        sc.steps.forEach((st, n) => {
          if (!st || typeof st.label !== "string") throw new Error(`${at}, step ${n + 1}: label is required`);
          const where = `${at}, step ${n + 1}`;
          const slot = (id: unknown, index: unknown) => {
            if (typeof id !== "string" || !Number.isInteger(index) || (index as number) < 0 || (index as number) >= 1024) throw new Error(`${where}: an input is [name, index]`);
            if (sizes && !((index as number) < (sizes.get(id) ?? 0))) throw new Error(`${where}: unknown input ${id}[${String(index)}]`);
          };
          if (st.set !== undefined) { if (!Array.isArray(st.set)) throw new Error(`${where}: set must be [input, index, 0 or 1] entries`); for (const x of st.set) { if (!Array.isArray(x) || (x[2] !== 0 && x[2] !== 1)) throw new Error(`${where}: set must be [input, index, 0 or 1] entries`); slot(x[0], x[1]); } }
          if (st.press !== undefined) { if (!Array.isArray(st.press)) throw new Error(`${where}: press must be [input, index]`); slot(st.press[0], st.press[1]); }
          if (st.expect !== undefined && !Array.isArray(st.expect)) throw new Error(`${where}: expect must be an array`);
          if (st.run !== undefined && !(Number.isInteger(st.run) && st.run >= 0 && st.run <= MAX_RUN)) throw new Error(`${at}, step ${n + 1}: run must be a whole number of cycles up to ${MAX_RUN}`);
          (st.expect ?? []).forEach((x) => checkExpectation(x as Expectation, `${at}, step ${n + 1}`, outputs));
        });
      }
    });
    return suite;
  });
}

function checkExpectation(x: Expectation, at: string, outputs: Map<string, BoardDef["outputs"][number]> | null) {
  if (!x || typeof x !== "object") throw new Error(`${at}: invalid expectation`);
  if ("display" in x) {
    if (typeof x.value !== "string") throw new Error(`${at}: display value must be a string`);
    const o = outputs?.get(x.display);
    if (outputs && (!o || o.kind !== "segments")) throw new Error(`${at}: ${x.display} is not a 7-segment output`);
    if (o && x.value.length !== (o.groups ?? []).length) throw new Error(`${at}: ${x.display} has ${(o.groups ?? []).length} digits`);
  } else if ("leds" in x) {
    if (!Array.isArray(x.indices) || typeof x.value !== "string" || x.indices.length !== x.value.length || !/^[01]*$/.test(x.value)) throw new Error(`${at}: leds needs indices and a bit string of the same length`);
    if (!x.indices.every((i) => Number.isInteger(i) && i >= 0)) throw new Error(`${at}: led indices must be whole numbers from 0`);
    const o = outputs?.get(x.leds);
    if (outputs && (!o || o.kind !== "led")) throw new Error(`${at}: ${x.leds} is not a LED output`);
    if (o && x.indices.some((i) => i >= (o.pins ?? []).length)) throw new Error(`${at}: ${x.leds} has ${(o.pins ?? []).length} LEDs`);
  } else if ("port" in x || "pin" in x) expectedValue(x.value);
  else throw new Error(`${at}: expectation needs port, pin, display or leds`);
}

export function levelsAt(suite: TestSuite, ms: number): Map<string, string> {
  const state = new Map<string, string>();
  for (const [t, input, levels] of suite.stimulus ?? []) { if (t > ms) break; state.set(input, levels); }
  return state;
}

export function inputStates(board: BoardDef, input: string, levels: string): number[] {
  const def = board.inputs.find((i) => i.id === input);
  if (!def) return [];
  const n = def.pins?.length ?? def.count ?? 0, active = def.active ?? 1;
  return Array.from({ length: n }, (_, i) => { const bit = levels[levels.length - 1 - i]; return bit === undefined ? 0 : Number(bit) === active ? 1 : 0; });
}

/** A successful run must execute every expected check and contain real assertions. */
export function scenarioComplete(scenario: TestScenario, results: CheckResult[][]): boolean {
  const items = scenario.checks ?? scenario.steps ?? [];
  const expected = scenario.checks ? items.length : items.filter(c => c.expect?.length).length;
  return expected > 0 && results.length === expected && results.every(r => r.length > 0) &&
    !items.some(c => c.expect?.some(x => "leds" in x && !(x as { indices: number[] }).indices.length));
}
