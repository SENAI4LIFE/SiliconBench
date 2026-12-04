import { test } from "node:test";
import assert from "node:assert/strict";
import { fpgaTemplate } from "../../src/circuit/catalog.ts";
import { emptyCircuit, type CircuitDoc } from "../../src/circuit/model.ts";
import { buildSchematic, schematicSvg } from "../../src/circuit/schematic.ts";

const fpga = fpgaTemplate("Cyclone V GX Starter Kit (C5G)", {}, "JP9");
const circuit = (wires: CircuitDoc["wires"] = []): CircuitDoc => ({ ...emptyCircuit(), wires, parts: [
  { id: "board1", type: "fpga-board", x: 0, y: 0 }, { id: "R1", type: "resistor", x: 40, y: 0 }, { id: "D1", type: "led", x: 50, y: 0 }] });

test("Cyclone V 2x20 header rows leave through opposite edges with names beside their own stems", () => {
  const { symbols } = buildSchematic(circuit(), [fpga]);
  const pins = symbols.find(symbol => symbol.terminals[0].part.id === "board1")!.pins;
  assert.equal(pins.length, 40);
  for (const pin of pins) {
    const odd = Number(pin.terminal.pin.number) % 2 === 1;
    assert.equal(pin.side, odd ? "top" : "bottom", pin.terminal.pin.id);
    assert.equal(pin.stem!.length, 2, `${pin.terminal.pin.id} runs straight to its port`);
    assert.equal(pin.port[0], pin.point[0]);
    assert.ok(pin.outward, pin.terminal.pin.id);
  }
});

test("Cyclone V schematic keeps the title above top net labels and routes below bottom net labels", () => {
  const wires = [{ id: "w1", a: "board1:P3", b: "R1:1" }, { id: "w2", a: "R1:2", b: "D1:A" }, { id: "w3", a: "D1:K", b: "board1:P14" }];
  const diagram = buildSchematic(circuit(wires), [fpga]);
  const board = diagram.symbols.find(symbol => symbol.terminals[0].part.id === "board1")!;
  const svg = schematicSvg(diagram, "Schematic", "");
  const title = Number(/<g data-part="board1" transform="translate\([^ ]+ ([^)]+)\)"[\s\S]*?<text x="[^"]+" y="([^"]+)" font-size="11"/.exec(svg)![2]);
  const tops = diagram.nets.filter(net => net.labelled).flatMap(net => net.pins.filter(pin => pin.terminal.part.id === "board1" && pin.side === "top")
    .map(pin => board.y - pin.port[1] + 2 * 10 + 6 + 5.5 * net.name.length));
  assert.ok(tops.length > 0);
  assert.ok(-title > Math.max(...tops), `title at ${title} clears top labels reaching ${Math.max(...tops)}`);
  const bottomLabels = diagram.nets.filter(net => net.labelled).flatMap(net => net.pins.filter(pin => pin.side === "bottom").map(pin => pin.port[1] + 10 + 6 + 5.5 * net.name.length));
  const channels = diagram.nets.filter(net => !net.labelled && net.wires.length).map(net => net.wires[0][0][1]);
  assert.ok(channels.length > 0);
  for (const y of channels) assert.ok(y > Math.max(...bottomLabels), `channel at ${y} clears bottom labels reaching ${Math.max(...bottomLabels)}`);
});
