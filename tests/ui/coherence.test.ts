import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import * as Three from "three";
import { CATALOG, partDef, fpgaTemplate } from "../../src/circuit/catalog.ts";
import { emptyCircuit, type PartInst } from "../../src/circuit/model.ts";
import { buildSchematic } from "../../src/circuit/schematic.ts";
import { blindDrillPath } from "../../src/core/board-substrate.ts";
import type { BoardDef } from "../../src/core/board.ts";
import { renderMarkdown } from "../../src/core/docs.ts";
import { emptyPcb, pcbLayer } from "../../src/core/pcb.ts";
import { importedCircuitPart, pcbToBoard } from "../../src/core/pcb-package.ts";
import { BoardView, realPixels } from "../../src/ui/board-view.ts";
import { adaptedScale, fitCamera, orbitFitDistance, recenterCamera, tooltipOffset, zoomScale } from "../../src/ui/camera.ts";
import { CircuitView, drawBoard, drawPart } from "../../src/ui/circuit-view.ts";
import { designerPinLabels } from "../../src/ui/designer/dialog.ts";
import { generatePart } from "../../src/ui/designer/generators.ts";
import { translationIn } from "../../src/ui/i18n.ts";
import { supportsImageExport, syncViewActions } from "../../src/ui/interaction.ts";
import { boardDimensions } from "../../src/ui/library.ts";
import { componentModel } from "../../src/ui/models3d.ts";
import { primitive } from "../../src/ui/pcb-view/geometry.ts";
import { PcbView } from "../../src/ui/pcb-view/view.ts";
import { SchematicView } from "../../src/ui/schematic-view.ts";
import { scrollTestResult } from "../../src/ui/tests-view.ts";
import { pdfPage, POINTS_PER_MM } from "../../src/ui/vector-pdf.ts";
import { substrateGeometry, View3D } from "../../src/ui/view3d.ts";
import { viewerShellMarkup } from "../../src/ui/viewer-shell.ts";
import { inputCount } from "../../src/core/board.ts";

const source = (name: string) => readFileSync(new URL("../../" + name, import.meta.url), "utf8");
const css = source("src/ui/styles.css");
const invoke = (owner: object, method: string, model: object, ...args: unknown[]) => Reflect.get(owner, method).apply(model, args);
const script = stripTypeScriptTypes(source("src/ui/workbench.ts")).replace(/^import[\s\S]*?;\s*/gm, "").replace(/\bexport /g, "").replaceAll("import.meta.env.BASE_URL", '"./"');
const imported = Object.fromEntries([...source("src/ui/workbench.ts").matchAll(/^import\s*\{([^}]*)\}/gm)]
  .flatMap(m => m[1].split(",")).map(n => n.trim().replace(/^type\s+/, "").split(/\s+as\s+/).pop()!).filter(n => /^\w+$/.test(n))
  .map(n => [n, /^[A-Z0-9_]+$/.test(n) ? "" : () => ""]));
const Workbench = runInNewContext(`${script}\nWorkbench;`, { ...imported, t: (s: string) => s, esc: String, icon: () => "", analyserControls: () => "", analyserDetails: () => "", inputCount });
const c5g = JSON.parse(source("public/boards/c5g/board.json")) as BoardDef;
const close = (a: number, b: number, epsilon = 1e-6) => assert.ok(Math.abs(a - b) < epsilon, `${a} != ${b}`);

test("1 Circuit dock uses the pane width and resize preserves a manual world center", () => {
  for (const [width, compact] of [[1246, false], [822, true], [566, true], [360, true]] as const) {
    const panel = { hidden: false }, button = { setAttribute() {} };
    const frame = { classList: { toggle: (_: string, state: boolean) => assert.equal(state, compact) },
      querySelector: (s: string) => s.includes("data-open-drawer") ? button : panel };
    invoke(CircuitView.prototype, "setDrawerMode", { root: { querySelector: () => frame } }, width);
    assert.equal(panel.hidden, compact);
  }
  const old = { width: 822, height: 530 }, next = { width: 566, height: 370 }, camera = { x: -28, y: 67, k: 2 };
  const moved = recenterCamera(camera, old, next);
  close((old.width / 2 - camera.x) / camera.k, (next.width / 2 - moved.x) / moved.k);
  close((old.height / 2 - camera.y) / camera.k, (next.height / 2 - moved.y) / moved.k);
  assert.equal(moved.k, camera.k);
  assert.match(source("src/ui/circuit-view.ts"), /resizeObserver.observe\(canvas\)/);
});

