import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { promises as fs, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Capture, valueAt } from "../../src/ui/analyser/model.ts";
import { importVcd } from "../../src/ui/analyser/vcd.ts";
import { CircuitView } from "../../src/ui/circuit-view.ts";
import { Notebook } from "../../src/ui/notebook.ts";
import { TestsView } from "../../src/ui/tests-view.ts";
import { TestRunner } from "../../src/ui/test-runner.ts";
import { storage } from "../../src/ui/dom.ts";
import { diagnostic } from "../../src/ui/diagnostics.ts";
import { getLang, setLang, t } from "../../src/ui/i18n.ts";
import { CATALOG } from "../../src/circuit/catalog.ts";
import { importers } from "../../src/importers/index.ts";
import { scenarioComplete, type CheckResult, type TestScenario } from "../../src/core/tests.ts";
import type { DocBlock } from "../../src/core/docs.ts";

test("zero pre-trigger captures the entire post-trigger interval across frames", () => {
  const c = new Capture([{ name: "a", width: 1 }]); c.reset(0, { a: "0" });
  c.arm({ port: "a", condition: "rising", value: "0", pre: 0 }, 10);
  c.ingest(5, { a: [[3, "1"], [4, "0"]] }, {});
  assert.equal(c.fired, 3); assert.equal(c.frozen, false); assert.equal(c.start, 3);
  c.ingest(10, { a: [[8, "1"]] }, {});
  assert.equal(c.fired, 3); assert.equal(c.frozen, false);
  c.ingest(20, { a: [[12, "0"], [14, "1"]] }, {});
  assert.equal(c.frozen, true); assert.equal(c.end, 13);
  assert.deepEqual(c.history.a, [[3, "1"], [4, "0"], [8, "1"], [12, "0"]]);
  assert.equal(valueAt(c.history.a, 13), "0");
});

test("VCD metadata budgets reject oversized scopes, hierarchy and cumulative qualified names", () => {
  const header = "$timescale 1 ns $end\n", end = "$upscope $end\n$enddefinitions $end\n#0\n0!\n";
  assert.throws(() => importVcd(header + `$scope module ${"s".repeat(1024 * 1024)} $end\n$var wire 1 ! a $end\n` + end, 1000), /too large/);
  assert.throws(() => importVcd(header + "$scope module a $end\n".repeat(65), 1000), /too large/);
  assert.throws(() => importVcd(header + `$scope module ${"s".repeat(600)} $end\n` +
    Array.from({ length: 2000 }, (_, i) => `$var wire 1 id${i} a${i} $end\n`).join("") + end, 1000), /too large/);
  assert.throws(() => importVcd(header + `$var wire 1 ! ${"a".repeat(1025)} $end\n`, 1000), /too large/);
  const valid = header + "$scope module tb $end\n$var wire 1 ! a $end\n" + end;
  assert.equal(importVcd(valid, 1000).signals[0].name, "tb.a");
});

test("circuit autosave failure remains visible across editor rendering until a successful save", () => {
  const warning = { hidden: true }, cv = Object.create(CircuitView.prototype);
  Object.assign(cv, { root: { querySelector: () => warning }, storeKey: "test-circuit", source: "", doc: { parts: [], wires: [], joints: [] }, fpga: CATALOG[0] });
  const save = mock.method(storage, "set", () => false);
  try {
    cv.persist(); assert.equal(warning.hidden, false);
    assert.match(cv.template(), /data-save-warning>[^<]*\.sbproj/);
    save.mock.mockImplementation(() => true); cv.persist(); assert.equal(warning.hidden, true);
    assert.match(cv.template(), /data-save-warning hidden/);
  } finally { save.mock.restore(); }
});

