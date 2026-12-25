import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";
import { runInNewContext } from "node:vm";
import * as Three from "three";
import { parseKicadDocument, kicadLayerColor } from "../../src/importers/kicad-pcb.ts";
import { parseBoardview } from "../../src/importers/boardview.ts";
import { pcbToBoard } from "../../src/core/pcb-package.ts";
import { emptyPcb, groupBom, partBodyCorners, pcbForScreen, validatePcbDocument } from "../../src/core/pcb.ts";
import { packageHeight, packageShape } from "../../src/core/package-body.ts";
import { validateBoard } from "../../src/core/board.ts";
import { isPcbOnly, normalizeProject, PROJECT_FORMAT, PROJECT_FORMAT_VERSION } from "../../src/core/project.ts";
import { measurementsCsv, validateDocs } from "../../src/core/docs.ts";
import { facingEdge, partShape } from "../../src/ui/part-shapes3d.ts";
import { viewerProject } from "../../src/ui/viewer-project.ts";
import { getLang, setLang, t } from "../../src/ui/i18n.ts";
import "../../src/ui/pcb-view/translations.ts";

const fab = (x: number, y: number, side = "F") => `(fp_rect (start ${-x} ${-y}) (end ${x} ${y}) (layer "${side}.Fab") (stroke (width 0.1) (type default)))`;
const ref = (r: string, side = "F") => `(property "Reference" "${r}" (at 0 -3 0) (layer "${side}.SilkS") (effects (font (size 1 1))))`;
const KICAD = `(kicad_pcb (version 20240108) (generator "pcbnew")
  (general (thickness 1.6))
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (36 "B.SilkS" user "B.Silkscreen") (37 "F.SilkS" user "F.Silkscreen") (44 "Edge.Cuts" user) (48 "B.Fab" user) (49 "F.Fab" user) (50 "User.1" user "Probe points") (51 "User.2" user))
  (net 0 "") (net 1 "GND")
  (gr_rect (start 0 0) (end 160 100) (layer "Edge.Cuts") (stroke (width 0.1) (type default)))
  (gr_line (start 10 10) (end 20 10) (layer "User.1") (stroke (width 0.2) (type default)))
  (footprint "Package_SO:SOIC-8_3.9x4.9mm_P1.27mm" (layer "F.Cu") (at 20 20 90) ${ref("U1")} (property "Value" "LM358" (at 0 0 0) (layer "F.Fab")) ${fab(1.95, 2.45)}
    (pad "1" smd rect (at -2.475 -1.905 90) (size 1.95 0.6) (layers "F.Cu") (net 1 "GND")))
  (footprint "Connector_DIMM:DDR4_DIMM_288_Vertical" (layer "F.Cu") (at 80 50 0) ${ref("J5")} ${fab(71, 3.2)} (pad "1" smd rect (at -60 0) (size 0.6 2) (layers "F.Cu")))
  (footprint "Connector_PCIe:PCIe_x16_Vertical" (layer "F.Cu") (at 80 80 0) ${ref("J6")} ${fab(44.5, 3.75)} (pad "1" smd rect (at -40 0) (size 0.6 2) (layers "F.Cu")))
  (footprint "Socket:LGA1200_Socket" (layer "F.Cu") (at 120 25 0) ${ref("U2")} ${fab(18.75, 18.75)} (pad "1" smd rect (at 0 0) (size 0.6 0.6) (layers "F.Cu")))
  (footprint "Connector_USB:USB_A_Stacked_Dual" (layer "F.Cu") (at 150 60 270) ${ref("J7")} ${fab(7, 9)} (pad "1" thru_hole circle (at 0 0) (size 1.5 1.5) (drill 0.9) (layers "*.Cu")))
  (footprint "Capacitor_SMD:CP_Elec_6.3x7.7" (layer "F.Cu") (at 40 70 0) ${ref("C3")} ${fab(3.3, 3.3)} (pad "1" smd rect (at -2.7 0) (size 3.5 1.6) (layers "F.Cu")))
  (footprint "Resistor_SMD:R_0603_1608Metric" (layer "B.Cu") (at 30 50 180) ${ref("R9", "B")} ${fab(0.8, 0.4, "B")} (pad "1" smd roundrect (at -0.825 0 180) (size 0.8 0.95) (layers "B.Cu") (roundrect_rratio 0.25) (net 1 "GND")))
  (footprint "Symbol:OSHW-Logo" (layer "F.Cu") (at 60 90 0) (attr board_only exclude_from_pos_files exclude_from_bom) (property "Reference" "REF**" (at 0 0 0) (layer "F.SilkS") hide (effects (font (size 1 1))))
    (fp_poly (pts (xy -2 -2) (xy 2 -2) (xy 2 2) (xy -2 2)) (layer "F.SilkS") (stroke (width 0) (type solid)) (fill solid)))
)`;

