import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";
import { runInNewContext } from "node:vm";
import { detectBoardview, parseBoardview } from "../../src/importers/boardview.ts";
import { importerFor } from "../../src/importers/index.ts";
import { pcbToBoard } from "../../src/core/pcb-package.ts";
import { validateBoard } from "../../src/core/board.ts";
import { isPcbOnly, normalizeProject, PROJECT_FORMAT, PROJECT_FORMAT_VERSION } from "../../src/core/project.ts";
import type { PcbDocument } from "../../src/core/pcb.ts";

const fixture = (name: string) => readFileSync(join("tests", "fixtures", "boardview", name));
const buffer = (bytes: Uint8Array) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
const pins = (d: PcbDocument) => Object.fromEntries(d.pads.map(p => [`${p.part ?? "TP"}.${p.number}`, { at: p.at.map(n => +n.toFixed(3)), layers: p.layers.join("+"), net: p.net ?? null }]));
const near = (a: number[], b: number[]) => assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6, `${a} != ${b}`);

const reference = {
  "R1.1": { at: [2.54, 2.54], layers: "F.Cu", net: "VCC" },
  "R1.2": { at: [5.08, 2.54], layers: "F.Cu", net: "LED_A" },
  "TP.7": { at: [7.62, 7.62], layers: "B.Cu", net: "LED_A" }
};

test("boardview BRD gives every pin its position, side and net, with nets from nails and through-hole parts on both sides", () => {
  const d = parseBoardview(fixture("testlink.brd"), "testlink.brd");
  assert.equal(d.yAxis, "up");
  assert.deepEqual(d.parts.map(p => [p.ref, p.side, p.pins.length]), [["R1", "top", 2], ["D1", "bottom", 2], ["J1", "top", 2]]);
  const p = pins(d);
  assert.deepEqual({ "R1.1": p["R1.1"], "R1.2": p["R1.2"], "TP.7": p["TP.7"] }, reference);
  assert.deepEqual(p["D1.1"], { at: [7.62, 7.62], layers: "B.Cu", net: "LED_A" });
  assert.deepEqual(p["J1.1"], { at: [12.7, 12.7], layers: "F.Cu+B.Cu", net: "VCC" });
  assert.equal(p["J1.2"].net, null);
  assert.deepEqual(d.outline, [[[0, 0], [25.4, 0], [25.4, 15.24], [0, 15.24], [0, 0]]]);
  assert.deepEqual(Object.keys(d.nets).sort(), ["GND", "LED_A", "VCC"]);
  assert.equal(d.nets.LED_A.length, 3);
  assert.match(d.warnings[0], /^Model limit: BRD boardview/);
});

test("boardview BRD files with the Test_Link byte encoding decode to the same board", () => {
  const plain = fixture("testlink.brd");
  const encoded = plain.map(c => c === 10 || c === 13 || c === 0 ? c : ((~c & 0xff) >> 2 | (~c & 0xff) << 6) & 0xff);
  assert.deepEqual([...encoded.subarray(0, 4)], [0x23, 0xe2, 0x63, 0x28]);
  assert.equal(detectBoardview(encoded), "brd");
  assert.deepEqual(pins(parseBoardview(encoded, "x.brd")), pins(parseBoardview(plain, "x.brd")));
});

test("boardview BRD2 maps pins to parts by start index and unflips bottom and through-hole pins", () => {
  const d = parseBoardview(fixture("brd2.brd"), "brd2.brd");
  assert.deepEqual(d.parts.map(p => [p.ref, p.side]), [["R1", "top"], ["D1", "bottom"], ["J1", "top"]]);
  const p = pins(d);
  assert.deepEqual(p["R1.1"], reference["R1.1"]);
  assert.deepEqual(p["D1.2"], { at: [10.16, 7.62], layers: "B.Cu", net: "GND" });
  assert.deepEqual(p["J1.1"], { at: [12.7, 12.7], layers: "F.Cu+B.Cu", net: "VCC" });
  assert.equal(p["J1.2"].net, null);
  assert.deepEqual(p["TP.7"], reference["TP.7"]);
  assert.throws(() => parseBoardview(Buffer.from(fixture("brd2.brd").toString().replace("PINS: 6", "PINS: 7")), "x.brd"), /PINS count/);
});