test("highlighted nets refresh their colour and pin positions when state or topology changes", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  const dots: { attrs: Record<string, string>; remove(): void }[] = [];
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElementNS: () => {
    const dot = { attrs: {} as Record<string, string>, setAttribute(k: string, v: string) { this.attrs[k] = v; }, remove() { dots.splice(dots.indexOf(this), 1); } }; return dot;
  } } });
  const cv = Object.create(CircuitView.prototype); let level = 1;
  Object.assign(cv, { mounted: true, root: { offsetParent: {}, querySelectorAll: () => [], querySelector: () => null }, nets: { net: () => "same-net" }, pins: [{ key: "a", x: 1, y: 2 }],
    overlay: { querySelectorAll: () => [...dots], appendChild: (dot: typeof dots[number]) => dots.push(dot) },
    state: { level: () => level }, world: { querySelectorAll: () => [] }, doc: { parts: [] }, status: () => {} });
  try {
    cv.highlightNet("a"); assert.match(dots[0].attrs.class, /hi/);
    const originalX = dots[0].attrs.cx;
    level = 0; cv.paintState(cv.state); assert.match(dots[0].attrs.class, /lo/);
    cv.pins = [{ key: "a", x: 3, y: 4 }, { key: "b", x: 5, y: 6 }];
    cv.nets = { net: () => "same-net" }; cv.paintState(cv.state);
    assert.equal(dots.length, 2); assert.notEqual(dots[0].attrs.cx, originalX);
    cv.highlightNet(null); assert.equal(dots.length, 0);
  } finally { if (previous) Object.defineProperty(globalThis, "document", previous); else Reflect.deleteProperty(globalThis, "document"); }
});

test("browser scenario results use the CLI completeness rules, including empty LED selections", async () => {
  const original = getLang(); setLang("en");
  class Element {
    textContent = ""; className = ""; disabled = false; fields = new Map<string, Element>();
    classList = { add() {}, remove() {}, toggle() {} };
    querySelector(key: string): Element { if (!this.fields.has(key)) this.fields.set(key, new Element()); return this.fields.get(key)!; }
    querySelectorAll(): Element[] { return []; }
    scrollIntoView() {}
  }
  const view = Object.create(TestsView.prototype), root = new Element();
  Object.assign(view, { root, bench: { board: {}, frame: { running: false }, host: { send() {} } } });
  let results: CheckResult[][] = [];
  const steps = mock.method(TestRunner.prototype, "runSteps", async (...[_steps, mark]: Parameters<TestRunner["runSteps"]>) => { results.forEach((r, i) => mark(i, r)); });
  const replay = mock.method(TestRunner.prototype, "runReplay", async (...[_suite, _scenario, _real, mark]: Parameters<TestRunner["runReplay"]>) => { results.forEach((r, i) => mark(i, r)); });
  const good = [{ pass: true, text: "ok" }];
  const cases: [TestScenario, CheckResult[][], boolean][] = [
    [{ name: "no assertions", steps: [{ label: "setup" }] }, [], false],
    [{ name: "no replay checks", checks: [] }, [], false],
    [{ name: "empty replay check", checks: [{ at: 0, label: "empty", expect: [] }] }, [[]], false],
    [{ name: "empty LEDs", checks: [{ at: 0, label: "empty", expect: [{ leds: "led", indices: [], value: "" }] }] }, [good], false],
    [{ name: "missing check", checks: [{ at: 0, label: "check", expect: [{ port: "a", value: 0 }] }] }, [], false],
    [{ name: "pass", steps: [{ label: "check", expect: [{ port: "a", value: 0 }] }] }, [good], true],
    [{ name: "fail", steps: [{ label: "check", expect: [{ port: "a", value: 0 }] }] }, [[{ pass: false, text: "bad" }]], true]
  ];
  try {
    for (const [sc, checks, complete] of cases) {
      results = checks; view.suites = [{ name: "suite", scenarios: [sc] }]; await view.run([[0, 0]]);
      assert.equal(scenarioComplete(sc, checks), complete);
      const result = root.querySelector('[data-scn="0:0"]').querySelector("[data-res]");
      assert.equal(result.className.includes("sb-pass"), complete && checks.every(r => r.every(c => c.pass)), sc.name);
      if (!complete) assert.equal(result.textContent, "Scenario has no complete checks.");
    }
  } finally { steps.mock.restore(); replay.mock.restore(); setLang(original); }
});

