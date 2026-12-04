import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { Worker as ThreadWorker } from "node:worker_threads";
import { synthesize, validateSources, type SynthBackend } from "../../src/core/synth.ts";
import { normalizeProject, type ProjectPackage } from "../../src/core/project.ts";
import type { BoardDef, BoardPackage } from "../../src/core/board.ts";
import { Engine } from "../../src/engine/engine.ts";
import { buildViewer } from "../../src/ui/viewer-export.ts";
import { diagnostic } from "../../src/ui/diagnostics.ts";
import { getLang, setLang, t } from "../../src/ui/i18n.ts";
import { loadYosys, YOSYS_CONFIRM, YOSYS_ASSETS } from "../../src/ui/yosys-loader.ts";

const sources = [{ name: "top.sv", text: "module top(input clk, output reg [3:0] count = 0); always @(posedge clk) count <= count + 1'b1; endmodule" }];
const netlist = "module top(input clk, output reg [3:0] count); initial count = 4'd0; always @(posedge clk) count <= count + 4'd1; endmodule";
const project: ProjectPackage = { format: "siliconbench-project", formatVersion: 1, name: "counter", board: "c5g", top: "top", clockHz: 1000,
  sources, netlist, constraints: { name: "pins.qsf", text: "set_location_assignment PIN_R20 -to clk\nset_location_assignment PIN_F7 -to count[0]" } };

test("synthesis uses expression output and preserves ordered sources and its log", async () => {
  const files = [{ name: "helper.v", text: "module helper; endmodule" }, ...sources];
  const backend: SynthBackend = { async run(args, input) {
    assert.deepEqual(args.slice(0, 5), ["-q", "-l", "synth.log", "-p", "read_verilog -sv helper.v top.sv; hierarchy -top top; proc; flatten; opt -full; memory; opt; write_verilog -noattr out.v"]);
    assert.doesNotMatch(args.join(" "), /-noexpr/);
    assert.deepEqual(Object.entries(input), files.map(f => [f.name, f.text]));
    return { "out.v": netlist, "synth.log": "synthesis complete" };
  } };
  assert.deepEqual(await synthesize(files, "top", backend), { netlist, log: "synthesis complete" });
});

test("unsafe filenames, invalid sources, budgets and invalid tops fail before the backend", async () => {
  const backend: SynthBackend = { async run() { assert.fail("invalid inputs reached backend"); } };
  for (const name of ["../top.v", "-top.v", "top.v;help", "top v.v", "a\\b.v", "a/b.v", "top.v\nhelp", "top.v\"", "top.vhd", "out.v", "a".repeat(130) + ".v"])
    await assert.rejects(synthesize([{ name, text: "" }], "top", backend));
  for (const top of ["", "top;help", "1top", "top\nhelp", "top other", "a".repeat(129)])
    await assert.rejects(synthesize(sources, top, backend), /identifier/);
  for (const value of [null, {}, [], Array(1), [{ name: "top.v" }], [null], Array.from({ length: 33 }, (_, i) => ({ name: `s${i}.v`, text: "" })),
    [{ name: "top.v", text: "" }, { name: "TOP.V", text: "" }], [{ name: "top.v", text: "é".repeat(524289) }],
    Array.from({ length: 5 }, (_, i) => ({ name: `s${i}.v`, text: " ".repeat(1024 * 1024) }))])
    assert.throws(() => validateSources(value));
  assert.deepEqual(validateSources([{ name: "a-b.sv", text: "" }]), [{ name: "a-b.sv", text: "" }]);
});

test("synthesis reports stderr, missing output and named residual Yosys cells", async () => {
  await assert.rejects(synthesize(sources, "top", { async run() { throw Object.assign(new Error("Exited with status 1"), { stderr: "top.sv:1: ERROR: syntax error" }); } }), /Yosys synthesis failed: Exited with status 1\ntop.sv:1: ERROR: syntax error/);
  await assert.rejects(synthesize(sources, "top", { async run() { return { "synth.log": "no output" }; } }), /did not produce out.v: no output/);
  for (const cell of ["\\$dff #(", "\\$memrd \\memory (", "\\$alu alu ("])
    await assert.rejects(synthesize(sources, "top", { async run() { return { "out.v": `module top;\n  ${cell}\n); endmodule` }; } }), /Model limit: Yosys cell \$(dff|memrd|alu) is not supported/);
  const result = await synthesize(sources, "top", { async run() { return { "out.v": "// \\$dff #(\nmodule top; wire \\$named ; endmodule" }; } });
  assert.equal(result.log, "");
});

