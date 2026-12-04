import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import type { BoardDef } from "../../src/core/board.ts";
import type { ProjectPackage } from "../../src/core/project.ts";
import type { Reply } from "../../src/engine/protocol.ts";
import { Engine, MAX_TRACE_SAMPLES } from "../../src/engine/engine.ts";
import { runScenario, runTests } from "../../src/engine/headless.ts";
import { createRunner } from "../../src/engine/runner.ts";
import { evaluateExpectation, type TestSuite } from "../../src/core/tests.ts";

const board: BoardDef = {
  format: "siliconbench-board", formatVersion: 1, id: "test", version: "1.0.0", name: "Test", vendor: "",
  units: { width: 100, height: 100, mmPerUnit: 1 }, pcb: [0, 0, 100, 100], art: { front: "front.svg" },
  clock: { pin: "PIN_CLK", name: "Clock" }, inputs: [{ id: "sw", label: "Data", mode: "toggle", active: 1, pins: ["PIN_DATA"] }],
  outputs: [{ id: "led", label: "LED", kind: "led", active: 1, pins: ["PIN_Q"] }], categories: {}, components: []
};
const project: ProjectPackage = {
  format: "siliconbench-project", formatVersion: 1, name: "test", board: "test", clockHz: 1000,
  netlist: "module t(input clk, input d, output reg y); always @(posedge clk) y<=d; endmodule",
  constraints: { name: "test.qsf", text: "set_location_assignment PIN_CLK -to clk\nset_location_assignment PIN_DATA -to d\nset_location_assignment PIN_Q -to y" }
};

test("12: clock bus mapping preserves independently driven data bits", () => {
  const e = new Engine(board, { ...project,
    netlist: "module t(input [1:0] bus, output reg y); wire clk; assign clk=bus[1]; always @(posedge clk) y<=bus[0]; endmodule",
    constraints: { name: "test.qsf", text: "set_location_assignment PIN_CLK -to bus[1]\nset_location_assignment PIN_DATA -to bus[0]\nset_location_assignment PIN_Q -to y" }
  });
  e.forceInput("sw", 0, 1); e.run(1); assert.equal(e.sim.read("y"), 1);
  e.forceInput("sw", 0, 0); e.run(1); assert.equal(e.sim.read("y"), 0);
});

test("14: replay advances to actual fractional timestamps", () => {
  const suite: TestSuite = { name: "fractional", stimulus: [[0.25, "sw", "0"], [0.75, "sw", "1"]], scenarios: [{ name: "edges", from: 0.25, to: 1.25, checks: [
    { at: 0.5, label: "before edge", expect: [{ port: "y", value: 0 }] },
    { at: 0.9, label: "first edge sampled old data", expect: [{ port: "y", value: 0 }] },
    { at: 1.25, label: "second edge sampled new data", expect: [{ port: "y", value: 1 }] }
  ] }] };
  const r = runScenario(board, { ...project, clockHz: 2000 }, suite, suite.scenarios[0], 2);
  assert.equal(r.cycles, 2); assert.equal(r.passed, 3);
});

test("15: replay stops advancing at to while checking that boundary", () => {
  const suite: TestSuite = { name: "boundary", stimulus: [[0, "sw", "1"]], scenarios: [{ name: "one cycle", from: 0, to: 1, checks: [{ at: 1, label: "at end", expect: [{ port: "y", value: 1 }] }] }] };
  const r = runScenario(board, project, suite, suite.scenarios[0], 1);
  assert.equal(r.cycles, 1); assert.equal(r.passed, 1);
});

test("16: public runners validate board references and missing LEDs fail", () => {
  const expectation = { leds: "missing", indices: [0], value: "0" };
  const suite: TestSuite = { name: "invalid", scenarios: [{ name: "missing", steps: [{ label: "zero", expect: [expectation] }] }] };
  assert.throws(() => runTests(board, project, [suite]), /not a LED output/);
  assert.throws(() => runScenario(board, project, suite, suite.scenarios[0]), /not a LED output/);
  assert.equal(evaluateExpectation({ leds: "missing", indices: [0], value: "0" }, board, { lit: () => false, pin: () => null, port: () => null }).pass, false);
});

test("17: invalid run counts are rejected and large runner jobs can be cancelled", async () => {
  const replies: Reply[] = [], runner = createRunner((r) => replies.push(r), 1000000);
  try {
    runner.send({ type: "init", board, project });
    for (const cycles of [Infinity, NaN, -1, 1.5, 50000001]) {
      runner.send({ type: "run", cycles }); assert.equal(replies.at(-1)?.type, "error");
      assert.throws(() => runner.engine()!.run(cycles), /finite whole number/);
    }
    runner.send({ type: "run", cycles: 50000000 });
    const e = runner.engine()!, cycles = e.cycles;
    assert.ok(cycles > 0 && cycles <= 4096);
    runner.send({ type: "running", value: false });
    await delay(20); assert.equal(e.cycles, cycles);
  } finally { runner.stop(); }
});

test("18: disabled tracing stores no transitions and enabled buffers are bounded", () => {
  const e = new Engine(board, { ...project, netlist: "module t(input clk, input d, output y); assign y=d; endmodule" });
  const histories = () => (e as unknown as { trace: Record<string, unknown[]> }).trace;
  for (let i = 0; i < 100; i++) { e.forceInput("sw", 0, i % 2); e.setExternal({ OTHER: i % 2 }); e.frame(); }
  assert.deepEqual(Object.keys(histories()), []);
  e.tracing = true; e.resetTrace();
  for (let i = 0; i < MAX_TRACE_SAMPLES * 2; i++) e.forceInput("sw", 0, i % 2);
  assert.ok(Object.values(histories()).every((h) => h.length <= MAX_TRACE_SAMPLES));
  assert.ok(e.frame().trace!.y.length <= MAX_TRACE_SAMPLES);
  assert.deepEqual(e.frame().trace!.y, []);
});

test("19: failed replacement init clears timers and invalidates queued run chunks", async () => {
  const replies: Reply[] = [], runner = createRunner((r) => replies.push(r), 1);
  try {
    runner.send({ type: "init", board, project });
    runner.send({ type: "run", cycles: 100000 });
    runner.send({ type: "init", board, project: { ...project, netlist: "bad" } });
    assert.equal(runner.engine(), null); assert.equal(replies.at(-1)?.type, "error");
    const count = replies.length; await delay(20); assert.equal(replies.length, count);
    runner.send({ type: "init", board, project });
    runner.send({ type: "init", board, project: { ...project, netlist: "bad" } });
    const failed = replies.length; await delay(10); assert.equal(replies.length, failed);
  } finally { runner.stop(); }
});

