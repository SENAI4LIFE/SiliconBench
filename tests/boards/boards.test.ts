import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { outputPins, validateArt, validateBoard, type BoardDef } from "../../src/core/board.ts";
import { mainTexts, overlaps, passiveBodies, passiveLabels, type Box } from "../helpers/silk.ts";

const root = join(import.meta.dirname, "..", "..", "public", "boards");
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
    if (def.art.back) assert.ok(existsSync(join(dir, def.art.back)));
    assert.deepEqual(validateArt(def, front, back), []);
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
  test(`${entry.id}: designator labels do not overlap parts or each other`, () => {
    const labels = passiveLabels(readFileSync(join(dir, def.art.front), "utf8"));
    const owns = passiveBodies(readFileSync(join(dir, def.art.front), "utf8"));
    const bodies = (def.model3d?.blocks ?? []).map((b) => b.rect as Box);
    const texts = mainTexts(readFileSync(join(dir, def.art.front), "utf8"));
    const clashes: string[] = [];
    for (const l of labels) {
      const own = l.own;
      if (own && l.box[0] >= own[0] - 0.5 && l.box[1] >= own[1] - 0.5 && l.box[0] + l.box[2] <= own[0] + own[2] + 0.5 && l.box[1] + l.box[3] <= own[1] + own[3] + 0.5) continue;
      if (owns.some((p) => p !== own && overlaps(l.box, p, 0.3)) || bodies.some((p) => overlaps(l.box, p, 0.3)) || labels.some((o) => o !== l && overlaps(l.box, o.box, 0.2)) || texts.some((o) => overlaps(l.box, o.box, 0.2))) clashes.push(l.text);
    }
    for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) if (overlaps(texts[i].box, texts[j].box, 0.2)) clashes.push(`${texts[i].text} x ${texts[j].text}`);
    assert.deepEqual(clashes, []);
  });
  test(`${entry.id}: passive parts keep a gap from board text`, () => {
    const art = readFileSync(join(dir, def.art.front), "utf8");
    const grow = (b: Box, g: number): Box => [b[0] - g, b[1] - g, b[2] + 2 * g, b[3] + 2 * g];
    const texts = mainTexts(art);
    const clashes = passiveBodies(art).filter((b) => texts.some((t) => overlaps(grow(t.box, 0.8), b, 0))).map((b) => b.map(Math.round).join(","));
    assert.deepEqual(clashes, []);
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
  const wired = { ...JSON.parse(readFileSync(join(root, "c5g", "board.json"), "utf8")) } as BoardDef;
  wired.wiring = { ...wired.wiring!, blocks: [[wired.wiring!.blocks[0][0], '0"/><image onerror="x"' as unknown as number, 1, "s"]] };
  assert.match(validateBoard(wired).join(), /numeric x and y/);
  assert.match(validateBoard({ ...bad, inputs: [{ id: "k", mode: "momentary", count: -1, label: "K" }] } as BoardDef).join(), /positive integer/);
});

test("validator rejects unsafe links, art paths and malformed shapes", () => {
  const good = JSON.parse(readFileSync(join(root, "c5g", "board.json"), "utf8")) as BoardDef;
  const errors = (patch: object) => validateBoard({ ...good, ...patch } as BoardDef).join("\n");
  assert.match(errors({ docs: { manual: { url: "javascript:alert(1)", label: "x" } } }), /docs.manual.url must be an https URL/);
  assert.match(errors({ docs: { components: { fpga: "http://example.com" } } }), /docs.components.fpga must be an https URL/);
  assert.match(errors({ art: { front: "../front.svg" } }), /without folders/);
  assert.match(errors({ art: { front: "https://example.com/a.svg" } }), /without folders/);
  assert.match(errors({ inputs: {} }), /inputs must be an array/);
  assert.match(errors({ units: { width: 0, height: 10, mmPerUnit: 1 } }), /positive width/);
  assert.match(errors({ components: [{ ...good.components[0], rect: [1, 2, 3] }] }), /rect must be/);
  assert.match(errors({ pads: { PIN_X: ["a", 1] } }), /pad PIN_X/);
  assert.match(errors({ model3d: { blocks: [], cables: [{ kind: "dc", at: [0, 0], dir: [1, 0], heightMm: 1, color: "url(#x)" }] } }), /hex colour or a colour name/);
  assert.deepEqual(validateBoard(null as unknown as BoardDef), ["board definition must be an object"]);
});

test("c5g: back-side parts are unique, on the board and clear of each other and of plated holes", () => {
  const def = JSON.parse(readFileSync(join(root, "c5g", "board.json"), "utf8")) as BoardDef;
  const back = readFileSync(join(root, "c5g", def.art.back!), "utf8");
  const parts = def.componentsBack!;
  const [px, py, pw, ph] = def.pcb!;
  assert.equal(new Set(parts.map((c) => JSON.stringify(c))).size, parts.length, "duplicate back-side entries");
  const holes = [...back.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)" fill="#c3c8ce"/g)].map((m) => m.slice(1).map(Number));
  for (const [i, { id, rect: [x, y, w, h] }] of parts.entries()) {
    assert.ok(x >= px && y >= py && x + w <= px + pw && y + h <= py + ph, `${id} [${x}, ${y}] lies outside the PCB`);
    for (const { id: other, rect: [u, v, a, b] } of parts.slice(i + 1)) assert.ok(x >= u + a || u >= x + w || y >= v + b || v >= y + h, `${id} [${x}, ${y}] overlaps ${other} [${u}, ${v}]`);
    if (id !== "gpio_verso") for (const [cx, cy, r] of holes) assert.ok(cx <= x - r || cx >= x + w + r || cy <= y - r || cy >= y + h + r, `${id} [${x}, ${y}] covers the hole at ${cx}, ${cy}`);
  }
});