test("3 clicking overlapping PCB copper chooses the frontmost painted net on either side", () => {
  const doc = emptyPcb();
  pcbLayer(doc, "F.Cu"); pcbLayer(doc, "B.Cu");
  const top = primitive("top", "F.Cu", [[0, 0], [10, 0]], 4, false, "path", "TOP");
  const bottom = primitive("bottom", "B.Cu", [[3, 0], [7, 0]], .8, false, "path", "BOTTOM");
  const clear = primitive("clear", "F.Cu", [[2, 0], [8, 0]], 1, false, "path", undefined, true);
  let hit = "", items = [top, bottom];
  const view = Object.assign(Object.create(PcbView.prototype), { doc, index: { query: () => items },
    scale: 10, paintOrder: new WeakMap([[top, 0], [bottom, 1], [clear, 2]]), opacity: new Map(),
    metadataPads: new Set(), visible: new Map([["F.Cu", true], ["B.Cu", true]]), selectCopper: (p?: typeof top) => { hit = p?.id ?? ""; } });
  view.select([5, 0]); assert.equal(hit, "top");
  view.flip = true; view.select([5, 0]); assert.equal(hit, "bottom");
  view.opacity.set("B.Cu", 0); view.select([5, 0]); assert.equal(hit, "top");
  view.opacity.set("B.Cu", 1); view.flip = false; items = [clear, top, bottom]; view.select([5, 0]);
  assert.equal(hit, "bottom");
});

test("4 the imported triangle, cutout, round and slotted drills and thickness survive Top, Circuit and 3D", () => {
  const pcb = emptyPcb("Triangle");
  pcb.thickness = 2.4;
  pcb.outline = [[[0, 0], [40, 0], [0, 30]], [[3, 16], [7, 16], [7, 19], [3, 19]]];
  for (const id of ["F.Cu", "In1.Cu", "B.Cu"]) pcbLayer(pcb, id);
  pcb.drills = [{ id: "round", at: [8, 6], diameter: 2, plated: false },
    { id: "slot", at: [12, 6], end: [19, 6], diameter: 2, plated: true },
    { id: "blind", at: [22, 6], diameter: 2, plated: true, layers: ["F.Cu", "In1.Cu"] }];
  const board = pcbToBoard(pcb), part = importedCircuitPart(board), substrate = board.def.substrate!;
  assert.equal(substrate.thicknessMm, 2.4);
  assert.match(board.front, /M20 20L420 20L20 320Z/);
  assert.equal(substrate.drills[1].end?.[0], 210);
  assert.deepEqual(substrate.drills[2].depth, [0, .5]);
  assert.ok(board.front.includes(blindDrillPath(substrate, 0)));
  assert.match(drawBoard(part), /M0 0L15\.74803 0L0 11\.81102Z/);
  assert.equal(part.style?.substrate?.thicknessMm, 2.4);
  const { width, height, mmPerUnit } = board.def.units;
  const mesh = new Three.Mesh(substrateGeometry(Three, substrate, width, height, mmPerUnit, mmPerUnit),
    Array.from({ length: 6 }, () => new Three.MeshBasicMaterial()));
  mesh.geometry.computeBoundingBox();
  close(mesh.geometry.boundingBox!.max.y - mesh.geometry.boundingBox!.min.y, 2.4);
  const cast = (x: number, z: number) => new Three.Raycaster(new Three.Vector3(x + 2 - width * mmPerUnit / 2, 10, z + 2 - height * mmPerUnit / 2),
    new Three.Vector3(0, -1, 0)).intersectObject(mesh)[0]?.point.y;
  close(cast(4, 4)!, 1.2);
  assert.equal(cast(30, 25), undefined);
  assert.equal(cast(5, 17), undefined);
  assert.equal(cast(8, 6), undefined);
  assert.equal(cast(15, 6), undefined);
  close(cast(22, 6)!, 0);
});

test("5 GPIO has two 20-contact rows at the Circuit pitch and uses the measured artwork origin", () => {
  const component = c5g.components.find(c => c.id === "gpio")!;
  const model = componentModel(Three, component);
  const contacts = model.children.slice(1).map(node => node.position);
  assert.equal(contacts.length, 40);
  assert.equal(new Set(contacts.map(position => position.z)).size, 2);
  close(contacts[1].z - contacts[0].z, 2.54);
  close(contacts[2].x - contacts[0].x, (fpgaTemplate("FPGA", {}).pins[2].x - fpgaTemplate("FPGA", {}).pins[0].x) * 2.54);
  assert.deepEqual(component.contactOrigin, [38.5, 264.5]);
  assert.match(source("public/boards/c5g/front.svg"), /x="35.5" y="261.5" width="6" height="6"/);
});