test("boardview BVR, BDV and CAD place the same pins with named pin numbers", () => {
  for (const name of ["sample.bvr", "plain.bdv", "sample.cad"]) {
    const d = parseBoardview(fixture(name), name), p = pins(d);
    assert.deepEqual(d.parts.map(part => [part.ref, part.side]), [["R1", "top"], ["D1", "bottom"]], name);
    assert.deepEqual({ "R1.1": p["R1.1"], "R1.2": p["R1.2"] }, { "R1.1": reference["R1.1"], "R1.2": reference["R1.2"] }, name);
    assert.deepEqual(p["D1.A"], { at: [7.62, 7.62], layers: "B.Cu", net: "LED_A" }, name);
    assert.deepEqual(p["D1.K"], { at: [10.16, 7.62], layers: "B.Cu", net: "GND" }, name);
    assert.equal(d.nets.LED_A.length, 3, name);
    assert.equal(d.warnings.length, 1, name);
  }
  const cad = parseBoardview(fixture("sample.cad"), "sample.cad");
  near(cad.outline[0][0], [1.29, 1.29]);
  near(cad.outline[0][2], [11.41, 8.87]);
});

test("boardview BDV files with the rolling key encoding decode to the same board", () => {
  const plain = Buffer.from(fixture("plain.bdv").toString("latin1").replace(/\n/g, "\r\n"), "latin1");
  const encoded = new Uint8Array(plain.length);
  let key = 0xa0;
  for (let i = 0; i < plain.length; i++) {
    const c = plain[i];
    if (c === 13 && plain[i + 1] === 10) key++;
    encoded[i] = c === 13 || c === 10 || c === 0 ? c : (key - c) & 0xff;
    if (key > 285) key = 159;
  }
  assert.ok(!Buffer.from(encoded).toString("latin1").includes("<<pins.asc>>"));
  assert.equal(detectBoardview(encoded), "bdv");
  assert.deepEqual(pins(parseBoardview(buffer(encoded), "x.bdv")), pins(parseBoardview(plain, "x.bdv")));
});

test("boardview BVR3 reads part origins, pin radii, pin names, outline segments and unconnected nets", () => {
  const d = parseBoardview(fixture("format3.bvr"), "format3.bvr");
  assert.deepEqual(d.parts.map(p => [p.ref, p.side]), [["U1", "top"], ["J1", "top"]]);
  const u1 = d.pads.find(p => p.part === "U1" && p.number === "1")!;
  near(u1.at, [11.43, 7.62]);
  assert.equal(+u1.size[0].toFixed(3), 0.508);
  assert.deepEqual(u1.attributes, { name: "A1" });
  assert.deepEqual(pins(d)["J1.1"].layers, "F.Cu+B.Cu");
  assert.equal(pins(d)["J1.2"].net, null);
  assert.equal(d.outline.length, 1);
  assert.equal(d.outline[0].length, 5);
});

test("boardview import refuses encrypted .fz, unknown content and inconsistent records, and .brd still opens Eagle boards", async () => {
  assert.throws(() => parseBoardview(fixture("testlink.brd"), "board.fz"), /Encrypted \.fz/);
  await assert.rejects(importerFor("board.FZ")!.import({ name: "board.FZ", data: buffer(Buffer.from([1, 2, 3, 4, 5])) }), /Encrypted \.fz/);
  assert.throws(() => parseBoardview(Buffer.from("hello world"), "x.bvr"), /Not a supported boardview/);
  assert.throws(() => parseBoardview(Buffer.from(fixture("testlink.brd").toString().replace("4 3 6 1", "4 3 5 1")), "x.brd"), /exceed/);
  assert.throws(() => parseBoardview(Buffer.from(fixture("testlink.brd").toString().replace("500 500 4 3 VCC", "500 500 4 9 VCC")), "x.brd"), /missing part/);
  assert.throws(() => parseBoardview(Buffer.from(fixture("sample.cad").toString().replace("C_PIN D1-K", "C_PIN Q9-K")), "x.cad"), /missing part/);
  for (const name of ["a.brd", "a.bvr", "a.cad", "a.bdv", "a.fz"]) assert.equal(importerFor(name)?.id, "boardview");
  const brd = await importerFor("view.brd")!.import({ name: "view.brd", data: buffer(fixture("testlink.brd")) });
  assert.equal(brd.kind, "pcb-document");
  const eagle = '<eagle><drawing><board><plain><wire x1="0" y1="0" x2="10" y2="0" width="0" layer="20"/></plain><libraries><library name="L"><packages><package name="P"><smd name="1" x="0" y="0" dx="1" dy="1" layer="1"/></package></packages></library></libraries><elements><element name="U9" value="X" library="L" package="P" x="5" y="5"/></elements><signals/></board></drawing></eagle>';
  const result = await importerFor("eagle.brd")!.import({ name: "eagle.brd", data: buffer(Buffer.from(eagle)) });
  assert.equal(result.kind, "pcb-document");
  if (result.kind === "pcb-document") assert.deepEqual(result.document.parts.map(p => p.ref), ["U9"]);
});