const part = (doc: ReturnType<typeof parseKicadDocument>, r: string) => doc.parts.find(p => p.ref === r)!;

test("KiCad import keeps user layer names and default colours", () => {
  const doc = parseKicadDocument(KICAD, "Inspection");
  const user1 = doc.layers.find(l => l.id === "User.1")!, user2 = doc.layers.find(l => l.id === "User.2")!, fabLayer = doc.layers.find(l => l.id === "F.Fab")!;
  assert.equal(user1.name, "Probe points");
  assert.equal(user1.color, kicadLayerColor("User.1"));
  assert.equal(user2.name, "User.2");
  assert.equal(user2.color, "#5994dc");
  assert.equal(user1.side, undefined);
  assert.equal(fabLayer.color, "#afafaf");
  assert.equal(user1.paths.length, 1);
  assert.equal(doc.layers.find(l => l.id === "F.Cu")!.color, "#d5a54b");
});

test("KiCad parts carry the Fab body, the package height, a 3D shape and a confidence level", () => {
  const doc = parseKicadDocument(KICAD, "Inspection");
  const u1 = part(doc, "U1");
  assert.equal(u1.confidence, "measured");
  assert.deepEqual(u1.body?.size, [3.9, 4.9]);
  assert.equal(u1.body?.height, 1.75);
  assert.equal(u1.rotation, -90);
  const corners = partBodyCorners(u1, u1.body!), xs = corners.map(c => c[0]), ys = corners.map(c => c[1]);
  assert.ok(Math.abs(Math.max(...xs) - Math.min(...xs) - 4.9) < 1e-9 && Math.abs(Math.max(...ys) - Math.min(...ys) - 3.9) < 1e-9);
  assert.equal(part(doc, "J5").body?.shape, "slot-dimm");
  assert.equal(part(doc, "J6").body?.shape, "slot-pcie");
  assert.equal(part(doc, "U2").body?.shape, "socket-lga");
  assert.equal(part(doc, "J7").body?.shape, "connector-stacked");
  assert.deepEqual([part(doc, "C3").body?.shape, part(doc, "C3").body?.height], ["cylinder", 7.7]);
  const r9 = part(doc, "R9");
  assert.deepEqual([r9.side, r9.body?.height, r9.body?.size], ["bottom", 0.45, [1.6, 0.8]]);
  const logo = doc.parts.find(p => p.confidence === "decorative")!;
  assert.deepEqual([logo.ref, logo.value, logo.pins, logo.referenceText], ["", "", [], undefined]);
  assert.deepEqual(logo.body?.size, [4, 4]);
  assert.ok(!doc.layers.some(l => l.texts.some(x => x.text === "REF**")));
  assert.ok(!groupBom(doc).some(row => row.refs.includes("")));
  assert.deepEqual(validatePcbDocument(doc), []);
});

test("package heights follow footprint names, JEDEC and EIA outlines, then typical heights", () => {
  assert.deepEqual(packageHeight("Inductor_SMD:L_12x12mm_H8mm", "L1"), { height: 8, source: "footprint" });
  assert.deepEqual(packageHeight("Package_SO:TSSOP-20_4.4x6.5mm_P0.65mm", "U1"), { height: 1.2, source: "package" });
  assert.equal(packageHeight("Package_SO:HTSSOP-16", "U1").height, 1.2);
  assert.equal(packageHeight("Package_SO:SSOP-20_5.3x7.2mm_P0.65mm", "U1").height, 2);
  assert.equal(packageHeight("Package_SO:VSSOP-8_3x3mm_P0.65mm", "U1").height, 1.1);
  assert.equal(packageHeight("Package_TO_SOT_SMD:SOT-23", "Q1").height, 1.12);
  assert.equal(packageHeight("Package_TO_SOT_SMD:SOT-23-5", "U1").height, 1.45);
  assert.equal(packageHeight("Capacitor_SMD:C_0805_2012Metric", "C1").height, 1.25);
  assert.equal(packageHeight("Connector_PinHeader_2.54mm:PinHeader_1x08_P2.54mm_Vertical", "J1").height, 8.5);
  assert.deepEqual(packageHeight("Custom:Thing", "J2"), { height: 6, source: "default" });
  assert.deepEqual(packageHeight("Custom:Thing", "U3"), { height: 1.2, source: "default" });
  assert.equal(packageShape("Connector_RJ45:RJ45_USB_Combo"), "connector-stacked");
  assert.equal(packageShape("Package_SO:SOIC-8"), undefined);
});

