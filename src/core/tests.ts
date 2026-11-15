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

export const SEGMENTS: Record<string, string> = {
  "0": "0111111", "1": "0000110", "2": "1011011", "3": "1001111", "4": "1100110", "5": "1101101", "6": "1111101", "7": "0000111",
  "8": "1111111", "9": "1101111", A: "1110111", B: "1111100", C: "0111001", D: "1011110", E: "1111001", F: "1110001", " ": "0000000", "-": "1000000"
};

export function decodeDigit(lit: boolean[]): string {
  const key = lit.slice(0, 7).map((b) => (b ? "1" : "0")).reverse().join("");
  for (const ch in SEGMENTS) if (SEGMENTS[ch] === key) return ch;
  return "?";
}

export function validateTests(raw: unknown, board?: BoardDef): TestSuite[] {
  if (!Array.isArray(raw)) throw new Error("Tests must be an array of suites");
  const inputs = board ? new Set(board.inputs.map((i) => i.id)) : null;
  const outputs = board ? new Map(board.outputs.map((o) => [o.id, o])) : null;
  return raw.map((s, i) => {
    const suite = s as TestSuite;
    const where = `Suite ${i + 1}`;
    if (!suite || typeof suite.name !== "string" || !suite.name.trim()) throw new Error(`${where}: name is required`);
    if (suite.stimulus !== undefined) {
      if (!Array.isArray(suite.stimulus)) throw new Error(`${where}: stimulus must be an array`);
      suite.stimulus.forEach((e, k) => {
        if (!Array.isArray(e) || !Number.isFinite(e[0]) || e[0] < 0 || typeof e[1] !== "string" || typeof e[2] !== "string" || !/^[01]+$/.test(e[2])) throw new Error(`${where}, stimulus ${k + 1}: expected [ms, input, bit string]`);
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
        if (!(Number.isFinite(sc.from) && Number.isFinite(sc.to) && sc.from! >= 0 && sc.to! > sc.from! && sc.to! - sc.from! <= 3_600_000)) throw new Error(`${at}: from and to must be times in ms, at most one hour apart`);
        if (!Array.isArray(sc.checks)) throw new Error(`${at}: checks must be an array`);
        sc.checks.forEach((c, n) => {
          if (!Number.isFinite(c.at) || c.at < sc.from! || c.at > sc.to! || typeof c.label !== "string" || !Array.isArray(c.expect)) throw new Error(`${at}, check ${n + 1}: needs at (inside from..to), label and expect`);
          c.expect.forEach((x) => checkExpectation(x, `${at}, check ${n + 1}`, outputs));
        });
      } else {
        if (!Array.isArray(sc.steps) || !sc.steps.length) throw new Error(`${at}: needs steps, or from, to and checks`);
        sc.steps.forEach((st, n) => {
          if (typeof st.label !== "string") throw new Error(`${at}, step ${n + 1}: label is required`);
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
    const o = outputs?.get(x.leds);
    if (outputs && (!o || o.kind !== "led")) throw new Error(`${at}: ${x.leds} is not a LED output`);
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
