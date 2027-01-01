import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import { gzipSync, gunzipSync } from "node:zlib";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { assertDataBudget, assertFileSize, boundedBytes, compressionFeature, PACKAGE_BYTES, RESOURCE_BYTES } from "../../src/core/budgets.ts";
import { validateDocs } from "../../src/core/docs.ts";
import { isPcbOnly, normalizeProject } from "../../src/core/project.ts";
import { validateBoard } from "../../src/core/board.ts";
import { readEmbedded } from "../../src/core/loader.ts";
import { CircuitRuntime } from "../../src/circuit/runtime.ts";
import { emptyCircuit, readCircuit } from "../../src/circuit/model.ts";
import { buildNets } from "../../src/circuit/nets.ts";
import { CATALOG } from "../../src/circuit/catalog.ts";
import { CircuitView } from "../../src/ui/circuit-view.ts";
import { Esp32Link } from "../../src/mcu/esp32-link.ts";
import { Notebook } from "../../src/ui/notebook.ts";
import { viewerProject } from "../../src/ui/viewer-project.ts";
import { pdfBlob, resourceBlob } from "../../src/ui/resources.ts";
import { sanitizeSvg } from "../../src/ui/board-view.ts";
import { t, getLang, setLang } from "../../src/ui/i18n.ts";
import { csv, Generations, paneRatio, RECORDING_LIMITS } from "../../src/ui/lifecycle.ts";

const source = (path: string) => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const counter = JSON.parse(source("public/examples/counter/counter.json"));
const boardDef = JSON.parse(source("public/boards/c5g/board.json"));
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(ok => { resolve = ok; }); return { promise, resolve }; };
const flush = () => new Promise<void>(ok => setImmediate(ok));
const internal = (prototype: object, name: string) => Reflect.get(prototype, name) as (...args: any[]) => any;

class Surface {
  dataset: Record<string, string> = {};
  style = {};
  innerHTML = "";
  textContent = "";
  value = "";
  hidden = false;
  fields = new Map<string, Surface>();
  classList = { add() {}, remove() {}, toggle() {} };
  querySelector(selector: string): Surface { if (!this.fields.has(selector)) this.fields.set(selector, new Surface()); return this.fields.get(selector)!; }
  querySelectorAll() { return []; }
  setAttribute() {}
  addEventListener() {}
  appendChild() {}
  remove() {}
  focus() {}
}

function workbenchHarness(fail = false) {
  let created = 0, closed = 0, validated = 0;
  const root = new Surface(), body = new Surface();
  const context: Record<string, any> = {
    assertDataBudget, normalizeProject, isPcbOnly, validateBoard, assertCircuitLimits() {}, assertPcb(doc: any) { validated++; if (!doc.valid) throw Error("invalid PCB"); },
    VIEWER_BUILD: false, structuredClone, AbortController, Map, Set, Promise, JSON, Object, Number, Error,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    storage: { get: () => null }, t: (s: string) => s,
    $: (node: Surface, selector: string) => node.querySelector(selector),
    createHost: () => { created++; return { onReply() {}, send() {}, close() { closed++; } }; },
    BoardView: class { root = { id: "art" }; svg = new Surface(); addCables() {} },
    PcbView: class { dispose() {} },
    window: { addEventListener() {} }, document: { body, addEventListener() {}, removeEventListener() {} },
    clearTimeout() {}, clearInterval() {}, URL: { revokeObjectURL() {} }, RECORDING_LIMITS,
  };
  const code = stripTypeScriptTypes(source("src/ui/workbench.ts")).replace(/^import[\s\S]*?;\s*/gm, "").replace(/\bexport /g, "").replaceAll("import.meta.env.BASE_URL", '"./"');
  runInNewContext(code + "\nglobalThis.Bench = Workbench;", context);
  const Bench = context.Bench;
  Bench.prototype.template = () => "";
  Bench.prototype.wireControls = () => { if (fail) throw Error("controls failed"); };
  Bench.prototype.wireBoards = () => {};
  return { Bench, root, context, counts: () => ({ created, closed, validated }) };
}

