import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Engine } from "../../src/engine/engine.ts";
import { createRunner } from "../../src/engine/runner.ts";
import { normalizeProject, type ProjectPackage } from "../../src/core/project.ts";
import type { BoardDef } from "../../src/core/board.ts";
import type { Reply } from "../../src/engine/protocol.ts";

const board = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "public", "boards", "c5g", "board.json"), "utf8")) as BoardDef;

const netlist = `module demo(input clk, input [1:0] sw, input [1:0] key, output [1:0] ledr, output [6:0] hex2, output [2:0] count);
  reg [2:0] c;
  initial c = 3'd0;
  always @(posedge clk) if (!key[0]) c <= c + 3'd1;
  assign ledr = sw;
  assign hex2 = {6'b111111, ~sw[0]};
  assign count = c;
endmodule`;
const qsf = [
  "set_global_assignment -name TOP_LEVEL_ENTITY demo",
  "set_location_assignment PIN_R20 -to clk",
  "set_location_assignment PIN_AC9 -to sw[0]",
  "set_location_assignment PIN_AE10 -to sw[1]",
  "set_location_assignment PIN_P11 -to key[0]",
  "set_location_assignment PIN_P12 -to key[1]",
  "set_location_assignment PIN_F7 -to ledr[0]",
  "set_location_assignment PIN_F6 -to ledr[1]",
  ...["PIN_AD7", "PIN_AD6", "PIN_U20", "PIN_V22", "PIN_V20", "PIN_W21", "PIN_W20"].map((p, i) => `set_location_assignment ${p} -to hex2[${i}]`)
].join("\n");
const project: ProjectPackage = { format: "siliconbench-project", formatVersion: 1, name: "demo", board: "c5g", clockHz: 1000, netlist, constraints: { name: "demo.qsf", text: qsf } };

test("switches drive LEDs through the constraints", () => {
  const e = new Engine(board, project);
  assert.equal(e.info.top, "demo");
  assert.equal(e.info.clockPort, "clk");
  assert.match(e.info.warnings.join("\n"), /Port count has no pin/);
  assert.equal(e.lit()["ledr:0:0"], false);
  e.setInput("sw", 0, 1);
  assert.equal(e.lit()["ledr:0:0"], true);
  assert.equal(e.lit()["ledr:1:0"], false);
});

test("active-low buttons and the minimum press time", () => {
  const e = new Engine(board, project);
  e.run(10);
  assert.equal(e.sim.read("count"), 0);
  e.setInput("key", 0, 1);
  e.setInput("key", 0, 0);
  assert.equal(e.cycles, 10 + 30);
  assert.equal(e.sim.read("count"), 30 % 8);
});

test("segment enable comes from the back DIP switch", () => {
  const e = new Engine(board, project);
  assert.equal(e.lit()["hex:2:0"], false);
  e.setInput("sw", 0, 1);
  assert.equal(e.lit()["hex:2:0"], true);
  assert.equal(e.lit()["hex:2:1"], false);
  e.setInput("dip", 0, 0);
  assert.equal(e.lit()["hex:2:0"], false);
});

test("advance follows the clock rate and power resets the design", () => {
  const e = new Engine(board, project);
  e.advance(100);
  assert.equal(e.cycles, 100);
  e.setPower(false);
  e.advance(100);
  assert.equal(e.cycles, 100);
  assert.equal(e.lit()["power:0:0"], false);
  e.setPower(true);
  assert.equal(e.cycles, 0);
});

test("trace records transitions once", () => {
  const e = new Engine(board, project);
  e.tracing = true;
  e.resetTrace();
  e.setInput("sw", 1, 1);
  e.setInput("sw", 1, 0);
  const t = e.frame().trace!;
  assert.deepEqual(t.ledr.map((x) => x[1]), ["0", "2", "0"]);
  assert.deepEqual(e.frame().trace!.ledr, []);
});

test("runner answers commands with frames", async () => {
  const replies: Reply[] = [];
  const runner = createRunner((r) => replies.push(r), 1_000_000);
  const run = runner.send;
  run({ type: "init", board, project });
  run({ type: "input", id: "sw", index: 0, value: 1 });
  run({ type: "bogus" } as never);
  assert.equal(replies[0].type, "ready");
  const f = replies[1];
  assert.ok(f.type === "frame" && f.frame.lit["ledr:0:0"] === true);
  assert.equal(replies[2].type, "error");
  runner.stop();
});

test("reset rebases held buttons", () => {
  const e = new Engine(board, project);
  e.run(100);
  e.setInput("key", 0, 1);
  e.reset();
  e.setInput("key", 0, 0);
  assert.equal(e.cycles, 30);
});

test("legacy project packages are normalised", () => {
  const p = normalizeProject({ nome: "g", placa: "c5g", topo: "demo", clockHz: 500, netlist, qsf, papeis: { sw: "Inputs" }, rotuloPapel: "Role" });
  assert.equal(p.format, "siliconbench-project");
  assert.equal(p.constraints!.text, qsf);
  assert.equal(p.roles?.sw, "Inputs");
  assert.throws(() => normalizeProject({ hello: 1 }));
  assert.equal(normalizeProject({ ...project, clockHz: 1e309 }).clockHz, 1000);
});

test("bundled counter example runs on the C5G board", () => {
  const p = normalizeProject(JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "public", "examples", "counter", "counter.json"), "utf8")));
  const e = new Engine(board, p);
  assert.deepEqual(e.info.warnings, []);
  e.setInput("sw", 0, 1);
  assert.equal(e.lit()["ledr:0:0"], true);
  e.run(2000);
  assert.equal(e.sim.signal("count"), 4);
  assert.equal(e.lit()["hex:0:0"], false);
  assert.equal(e.lit()["hex:0:1"], true);
});

test("external pins drive inputs and watched pins report levels", () => {
  const p = { ...project, constraints: { name: "demo.qsf", text: qsf.replace("PIN_AE10 -to sw[1]", "PIN_T21 -to sw[1]") } };
  const e = new Engine(board, p);
  e.watch = ["PIN_F6", "PIN_T21"];
  assert.deepEqual(e.frame().pins, { PIN_F6: 0, PIN_T21: null });
  e.setExternal({ PIN_T21: 1 });
  assert.equal(e.frame().pins?.PIN_F6, 1);
  e.setExternal({ PIN_T21: null });
  assert.equal(e.frame().pins?.PIN_F6, 0);
  e.setPower(false);
  assert.equal(e.frame().pins?.PIN_F6, null);
});
