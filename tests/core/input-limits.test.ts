import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { safeFilter, validateBoard, type BoardDef } from "../../src/core/board.ts";
import { parseXdc } from "../../src/core/constraints.ts";
import { compile, MAX_WIDTH } from "../../src/core/netlist.ts";
import { normalizeProject, type ProjectPackage } from "../../src/core/project.ts";
import { validateTests } from "../../src/core/tests.ts";
import { Engine } from "../../src/engine/engine.ts";
import { runScenario } from "../../src/engine/headless.ts";
import { summariseGltf } from "../../src/importers/gltf.ts";

const root = join(import.meta.dirname, "..", "..", "public");
const board = JSON.parse(readFileSync(join(root, "boards", "c5g", "board.json"), "utf8")) as BoardDef;
const counter = normalizeProject(JSON.parse(readFileSync(join(root, "examples", "counter", "counter.json"), "utf8")));
const gltf = (json: object) => new TextEncoder().encode(JSON.stringify({ asset: { version: "2.0" }, ...json })).buffer as ArrayBuffer;

test("netlist limits stop oversized literals, replications and selects", () => {
  assert.throws(() => compile(`module t(input a, output b); assign b = ${MAX_WIDTH + 1}'d0; endmodule`), /between 1 and/);
  assert.throws(() => compile("module t(input a, output [3:0] b); assign b = {70000{a}}; endmodule"), /replication count/);
  assert.throws(() => compile("module t(input a, output [70000:0] b); assign b = 1'b0; endmodule"), /between 1 and/);
  assert.throws(() => compile("module t(input [31:0] a, output b); assign b = a[32]; endmodule"), /outside the signal/);
  assert.doesNotThrow(() => compile("module t(input [7:0] a, output b); assign b = a < 8'shff; endmodule"), "mixed signed and unsigned operands compare unsigned");
});

test("signals named like object members compile", () => {
  const sim = compile("module t(input constructor, output toString); wire __proto__; assign __proto__ = constructor; assign toString = __proto__; endmodule");
  sim.write("constructor", 1);
  sim.settle();
  assert.equal(Number(sim.read("toString")), 1);
});

test("gated clocks and mixed assignment kinds are rejected", () => {
  assert.throws(() => compile("module t(input clk, input en, output reg q); wire g; assign g = clk & en; always @(posedge g) q <= ~q; endmodule"), /derived or gated/);
  assert.throws(() => compile("module t(input clk, output reg q); always @(posedge clk) begin q <= 1'b0; q = 1'b1; end endmodule"), /mixes blocking/);
  assert.equal(compile("module t(input clk, output reg q); wire c; assign c = clk; always @(posedge c) q <= ~q; endmodule").clock, "clk");
});

test("constraints outside a port are reported, not applied", () => {
  const project: ProjectPackage = { ...counter, constraints: { name: "p.qsf", text: counter.constraints!.text + "\nset_location_assignment PIN_AC9 -to sw[999999999]\n" } };
  const engine = new Engine(board, project);
  assert.ok(engine.info.warnings.some((w) => /outside the port/.test(w)));
  engine.setInput("sw", 0, 1);
  engine.run(10);
});

test("quoted XDC bus ports are read", () => {
  assert.deepEqual(parseXdc('set_property PACKAGE_PIN A1 [get_ports "led[3]"]\nset_property -dict { PACKAGE_PIN B2 IOSTANDARD LVCMOS33 } [get_ports {sw[0]}]').pins, { A1: { port: "led", bit: 3 }, B2: { port: "sw", bit: 0 } });
});

test("glTF cycles and malformed collections are harmless", () => {
  const cyclic = summariseGltf(gltf({ scenes: [{ nodes: [0] }], nodes: [{ children: [0, 0, 1] }, { children: [0, 1] }] }));
  assert.equal(cyclic.nodes, 2);
  const odd = summariseGltf(gltf({ meshes: { length: "<img src=x onerror=alert(1)>" }, nodes: "x", accessors: 5 }));
  assert.equal(odd.meshes, 0);
  assert.equal(odd.nodes, 0);
});

test("wiring filters are bounded patterns", () => {
  assert.ok(safeFilter("^HEX[23]"));
  assert.ok(safeFilter("^(?!CLOCK_50_B[56])"));
  assert.ok(!safeFilter("(a+)+$"));
  assert.ok(!safeFilter("(a|a)*b"));
  assert.ok(!safeFilter("x".repeat(81)));
  assert.ok(!safeFilter("("));
});

