import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { gzipSync, gunzipSync } from "node:zlib";
import { validateEmbedded, readEmbedded } from "../../src/core/loader.ts";
import { normalizeProject, type ProjectPackage } from "../../src/core/project.ts";
import { parseConstraints } from "../../src/core/constraints.ts";
import { runTests } from "../../src/engine/headless.ts";
import { emptyCircuit, type CircuitDoc } from "../../src/circuit/model.ts";
import { CATALOG } from "../../src/circuit/catalog.ts";
import { generatePart } from "../../src/ui/designer/generators.ts";
import { CircuitView } from "../../src/ui/circuit-view.ts";
import { Notebook } from "../../src/ui/notebook.ts";
import { TestsView } from "../../src/ui/tests-view.ts";
import { storage } from "../../src/ui/dom.ts";
import { viewerBoard, viewerProject } from "../../src/ui/viewer-project.ts";
import { buildViewer, viewerTemplate } from "../../src/ui/viewer-export.ts";
import { viewerShellMarkup } from "../../src/ui/viewer-shell.ts";
import { getLang, setLang, t } from "../../src/ui/i18n.ts";
import { EditorSurface, MarkupSurface } from "../helpers/ui-surface.ts";

// Workbench templates do not instantiate workers; Node needs only their module exports.
const hooks = registerHooks({ resolve(specifier, context, next) {
  return specifier.endsWith("?worker&inline") ? { url: "data:text/javascript,export default class Worker {}", shortCircuit: true } : next(specifier, context);
} });
const { Workbench } = await import("../../src/ui/workbench.ts");
hooks.deregister();
const counter = JSON.parse(readFileSync(new URL("../../public/examples/counter/counter.json", import.meta.url), "utf8")) as ProjectPackage;
const def = JSON.parse(readFileSync(new URL("../../public/boards/c5g/board.json", import.meta.url), "utf8"));

test("embedded viewer options accept only booleans, including compressed input", async () => {
  for (const viewer of [true, false, undefined]) assert.equal(validateEmbedded({ options: { viewer } }).options?.viewer, viewer);
  for (const viewer of ["true", "false", 1, 0, null, [], {}]) assert.throws(() => validateEmbedded({ options: { viewer } }), /Invalid embedded option: viewer/);
  for (const options of [[], "viewer", null]) assert.throws(() => validateEmbedded({ options }), /Invalid embedded options/);
  const data = gzipSync(JSON.stringify({ options: { viewer: true }, project: counter })).toString("base64");
  const doc = { getElementById: () => ({ textContent: data, getAttribute: () => "application/gzip+base64" }) } as unknown as Document;
  assert.equal((await readEmbedded(doc))?.options?.viewer, true);
});

test("viewer shell and workbench DOM omit authoring actions and retain device controls", () => {
  const root = new MarkupSurface(); root.innerHTML = viewerShellMarkup({ options: { title: "<project>" } });
  for (const selector of ["[data-tab=library]", "[data-tab=import]", "[data-home]", "[data-welcome]", "[data-export=viewer]", "[data-export=layout]"]) assert.equal(root.querySelector(selector), null, selector);
  for (const selector of ["[data-top=lang]", "[data-top=theme]", "[data-export=png]", "[data-export=svg]"]) assert.ok(root.querySelector(selector), selector);
  assert.match(root.innerHTML, /&lt;project&gt;/);
  for (const viewer of [true, false]) {
    const bench = Object.assign(Object.create(Workbench.prototype), { board: { def }, project: { ...counter, sources: [{ name: "top.v", text: "source" }] }, viewer });
    root.innerHTML = bench.template();
    for (const action of ["save-project", "edit-hdl", "default-layout"]) assert.equal(!!root.querySelector(`[data-act=${action}]`), !viewer, action);
    for (const action of ["run", "reset", "power", "speed", "zoom", "layout"]) assert.ok(root.querySelector(`[data-act=${action}]`), action);
    assert.ok(root.querySelector("[data-v=analyser]")); assert.ok(root.querySelector("[data-v=tests]")); assert.ok(root.querySelector("[data-v=notes]"));
  }
});