test("P1: invalid PCB allocates no host; later constructor failure closes its host exactly once", () => {
  for (const fail of [false, true]) {
    const h = workbenchHarness(fail);
    assert.throws(() => new h.Bench(h.root, { def: boardDef, front: "<svg/>", pcbDocument: { valid: fail } }, counter), fail ? /controls failed/ : /invalid PCB/);
    assert.deepEqual(h.counts(), { created: fail ? 1 : 0, closed: fail ? 1 : 0, validated: 1 });
  }
  const h = workbenchHarness();
  assert.throws(() => new h.Bench(h.root, { def: { ...boardDef, id: "" }, front: "<svg/>" }, counter));
  assert.throws(() => new h.Bench(h.root, { def: boardDef, front: "<svg/>" }, { ...counter, docs: [{}] }));
  assert.equal(h.counts().created, 0);
});

test("board-less workbench restricts views and never creates the FPGA host", async () => {
  const h = workbenchHarness();
  h.Bench.prototype.setup = () => {};
  const project = { format: "siliconbench-project", formatVersion: 1, name: "Breadboard" };
  const bench = new h.Bench(h.root, undefined, project, { views: ["top", "pcb", "notes"] });
  await bench.ready;
  assert.equal(bench.circuitOnly, true);
  assert.equal(bench.board, undefined);
  assert.equal(bench.host, undefined);
  assert.equal(JSON.stringify(bench.views()), JSON.stringify(["circuit", "code", "schematic", "tests", "notes", "hardware"]));
  bench.showView("top");
  assert.equal(bench.focusedView(), "circuit");
  bench.dispose();
  assert.deepEqual(h.counts(), { created: 0, closed: 0, validated: 0 });
});

test("boardview workbench without a netlist opens PCB views only and never creates the FPGA host", async () => {
  const h = workbenchHarness();
  h.Bench.prototype.setup = () => {};
  const project = { format: "siliconbench-project", formatVersion: 1, name: "Boardview", board: boardDef.id, origin: "boardview" };
  const bench = new h.Bench(h.root, { def: boardDef, front: "<svg/>", pcbDocument: { valid: true } }, project, { views: ["pcb", "analyser", "notes"] });
  await bench.ready;
  assert.equal(bench.pcbOnly, true);
  assert.equal(bench.host, undefined);
  assert.equal(JSON.stringify(bench.views()), JSON.stringify(["pcb", "notes"]));
  bench.dispose();
  const all = new h.Bench(h.root, { def: boardDef, front: "<svg/>", pcbDocument: { valid: true } }, project);
  await all.ready;
  assert.equal(JSON.stringify(all.views()), JSON.stringify(["pcb", "top", "3d", "notes"]));
  all.dispose();
  assert.deepEqual(h.counts(), { created: 0, closed: 0, validated: 2 });
  assert.throws(() => new h.Bench(h.root, { def: boardDef, front: "<svg/>" }, project), /needs a board with a PCB document/);
  assert.equal(h.counts().created, 0);
});

test("P2: saved and embedded layouts normalize missing ratios and malformed fields independently", () => {
  const bad = { layout: "2v", views: ["top", "unknown"], layers: null };
  for (const embedded of [false, true]) {
    const h = workbenchHarness();
    h.context.storage.get = () => JSON.stringify(bad);
    const bench = new h.Bench(h.root, { def: boardDef, front: "<svg/>" }, counter, embedded ? { layout: bad } : {});
    assert.equal(bench.layout.layout, "2v");
    assert.equal(bench.layout.views[0], "top");
    assert.equal(JSON.stringify(bench.layout.ratios), "{}");
    assert.equal(JSON.stringify(bench.layout.layers), "{}");
    bench.dispose(); bench.dispose();
    assert.equal(h.counts().closed, 1);
  }
});

function uploadView() {
  const element = new Surface(), view = Object.assign(Object.create(CircuitView.prototype), {
    doc: { ...emptyCircuit(), parts: [{ id: "esp", type: "esp32-devkitc-v4", x: 0, y: 0 }] },
    esp: new Map(), uploadGeneration: new Map(), uploadSequence: 0, disposed: false, selected: null,
    root: new Surface(), extra: [], renderProps() {}, bench: { toast() {}, host: { send() {} } },
    importedEvents: new AbortController(), touchReleases: new Map(), sent: {}, cancelGesture() {}, remoteMcus: new Map(),
  });
  internal(CircuitView.prototype, "wireEsp").call(view, element, "esp");
  const upload = (read: Promise<ArrayBuffer>) => (element.querySelector("[data-esp=bin]") as any).onchange({ target: { files: [{ size: 4, arrayBuffer: () => read }] } });
  return { view, element, upload };
}