test("board validation covers identifiers, shapes and enables", () => {
  const errors = (patch: object) => validateBoard({ ...board, ...patch } as BoardDef).join("\n");
  const sw = board.inputs[0], hex = board.outputs.find((o) => o.kind === "segments")!, led = board.outputs.find((o) => o.kind === "led")!;
  assert.match(errors({ units: null }), /units must be an object/);
  assert.match(errors({ art: {} }), /art.front is required/);
  assert.match(errors({ inputs: [null] }), /inputs entries must be objects/);
  assert.match(errors({ inputs: [{ ...sw, id: 'sw"] ,x' }] }), /must be letters/);
  assert.match(errors({ outputs: [led, { ...led, pins: ["Q1"] }] }), /duplicate id/);
  assert.match(errors({ inputs: [{ ...sw, count: 2 }] }), /count must match/);
  assert.match(errors({ outputs: [{ ...led, active: 2 }] }), /active must be 0 or 1/);
  assert.match(errors({ outputs: [{ ...led, pins: [] }] }), /non-empty list/);
  assert.match(errors({ outputs: [{ ...hex, groups: [["A"]] }] }), /7 or 8 pins/);
  assert.match(errors({ outputs: [{ ...hex, enable: { 0: [sw.id, 99] } }] }), /does not exist/);
  assert.match(errors({ outputs: [{ ...hex, enable: { 9: [sw.id, 0] } }] }), /enable group 9/);
});

test("test steps and LED indices are checked against the board", () => {
  const suite = (step: object) => [{ name: "s", scenarios: [{ name: "x", steps: [{ label: "l", ...step }] }] }];
  assert.throws(() => validateTests(suite({ set: [["nope", 0, 1]] }), board), /unknown input/);
  assert.throws(() => validateTests(suite({ set: [["sw", -1, 1]] }), board), /\[name, index\]/);
  assert.throws(() => validateTests(suite({ set: [["sw", 0, 2]] }), board), /0 or 1/);
  assert.throws(() => validateTests(suite({ press: ["key", 4] }), board), /unknown input/);
  assert.throws(() => validateTests(suite({ expect: [{ leds: "ledr", indices: [-1], value: "0" }] }), board), /whole numbers/);
  assert.throws(() => validateTests(suite({ expect: [{ leds: "ledr", indices: [10], value: "0" }] }), board), /has 10 LEDs/);
});

test("unknown project formats are not treated as legacy packages", () => {
  assert.throws(() => normalizeProject({ format: "something-else", netlist: "module t; endmodule" }), /Unknown project format/);
});

test("a replay check reads the outputs before the stimulus of the same instant", () => {
  const suite = { name: "order", stimulus: [[0, "sw", "0000000000"], [5, "sw", "0000000001"]] as [number, string, string][], scenarios: [{ name: "boundary", from: 0, to: 10, checks: [{ at: 5, label: "before", expect: [{ pin: board.inputs[0].pins![0], value: 0 }] }, { at: 6, label: "after", expect: [{ pin: board.inputs[0].pins![0], value: 1 }] }] }] };
  const report = runScenario(board, counter, validateTests([suite], board)[0], suite.scenarios[0]);
  assert.deepEqual(report.checks.map((c) => [c.label, c.pass]), [["before", true], ["after", true]]);
});

test("review fixes: signed literals, clock from a bus, disjoint assignment kinds and limits", () => {
  assert.doesNotThrow(() => compile("module t(input [7:0] a, output [7:0] b); assign b = a + 8'sh01; endmodule"), "mixed operands are unsigned");
  assert.doesNotThrow(() => compile("module t(input [7:0] a, output b); assign b = a < 8'shff; endmodule"), "mixed signed and unsigned operands compare unsigned");
  assert.equal(compile("module c(input k, output reg q); always @(posedge k) q <= ~q; endmodule module t(input [1:0] clks, output q); wire [1:0] w; assign w = clks; c u(.k(w[0]), .q(q)); endmodule").registers, 1);
  compile("module t(input clk, output reg [1:0] q); always @(posedge clk) begin q[0] <= ~q[0]; q[1] = q[0]; end endmodule");
  assert.throws(() => compile("module t(input [39:0] a, output [39:0] b); assign b = {65536{a}}; endmodule"), /between 1 and/);
  assert.throws(() => validateTests([{ name: "s", stimulus: [[0, "sw", "0"]], scenarios: [{ name: "x", from: 9007199254740992, to: 9007199254740994, checks: [] }] }], board), /from and to/);
  const engine = new Engine(board, counter);
  engine.cycleLimit = 100;
  assert.throws(() => engine.run(101), /more than 100/);
});