test("viewer save and authoring exports are inert even when called directly", async () => {
  const bench = Object.assign(Object.create(Workbench.prototype), { viewer: true });
  bench.saveProject(); await bench.exportViewer();
  for (const kind of ["layout", "viewer", "components", "pins"]) await bench.exportAs(kind);
});

test("single-file pages use their captured viewer template instead of the full editor runtime", async () => {
  const node = (id: string, tag: string, textContent: string, attributes: Record<string, string> = {}) => ({ id, localName: tag, namespaceURI: "http://www.w3.org/1999/xhtml", textContent, getAttribute: (key: string) => attributes[key] ?? null });
  const app = node("siliconbench-app", "script", "U01BTExfVklFV0VS", { type: "application/gzip+base64", "data-viewer": "true" });
  const doc = { body: { children: [app, node("siliconbench-boot", "script", "boot()")] }, head: { children: [node("siliconbench-notices", "script", "NOTICES", { type: "text/plain" }), node("siliconbench-style", "style", "body{}" )] } };
  const packed = gzipSync("SMALL_VIEWER_HTML").toString("base64");
  const full = { body: { children: [node("siliconbench-app", "script", "FULL_EDITOR", { type: "application/gzip+base64" }), node("siliconbench-viewer-template", "script", packed, { type: "application/gzip+base64" })] } };
  const parser = Object.getOwnPropertyDescriptor(globalThis, "DOMParser");
  Object.defineProperty(globalThis, "DOMParser", { configurable: true, value: class { parseFromString(text: string) { assert.equal(text, "SMALL_VIEWER_HTML"); return doc; } } });
  const fetcher = mock.method(globalThis, "fetch", () => { throw new Error("offline viewer export fetched a template"); });
  try {
    const html = await viewerTemplate("", full as unknown as Document);
    assert.ok(html.includes(app.textContent)); assert.ok(html.includes(">NOTICES</script>")); assert.ok(!html.includes("FULL_EDITOR")); assert.equal(fetcher.mock.callCount(), 0);
  } finally { fetcher.mock.restore(); if (parser) Object.defineProperty(globalThis, "DOMParser", parser); else Reflect.deleteProperty(globalThis, "DOMParser"); }
});

test("docs and tests viewer DOM have no editors or imports and ignore saved author edits", () => {
  const root = new MarkupSurface(), bench = { viewer: true, project: { tests: [] }, onInteract() {} };
  const cached = mock.method(storage, "get", () => { throw new Error("viewer read author storage"); });
  try {
    const notebook = new Notebook(root as unknown as HTMLElement, "viewer-test", [], () => bench as never);
    assert.deepEqual(notebook.docs, []);
    assert.equal(root.querySelector("[data-act=new]"), null); assert.equal(root.querySelector("[data-act=edit]"), null); assert.equal(root.querySelector("input"), null);
    notebook.refresh(); assert.equal(cached.mock.callCount(), 0);
    new TestsView(root as unknown as HTMLElement, bench as never);
    assert.equal(root.querySelector("[data-import]"), null); assert.equal(root.querySelector("[data-export]"), null);
    assert.ok(root.querySelector("[data-all]")); assert.ok(root.querySelector("[data-stop]")); assert.ok(root.querySelector("[data-mode=real]"));
  } finally { cached.mock.restore(); }
  new Notebook(root as unknown as HTMLElement, "normal-test", [], () => null);
  assert.ok(root.querySelector("[data-act=new]")); assert.ok(root.querySelector("[data-act=edit]"));
  new TestsView(root as unknown as HTMLElement, { ...bench, viewer: false } as never);
  assert.ok(root.querySelector("[data-import]")); assert.ok(root.querySelector("[data-export]"));
});