test("P1: deferred ESP upload cannot start after close, removal, replacement, stop or a newer upload", async () => {
  const start = mock.method(Esp32Link.prototype, "start", () => {});
  try {
    for (const action of ["close", "remove", "replace", "stop", "newer"]) {
      const h = uploadView(), read = deferred<ArrayBuffer>(), pending = h.upload(read.promise);
      if (action === "close") h.view.dispose();
      if (action === "remove") h.view.doc.parts = [];
      if (action === "replace") h.view.doc.parts = [{ ...h.view.doc.parts[0] }];
      if (action === "stop") (h.element.querySelector("[data-esp=stop]") as any).onclick();
      if (action === "newer") await h.upload(Promise.resolve(new ArrayBuffer(4)));
      const previous = start.mock.callCount();
      read.resolve(new ArrayBuffer(4)); await pending;
      assert.equal(start.mock.callCount(), previous, action);
    }
    const h = uploadView(); await h.upload(Promise.resolve(new ArrayBuffer(4)));
    assert.equal(h.view.esp.size, 1);
  } finally { start.mock.restore(); }
});

test("P2: disposal disconnects observers and cancels gestures, solder frames and device sessions once", () => {
  const h = uploadView(), calls: string[] = [];
  Object.assign(h.view, { resizeObserver: { disconnect() { calls.push("observer"); } }, cancelGesture() { calls.push("gesture"); }, solderHold: { raf: 11 }, movementFrame: 12, remote: { close() { calls.push("worker"); } } });
  h.view.esp.set("esp", { stop() { calls.push("esp"); } });
  const old = Object.getOwnPropertyDescriptor(globalThis, "cancelAnimationFrame");
  Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: (id: number) => calls.push(`frame:${id}`) });
  try { h.view.dispose(); h.view.dispose(); assert.deepEqual(calls, ["observer", "gesture", "frame:11", "frame:12", "worker", "esp"]); }
  finally { if (old) Object.defineProperty(globalThis, "cancelAnimationFrame", old); else Reflect.deleteProperty(globalThis, "cancelAnimationFrame"); }
});

test("P2: notebook PDF validation rejects HTML, sandboxes verified bytes, and revokes every URL on close", async () => {
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, "document"), elements: Surface[] = [];
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement() { const node = new Surface(); elements.push(node); return node; } } });
  const create = mock.method(URL, "createObjectURL", () => "blob:verified"), revoke = mock.method(URL, "revokeObjectURL", () => {});
  const fetcher = mock.method(globalThis, "fetch", async () => new Response("<html>active</html>", { headers: { "content-type": "text/html" } }));
  const notebook = Object.assign(Object.create(Notebook.prototype), { resources: new AbortController(), urls: [], live: [], disposed: false, remoteAllowed: new Set<string>() });
  try {
    const gated = internal(Notebook.prototype, "block").call(notebook, { type: "pdf", src: "https://example.com/active.html", title: "PDF" });
    await flush(); assert.equal(fetcher.mock.callCount(), 0); assert.match(gated.innerHTML, /example\.com/);
    notebook.remoteAllowed.add("https://example.com/active.html"); notebook.remoteAllowed.add("https://example.com/file");
    const html = internal(Notebook.prototype, "block").call(notebook, { type: "pdf", src: "https://example.com/active.html", title: "PDF" });
    await flush(); assert.equal(create.mock.callCount(), 0); assert.match(html.innerHTML, /iframe sandbox=""/);
    fetcher.mock.mockImplementation(async () => new Response("%PDF-1.7\n%%EOF", { headers: { "content-type": "text/html" } }));
    internal(Notebook.prototype, "block").call(notebook, { type: "pdf", src: "https://example.com/file", title: "PDF" });
    await flush(); assert.equal(create.mock.callCount(), 1);
    notebook.dispose(); notebook.dispose(); assert.equal(revoke.mock.callCount(), 1);
    const pending = deferred<Response>(); fetcher.mock.mockImplementation(() => pending.promise);
    const late = Object.assign(Object.create(Notebook.prototype), { resources: new AbortController(), urls: [], live: [], disposed: false, remoteAllowed: new Set<string>() });
    internal(Notebook.prototype, "block").call(late, { type: "pdf", src: "./late.pdf", title: "PDF" });
    late.dispose(); pending.resolve(new Response("%PDF-1.7\n%%EOF")); await flush(); assert.equal(create.mock.callCount(), 1);
  } finally { create.mock.restore(); revoke.mock.restore(); fetcher.mock.restore(); if (oldDocument) Object.defineProperty(globalThis, "document", oldDocument); else Reflect.deleteProperty(globalThis, "document"); }
});

