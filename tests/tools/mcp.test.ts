import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateArt, validateBoard, type BoardDef } from "../../src/core/board.ts";
import { normalizeProject } from "../../src/core/project.ts";
import { scaffoldBoard } from "../../src/core/scaffold.ts";
import { runTests } from "../../src/engine/headless.ts";
import { createServer } from "../../tools/mcp/server.ts";
import { benchTools } from "../../tools/mcp/bench.ts";
import { allowed, checkArgs, tools, type Context } from "../../tools/mcp/tools.ts";

const root = join(import.meta.dirname, "..", "..");
const counter = join(root, "public", "examples", "counter", "counter.json");
const board = JSON.parse(readFileSync(join(root, "public", "boards", "c5g", "board.json"), "utf8")) as BoardDef;
const work = mkdtempSync(join(tmpdir(), "siliconbench-mcp-"));
const ctx: Context = { root, allow: [work] };
const handle = createServer(ctx, "0.0.0");
const call = <T = Record<string, unknown>>(name: string, args: object): T => {
  const r = handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })!.result as { isError?: boolean; content: { text: string }[]; structuredContent?: unknown };
  if (r.isError) throw new Error(r.content[0].text);
  return r.structuredContent as T;
};
test.after(() => rmSync(work, { recursive: true, force: true }));

const spec = {
  id: "demo-board", name: "Demo board", vendor: "Example", widthMm: 90, heightMm: 80, clockPin: "E3", clockName: "CLK100",
  inputs: [{ id: "sw", label: "SW", mode: "toggle", active: 1, pins: ["A1", "A2", "A3", "A4"] }, { id: "btn", label: "BTN", mode: "momentary", active: 0, pins: ["B1", "B2"] }],
  outputs: [{ id: "led", label: "LD", kind: "led", active: 1, pins: ["C1", "C2", "C3", "C4"] }, { id: "seg", label: "DIG", kind: "segments", active: 0, groups: [["D1", "D2", "D3", "D4", "D5", "D6", "D7"], ["E1", "E2", "E4", "E5", "E6", "E7", "E8", "E9"]] }]
};
const scaffold = (over: object = {}) => scaffoldBoard({ ...spec, clock: { pin: spec.clockPin, name: spec.clockName }, inputs: spec.inputs as BoardDef["inputs"], outputs: spec.outputs as BoardDef["outputs"], ...over });

test("the headless runner passes the counter example", () => {
  const reports = runTests(board, normalizeProject(JSON.parse(readFileSync(counter, "utf8"))));
  assert.ok(reports.length >= 2);
  for (const r of reports) assert.equal(r.passed, r.total, `${r.suite} / ${r.scenario}: ${JSON.stringify(r.checks.filter((c) => !c.pass))}`);
  assert.ok(reports.reduce((n, r) => n + r.total, 0) >= 7);
});

test("a scaffolded board is a valid package", () => {
  const pkg = scaffold();
  assert.deepEqual(validateBoard(pkg.def), []);
  assert.deepEqual(validateArt(pkg.def, pkg.front), []);
  assert.throws(() => scaffold({ heightMm: 20 }), /of height/);
  for (const [x, y] of Object.values(pkg.def.pads!)) assert.ok(x >= 0 && y >= 0 && x <= pkg.def.units.width && y <= pkg.def.units.height);
  for (const c of pkg.def.components) assert.ok(c.rect[0] >= 0 && c.rect[0] + c.rect[2] <= pkg.def.units.width, c.id);
});

test("the server speaks JSON-RPC and lists its tools", () => {
  const init = handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } })!.result as { protocolVersion: string; serverInfo: { name: string } };
  assert.equal(init.protocolVersion, "2024-11-05");
  assert.equal(init.serverInfo.name, "siliconbench");
  assert.equal(handle({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  assert.equal(handle({ jsonrpc: "2.0", id: 2, method: "nope" })!.error!.code, -32601);
  assert.equal(handle([])!.error!.code, -32600);
  const list = handle({ jsonrpc: "2.0", id: 3, method: "tools/list" })!.result as { tools: { name: string; inputSchema: { type: string } }[] };
  assert.deepEqual(list.tools.map((t) => t.name), [...tools, ...benchTools].map((t) => t.name));
  assert.ok(list.tools.every((t) => t.inputSchema.type === "object"));
  assert.equal(handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "missing" } })!.error!.code, -32602);
});