test("PCB validation keeps decorative elements free of reference, value and net, and checks bodies", () => {
  const doc = emptyPcb();
  doc.parts.push({ confidence: "decorative", ref: "", value: "", footprint: "Logo", side: "top", position: [0, 0], rotation: 0, pins: [], body: { size: [2, 2], height: 0.05 } });
  assert.deepEqual(validatePcbDocument(doc), []);
  doc.parts[0].ref = "LOGO1";
  assert.match(validatePcbDocument(doc).join(), /Decorative/);
  doc.parts[0].ref = "";
  doc.parts[0].body = { size: [0, 2], height: 1 };
  assert.match(validatePcbDocument(doc).join(), /body/);
  doc.parts[0].body = { size: [2, 2], height: 1, stack: [{ size: [2, 2], height: 1, z: 1, shape: "cube" as never }] };
  assert.match(validatePcbDocument(doc).join(), /body/);
  doc.parts[0].body = { size: [2, 2], height: 1 };
  doc.parts[0].confidence = "guess" as never;
  assert.match(validatePcbDocument(doc).join(), /confidence/);
});

test("imported PCB board packages get rotated, bottom-side, stacked and shaped 3D blocks", () => {
  const doc = parseKicadDocument(KICAD, "Inspection");
  const u1 = part(doc, "U1");
  u1.body!.stack = [{ size: [2, 2], height: 1, z: 1.75 }];
  const board = pcbToBoard(doc);
  assert.deepEqual(validateBoard(board.def).filter(e => e !== "clock.pin is not set"), []);
  const blocks = board.def.model3d!.blocks;
  const of = (r: string) => blocks.filter(b => b.part === r);
  assert.equal(of("U1").length, 2);
  assert.deepEqual([of("U1")[0].rotation, of("U1")[0].heightMm, of("U1")[0].rect.slice(2)], [270, 1.75, [39, 49]]);
  assert.equal(of("U1")[1].zMm, 1.75);
  assert.deepEqual([of("R9")[0].side, of("R9")[0].heightMm], ["bottom", 0.45]);
  assert.deepEqual(["J5", "J6", "U2", "J7", "C3"].map(r => of(r)[0].shape), ["slot-dimm", "slot-pcie", "socket-lga", "connector-stacked", "cylinder"]);
  const logo = blocks.find(b => b.confidence === "decorative")!;
  assert.deepEqual([logo.part, logo.finish], [undefined, "grey"]);
  assert.ok(!board.def.components.some(c => c.name === ""));
  assert.equal(board.def.components.length + (board.def.componentsBack?.length ?? 0), 7);
  const bad = structuredClone(board.def);
  bad.model3d!.blocks[0].shape = "sphere" as never;
  assert.match(validateBoard(bad).join(), /model3d block/);
});

test("boardview parts are regions sized from their pins", () => {
  const doc = parseBoardview(readFileSync("tests/fixtures/boardview/testlink.brd"), "testlink.brd");
  assert.ok(doc.parts.length && doc.parts.every(p => p.confidence === "region"));
  assert.ok(doc.parts.filter(p => p.pins.length).every(p => p.body && p.body.size[0] > 0 && p.body.size[1] > 0));
  const screen = pcbForScreen(doc);
  assert.deepEqual(screen.parts[0].body?.size, doc.parts[0].body?.size);
  const blocks = pcbToBoard(doc).def.model3d!.blocks;
  assert.ok(blocks.length && blocks.every(b => b.confidence === "region"));
});

test("inspection projects open without a netlist", () => {
  const base = { format: PROJECT_FORMAT, formatVersion: PROJECT_FORMAT_VERSION, name: "Board", board: "pcb-board", clockHz: 1000 };
  assert.equal(isPcbOnly(normalizeProject({ ...base, origin: "inspection" })), true);
  assert.throws(() => normalizeProject(base), /no netlist/);
  assert.throws(() => normalizeProject({ ...base, origin: "photo" }), /origin/);
});