test("P2: workbench closure revokes the schematic and removes capture state and callbacks", () => {
  const h = workbenchHarness(), bench = new h.Bench(h.root, { def: boardDef, front: "<svg/>" }, counter);
  const calls: string[] = [];
  h.context.URL.revokeObjectURL = (url: string) => calls.push(url);
  bench.schematicUrl = "blob:schematic";
  bench.notebook = { dispose() { calls.push("notebook"); } };
  bench.captureAbort = new AbortController(); const signal = bench.captureAbort.signal;
  bench.captureBar = { remove() { calls.push("bar"); } };
  bench.dispose(); bench.dispose();
  assert.equal(signal.aborted, true); assert.deepEqual(calls, ["notebook", "blob:schematic", "bar"]);
});

test("P2: recording byte/time bounds stop all tracks; close discards callbacks", () => {
  const h = workbenchHarness(), bench = new h.Bench(h.root, { def: boardDef, front: "<svg/>" }, counter);
  let stopped = 0, recorderStopped = 0;
  bench.captureStream = { getTracks: () => [{ stop() { stopped++; } }, { stop() { stopped++; } }] };
  const recorder = { state: "recording", stop() { recorderStopped++; }, onstop() {}, ondataavailable() {} };
  bench.recorder = recorder;
  bench.dispose(); bench.dispose();
  assert.equal(stopped, 2); assert.equal(recorderStopped, 1); assert.equal(recorder.onstop, null); assert.equal(recorder.ondataavailable, null);
  assert.equal(RECORDING_LIMITS.bytes, 67_108_864); assert.equal(RECORDING_LIMITS.milliseconds, 300_000);
  assert.match(source("src/ui/workbench.ts"), /bytes \+ e.data.size > RECORDING_LIMITS.bytes/);
});

test("P2: recorder stops at the byte and time ceilings and keeps only accepted chunks", () => {
  for (const ceiling of ["bytes", "time"]) {
    const h = workbenchHarness(), bench = new h.Bench(h.root, { def: boardDef, front: "<svg/>" }, counter);
    let stopped = 0, deadline!: () => void, recording: any;
    const downloads: Blob[] = [];
    Object.assign(h.context, { Blob, supportsImageExport: () => true, download: (_name: string, blob: Blob) => downloads.push(blob) });
    h.context.window.setTimeout = (callback: () => void, ms: number) => { assert.equal(ms, 300_000); deadline = callback; return 1; };
    h.context.MediaRecorder = class {
      state = "inactive"; ondataavailable?: (event: any) => void; onstop?: () => void;
      constructor() { recording = this; }
      static isTypeSupported() { return true; }
      start() { this.state = "recording"; }
      stop() { this.state = "inactive"; this.onstop?.(); }
    };
    bench.focusedView = () => "analyser"; bench.toast = () => {};
    (h.root.querySelector(".sb-area .sb-waves") as any).captureStream = () => ({ getTracks: () => [{ stop() { stopped++; } }] });
    assert.equal(bench.startRecording(), true);
    recording.ondataavailable({ data: new Blob(["safe"]) });
    if (ceiling === "time") deadline(); else recording.ondataavailable({ data: { size: RECORDING_LIMITS.bytes } });
    assert.equal(stopped, 1); assert.equal(downloads.length, 1); assert.equal(downloads[0].size, 4);
    bench.dispose(); assert.equal(stopped, 1);
  }
});

test("P2: fifty thousand cursor translations retain at most 256 entries and 65,536 characters", () => {
  const original = Map.prototype.set; let cache: Map<string, any> | undefined;
  const probe = mock.method(Map.prototype, "set", function(this: Map<string, any>, key: any, value: any) { if (value?.source === "Cursor {n}") cache = this; return original.call(this, key, value); });
  try {
    for (let n = 0; n < 50_000; n++) t("Cursor {n}", { n });
    assert.ok(cache); assert.ok(cache.size <= 256); assert.ok([...cache.values()].reduce((n, entry) => n + entry.size, 0) <= 65_536);
    assert.ok(!cache.has("Cursor 0")); assert.ok(cache.has("Cursor 49999"));
  } finally { probe.mock.restore(); }
});