test("arguments are checked against the schema", () => {
  const schema = tools.find((t) => t.name === "simulate")!.inputSchema;
  assert.throws(() => checkArgs(schema, { project: 1, steps: [] }), /project must be a string/);
  assert.throws(() => checkArgs(schema, { steps: [] }), /project is required/);
  assert.throws(() => checkArgs(schema, { project: "p", steps: [], extra: 1 }), /not a known field/);
  assert.throws(() => checkArgs(schema, { project: "p", steps: [{ run: Infinity }] }), /finite/);
  assert.throws(() => call("describe_board", { board: "c5g", more: true }), /not a known field/);
  assert.throws(() => call("describe_board", JSON.parse('{"board":"c5g","__proto__":{"x":1}}') as object), /not a known field/);
});

test("files outside the allowed folders are refused", () => {
  assert.throws(() => allowed(ctx, join(root, "..", "elsewhere.json")), /outside the folders/);
  assert.throws(() => call("inspect_project", { project: join(root, "..", "siliconbench-outside.json") }), /outside the folders/);
  assert.throws(() => call("describe_board", { board: "../../etc" }), /outside the folders/);
  assert.equal(allowed(ctx, join(work, "new", "file.json")), join(work, "new", "file.json"));
  for (const unc of ["\\\\server\\share\\x.json", "//server/share/x.json", "\\\\?\\C:\\x.json"]) assert.throws(() => allowed(ctx, unc), /network and device/);
});

test("a dangling link inside an allowed folder cannot point a write outside it", (t) => {
  const link = join(work, "dangling.json");
  try { symlinkSync(join(root, "..", "siliconbench-outside-target.json"), link); } catch { t.skip("symbolic links need extra rights here"); return; }
  try { assert.throws(() => allowed(ctx, link)); } finally { rmSync(link, { force: true }); }
});

test("package_project refuses GHDL outside the allowed folders and odd output types", () => {
  const qsf = join(work, "p.qsf");
  writeFileSync(qsf, "set_global_assignment -name TOP_LEVEL_ENTITY top\n");
  assert.throws(() => call("package_project", { constraints: qsf, out: join(work, "p.json"), ghdl: join(root, "..", "ghdl.exe") }), /outside the folders/);
  assert.throws(() => call("package_project", { constraints: qsf, out: join(work, "p.ts") }), /\.json/);
  assert.throws(() => call("package_project", { constraints: qsf, out: join(work, "p.json"), html: join(work, "p.js") }), /\.html/);
});

test("boards are listed, described and validated", () => {
  assert.ok(call<{ boards: { id: string }[] }>("list_boards", {}).boards.some((b) => b.id === "c5g"));
  const d = call<{ clock: { pin: string }; inputs: { id: string; count: number }[]; outputs: { id: string; digits?: number }[] }>("describe_board", { board: "c5g" });
  assert.equal(d.clock.pin, "PIN_R20");
  assert.equal(d.inputs.find((i) => i.id === "sw")!.count, 10);
  assert.equal(d.outputs.find((o) => o.id === "hex")!.digits, 4);
  assert.deepEqual(call("validate_board", { board: "c5g" }), { board: "c5g", valid: true, errors: [] });
});

test("a board is scaffolded, validated and protected from overwrite", () => {
  const dir = join(work, "demo-board");
  assert.equal(call<{ registered: boolean }>("scaffold_board", { ...spec, dir }).registered, false);
  assert.deepEqual(call("validate_board", { board: dir }).errors, []);
  assert.throws(() => call("scaffold_board", { ...spec, dir }), /already has a board.json/);
  assert.throws(() => call("scaffold_board", { ...spec, id: "Bad Id", dir }), /lowercase/);
  assert.throws(() => call("scaffold_board", { ...spec, dir, overwrite: true, outputs: [{ id: "led", label: "L", kind: "led", active: 1, pins: ["A1"] }] }), /pin A1 used by/);
  const broken = JSON.parse(readFileSync(join(dir, "board.json"), "utf8")) as BoardDef;
  broken.outputs[0].pins!.push("Z9");
  writeFileSync(join(dir, "board.json"), JSON.stringify(broken));
  assert.match(call<{ errors: string[] }>("validate_board", { board: dir }).errors.join(), /data-io="led:4:0"/);
});