test("sources round-trip through project packages and are omitted from HTML viewers", async () => {
  const pkg = normalizeProject(JSON.parse(JSON.stringify(project)));
  assert.deepEqual(pkg.sources, sources);
  assert.equal(normalizeProject({ ...project, sources: undefined }).sources, undefined);
  assert.throws(() => normalizeProject({ ...project, sources: [{ name: "../bad.v", text: "" }] }), /Invalid source/);
  assert.throws(() => normalizeProject({ ...project, sources: "bad" }), /Sources must/);
  const board = { def: { id: "c5g" }, front: "<svg/>" } as BoardPackage;
  const html = await buildViewer('<script type="application/gzip+base64" id="siliconbench-data"></script>', board, pkg);
  const packed = /id="siliconbench-data">([^<]+)/.exec(html)![1];
  assert.equal(JSON.parse(gunzipSync(Buffer.from(packed, "base64")).toString()).project.sources, undefined);
});

test("new interface and diagnostic strings have Brazilian Portuguese translations", () => {
  const lang = getLang();
  try {
    setLang("pt");
    for (const text of ["Write Verilog", "Edit HDL", "Compile and simulate", YOSYS_CONFIRM, "Loading Yosys", "Add source", "Synthesis log"])
      assert.notEqual(t(text), text);
    assert.match(diagnostic("Invalid source filename: ../top.v"), /inválido: \.\.\/top.v/);
    assert.match(diagnostic("Model limit: Yosys cell $dff is not supported"), /Limite do modelo.*\$dff/);
    assert.match(diagnostic("Yosys synthesis failed: top.sv:1: syntax error"), /Falha na síntese.*top.sv:1: syntax error/);
  } finally { setLang(lang); }
});

test("loader asks before creating a worker and relays progress, output and stderr", async () => {
  const keys = ["confirm", "Worker", "localStorage", "fetch", "crypto"] as const;
  const old = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  const values = new Map<string, string>();
  let accepted = false, created = 0, requests = 0;
  let instance: FakeWorker | undefined;
  class FakeWorker {
    onmessage?: (event: { data: unknown }) => void;
    onerror?: (event: unknown) => void;
    constructor(_url: string, options: WorkerOptions) { instance = this; created++; assert.equal(options.type, "module"); }
    postMessage(data: { blobs: Record<string, Blob> }) {
      requests++; assert.deepEqual(Object.keys(data.blobs), Object.keys(YOSYS_ASSETS));
      queueMicrotask(() => {
        this.onmessage?.({ data: { progress: { phase: "running" } } });
        this.onmessage?.({ data: requests === 1 ? { output: { "out.v": netlist, "synth.log": "ok" } } : { error: "exit 1", stderr: "ERROR: bad HDL" } });
      });
    }
    terminate() {}
  }
  try {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) } });
    Object.defineProperty(globalThis, "confirm", { configurable: true, value: (text: string) => { assert.equal(text, t(YOSYS_CONFIRM)); return accepted; } });
    Object.defineProperty(globalThis, "Worker", { configurable: true, value: FakeWorker });
    let assetIndex = 0;
    Object.defineProperty(globalThis, "fetch", { configurable: true, value: async () => new Response(new Uint8Array(Object.values(YOSYS_ASSETS)[assetIndex++ % 6][0])) });
    Object.defineProperty(globalThis, "crypto", { configurable: true, value: { subtle: { digest: async () => Uint8Array.from(Object.values(YOSYS_ASSETS)[(assetIndex - 1) % 6][1].match(/../g)!, x => parseInt(x, 16)).buffer } } });
    await assert.rejects(loadYosys(() => {}), /cancelled/);
    assert.equal(created, 0);
    accepted = true;
    const events: unknown[] = [];
    const backend = await loadYosys(event => events.push(event));
    assert.equal(created, 0);
    assert.equal((await synthesize(sources, "top", backend)).netlist, netlist);
    assert.ok(events.some((event: any) => event.phase === "download"));
    assert.ok(events.some((event: any) => event.phase === "running"));
    accepted = false;
    const cached = await loadYosys(() => {});
    await assert.rejects(synthesize(sources, "top", cached), /ERROR: bad HDL/);
    assert.equal(created, 2);
  } finally {
    instance?.onerror?.({ preventDefault() {}, message: "test worker closed" });
    keys.forEach((key, i) => { if (old[i]) Object.defineProperty(globalThis, key, old[i]!); else Reflect.deleteProperty(globalThis, key); });
  }
});