test("P2: imports reject before reading and enforce decoded, documentation and SVG budgets", async () => {
  assert.throws(() => assertFileSize({ size: PACKAGE_BYTES + 1 }), /size limit/);
  assert.throws(() => assertDataBudget({ a: "12345", b: "67890" }, { bytes: 8, nodes: 20, depth: 4, text: 6 }), /size limit/);
  assert.throws(() => validateDocs(Array.from({ length: 129 }, (_, i) => ({ id: `p-${i}`, title: "p", blocks: [] }))), /collection limit/);
  assert.throws(() => validateDocs([{ id: "p", title: "x".repeat(4097), blocks: [] }]), /text limit/);
  const largePdf = "data:application/pdf;base64," + "A".repeat(28 * 1024 * 1024 + 4);
  assert.equal(validateDocs([{ id: "pdf", title: "PDF", blocks: [{ type: "pdf", title: "PDF", src: largePdf }] }]).length, 1);
  assert.throws(() => sanitizeSvg("<svg>" + "<g>".repeat(64) + "</g>".repeat(64) + "</svg>"), /depth limit/);
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(new Uint8Array(9)); }, cancel() { cancelled = true; } });
  await assert.rejects(boundedBytes(stream, 8), /size limit/); assert.ok(cancelled);
  const packed = gzipSync(JSON.stringify({ options: { title: "x".repeat(PACKAGE_BYTES) } })).toString("base64");
  await assert.rejects(readEmbedded({ getElementById: () => ({ textContent: packed, getAttribute: () => "application/gzip+base64" }) } as never), /size limit/);
});

test("P3: inspector focus transfers to its close button and returns to the invoking control", () => {
  const h = workbenchHarness(), bench = new h.Bench(h.root, { def: boardDef, front: "<svg/>" }, counter);
  let focused = 0, restored = 0;
  h.context.document.activeElement = { focus() { restored++; } };
  Object.assign(h.context, { icon: () => "", esc: String, loadThree: () => new Promise(() => {}) });
  bench.pinsOf = () => ""; bench.role = () => "";
  const card = h.root.querySelector(".sb-card"); card.hidden = true;
  card.querySelector("[data-close]").focus = () => { focused++; };
  bench.openCard(boardDef.components[0]);
  assert.equal(focused, 1); assert.equal(card.hidden, false);
  bench.closeCard(); assert.equal(restored, 1); assert.equal(card.hidden, true);
  bench.dispose();
});

test("P2: documentation streams stop on overflow, reject Content-Length and abort on timeout", async () => {
  let cancelled = 0, pulls = 0;
  const fetcher = mock.method(globalThis, "fetch", async () => new Response(new ReadableStream({ pull(c) { pulls++; c.enqueue(new Uint8Array(1024 * 1024)); }, cancel() { cancelled++; } })));
  try {
    await assert.rejects(resourceBlob("./huge"), /size limit/); assert.equal(cancelled, 1); assert.ok(pulls <= 34);
    fetcher.mock.mockImplementation(async () => new Response("tiny", { headers: { "content-length": String(RESOURCE_BYTES + 1) } }));
    await assert.rejects(resourceBlob("./declared"), /size limit/);
    let timer!: () => void;
    const clock = mock.method(globalThis, "setTimeout", ((callback: () => void) => { timer = callback; return 1; }) as never);
    fetcher.mock.mockImplementation(async (_url, init) => new Promise<Response>((_ok, fail) => init?.signal?.addEventListener("abort", () => fail(Error("aborted")))));
    try { const pending = resourceBlob("./stalled"); timer(); await assert.rejects(pending, /aborted/); }
    finally { clock.mock.restore(); }
    await assert.rejects(pdfBlob({ size: RESOURCE_BYTES + 1, arrayBuffer() { throw Error("must not read"); } } as never), /size limit/);
  } finally { fetcher.mock.restore(); }
});

test("P2: CSV formula characters and leading controls remain literal spreadsheet cells", () => {
  for (const value of ["=1+1", "+cmd", "-1+2", "@SUM(A1)", "\t=1", "\r\n+1", "  =1", "\u0000test"]) assert.equal(csv([[value]]), `"'${value}"\r\n`);
  assert.equal(csv([["safe", 'a"b', -2]]), '"safe","a""b","-2"\r\n');
});

