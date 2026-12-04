import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { validateBoard, type BoardDef } from "../../src/core/board.ts";
import { normalizeProject } from "../../src/core/project.ts";
import { expectedValue, validateDocs } from "../../src/core/docs.ts";
import { validateTests } from "../../src/core/tests.ts";
import { parseKicadPcb, geometryToBoard } from "../../src/importers/kicad-pcb.ts";

const board = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "public", "boards", "c5g", "board.json"), "utf8")) as BoardDef;

test("20: malformed nested board metadata returns diagnostics without throwing", () => {
  for (const patch of [
    { wiring: {} }, { wiring: { tables: {}, groups: { x: [null] }, blocks: [null], notes: [null] } },
    { wiring: { tables: { x: [null] }, groups: {}, blocks: [] } },
    { model3d: { blocks: [null] } }, { model3d: { blocks: [], cables: [null] } },
    { model3d: { blocks: [], cables: [{ kind: "dc", heightMm: 1 }] } },
    { model3d: { blocks: [], cables: [{ kind: "dc", heightMm: 1, at: [0, 0] }] } },
    { model3d: { blocks: [], cables: [{ kind: "dc", heightMm: 1, at: [0, 0], dir: [0, 0] }] } },
    { model3d: { blocks: [], standoffs: [null], cover: null } }, { docs: { components: [] } }, { categories: { x: null } }
  ]) {
    assert.ok(validateBoard({ ...board, ...patch } as unknown as BoardDef).length, JSON.stringify(patch));
  }
  assert.deepEqual(validateBoard({ ...board, model3d: { blocks: [], cables: [{ kind: "dc", at: [0, 0], dir: [1, 0], heightMm: 1 }] } }), []);
});

test("23: disordered reversed outline edges become closed contours with cutouts", () => {
  const line = (a: number[], b: number[]) => `(gr_line (start ${a.join(" ")}) (end ${b.join(" ")}) (layer "Edge.Cuts"))`;
  const points = [[0, 0], [10, 0], [10, 10], [0, 10]];
  const edges = [line(points[2], points[1]), line(points[0], points[3]), line(points[0], points[1]), line(points[3], points[2])];
  const g = parseKicadPcb(`(kicad_pcb ${edges.join(" ")} (gr_circle (center 5 5) (end 6 5) (layer "Edge.Cuts")))`);
  assert.equal(g.outline.length, 2);
  for (const contour of g.outline) assert.deepEqual(contour[0], contour.at(-1));
  assert.equal(g.outline[0].length, 5);
  const svg = geometryToBoard(g, { id: "contour", name: "Contour" }).front;
  assert.match(svg, /fill-rule="evenodd"/);
  const path = /<path class="layer-main" d="([^"]+)"/.exec(svg)![1];
  assert.equal((path.match(/M/g) ?? []).length, 2); assert.equal((path.match(/Z/g) ?? []).length, 2);
  const arc = parseKicadPcb('(kicad_pcb (gr_arc (start -10 0) (mid 0 -10) (end 10 0) (layer "Edge.Cuts")) (gr_line (start 10 0) (end -10 0) (layer "Edge.Cuts")))');
  assert.equal(arc.outline.length, 1); assert.deepEqual(arc.outline[0][0], arc.outline[0].at(-1));
});

test("24: converted legacy metadata undergoes current package validation", () => {
  const legacy = { netlist: "module t(output y); assign y=0; endmodule", qsf: "" };
  for (const patch of [{ detalhes: [null] }, { detalhes: null }, { detalhes: "bad" }, { papeis: ["bad"] }, { papeis: { x: 1 } }, { rotuloPapel: 3 }, { topo: 3 }, { docs: [null] }, { tests: [null] }, { qsf: 3 }]) assert.throws(() => normalizeProject({ ...legacy, ...patch }), /details|roles|roleLabel|top|Page|Suite|constraints/);
  assert.deepEqual(normalizeProject({ ...legacy, detalhes: [["Label", "Value"]] }).details, [["Label", "Value"]]);
});

test("25: numeric expectations must be safe integers; large exact strings work", () => {
  for (const value of [1.9, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => expectedValue(value), /safe integers/);
    assert.throws(() => validateDocs([{ id: "t", title: "Test", blocks: [{ type: "scenario", title: "Test", steps: [{ label: "check", expect: [{ port: "y", value }] }] }] }]), /safe integers/);
    assert.throws(() => validateTests([{ name: "t", scenarios: [{ name: "test", steps: [{ label: "check", expect: [{ port: "y", value }] }] }] }]), /safe integers/);
  }
  assert.equal(expectedValue("9007199254740993"), 9007199254740993n);
  assert.equal(expectedValue(Number.MAX_SAFE_INTEGER), BigInt(Number.MAX_SAFE_INTEGER));
});