test("rejected board IDs never reach filesystem identity probes, even after package errors", async () => {
  const { main } = await import(new URL("../../tools/cli/siliconbench-test.mjs", import.meta.url).href);
  const dir = mkdtempSync(join(tmpdir(), "sb-rejected-board-"));
  const project = JSON.parse(readFileSync(new URL("../../public/examples/counter/counter.json", import.meta.url), "utf8"));
  const probes: string[] = [];
  const spies = (["realpath", "stat", "readlink", "readFile"] as const).map(key => {
    const original = fs[key];
    return mock.method(fs, key, (...args: unknown[]) => {
      if (String(args[0]).includes("rejected-host")) { probes.push(String(args[0])); throw new Error("Rejected path reached filesystem"); }
      return Reflect.apply(original, fs, args);
    });
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(async () => await realpath("rejected-host"), /Rejected path reached filesystem/);
    probes.length = 0;
    for (const board of ["\\\\rejected-host\\share", "//rejected-host/share", "../rejected-host", "C:\\rejected-host", "rejected-host/subdir"]) {
      for (const formatVersion of [1, 999]) {
        const input = join(dir, "project.sbproj"); writeFileSync(input, JSON.stringify({ ...project, board, formatVersion }));
        assert.equal(await main([input], { cwd: dir, lang: "en", log() {}, error() {} }), 1);
      }
    }
    assert.deepEqual(probes, []);
  } finally { spies.forEach(s => s.mock.restore()); syncBuiltinESMExports(); rmSync(dir, { recursive: true, force: true }); }
});

test("Portuguese diagnostic templates translate nested contexts without altering identifiers", () => {
  const original = getLang();
  try {
    setLang("pt");
    const cases = [
      ["Page example, block 1, step 2: label is required", "Página example, bloco 1, etapa 2: o rótulo é obrigatório"],
      ["Suite 1, scenario 2, check 3: needs at (inside from..to), label and expect", "Suíte 1, cenário 2, verificação 3: precisa de at (entre from e to), label e expect"],
      ["Unsupported project formatVersion 99", "Versão de formato do projeto não suportada: 99"],
      ["Top module \"green\" not found in the netlist", "Módulo de topo \"green\" não encontrado na netlist"],
      ["Registers use clk, but P2 is connected to alt.", "Os registradores usam clk, mas P2 está ligado a alt."],
      ["Port data has no pin in the constraints and stays at 0.", "A porta data não tem pino nas restrições e permanece em 0."],
      ["HEX checksum error at :01000000FF00", "Erro de soma de verificação HEX em :01000000FF00"],
      ["QEMU exited (4)", "QEMU encerrado (4)"],
      ["Cannot embed documentation resource https://example.com/x: Error: unsupported image type", "Não foi possível incorporar o recurso da documentação https://example.com/x: Erro: tipo de imagem não suportado"]
    ];
    for (const [input, expected] of cases) assert.equal(diagnostic(new Error(input)), expected);
    assert.equal(t("Reference for {signal}", { signal: "$&" }), "Referência de $&");
    for (const importer of importers) if (importer.notes) assert.notEqual(t(importer.notes), importer.notes);
    for (const board of CATALOG) for (const component of board.style?.components ?? []) {
      if (/[a-z]{3} [a-z]{3}/.test(component.detail)) assert.notEqual(t(component.detail), component.detail, component.detail);
    }
    for (const colour of ["red", "green", "yellow", "blue", "white"]) assert.notEqual(t(colour), colour);
    assert.equal(t("registers"), "registradores"); assert.equal(t("footprints"), "footprints");
  } finally { setLang(original); }
});

test("new notebook templates use the current language and preserve existing content", () => {
  const original = getLang(), notebook = Object.create(Notebook.prototype);
  notebook.bench = () => null;
  try {
    setLang("pt");
    const block: DocBlock = notebook.template("markdown");
    assert.equal(block.type, "markdown"); assert.match(JSON.stringify(block), /Título/);
    if (block.type === "markdown") block.text = "Edited content";
    setLang("en"); assert.match(JSON.stringify(notebook.template("markdown")), /Title/);
    assert.match(JSON.stringify(block), /Edited content/);
  } finally { setLang(original); }
});