test("P2: trusted extension carrier cannot be escaped and CLI documents full privileges", () => {
  const text = source("tools/build/build-single.mjs"), raw = '</template><script>attack()</script>日本語';
  assert.match(text, /application\/octet-stream/); assert.match(text, /toString\("base64"\)/); assert.match(text, /full page privileges/);
  assert.match(source("tools/cli/package_project.py"), /trusted executable HTML only; runs with full page privileges/);
  const payload = Buffer.from(raw, "utf8").toString("base64"); assert.ok(!payload.includes("<")); assert.equal(new TextDecoder().decode(Uint8Array.from(atob(payload), c => c.charCodeAt(0))), raw);
  assert.match(text, /!a\["legacy-api"\]/);
});

test("P2: single-file CLI keeps trusted snippets inert in the carrier and preserves the legacy editor path", () => {
  const snippet = '</template><script>globalThis.extensionRan = true</script>日本語';
  for (const [legacy, boardless] of [[false, false], [true, false], [false, true], [true, true]]) {
    let output = "", entry = "", boardReads = 0;
    const context: Record<string, any> = {
      dirname, join, resolve, fileURLToPath: () => resolve("tools/build/build-single.mjs"), gzipSync, Buffer, normalizeProject,
      parseArgs: (options: any) => parseArgs({ ...options, args: ["--project", "project.json", "--extension", "extension.html", ...(legacy ? ["--legacy-api"] : [])] }),
      existsSync: () => true,
      readFileSync(path: string) {
        if (path.endsWith("project.json")) return JSON.stringify(boardless
          ? { format: counter.format, formatVersion: counter.formatVersion, name: "Breadboard", circuit: emptyCircuit() }
          : counter);
        if (path.endsWith("extension.html")) return snippet;
        if (path.endsWith("board.json")) { boardReads++; return JSON.stringify(boardDef); }
        if (path.endsWith("app.css")) return "svg{display:block}";
        if (path.endsWith("icon.svg") || path.endsWith(".svg")) return "<svg/>";
        if (path.endsWith("app.js")) return "globalThis.applicationLoaded = true";
        if (path.endsWith("index.html") || path.endsWith("viewer.html")) entry = path;
        return '<html><head><title>Test</title><link rel="stylesheet" href="./app.css"></head><body><script src="./app.js"></script></body></html>';
      },
      writeFileSync(_path: string, html: string) { output = html; },
      console: { log() {} }, process: { exit() { throw Error("unexpected exit"); } },
    };
    const code = source("tools/build/build-single.mjs").replace(/^import[^\n]+\n/gm, "").replaceAll("import.meta.url", JSON.stringify("file:///workspace/tools/build/build-single.mjs"));
    runInNewContext(code, context);
    assert.ok(!output.includes(snippet)); assert.ok(!output.includes("</template>"));
    const carrier = output.match(/id="siliconbench-extension">([^<]+)<\/script>/)![1];
    assert.equal(Buffer.from(carrier, "base64").toString("utf8"), snippet);
    assert.ok(legacy ? entry.includes("dist-single") : entry.includes("dist-viewer"));
    const packed = output.match(/id="siliconbench-data">([^<]+)<\/script>/)![1];
    const data = JSON.parse(gunzipSync(Buffer.from(packed, "base64")).toString());
    assert.equal(boardReads, boardless ? 0 : 1);
    assert.equal(Object.hasOwn(data, "board"), !boardless);
    assert.equal(normalizeProject(data.project).board, boardless ? undefined : counter.board);
    if (!legacy) {
      const css = output.match(/id="siliconbench-css" type="application\/gzip\+base64">([^<]+)/)![1];
      assert.equal(gunzipSync(Buffer.from(css, "base64")).toString(), "svg{display:block}");
    }
    assert.equal(data.options.legacyApi, legacy); assert.equal(data.options.mainThread, legacy); assert.equal(data.options.viewer, legacy ? undefined : true);
  }
});

test("P2: all CI actions use full commit hashes", () => {
  for (const path of [".github/workflows/ci.yml", ".github/workflows/desktop.yml", ".github/workflows/execution.yml"]) for (const [, action] of source(path).matchAll(/uses:\s*(\S+)/g)) assert.match(action, /@[a-f0-9]{40}$/);
});