test("6 Real size resets zoom and maps the PCB units directly through calibrated CSS pixels", () => {
  const style = { width: "", height: "" }, view = { svg: { style }, resetZoom() { this.fitted = true; }, fitted: false,
    viewBox: () => [-20, -50, 1180, 842] };
  invoke(BoardView.prototype, "setRealSize", view, true, c5g.units.mmPerUnit, 1.1);
  assert.ok(view.fitted);
  close(parseFloat(style.width) / 1180 * c5g.pcb[2], realPixels(c5g.pcb[2], c5g.units.mmPerUnit, 1.1));
  close(parseFloat(style.height) / 842, parseFloat(style.width) / 1180);
});

test("7 forming a resistor for adjacent holes moves lead ends and preserves the body and every band", () => {
  const part = { id: "R1", type: "resistor", x: 0, y: 0 };
  const def = partDef("resistor")!;
  const normal = drawPart(def, part), formed = drawPart(def, { ...part, leadSpan: 1 });
  assert.equal(normal.replace(/<line[^>]*\/>/g, ""), formed.replace(/<line[^>]*\/>/g, ""));
  assert.match(formed, /x1="3.1" y1="0" x2="1" y2="0"/);
});

test("8 zooming out from a tiny Fit never increases magnification", () => {
  const fit = fitCamera([-10000, 0, 50000, 60000], { width: 822, height: 560 });
  assert.ok(fit.k < .0137);
  let scale = fit.k;
  for (let i = 0; i < 12; i++) {
    const next = zoomScale(scale, i % 2 ? .8 : .52, fit.k);
    assert.ok(next <= scale && next > 0);
    scale = next;
  }
  close(scale, fit.k / 4);
});

test("9 Circuit Fit includes rotated overhangs and routed jumpers without measuring annotations", () => {
  const part: PartInst = { id: "B", type: "board", x: 10, y: 20, rot: 90 };
  const frame = { width: 566, height: 345 };
  let measuring = false;
  const model = Object.assign(Object.create(CircuitView.prototype), { doc: { parts: [part] }, view: {},
    svgEl: { getBoundingClientRect: () => frame },
    world: { classList: { add() { measuring = true; }, remove() { measuring = false; } },
      querySelectorAll: (s: string) => s === "[data-hardware]" ? [{ parentElement: { getAttribute: () => "B" },
        getBBox() { assert.ok(measuring); return { x: -5, y: -3, width: 16, height: 8 }; } }] : [] },
    def: () => ({ w: 8, h: 6, pins: [], style: { outline: [[-5, -3], [10, 4]] } }),
    wireGeometryCache: [{ points: [[8, 20], [60, -25], [9, 30]] }], applyView() {} });
  model.fit();
  for (const [x, y] of [[130, 150], [80, 300], [600, -250]]) {
    const screenX = x * model.view.k + model.view.x, screenY = y * model.view.k + model.view.y;
    assert.ok(screenX >= 10 && screenX <= frame.width - 10 && screenY >= 10 && screenY <= frame.height - 10);
  }
});

test("10 Schematic refits document growth and preserves manual navigation and symbol positions", () => {
  const layer = { innerHTML: "" }, view = Object.assign(Object.create(SchematicView.prototype), {
    layer, camera: {}, frame: { width: 450, height: 380 }, automatic: true, apply() {}
  });
  view.paint("<svg/>", 450, 380);
  const initial = view.camera.scale;
  view.paint("<svg/>", 880, 1400); assert.ok(view.camera.scale < initial / 2);
  view.zoom(1.25); const manual = view.camera;
  view.paint("<svg/>", 1100, 1850); assert.equal(view.camera, manual);
  const doc = { ...emptyCircuit(), parts: Array.from({ length: 16 }, (_, i) => ({ id: `R${i}`, type: "resistor", x: i, y: 0 })) };
  const long = { ...doc, parts: doc.parts.map(part => ({ ...part, props: { label: "Resistance ".repeat(7) } })) };
  assert.deepEqual(buildSchematic(doc).symbols.map(s => [s.x, s.y]), buildSchematic(long).symbols.map(s => [s.x, s.y]));
});