test("viewer circuit DOM has no library, properties or structural editing tools", () => {
  const root = new MarkupSurface();
  root.innerHTML = Reflect.get(CircuitView.prototype, "template").call({ bench: { viewer: true } });
  for (const selector of [".cv-lib", "[data-design]", "[data-library-import]", "[data-library-export]", "[data-props]", "[data-tool=wire]", "[data-tool=solder]", "[data-tool=delete]", "[data-act=rotate]", "[data-act=clear]", "[data-act=undo]"]) assert.equal(root.querySelector(selector), null, selector);
  assert.ok(root.querySelector(".cv-canvas")); assert.ok(root.querySelector("[data-act=fit]"));
});

test("viewer gestures operate switches and buttons without moving parts or accepting edits", () => {
  const root = new EditorSurface(), canvas = new EditorSurface(), selectors = new Map<string, EditorSurface>();
  const doc: CircuitDoc = { ...emptyCircuit(), parts: [{ id: "u", type: "switch", x: 100, y: 100, props: {} }] };
  Object.assign(root, { querySelector: (s: string) => s === ".cv-canvas" ? canvas : selectors.get(s) ?? (selectors.set(s, new EditorSurface()), selectors.get(s)!) });
  const view = Object.assign(Object.create(CircuitView.prototype), { root, bench: { viewer: true, interact() {} }, doc, extra: [], undo: [], redo: [],
    overlay: new EditorSurface(), world: new EditorSurface(), svgEl: canvas, tool: "select", placing: null, pins: [], touchReleases: new Map(), heldBoardButtons: new Map(), view: { x: 0, y: 0, k: 1 },
    render() {}, simulate() {}, rebuild() {}, fit() {}, applyView() {}, showTip() {}, highlightNet() {} });
  const observer = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class { observe() {} } });
  const save = mock.method(storage, "set", () => { throw new Error("viewer persisted circuit changes"); });
  try {
    view.wire();
    Object.assign(canvas, { closest: (s: string) => s === "[data-part]" ? { dataset: { part: "u" } } : null });
    const emit = (type: string, extra = {}) => canvas.emit(type, { pointerId: 1, clientX: 0, clientY: 0, ...extra });
    emit("pointerdown"); emit("pointermove", { clientX: 120, clientY: 80 }); emit("pointerup");
    assert.equal(doc.parts[0].pos, 1); assert.equal(doc.parts[0].x, 100); assert.equal(doc.parts[0].y, 100);
    doc.parts[0].type = CATALOG.find(d => d.role === "button")!.type;
    emit("pointerdown"); assert.equal(doc.parts[0].pressed, true); emit("pointercancel"); assert.equal(doc.parts[0].pressed, false);
    const before = JSON.stringify(doc);
    for (const key of ["r", "Delete", "Backspace", "w", "s", "x", "Enter", "z"]) emit("keydown", { key, ctrlKey: key === "z" });
    emit("drop", { dataTransfer: { getData: () => "led" } }); emit("dblclick");
    view.load(emptyCircuit()); assert.equal(JSON.stringify(doc), before); assert.equal(save.mock.callCount(), 0);
    assert.equal(selectors.has("[data-act=rotate]"), false); assert.equal(selectors.has(".cv-lib"), false);
  } finally { save.mock.restore(); if (observer) Object.defineProperty(globalThis, "ResizeObserver", observer); else Reflect.deleteProperty(globalThis, "ResizeObserver"); }
});