test("P2: routes stay lazy and model previews skip hidden/zero-size rendering and reduced-motion rotation", () => {
  const main = source("src/main.ts"), preview = source("src/ui/import-page.ts");
  for (const route of ["workbench", "import-page", "library", "hdl-editor"]) assert.match(main, new RegExp(`import\\("\\./ui/${route}\\.ts"\\)`));
  assert.doesNotMatch(main, /^import \{.*(?:Workbench|editHdl|buildLibrary|PcbView).*from/gm);
  assert.match(preview, /document.hidden \|\| !w \|\| !hh/); assert.match(preview, /w !== width \|\| hh !== height/); assert.match(preview, /!reduced.matches/);
  assert.match(source("src/ui/models3d.ts"), /auto && !matchMedia\("\(prefers-reduced-motion: reduce\)"\).matches/);
});

test("P2: paused workers retain failure timing but do not build or post unchanged snapshots", () => {
  let timer!: () => void, posts = 0, packets = 0, advances = 0, changed = false;
  const context: Record<string, any> = { performance: { now: () => 0 }, setTimeout(fn: () => void) { timer = fn; }, self: { postMessage() { posts++; } },
    CircuitRuntime: class { configure() {} update() {} reset() {} advance() { advances++; return changed; } packet() { packets++; return { value: 1 }; } takeSamples() { return []; } } };
  const code = stripTypeScriptTypes(source("src/circuit/circuit.worker.ts")).replace(/^import[\s\S]*?;\s*/gm, "");
  runInNewContext(code, context); context.self.onmessage({ data: { type: "configure", revision: 1 } });
  for (let n = 0; n < 100; n++) timer();
  assert.equal(advances, 100); assert.equal(packets, 1); assert.equal(posts, 1);
  changed = true; timer(); assert.equal(packets, 2); assert.equal(posts, 1);
  const runtime = new CircuitRuntime(); runtime.configure(emptyCircuit()); assert.equal(runtime.advance(16), false);
});

test("P2: missing compression APIs fail with actionable WebView baseline instructions", () => {
  for (const kind of ["CompressionStream", "DecompressionStream"] as const) {
    const old = Object.getOwnPropertyDescriptor(globalThis, kind);
    Object.defineProperty(globalThis, kind, { configurable: true, value: undefined });
    try { assert.throws(() => compressionFeature(kind, "gzip"), /WKWebView.*WebKitGTK/); }
    finally { if (old) Object.defineProperty(globalThis, kind, old); }
  }
  assert.ok(compressionFeature("DecompressionStream", "deflate-raw"));
});

test("P2: formed lead span preserves breadboard electrical connectivity through viewer projection", () => {
  const doc = { ...emptyCircuit(), parts: [{ id: "bb", type: "breadboard-half", x: 0, y: 0 }, { id: "r", type: "resistor", x: 2, y: 4, leadSpan: 1 }] };
  const before = readCircuit(doc), projected = viewerProject({ ...counter, circuit: before }).circuit;
  const after = readCircuit(projected);
  assert.equal(after.parts.find(p => p.id === "r")?.leadSpan, 1);
  const a = buildNets(before), b = buildNets(after), keys = before.parts.flatMap(p => (CATALOG.find(d => d.type === p.type)?.pins ?? []).map(pin => `${p.id}:${pin.id}`));
  assert.equal(before.parts.length, 2);
  assert.equal(a.seated.get("r:1"), "bb:a1"); assert.equal(a.seated.get("r:2"), "bb:a2");
  assert.equal(b.seated.get("r:1"), "bb:a1"); assert.equal(b.seated.get("r:2"), "bb:a2");
  for (const x of keys) for (const y of keys) assert.equal(a.net(x) === a.net(y), b.net(x) === b.net(y));
  assert.throws(() => viewerProject({ ...counter, circuit: { ...doc, parts: [{ ...doc.parts[1], leadSpan: NaN }] } }), /lead span/);
});

test("P2: open generations invalidate older opens and home navigation", async () => {
  const generations = new Generations(), read = deferred<string>(), first = generations.next(); let mounted = "";
  const pending = read.promise.then(value => { if (generations.current(first)) mounted = value; });
  const second = generations.next(); mounted = "second"; read.resolve("first"); await pending; assert.equal(mounted, "second");
  generations.next(); assert.equal(generations.current(second), false);
  const main = source("src/main.ts"); assert.ok((main.match(/opens.current\(generation\)/g) ?? []).length >= 6);
});

test("P2/P3: keyboard resize values, canvas textual equivalents and dialog focus are available in both languages", () => {
  assert.equal(paneRatio("Home", .5), .1); assert.equal(paneRatio("End", .5), .9); assert.equal(paneRatio("ArrowRight", .5), .55); assert.equal(paneRatio("Escape", .5), null);
  const workbench = source("src/ui/workbench.ts"), circuit = source("src/ui/circuit-view.ts"), pcb = source("src/ui/pcb-view/view.ts");
  for (const attr of ["aria-valuemin", "aria-valuemax", "aria-valuenow", "tabindex"]) assert.ok(workbench.includes(attr));
  assert.equal((circuit.match(/data-circuit-text><\/div>/g) ?? []).length, 2);
  assert.match(circuit, /data-text-part/); assert.match(circuit, /data-text-pin/); assert.match(circuit, /data-text-state/);
  assert.match(pcb, /key==="Enter"\)this.select\(\[this.cx,this.cy\]\)/); assert.match(pcb, /this.selectCopper\(primitive\)/);
  assert.match(source("src/ui/designer/dialog.ts"), /aria-labelledby", "cv-design-title/);
  assert.match(workbench, /inspectorReturn\?\.focus\(\)/); assert.match(workbench, /\$\(card, "\[data-close\]"\).focus\(\)/);
  const language = getLang(); try { setLang("pt"); for (const text of ["Resize panes", "Recording limit reached", "Circuit canvas", "Parts, pins and connections", "Select part", "Keyboard cursor", "Input exceeds the collection limit", "Documentation exceeds the text limit", "Board artwork exceeds the depth limit", "Invalid lead span"]) assert.notEqual(t(text), text); assert.equal(t("Resize panes"), "Redimensionar painéis"); } finally { setLang(language); }
});

