import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeDigit, inputStates, levelsAt, SEGMENTS, validateTests, type Expectation } from "../../src/core/tests.ts";
import { normalizeProject } from "../../src/core/project.ts";
import { Engine } from "../../src/engine/engine.ts";
import type { BoardDef } from "../../src/core/board.ts";

const root = join(import.meta.dirname, "..", "..", "public");
const board = JSON.parse(readFileSync(join(root, "boards", "c5g", "board.json"), "utf8")) as BoardDef;
const project = normalizeProject(JSON.parse(readFileSync(join(root, "examples", "counter", "counter.json"), "utf8")));

test("7-segment patterns decode to characters", () => {
  for (const ch of "0123456789ABCDEF") assert.equal(decodeDigit([...SEGMENTS[ch]].reverse().map((b) => b === "1")), ch);
  assert.equal(decodeDigit([true, false, true, false, false, false, true]), "?");
});

test("stimulus levels map to input states through the active level", () => {
  assert.deepEqual(inputStates(board, "sw", "0000000011").slice(0, 3), [1, 1, 0]);
  assert.deepEqual(inputStates(board, "key", "1110"), [1, 0, 0, 0]);
  const suite = project.tests![1];
  assert.equal(levelsAt(suite, 1600).get("sw"), "0000000011");
  assert.equal(levelsAt(suite, 100).get("sw"), "0000000000");
});

test("test suites are validated against the board", () => {
  assert.throws(() => validateTests({}), /array/);
  assert.throws(() => validateTests([{ name: "s", scenarios: [] }]), /non-empty/);
  assert.throws(() => validateTests([{ name: "s", scenarios: [{ name: "x", steps: [{ label: "l", run: -1 }] }] }]), /run must/);
  assert.throws(() => validateTests([{ name: "s", stimulus: [[0, "nope", "1"]], scenarios: [{ name: "x", from: 0, to: 1, checks: [] }] }], board), /unknown input/);
  assert.throws(() => validateTests([{ name: "s", scenarios: [{ name: "x", from: 0, to: 10, checks: [] }] }]), /needs the suite stimulus/);
  assert.throws(() => validateTests([{ name: "s", scenarios: [{ name: "x", steps: [{ label: "l", expect: [{ display: "ledr", value: "0" }] }] }] }], board), /not a 7-segment/);
  assert.throws(() => validateTests([{ name: "s", scenarios: [{ name: "x", steps: [{ label: "l", expect: [{ display: "hex", value: "01" }] }] }] }], board), /4 digits/);
  assert.equal(validateTests(project.tests, board).length, 2);
});

function check(e: Engine, x: Expectation): boolean {
  const lit = e.lit();
  if ("display" in x) {
    const groups = board.outputs.find((o) => o.id === x.display)!.groups!;
    let s = "";
    for (let g = groups.length - 1; g >= 0; g--) s += decodeDigit(groups[g].map((_, k) => lit[`${x.display}:${g}:${k}`]));
    return s === x.value;
  }
  if ("leds" in x) return x.indices.map((i) => (lit[`${x.leds}:${i}:0`] ? "1" : "0")).join("") === x.value;
  return true;
}

test("the counter example tests pass on the engine", () => {
  const steps = new Engine(board, project);
  for (const s of project.tests![0].scenarios[0].steps!) {
    for (const [id, i, v] of s.set ?? []) steps.setInput(id, i, v);
    if (s.press) { steps.setInput(s.press[0], s.press[1], 1); steps.setInput(s.press[0], s.press[1], 0); }
    if (s.run) steps.run(s.run);
    for (const x of s.expect ?? []) assert.ok(check(steps, x as Expectation), `${s.label}: ${JSON.stringify(x)}`);
  }
  const suite = project.tests![1], sc = suite.scenarios[0];
  const e = new Engine(board, project);
  e.reset();
  for (const [input, levels] of levelsAt(suite, sc.from!)) inputStates(board, input, levels).forEach((v, i) => e.forceInput(input, i, v));
  const events = suite.stimulus!.filter(([t]) => t > sc.from! && t <= sc.to!);
  let t = sc.from!, k = 0, n = 0;
  for (; t <= sc.to!; ) {
    while (k < events.length && events[k][0] <= t + 0.5) { const [, input, levels] = events[k++]; inputStates(board, input, levels).forEach((v, i) => e.forceInput(input, i, v)); }
    e.run(project.clockHz / 1000);
    t++;
    for (const c of sc.checks!.filter((c) => c.at < t + 0.5 && c.at >= t - 0.5)) { for (const x of c.expect) assert.ok(check(e, x), `${c.label}: ${JSON.stringify(x)}`); n++; }
  }
  assert.equal(n, sc.checks!.length);
});