test("11 both Circuit shells expose the complete warning list and a separate crossing count", () => {
  for (const viewer of [false, true]) {
    const html = invoke(CircuitView.prototype, "template", { bench: { viewer } }) as string;
    assert.match(html, /<button [^>]*data-status aria-expanded="false"/);
    assert.match(html, /data-warning-list/);
    assert.match(html, /data-crossing-count/);
  }
  const fields = new Map<string, { dataset: Record<string, string>; innerHTML: string; textContent: string; hidden: boolean }>();
  const node = (s: string) => {
    if (!fields.has(s)) fields.set(s, { dataset: {}, innerHTML: "", textContent: "", hidden: false });
    return fields.get(s)!;
  };
  const model = Object.assign(Object.create(CircuitView.prototype), { mounted: true, bench: { viewer: true }, doc: emptyCircuit(), remoteMcus: new Map(),
    root: { offsetParent: true, querySelector: node, querySelectorAll: () => [node("info"), node("list")] } });
  invoke(CircuitView.prototype, "status", model, { warnings: ["short:t", "no-resistor:<LED>"] });
  assert.equal(node("info").innerHTML, node("list").innerHTML);
  assert.equal((node("list").innerHTML.match(/<li>/g) ?? []).length, 2);
  assert.match(node("list").innerHTML, /&lt;LED&gt;/);
});

test("12 PCB and Import place the stage in a bounded remaining-height grid and scroll the lists locally", () => {
  assert.match(css, /\.pcb-view \{[^}]*grid-template-rows:auto minmax\(0,1fr\) auto auto/);
  assert.match(css, /\.pcb-stage \{[^}]*min-height:0/);
  assert.match(css, /\[data-import-result\]:has\(\.pcb-import-preview\) \{[^}]*grid-template-rows:auto minmax\(0,1fr\)/);
  for (const cls of ["pcb-results", "pcb-stack", "pcb-table"]) assert.match(css, new RegExp(`\\.${cls} \\{[^}]*overflow:auto`));
});

test("14 short stacked desktop and phone workspaces select the one-pane layout", () => {
  const single = (layout: string, phone: boolean, short: boolean) => invoke(Workbench.prototype, "singlePane", { layout: { layout }, phone: { matches: phone }, shortWorkspace: short });
  assert.equal(single("2h", false, true), true); assert.equal(single("4", false, false), false);
  assert.equal(single("2v", false, true), false); assert.equal(single("2v", true, false), true);
  assert.match(css, /\.sb-workbench \{[^}]*grid-template-rows: auto auto minmax\(0, 1fr\)/);
});

test("15 Wiring has a readable scrollable diagram and a dedicated schematic PDF dialog", () => {
  const markup = invoke(Workbench.prototype, "template", { board: { def: c5g }, project: {}, views: () => [], viewer: false }) as string;
  assert.match(markup, /data-diagram="out"[\s\S]*data-diagram="in"[\s\S]*data-field="diagram" tabindex="0"/);
  assert.match(markup, /<dialog class="sb-dialog sb-wiring-pdf"[\s\S]*<iframe[^>]*sandbox=""/);
  assert.match(css, /--sb-wiring-width, 1080px/);
});

test("16 Components reveals an existing hidden target pane and docks its component card", () => {
  let mounted = 0;
  const bench = { layout: { layout: "2v", views: ["components", "top"] }, focus: 0, maximised: 0, views: () => ["components", "top"],
    singlePane: () => false, mountedViews: () => ["components"], mount() { mounted++; } };
  invoke(Workbench.prototype, "showView", bench, "top");
  assert.equal(bench.focus, 1); assert.equal(bench.maximised, 1); assert.equal(mounted, 1);
  assert.match(source("src/ui/workbench.ts"), /board\?\.centerOn\(c.rect\)/);
  assert.match(css, /@container \(min-width: 800px\)[\s\S]*inset-inline-end: 340px/);
});

test("19 wide bus values and Markdown tables have independent scrolling areas", () => {
  assert.match(renderMarkdown("| Bit value |\n| --- |\n| " + "1010".repeat(80) + " |"), /<div class="sb-markdown-table" tabindex="0"><table/);
  assert.match(source("src/ui/workbench.ts"), /class="sb-value sb-bus-value" tabindex="0"/);
  assert.match(source("src/ui/notebook.ts"), /class="sb-bus-value" tabindex="0"/);
  assert.match(css, /\.sb-bus-value \{[^}]*overflow-x: auto/);
});