test("P2: circuit text buttons select parts and pins while live state updates preserve their nodes", () => {
  const container: any = new Surface(), controls = new Map<string, any>();
  container.querySelectorAll = (selector: string) => {
    const attribute = selector.slice(1, -1);
    const matches = [...container.innerHTML.matchAll(new RegExp(`${attribute}="([^"]+)"`, "g"))];
    return matches.map((match: any) => {
      const key = attribute + match[1];
      if (!controls.has(key)) controls.set(key, { dataset: { [attribute.slice(5).replace(/-([a-z])/g, (_m: string, c: string) => c.toUpperCase())]: match[1] }, textContent: "" });
      return controls.get(key);
    });
  };
  const doc = { ...emptyCircuit(), parts: [{ id: "r", type: "resistor", x: 0, y: 0 }, { id: "d", type: "led", x: 5, y: 0 }], wires: [{ id: "w", a: "r:2", b: "d:A" }] };
  const view = Object.assign(Object.create(CircuitView.prototype), { doc, extra: [], nets: buildNets(doc), mounted: true, hoverKey: "", root: { offsetParent: {}, querySelector: (selector: string) => selector === "[data-circuit-text]" ? container : null, querySelectorAll: (selector: string) => container.querySelectorAll(selector) }, world: { querySelectorAll: () => [] }, render() {}, simulate() {}, paintElectrical() {}, status() {}, highlightNet(key: string) { this.hoverKey = key; } });
  internal(CircuitView.prototype, "renderText").call(view);
  assert.match(container.innerHTML, /w: r:2 → d:A/);
  controls.get("data-text-partr").onclick(); assert.equal(view.selected, "r");
  controls.get("data-text-pinr:2").onclick(); assert.equal(view.hoverKey, "r:2");
  container.querySelectorAll("[data-text-state]");
  const node = controls.get("data-text-stater:2");
  internal(CircuitView.prototype, "paintState").call(view, { level: () => 1, voltage: () => 5 });
  assert.match(node.textContent, /1; 5 V/);
  internal(CircuitView.prototype, "renderText").call(view); assert.equal(controls.get("data-text-stater:2"), node);
});

test("P3: unreachable MCU path, declaration-only exports and redundant suppression are removed", () => {
  assert.doesNotMatch(source("src/ui/circuit-view.ts"), /workerRequired|runMcus|new AvrUno|circuitHolder/);
  for (const [file, symbol] of [["src/ui/library.ts", "libraryHolder"], ["src/ui/i18n.ts", "onLang"], ["src/ui/pcb-view/geometry.ts", "pathFromPrimitive"], ["src/ui/yosys-loader.ts", "YOSYS_URL"], ["src/core/netlist.ts", "eslint-disable-next-line"]]) assert.ok(!source(file).includes(symbol));
  assert.match(source("src/ui/instruments/panel.ts"), /runsFirmware\(partDef\(p.type\)\?\.role\)/);
});
