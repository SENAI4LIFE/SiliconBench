import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { outputPins, validateBoard, type BoardDef } from "../src/core/board.ts";

const root = join(import.meta.dirname, "..", "public", "boards");
const index = JSON.parse(readFileSync(join(root, "index.json"), "utf8")) as { id: string; path: string }[];

test("board index lists every board folder", () => {
  const folders = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  assert.deepEqual(index.map((b) => b.id).sort(), folders);
});

for (const entry of index) {
  const dir = join(root, entry.path);
  const def = JSON.parse(readFileSync(join(dir, "board.json"), "utf8")) as BoardDef;
  test(`${entry.id}: board definition is valid`, () => {
    assert.equal(def.id, entry.id);
    assert.deepEqual(validateBoard(def), []);
  });
  test(`${entry.id}: art files exist and expose every I/O state`, () => {
    const front = readFileSync(join(dir, def.art.front), "utf8");
    const back = def.art.back ? readFileSync(join(dir, def.art.back), "utf8") : "";
    assert.ok(front.startsWith("<svg"), "front art is SVG");
    if (def.art.back) assert.ok(existsSync(join(dir, def.art.back)));
    const io = new Set([...(front + back).matchAll(/data-io="([^"]+)"/g)].map((m) => m[1]));
    for (const o of def.outputs) {
      const groups = o.kind === "segments" ? o.groups! : [o.pins!];
      groups.forEach((g, h) => g.forEach((_, k) => assert.ok(io.has(o.kind === "segments" ? `${o.id}:${h}:${k}` : `${o.id}:${k}:0`), `${o.id} ${h} ${k}`)));
    }
    const touch = new Set([...(front + back).matchAll(/data-touch="([^"]+)"/g)].map((m) => m[1]));
    for (const i of def.inputs) for (let k = 0; k < (i.count ?? i.pins!.length); k++) assert.ok(touch.has(`${i.id}:${k}`), `touch ${i.id}:${k}`);
    assert.doesNotMatch(front + back, /<script|on[a-z]+="/i, "art has no scripts or handlers");
  });
  test(`${entry.id}: passive footprints and 3D blocks do not overlap`, () => {
    const parts = def.components.filter((c) => c.passive).map((c) => ({ name: c.name, r: c.rect as number[] }))
      .concat((def.model3d?.blocks ?? []).map((b) => ({ name: `3D block (${b.rect.map(Math.round)})`, r: b.rect as number[] })));
    const same = (a: number[], b: number[]) => a.every((v, k) => Math.abs(v - b[k]) < 0.5);
    const cross = (a: number[], b: number[]) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
    const clashes: string[] = [];
    for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) if (!same(parts[i].r, parts[j].r) && cross(parts[i].r, parts[j].r)) clashes.push(`${parts[i].name} x ${parts[j].name}`);
    assert.deepEqual(clashes, []);
  });
  test(`${entry.id}: cover outline holds its standoffs`, () => {
    const c = def.model3d?.cover;
    if (!c?.outline) return;
    const inside = ([x, y]: [number, number]) => { let a = false; const o = c.outline!; for (let i = 0, j = o.length - 1; i < o.length; j = i++) if ((o[i][1] > y) !== (o[j][1] > y) && x < ((o[j][0] - o[i][0]) * (y - o[i][1])) / (o[j][1] - o[i][1]) + o[i][0]) a = !a; return a; };
    for (const s of c.standoffs) assert.ok(inside(s), `standoff ${s}`);
  });
  test(`${entry.id}: pads sit inside the board`, () => {
    for (const [pin, [x, y]] of Object.entries(def.pads ?? {})) assert.ok(x >= 0 && y >= 0 && x <= def.units.width && y <= def.units.height, pin);
  });
  test(`${entry.id}: peripheral pins appear in the wiring tables`, () => {
    if (!def.wiring) return;
    const known = new Set(Object.values(def.wiring.tables).flat().map((r) => r[1]));
    for (const p of [def.clock.pin, ...def.inputs.flatMap((i) => i.pins ?? []), ...def.outputs.flatMap(outputPins)]) assert.ok(known.has(p), p);
  });
}

test("validator reports structural mistakes", () => {
  const bad = { format: "siliconbench-board", formatVersion: 1, id: "Bad Id", version: "1", name: "x", vendor: "", units: { width: 10, height: 10, mmPerUnit: 1 }, pcb: [0, 0, 10, 10], art: { front: "f.svg" }, clock: { pin: "A", name: "clk" }, inputs: [{ id: "sw", mode: "toggle", active: 1, pins: ["A"], label: "SW" }], outputs: [], categories: {}, components: [{ id: "u1", name: "U1", category: "chip", rect: [5, 5, 10, 10], description: "" }] } as unknown as BoardDef;
  const errors = validateBoard(bad).join("\n");
  assert.match(errors, /id must be/);
  assert.match(errors, /version must be/);
  assert.match(errors, /pin A used by clock and sw/);
  assert.match(errors, /outside the board/);
  assert.match(errors, /unknown category/);
  assert.match(validateBoard({ ...bad, inputs: [{ id: "k", mode: "momentary", count: -1, label: "K" }] } as BoardDef).join(), /positive integer/);
});