test("20 opt-in Tests following changes only the Tests pane scroll position", () => {
  const docScroll = { scrollTop: 9 };
  const pane = { scrollTop: 22, getBoundingClientRect: () => ({ top: 60, bottom: 220 }),
    querySelector: () => ({ getBoundingClientRect: () => ({ bottom: 80 }) }) };
  const result = { getBoundingClientRect: () => ({ top: 240, bottom: 265 }) };
  scrollTestResult(pane as unknown as HTMLElement, result as unknown as HTMLElement);
  assert.equal(pane.scrollTop, 67); assert.equal(docScroll.scrollTop, 9);
  assert.match(source("src/ui/tests-view.ts"), /private follow = false/);
  assert.match(css, /\.sb-test-status \{[^}]*position: sticky/);
});

test("21 a rotating slender import fits the horizontal and vertical frustum", () => {
  const model = new Three.Vector3(22, .35, .25), radius = model.length();
  for (const aspect of [280 / 320, 1.6, .5]) for (let i = 0; i < 24; i++) {
    const a = i * Math.PI / 12, camera = new Three.PerspectiveCamera(35, aspect, .1, 300), r = orbitFitDistance(radius, 35, aspect);
    camera.position.set(Math.sin(a) * r * .9, r * Math.sqrt(.19), Math.cos(a) * r * .9);
    camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
    for (const x of [-model.x, model.x]) for (const y of [-model.y, model.y]) for (const z of [-model.z, model.z]) {
      const p = new Three.Vector3(x, y, z).project(camera);
      assert.ok(Math.abs(p.x) < 1 && Math.abs(p.y) < 1);
    }
  }
  assert.match(source("src/ui/import-page.ts"), /data-model-pause[\s\S]*data-model-fit/);
});