test("viewer data is reconstructed from runtime fields and preserves executable project tests", async () => {
  const custom = generatePart({ type: "custom-used", name: "Used", generator: "DIP", pins: 2, rows: 2, pitch: 2.54, spacing: 7.62, body: [5, 5], pad: [1, 1] });
  const project = { ...counter, sources: [{ name: "source.v", text: "AUTHOR_SOURCE" }], recentProjects: ["RECENT"], path: "Z:/private/design", resources: { unused: "UNUSED" },
    constraints: { name: "Z:/private/design/project.qsf", text: counter.constraints!.text + '\nset_global_assignment -name VERILOG_FILE "Z:/private/source.v"' },
    details: [["Source", "Z:/private/source.v"], ["Clock", "1 kHz"]], circuit: { ...emptyCircuit(), editor: "AUTHOR", parts: [{ id: "used", type: custom.type, x: 1, y: 2, props: { editorPath: "Z:/private/part" } }], customParts: [custom, { ...custom, type: "custom-unused" }], firmware: { used: ":00", absent: "UNPLACED" } } } as ProjectPackage;
  const snapshot = JSON.stringify(project), clean = viewerProject(project);
  assert.equal(JSON.stringify(project), snapshot);
  assert.equal(clean.sources, undefined); assert.deepEqual(clean.details, [["Clock", "1 kHz"]]);
  assert.deepEqual(parseConstraints(clean.constraints!.name, clean.constraints!.text).pins, parseConstraints(counter.constraints!.name, counter.constraints!.text).pins);
  assert.equal(clean.top, counter.top);
  assert.deepEqual((clean.circuit as typeof project.circuit & { customParts: typeof custom[] }).customParts.map(p => p.type), ["custom-used"]);
  for (const secret of ["AUTHOR", "RECENT", "UNUSED", "UNPLACED", "Z:/private", "custom-unused"]) assert.ok(!JSON.stringify(clean).includes(secret), secret);
  const html = await buildViewer('<script type="application/gzip+base64" id="siliconbench-data"></script>', { def, front: "<svg/>" }, project);
  const embedded = JSON.parse(gunzipSync(Buffer.from(/id="siliconbench-data">([^<]+)/.exec(html)![1], "base64")).toString());
  assert.equal(embedded.options.viewer, true);
  const board = viewerBoard({ def: { ...def, sources: ["BOARD_AUTHOR"], filePath: "Z:/private/board" }, front: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" inkscape:export-filename="Z:/private/board.svg"><metadata>Z:/private/board.svg</metadata><path d="M0 0L1 1"/></svg>', recentProjects: ["BOARD_RECENT"] } as never);
  assert.ok(board.front.includes("<path")); assert.ok(!JSON.stringify(board).includes("BOARD_AUTHOR")); assert.ok(!JSON.stringify(board).includes("BOARD_RECENT")); assert.ok(!JSON.stringify(board).includes("Z:/private"));
  assert.ok(board.front.includes('xmlns="http://www.w3.org/2000/svg"')); assert.deepEqual(board.def.docs, def.docs);
  const result = await runTests(def, normalizeProject(viewerProject(counter)));
  assert.ok(result.length > 0 && result.every(s => s.total > 0 && s.passed === s.total));
});

test("viewer build excludes editor modules and keeps the compressed template within budget", async () => {
  const { build } = await import("vite");
  const result = await build({ configLoader: "native", mode: "viewer", logLevel: "silent", build: { write: false } });
  assert.ok(!Array.isArray(result) && "output" in result);
  const output = result.output;
  const manifest = output.find(file => file.fileName === "modules.json");
  assert.ok(manifest?.type === "asset");
  const modules = JSON.parse(String(manifest.source)) as string[];
  for (const pattern of [/src\/importers\//, /src\/ui\/hdl-editor/, /yosys-loader/, /src\/ui\/designer\//, /src\/ui\/library\.ts/, /src\/main\.ts/, /viewer-export/]) assert.ok(!modules.some(id => pattern.test(id)), String(pattern));
  const app = output.find(file => file.type === "chunk" && file.isEntry);
  const css = output.find(file => file.fileName.endsWith(".css"));
  assert.ok(app?.type === "chunk" && css?.type === "asset");
  const bytes = gzipSync(app.code, { level: 9 }).toString("base64").length + gzipSync(String(css.source), { level: 9 }).toString("base64").length + 2500;
  assert.ok(bytes < 820_000, `viewer template budget exceeded: ${bytes}`);
});

test("viewer messages have Portuguese translations", () => {
  const lang = getLang(); setLang("pt");
  try { for (const message of ["Project viewer", "Invalid embedded project", "Invalid embedded options", ...["viewer", "legacyApi", "mainThread", "title", "subtitle"].map(key => `Invalid embedded option: ${key}`), "This project has no documentation.", "This project has no tests.", "Pan and zoom to explore. Click buttons and switches to use them.", "The viewer has no embedded project or board."]) assert.notEqual(t(message), message); }
  finally { setLang(lang); }
});