test("YoWASP synthesises a counter that simulates on C5G", { skip: !process.env.SB_YOWASP, timeout: 120000 }, async () => {
  const folder = process.env.SB_YOWASP!;
  const metadata = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  assert.equal(metadata.version, "0.70.1258");

  // Execute the loader's actual blob worker in a thread, substituting only the
  // CDN URL with the installed package. No network or generated files are needed.
  const threads: ThreadWorker[] = [];
  class BrowserWorker {
    onmessage?: (event: { data: unknown }) => void;
    onerror?: (event: { message: string; preventDefault(): void }) => void;
    ready: Promise<ThreadWorker>;
    constructor(url: string) {
      this.ready = fetch(url).then(r => r.text()).then(script => {
        const thread = new ThreadWorker(`const { parentPort } = require('node:worker_threads');
          const nativeFetch = globalThis.fetch;
          globalThis.postMessage = data => parentPort.postMessage(data);
          parentPort.on('message', data => globalThis.onmessage({data}));\n${script.replace('url => import(url)', "async url => import('data:text/javascript;base64,' + Buffer.from(await (await nativeFetch(url)).text()).toString('base64'))")}`, { eval: true });
        threads.push(thread);
        thread.on("message", data => this.onmessage?.({ data }));
        thread.on("error", error => this.onerror?.({ message: error.message, preventDefault() {} }));
        return thread;
      });
    }
    postMessage(data: object) { void this.ready.then(thread => thread.postMessage(data)); }
    terminate() { void this.ready.then(thread => thread.terminate()); }
  }
  const keys = ["Worker", "confirm", "fetch"] as const;
  const nativeFetch = globalThis.fetch;
  const old = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  try {
    Object.defineProperty(globalThis, "fetch", { configurable: true, value: (url: string) => url.startsWith("blob:") ? nativeFetch(url) : Promise.resolve(new Response(readFileSync(join(folder, "gen", url.split("/").pop()!)))) });
    Object.defineProperty(globalThis, "Worker", { configurable: true, value: BrowserWorker });
    Object.defineProperty(globalThis, "confirm", { configurable: true, value: () => true });
    const events: string[] = [];
    const backend = await loadYosys(event => events.push(event.phase));
    const result = await synthesize(sources, "top", backend);
    assert.ok(events.includes("download"));
    assert.ok(events.includes("running"));
    const board = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "public", "boards", "c5g", "board.json"), "utf8")) as BoardDef;
    const engine = new Engine(board, { ...project, netlist: result.netlist });
    assert.equal(engine.info.clockPort, "clk");
    assert.equal(Number(engine.sim.read("count")), 0);
    engine.run(5);
    assert.equal(Number(engine.sim.read("count")), 5);
    assert.equal(engine.lit()["ledr:0:0"], true);
    engine.run(12);
    assert.equal(Number(engine.sim.read("count")), 1);
    await assert.rejects(synthesize([{ name: "bad.v", text: "module top( broken" }], "top", backend), /Yosys synthesis failed:.*\n[\s\S]*ERROR:/);
  } finally {
    await Promise.all(threads.map(thread => thread.terminate()));
    keys.forEach((key, i) => { if (old[i]) Object.defineProperty(globalThis, key, old[i]!); else Reflect.deleteProperty(globalThis, key); });
  }
});