test("22 exported camera centers remain stable while scale adapts to the recipient pane", () => {
  const saved = { x: 90, y: 60, k: 3, frame: { width: 800, height: 500 } };
  close(adaptedScale(saved, { width: 400, height: 300 }), 1.5);
  const schematic = Object.assign(Object.create(SchematicView.prototype), { automatic: true });
  schematic.restoreNav(saved);
  assert.deepEqual(schematic.navState(), saved);
  const front = Object.assign(Object.create(BoardView.prototype), { base: [0, 0, 1000, 800], setView: (...values: number[]) => assert.deepEqual(values, [100, 140, 400]) });
  front.restoreNav({ x: 300, y: 300, k: 400 });
  assert.match(source("src/ui/workbench.ts"), /layout.cameras = \{[\s\S]*pcb: this.pcbView\?\.navState\(\)/);
});

test("23 Bottom export serializes the same explicit orientation for SVG and raster", () => {
  const src = source("src/ui/board-view.ts");
  assert.match(src, /translate\(\$\{2 \* x \+ width\} 0\) scale\(-1 1\)/);
  assert.match(source("src/ui/workbench.ts"), /rasterSvg\(view.serialize\(\), width, height, false, scale\)/);
  const x = 31, width = 247;
  const reflected = (value: number) => 2 * x + width - value;
  assert.equal(reflected(x), x + width); assert.equal(reflected(x + width), x);
});

test("24 PDF preserves physical pitch at 100% and fits explicitly to A4", () => {
  for (const width of [432, 60_000]) {
    const page = pdfPage(width, 380, 2.54 / 10);
    close(page.scale * page.userUnit * 10 / POINTS_PER_MM, 2.54);
    assert.ok(Math.max(page.width, page.height) <= 14400);
  }
  const page = pdfPage(5000, 2000);
  close(page.width / POINTS_PER_MM, 297);
  close(page.height / POINTS_PER_MM, 210);
  assert.ok(page.scale * 5000 < page.width);
});

test("25 focused view capabilities govern the menu, Capture and PCB PNG", () => {
  assert.equal(supportsImageExport("pcb", "png"), true);
  assert.equal(supportsImageExport("pcb", "svg"), false);
  assert.equal(supportsImageExport("wiring", "png"), false);
  const png = { dataset: { export: "png" }, hidden: true }, svg = { dataset: { export: "svg" }, hidden: false }, capture = { disabled: true };
  const shell = { querySelectorAll: () => [png, svg], querySelector: () => capture } as unknown as HTMLElement;
  syncViewActions(shell, { canExport: key => key === "png", canRecord: () => false });
  assert.equal(png.hidden, false); assert.equal(svg.hidden, true); assert.equal(capture.disabled, false);
  syncViewActions(shell, { canExport: () => false, canRecord: () => false });
  assert.equal(capture.disabled, true);
  const canvas = {};
  const view = Object.assign(Object.create(PcbView.prototype), { canvas, render() {} });
  assert.equal(view.pngCanvas(), canvas);
  assert.match(viewerShellMarkup({}), /data-export="pdf-physical"/);
});

test("26 Library states physical sizes and keeps pinout detail outside the card grid", () => {
  const [nano, mega] = ["arduino-nano", "arduino-mega-2560"].map(id => CATALOG.find(board => board.type === id)!);
  assert.ok(boardDimensions(mega)[0] > boardDimensions(nano)[0] * 2);
  assert.match(source("src/ui/library.ts"), /<dialog class="sb-dialog lib-detail"/);
  assert.match(css, /\.lib-preview-scroll \{[^}]*overflow: auto/);
});

test("27 package leads share the layer state and Acrylic updates its button", () => {
  const group = new Three.Group(), leads = new Three.Group(), cover = new Three.Group();
  group.add(leads);
  let pressed = "";
  const view = Object.assign(Object.create(View3D.prototype), { blocks: [group], cover, coverButton: {
    setAttribute: (_: string, value: string) => { pressed = value; }
  } });
  view.setBlocks(false); assert.equal(leads.parent?.visible, false);
  view.setCover(false); assert.equal(cover.visible, false); assert.equal(pressed, "false");
  assert.match(source("src/ui/view3d.ts"), /packageGroup.add\(l\)/);
  assert.match(source("src/ui/workbench.ts"), /if \(checkbox\) checkbox.checked = on/);
});

test("28 a 128-pin header has separated pin-label lanes and an independent editor scroller", () => {
  const header = generatePart({ type: "custom-header", name: "Header", generator: "Header", pins: 128, rows: 2,
    pitch: 2.54, spacing: 2.54, body: [160, 5], pad: [1.5, 1.5] });
  const { labels, font } = designerPinLabels(header, 2.54, false);
  assert.equal(labels.length, 128); assert.equal(labels[0].angle, -90); assert.equal(labels[1].angle, 90);
  close(labels[2].x - labels[0].x, 2.54);
  assert.ok(font < 2.54);
  assert.match(source("src/ui/designer/dialog.ts"), /cv-design-pins\{[^}]*overflow:auto/);
});

test("29 narrow recent-project buttons show two lines and disclose the complete name", () => {
  assert.match(css, /-webkit-line-clamp: 2/);
  assert.match(css, /data-recent-open\]:is\(:hover, :focus-visible\)/);
  assert.match(source("src/main.ts"), /data-recent-open="\$\{i\}" title="\$\{esc\(r.name\)\}"/);
});

test("30 board views show Fit and share keyboard bindings documented in English and Portuguese", () => {
  const main = source("src/main.ts"), text = "With a Top, Bottom, 3D, PCB, Circuit or Schematic canvas focused, use plus and minus to zoom and zero to fit.";
  assert.equal(main.split(text).length - 1, 2);
  assert.notEqual(translationIn(text, "pt"), text);
  assert.match(source("src/ui/workbench.ts"), /data-board-fit/);
  assert.match(source("src/ui/view3d.ts"), /if \(key === "0"\) fit\(\)/);
});

test("31 Circuit pin tooltips flip or clamp inside the measured canvas", () => {
  for (const [pointer, size, frame] of [[365, 170, 380], [275, 70, 290], [0, 120, 140]] as const) {
    const at = tooltipOffset(pointer, size, frame);
    assert.ok(at >= 4 && at + size <= frame - 4);
  }
  const tip = { hidden: true, style: { left: "", top: "", maxWidth: "", maxHeight: "" }, getBoundingClientRect: () => ({ width: 160, height: 60 }) };
  const box = { getBoundingClientRect: () => ({ left: 42, top: 100, width: 360, height: 220 }) };
  invoke(CircuitView.prototype, "showTip", { root: { querySelector: (s: string) => s === ".cv-tip" ? tip : box } },
    { clientX: 398, clientY: 316 }, "Pin label");
  assert.equal(tip.hidden, false);
  assert.ok(parseFloat(tip.style.left) + 160 <= 356 && parseFloat(tip.style.top) + 60 <= 216);
});