test("measurement blocks validate and export RFC 4180 CSV without spreadsheet formulas", () => {
  const rows = [
    { ref: "C12", pin: "1", net: "+3V3", quantity: "Resistance to GND", value: 1200, unit: "Ω" },
    { ref: "U1", quantity: "Voltage", value: "-0.35", unit: "V", note: "pin 4, \"after\" reflow, cold" },
    { ref: "", quantity: "=HYPERLINK(\"x\")", value: "@cmd", note: "line\nbreak" }
  ];
  const [page] = validateDocs([{ id: "m", title: "M", blocks: [{ type: "measurements", title: "Rails", rows }] }]);
  assert.equal(page.blocks[0].type, "measurements");
  const csv = measurementsCsv(rows);
  assert.ok(csv.startsWith("﻿Ref,Pin,Net,Quantity,Value,Unit,Note\r\n"));
  assert.ok(csv.includes("C12,1,'+3V3,Resistance to GND,1200,Ω,\r\n"));
  assert.ok(csv.includes("U1,,,Voltage,-0.35,V,\"pin 4, \"\"after\"\" reflow, cold\"\r\n"));
  assert.equal(measurementsCsv([{ ref: " =cmd", quantity: "\t+1x", value: " -1" }]).split("\r\n")[1], "' =cmd,,,'\t+1x,' -1,,");
  assert.ok(csv.includes(",,,\"'=HYPERLINK(\"\"x\"\")\",'@cmd,,\"line\nbreak\"\r\n"));
  const exported = viewerProject({ format: PROJECT_FORMAT, formatVersion: PROJECT_FORMAT_VERSION, name: "B", board: "b", clockHz: 1000, docs: [page] } as never);
  assert.deepEqual((exported.docs![0].blocks[0] as { rows: unknown }).rows, page.blocks[0].type === "measurements" ? page.blocks[0].rows : []);
  for (const bad of [{ ref: "C1", quantity: "V", value: Infinity }, { ref: 3, quantity: "V", value: 1 }, { ref: "C1", value: 1 }, { ref: "C1", quantity: "V", value: 1, unit: 5 }])
    assert.throws(() => validateDocs([{ id: "m", title: "M", blocks: [{ type: "measurements", rows: [bad] }] }]), /row 1/);
});

test("stacked connector openings face the nearest board edge and part shapes stay inside their body", () => {
  assert.equal(facingEdge([95, 50], 0, [0, 0, 100, 100]), "x+");
  assert.equal(facingEdge([5, 50], 0, [0, 0, 100, 100]), "x-");
  assert.equal(facingEdge([50, 95], 0, [0, 0, 100, 100]), "z+");
  assert.equal(facingEdge([95, 50], Math.PI / 2, [0, 0, 100, 100]), "z-");
  const material = new Three.MeshStandardMaterial();
  for (const shape of ["box", "cylinder", "slot-dimm", "slot-pcie", "socket-lga", "connector-stacked"] as const) {
    const size = new Three.Box3().setFromObject(partShape(Three, shape, 4, 1, 2, material)).getSize(new Three.Vector3());
    assert.ok(size.x <= 4.1 && size.z <= 2.1 && size.y <= 1.11 && size.y > 0.5, shape);
  }
});

test("single-file CLI builds a KiCad inspection page with the PCB beside its docs", () => {
  const run = (args: string[]) => {
    let output = "";
    const context: Record<string, unknown> = {
      basename, dirname, join, resolve, fileURLToPath: () => resolve("tools/build/build-single.mjs"), gzipSync, Buffer, normalizeProject, PROJECT_FORMAT, PROJECT_FORMAT_VERSION, parseBoardview, pcbToBoard, parseKicadDocument,
      parseArgs: (options: Parameters<typeof parseArgs>[0]) => parseArgs({ ...options, args }),
      existsSync: () => true,
      readFileSync(path: string, encoding?: string) {
        if (path.endsWith(".kicad_pcb")) return KICAD;
        if (path.endsWith("docs.json")) return JSON.stringify([{ id: "m", title: "Measurements", blocks: [{ type: "measurements", rows: [{ ref: "U1", quantity: "V", value: 3.3 }] }] }]);
        if (path.endsWith("app.js")) return "globalThis.applicationLoaded = true";
        if (path.endsWith("NOTICES.txt")) return "NOTICES";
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
  const data = run(["--pcb", "Main Board.kicad_pcb", "--docs", "docs.json", "--pcb-view"]);
  assert.equal(data.board.def.id, "pcb-main-board");
  assert.equal(data.project.origin, "inspection");
  assert.equal(isPcbOnly(normalizeProject(data.project)), true);
  assert.equal(data.project.docs[0].blocks[0].type, "measurements");
  assert.deepEqual(data.options.layout, { layout: "2v", views: ["pcb", "notes"], focus: 0, maximised: null });
  assert.equal(data.board.pcbDocument.layers.find((l: { id: string }) => l.id === "User.1").name, "Probe points");
  assert.throws(() => run(["--pcb", "x.kicad_pcb", "--boardview", "x.brd"]), /replaces/);
  assert.throws(() => run(["--pcb", "x.step"]), /kicad_pcb/);
});

test("confidence, measurement and inspection strings have Portuguese translations", () => {
  const lang = getLang(); setLang("pt");
  try { for (const key of ["Measured", "Region", "Decorative", "Parts", "Part confidence", "Colour by confidence", "Measurements", "Export CSV", "Show {ref} on the PCB", "{ref} is not on this PCB.", "Inspect PCB", "Note"]) assert.notEqual(t(key), key); }
  finally { setLang(lang); }
});