test("boardview documents become valid board packages and netlist-less projects only when they come from a boardview", () => {
  const board = pcbToBoard(parseBoardview(fixture("testlink.brd"), "testlink.brd"));
  assert.deepEqual(validateBoard(board.def).filter(e => e !== "clock.pin is not set"), []);
  assert.equal(board.pcbDocument?.pads.length, 7);
  const base = { format: PROJECT_FORMAT, formatVersion: PROJECT_FORMAT_VERSION, name: "Inspection", board: board.def.id, clockHz: 1000 };
  assert.throws(() => normalizeProject(base), /no netlist/);
  assert.throws(() => normalizeProject({ ...base, origin: "gerber" }), /origin/);
  const project = normalizeProject({ ...base, origin: "boardview" });
  assert.equal(isPcbOnly(project), true);
  assert.equal(isPcbOnly(normalizeProject({ ...base, origin: "boardview", netlist: "module top; endmodule", constraints: { name: "p.pcf", text: "" } })), false);
  assert.throws(() => normalizeProject({ ...base, origin: "boardview", constraints: { name: "p.pcf" } }), /constraints/);
});

test("single-file CLI builds a boardview inspection page that opens in the PCB view", () => {
  const run = (args: string[]) => {
    let output = "";
    const context: Record<string, unknown> = {
      basename, dirname, join, resolve, fileURLToPath: () => resolve("tools/build/build-single.mjs"), gzipSync, Buffer, normalizeProject, PROJECT_FORMAT, PROJECT_FORMAT_VERSION, parseBoardview, pcbToBoard,
      parseArgs: (options: Parameters<typeof parseArgs>[0]) => parseArgs({ ...options, args }),
      existsSync: () => true,
      readFileSync(path: string, encoding?: string) {
        if (path.endsWith(".brd")) return fixture("testlink.brd");
        if (path.endsWith("project.json")) return JSON.stringify({ format: PROJECT_FORMAT, formatVersion: PROJECT_FORMAT_VERSION, name: "Docs only", docs: [] });
        if (path.endsWith("app.js")) return "globalThis.applicationLoaded = true";
        if (path.endsWith("NOTICES.txt")) return "NOTICES";
        if (path.endsWith(".svg")) return "<svg/>";
        if (path.endsWith("app.css")) return "";
        return encoding ? '<html><head><title>Test</title><link rel="stylesheet" href="./app.css"></head><body><script src="./app.js"></script></body></html>' : "";
      },
      writeFileSync(_path: string, html: string) { output = html; },
      console: { log() {} }, process: { exit() { throw Error("unexpected exit"); } }
    };
    const code = readFileSync("tools/build/build-single.mjs", "utf8").replace(/^import[^\n]+\n/gm, "").replaceAll("import.meta.url", JSON.stringify("file:///workspace/tools/build/build-single.mjs"));
    runInNewContext(code, context);
    assert.match(output, /<script type="text\/plain" id="siliconbench-notices">\nNOTICES<\/script>/);
    return JSON.parse(gunzipSync(Buffer.from(output.match(/id="siliconbench-data">([^<]+)<\/script>/)![1], "base64")).toString());
  };
  const data = run(["--boardview", "My Board.brd", "--pcb-view"]);
  assert.equal(data.board.def.id, "boardview-my-board");
  assert.equal(data.board.pcbDocument.pads.length, 7);
  assert.deepEqual({ ...data.project }, { format: PROJECT_FORMAT, formatVersion: PROJECT_FORMAT_VERSION, name: "My Board", board: "boardview-my-board", origin: "boardview", clockHz: 1000 });
  assert.equal(isPcbOnly(normalizeProject(data.project)), true);
  assert.deepEqual(data.options.layout, { layout: "1", views: ["pcb"], focus: 0, maximised: null });
  assert.equal(data.options.viewer, true);
  const withProject = run(["--project", "project.json", "--boardview", "x.brd"]);
  assert.equal(withProject.project.name, "Docs only");
  assert.equal(withProject.project.board, "boardview-x");
  assert.equal(withProject.options.layout, undefined);
  assert.throws(() => run(["--boardview", "x.brd", "--board", "c5g"]), /replaces/);
  assert.throws(() => run(["--boardview", "x.brd", "--legacy-api"]), /legacy-api/);
  assert.throws(() => run(["--project", "project.json", "--pcb-view"]), /PCB document/);
});