test("constraints are compared with the board", () => {
  const r = call<{ format: string; clockConnected: boolean; assigned: { board: string }[]; unusedPeripherals: unknown[] }>("check_constraints", { board: "c5g", file: join(root, "public", "examples", "counter", "counter.qsf") });
  assert.equal(r.format, "qsf");
  assert.equal(r.clockConnected, true);
  assert.ok(r.assigned.some((x) => x.board.startsWith("clock")));
  assert.ok(r.unusedPeripherals.length > 0);
  const x = call<{ format: string; other: unknown[] }>("check_constraints", { board: "c5g", name: "top.xdc", text: "set_property PACKAGE_PIN PIN_R20 [get_ports clk]\nset_property PACKAGE_PIN ZZ1 [get_ports {led[0]}]" });
  assert.equal(x.format, "xdc");
  assert.deepEqual(x.other, [{ pin: "ZZ1", port: "led[0]", onBoard: false }]);
});

test("a project is inspected, simulated and tested", () => {
  const info = call<{ board: string; ports: unknown[]; tests: unknown[] }>("inspect_project", { project: counter });
  assert.equal(info.board, "c5g");
  assert.ok(info.ports.length > 0 && info.tests.length === 2);
  const sim = call<{ steps: { label: string; cycles: number; displays: Record<string, string> }[] }>("simulate", { project: counter, steps: [{ run: 10 }, { label: "more", run: 10 }] });
  assert.deepEqual(sim.steps.map((s) => s.cycles), [10, 20]);
  assert.equal(sim.steps[1].label, "more");
  assert.equal(sim.steps[0].displays.hex.length, 4);
  assert.throws(() => call("simulate", { project: counter, steps: [{ set: [["nope", 0, 1]] }] }), /unknown input/i);
  assert.throws(() => call("simulate", { project: counter, steps: Array(5).fill({ run: 50_000_000 }) }), /At most/);
  const t = call<{ ok: boolean; passed: number; total: number; scenarios: { checks: unknown[] }[] }>("run_tests", { project: counter, failuresOnly: true });
  assert.ok(t.ok && t.passed === t.total);
  assert.ok(t.scenarios.every((s) => s.checks.length === 0));
});

test("docs and tests files are validated, and the reference is served", () => {
  const tests = join(work, "tests.json"), docs = join(work, "docs.json");
  writeFileSync(tests, JSON.stringify([{ name: "s", scenarios: [{ name: "x", steps: [{ label: "l", expect: [{ display: "ledr", value: "0" }] }] }] }]));
  writeFileSync(docs, JSON.stringify([{ id: "intro", title: "Intro", blocks: [{ type: "markdown", text: "# Hi" }] }]));
  const r = call<{ docs: object; tests: { valid: boolean; error: string } }>("validate_files", { docs, tests, board: "c5g" });
  assert.deepEqual(r.docs, { valid: true, pages: 1 });
  assert.equal(r.tests.valid, false);
  assert.match(r.tests.error, /not a 7-segment/);
  for (const topic of ["board", "project", "tests", "docs", "single-file", "importers", "mcp"]) assert.match(call<{ text: string }>("format_reference", { topic }).text, /^## /);
});

test("malformed requests get errors instead of stopping the server", () => {
  assert.equal(handle({})!.error!.code, -32600);
  assert.equal(handle({ jsonrpc: "2.0", id: {}, method: "ping" })!.error!.code, -32600);
  assert.equal(handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: { toString: null } } })!.error!.code, -32602);
  assert.equal(handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: [] })!.error!.code, -32602);
  assert.throws(() => call("package_project", { constraints: join(work, "p.txt"), out: join(work, "o.json") }), /\.qsf, \.xdc or \.pcf/);
  writeFileSync(join(work, "p.qsf"), 'set_global_assignment -name VHDL_FILE "../../../outside.vhd"\n');
  assert.throws(() => call("package_project", { constraints: join(work, "p.qsf"), sources: [], out: join(work, "o.json") }), /outside the folders/);
  assert.throws(() => scaffold({ widthMm: 30, heightMm: 300, inputs: [{ id: "sw", label: "SW", mode: "toggle", active: 1, pins: Array.from({ length: 30 }, (_, k) => `S${k}`) }] }), /do not fit/);
  assert.equal(scaffold({ inputs: [{ id: "sw", label: "SW", mode: "toggle", pins: ["A1"] }] }).def.inputs[0].active, 1);
});
