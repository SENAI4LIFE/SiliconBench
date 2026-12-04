import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Engine } from "../../src/engine/engine.ts";
import { CircuitRuntime } from "../../src/circuit/runtime.ts";
import { emptyCircuit } from "../../src/circuit/model.ts";
import { buildNets } from "../../src/circuit/nets.ts";
import type { ProjectPackage } from "../../src/core/project.ts";

const fixture = (path: string) => readFileSync(new URL("../fixtures/execution/" + path, import.meta.url), "utf8");
const board = JSON.parse(readFileSync(new URL("../../public/boards/c5g/board.json", import.meta.url), "utf8"));

export function checkCounter(netlist: string) {
  const project: ProjectPackage = { format: "siliconbench-project", formatVersion: 1, name: "Counter", board: "c5g", top: "counter", clockHz: 1000, netlist, constraints: { name: "pins.pcf", text: fixture("pins.pcf") } };
  const engine = new Engine(board, project);
  for (let cycle = 0; cycle < 32; cycle++) { assert.equal(Number(engine.sim.read("count")), cycle % 16); assert.equal(engine.lit()["ledr:0:0"], !!(cycle & 1)); engine.run(1); }
}

export function checkAvr(hex: string) {
  for (const [type, pin] of [["arduino-uno-r3", "D13"], ["arduino-nano", "P16"]]) {
    const doc = { ...emptyCircuit(), parts: [{ id: "mcu", type, x: 0, y: 0 }], firmware: { mcu: hex } };
    const runtime = new CircuitRuntime(); runtime.configure(doc); runtime.update({ powered: true, running: true, testing: false, pins: {} });
    runtime.advance(2, 1000);
    const net = buildNets(doc).net(`mcu:${pin}`);
    assert.equal(new Map(runtime.packet().levels).get(net), 1, type);
    assert.equal(runtime.packet().mcus[0][1].diagnostic, null);
  }
}

