import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { gunzipSync } from "node:zlib";
import { partDef } from "../../src/circuit/catalog.ts";
import { connectionRows, latexTable } from "../../src/circuit/connections.ts";
import { emptyCircuit, readCircuit, type CircuitDoc } from "../../src/circuit/model.ts";
import { buildNets } from "../../src/circuit/nets.ts";
import { buildSchematic, schematicSvg } from "../../src/circuit/schematic.ts";
import { normalizeProject, PROJECT_FORMAT, PROJECT_FORMAT_VERSION } from "../../src/core/project.ts";
import { runTests } from "../../src/engine/headless.ts";
import { CircuitView, drawPart } from "../../src/ui/circuit-view.ts";
import { generatePart } from "../../src/ui/designer/generators.ts";
import { csv } from "../../src/ui/lifecycle.ts";
import { TestsView } from "../../src/ui/tests-view.ts";
import { buildViewer } from "../../src/ui/viewer-export.ts";
import { svgToPdf } from "../../src/ui/vector-pdf.ts";
import type { Workbench as Bench } from "../../src/ui/workbench.ts";
import { MarkupSurface } from "../helpers/ui-surface.ts";

const hooks = registerHooks({ resolve(specifier, context, next) {
  return specifier.endsWith("?worker&inline") ? { url: "data:text/javascript,export default class Worker {}", shortCircuit: true } : next(specifier, context);
} });
const { Workbench, CIRCUIT_ONLY_VIEWS } = await import("../../src/ui/workbench.ts");
hooks.deregister();

const doc: CircuitDoc = {
  ...emptyCircuit(),
  parts: [
    { id: "bb", type: "breadboard-half", x: 0, y: 0 },
    { id: "r", type: "resistor", x: 13, y: 4, props: { value: "330 \u03a9" } },
    { id: "d", type: "led", x: 17, y: 3 },
    { id: "c", type: "capacitor", x: 17, y: 1 },
    { id: "u", type: "arduino-uno-r3", x: 41, y: 30 },
    { id: "ic", type: "74hc04", x: 50, y: 54 },
    { id: "s", type: "switch", x: 50, y: 65 },
    { id: "b", type: "button", x: 50, y: 70 }
  ],
  wires: [
    { id: "w1", a: "u:5V", b: "bb:b12" },
    { id: "w2", a: "bb:c17", b: "u:GND_5" },
    { id: "w3", a: "c:-", b: "u:GND_5" },
    { id: "w4", a: "ic:1", b: "d:A" },
    { id: "w5", a: "s:2", b: "u:D2" },
    { id: "w6", a: "b:1", b: "u:D2" }
  ]
};

const project = normalizeProject({
  format: PROJECT_FORMAT, formatVersion: PROJECT_FORMAT_VERSION, name: "Breadboard", circuit: doc,
  tests: [{ name: "FPGA tests", scenarios: [{ name: "Check output", steps: [{ label: "Sample", expect: [{ port: "status", value: "0" }] }] }] }]
});

test("board-less .sbproj and HTML viewer round-trip without FPGA data", async () => {
  const bench = Object.assign(Object.create(Workbench.prototype), { project, circuit: { doc } }) as Bench;
  const saved = normalizeProject(JSON.parse(JSON.stringify(bench.projectFile())));
  assert.equal(saved.board, undefined);
  assert.equal(saved.netlist, undefined);
  assert.equal(saved.constraints, undefined);
  assert.deepEqual(saved.circuit, project.circuit);
  for (const board of ["", " ", false, 1, null]) assert.throws(() => normalizeProject({ ...saved, board }), /board id/);
  assert.throws(() => normalizeProject({ ...saved, board: "c5g" }), /no netlist/);
  const template = '<script type="application/gzip+base64" id="siliconbench-data"></script>';
  const html = await buildViewer(template, undefined, saved, { views: CIRCUIT_ONLY_VIEWS });
  const packed = /id="siliconbench-data">([^<]+)/.exec(html)![1];
  const embedded = JSON.parse(gunzipSync(Buffer.from(packed, "base64")).toString());
  assert.equal(Object.hasOwn(embedded, "board"), false);
  assert.deepEqual(readCircuit(normalizeProject(embedded.project).circuit).parts.map(p => p.id), doc.parts.map(p => p.id));
  assert.deepEqual(embedded.options.views, ["circuit", "schematic", "tests", "notes", "hardware"]);
});

test("board-less scenario reports and controls show not applicable", () => {
  assert.equal(runTests(undefined, project)[0].status, "not-applicable");
  const root = new MarkupSurface();
  new TestsView(root as unknown as HTMLElement, { project, viewer: true, onInteract() {} } as unknown as Bench);
  assert.match(root.innerHTML, /data-run="0:0" disabled/);
  assert.match(root.innerHTML, /Not applicable/);
});

test("viewer and editor share circuit style hooks and SVG definitions", () => {
  const template = Reflect.get(CircuitView.prototype, "template");
  const [editor, viewer] = [false, true].map(viewer => template.call({ bench: { viewer } }) as string);
  const inline = (html: string) => /<style>([\s\S]*?)<\/style>/.exec(html)?.[1];
  assert.ok(inline(editor));
  assert.equal(inline(viewer), inline(editor));
  for (const selector of ["cv-dc-effects", "cv-dc-warm", "cv-dc-label", "cv-dc-smoke"]) assert.ok(inline(viewer)!.includes("." + selector));
  const canvas = (html: string) => /class="cv-canvas"[^>]*>(<svg[\s\S]*?<\/svg>)/.exec(html)?.[1];
  assert.equal(canvas(viewer), canvas(editor));
  assert.match(canvas(viewer)!, /id="cv-solder"/);
});

test("schematic preserves electrical nets with deterministic, nonoverlapping symbols and orthogonal wiring", () => {
  const diagram = buildSchematic(doc);
  assert.equal(schematicSvg(diagram, "Schematic", ""), schematicSvg(buildSchematic({ ...doc, parts: [...doc.parts].reverse(), wires: [...doc.wires].reverse() }), "Schematic", ""));
  const local = buildSchematic({ ...doc, parts: doc.parts.slice(0, 4), wires: [] });
  const junction = local.nets.find(net => net.pins.length === 3);
  assert.equal(junction?.junctions.length, 1);
  assert.equal(junction?.wires.length, 4);
  assert.ok(diagram.nets.some(net => net.labelled && net.supply === undefined));
  assert.ok(diagram.nets.some(net => net.supply === "ground"));
  assert.ok(diagram.nets.some(net => net.supply === "power"));
  for (const kind of ["resistor", "led", "capacitor", "connector", "block", "switch", "button"]) assert.ok(diagram.symbols.some(symbol => symbol.kind === kind));
  const nets = buildNets(doc);
  const expected = new Map<string, string[]>();
  for (const part of doc.parts.filter(p => p.id !== "bb")) for (const pin of nets.defs.get(part.id)!.pins) {
    const key = `${part.id}:${pin.id}`, net = nets.net(key);
    expected.set(net, [...expected.get(net) ?? [], key]);
  }
  for (const net of diagram.nets) {
    const keys = net.pins.map(pin => pin.terminal.key).filter(key => !key.startsWith("bb:"));
    assert.ok(keys.length);
    assert.deepEqual([...keys].sort(), expected.get(nets.net(keys[0]))!.sort());
    expected.delete(nets.net(keys[0]));
    if (net.pins.length > 1) for (const pin of net.pins) assert.ok(net.wires.some(wire => wire[0] === pin.point));
    for (const wire of net.wires) for (let i = 1; i < wire.length; i++) assert.ok(wire[i][0] === wire[i-1][0] || wire[i][1] === wire[i-1][1]);
  }
  assert.equal(expected.size, 0);
  for (const [i, a] of diagram.symbols.entries()) for (const b of diagram.symbols.slice(i + 1)) {
    assert.ok(a.x + a.width < b.x || b.x + b.width < a.x || a.y + a.height < b.y || b.y + b.height < a.y);
  }
});

test("schematic board and module lands preserve outline, pitch, rotation and header order", () => {
  const parts = [
    { id: "uno", type: "arduino-uno-r3", x: 90, y: 15 },
    { id: "mega", type: "arduino-mega-2560", x: 10, y: 5 },
    { id: "driver", type: "l298n-module", x: -5, y: 10, rot: 90 as const },
  ];
  const diagram = buildSchematic({ ...emptyCircuit(), parts, wires: [{ id: "test", a: "uno:D13", b: "driver:4" }] });
  const symbol = (id: string) => diagram.symbols.find(s => s.terminals[0].part.id === id)!;
  const pin = (id: string, terminal: string) => symbol(id).pins.find(p => p.terminal.pin.id === terminal)!;
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-7, `${a} differs from ${b}`);
  const uno = symbol("uno"), mega = symbol("mega"), driver = symbol("driver");
  assert.ok(uno.outline && mega.outline && driver.outline);
  assert.deepEqual([uno.width, uno.height, mega.width, mega.height], [270, 210, 400, 210]);
  assert.deepEqual([pin("uno", "D13").side, pin("uno", "A0").side, pin("mega", "D22").side], ["top", "bottom", "right"]);
  const [d13, d12, d8, d7] = ["D13", "D12", "D8", "D7"].map(id => pin("uno", id).point);
  near(d12[0] - d13[0], 10);
  near(d12[1], d13[1]);
  assert.ok(d7[0] - d8[0] > 10);
  near(pin("mega", "D24").point[1] - pin("mega", "D22").point[1], 10);
  const [in1, in2] = ["5", "6"].map(id => pin("driver", id));
  near(in1.point[0] - in2.point[0], 10);
  near(in1.point[1], in2.point[1]);
  assert.deepEqual([in1.side, in2.side], ["top", "top"]);
  const signal = diagram.nets.find(n => n.pins.includes(pin("uno", "D13")))!;
  assert.equal(signal.labelled, false);
  assert.ok(signal.wires.some(w => w[0] === pin("driver", "4").point));
});

function svgTree(xml: string): Element {
  type Node = { localName: string; children: Node[]; textContent: string; getAttribute(name: string): string | null };
  const stack: Node[] = [], roots: Node[] = [];
  const tags = /<\/?[a-zA-Z][\w:-]*(?:\s+[\w:-]+="[^"<]*")*\s*\/?>|[^<]+/gy;
  const attribute = /([\w:-]+)="([^"]*)"/g, invalidEntity = /&(?!amp;|lt;|gt;|apos;|quot;|#\d+;|#x[0-9a-f]+;)/i;
  let index = 0;
  for (let match = tags.exec(xml); match; match = tags.exec(xml)) {
    const [token] = match;
    index = tags.lastIndex;
    assert.doesNotMatch(token, invalidEntity);
    if (token.startsWith("</")) assert.equal(stack.pop()?.localName, token.slice(2, -1));
    else if (token.startsWith("<")) {
      const name = token.match(/^<([\w:-]+)/)![1], entries = [...token.matchAll(attribute)].map(([, key, value]) => [key, value] as const);
      const attrs = new Map(entries);
      assert.equal(entries.length, attrs.size);
      const node: Node = { localName: name, children: [], textContent: "", getAttribute: name => attrs.get(name) ?? null };
      (stack.at(-1)?.children ?? roots).push(node);
      if (!token.endsWith("/>")) stack.push(node);
    } else stack.at(-1)!.textContent += token.replaceAll("&lt;", "<").replaceAll("&amp;", "&");
  }
  assert.equal(index, xml.length);
  assert.equal(stack.length, 0);
  assert.equal(roots.length, 1);
  assert.equal(roots[0].localName, "svg");
  return Object.assign(roots[0], { querySelectorAll: () => [] }) as unknown as Element;
}

test("schematic and circuit geometry produce well-formed SVG and a vector PDF with byte-accurate xref", () => {
  const board = doc.parts[0], resistor = doc.parts[1];
  const circuit = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1 -1 40 24">${drawPart(partDef(board.type)!, board)}${drawPart(partDef(resistor.type)!, resistor)}<path d="M0 0Q5 10 8 0T16 0a2 2 0 012 0" fill="none" stroke="#000"/></svg>`;
  for (const xml of [schematicSvg(buildSchematic(doc), "Schematic <&>", ""), circuit]) {
    const file = new TextDecoder().decode(svgToPdf(svgTree(xml)));
    assert.match(file, /^%PDF-1\.4/);
    assert.match(file, /(?:\bre|\bm)\n/);
    assert.match(file, /\b(?:S|f)\n/);
    assert.match(file, /BT\n[\s\S]*Tj\nET/);
    assert.doesNotMatch(file, /\/Subtype \/Image/);
    const start = Number(/startxref\n(\d+)\n%%EOF/.exec(file)![1]);
    assert.equal(file.slice(start, start + 4), "xref");
    assert.match(file, /trailer\n<< \/Size 8 \/Root 1 0 R >>/);
    for (const [i, entry] of [...file.matchAll(/^(\d{10}) 00000 n /gm)].entries()) assert.equal(file.slice(Number(entry[1]), Number(entry[1]) + 7), `${i + 1} 0 obj`);
    assert.equal(Number(/\/Length (\d+)/.exec(file)![1]), /stream\n([\s\S]*?)endstream/.exec(file)![1].length);
  }
});

test("connection tables map real breadboard seating and escape CSV and LaTeX", () => {
  const rows = connectionRows(doc);
  const first = rows.find(row => row[0] === "r" && row[1] === "1")!;
  assert.deepEqual(first.slice(2, 5), ["A12", "bb:A12\u2013E12", "+5V"]);
  assert.match(first[5], /u:5V/);
  assert.ok(rows.some(row => row[0] === "w1" && row[2] === "B12" && row[4] === first[4]));
  assert.equal(csv([['=SUM(1,2)', 'a"b', "two\nlines"]]), `"'=SUM(1,2)","a""b","two\nlines"\r\n`);
  const latex = latexTable([["Part", "Pin", "Hole", "Strip", "Net", "Other"], ["a_b", "R&D", "#2", "50%", "$x", "\\^~{}\nPin"]]);
  assert.match(latex, /^\\begin\{tabular}/);
  assert.ok(latex.includes(String.raw`a\_b & R\&D & \#2 & 50\% & \$x & \textbackslash{}\textasciicircum{}\textasciitilde{}\{\} Pin \\`));
  assert.match(latex, /\\end\{tabular}\n$/);
});

test("PNG, SVG and .sbproj call the same attached browser download helper", async () => {
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const downloads: { name: string; url: string }[] = [], blobs = new Map<string, Blob>();
  const actions: (() => void)[] = [];
  let attached = false;
  const create = mock.method(URL, "createObjectURL", (blob: Blob) => {
    const url = `blob:test-${blobs.size + 1}`;
    blobs.set(url, blob);
    return url;
  });
  const revoke = mock.method(URL, "revokeObjectURL", (url: string) => { blobs.delete(String(url)); });
  const timer = mock.method(globalThis, "setTimeout", ((action: () => void) => { actions.push(action); return 0; }) as unknown as typeof setTimeout);
  Object.defineProperty(globalThis, "document", { configurable: true, value: {
    body: { appendChild() { attached = true; } },
    createElement(tag: string) {
      assert.equal(tag, "a");
      const attrs: Record<string, string> = {};
      return {
        setAttribute(name: string, value: string) { attrs[name] = value; },
        click() { assert.ok(attached); downloads.push({ name: attrs.download, url: attrs.href }); },
        remove() { attached = false; }
      };
    }
  } });
  try {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    const bench = Object.assign(Object.create(Workbench.prototype), {
      project, circuit: { doc }, focusedView: () => "top",
      front: { side: "front", serialize: () => svg },
      rasterBoard: async () => ({ toBlob: (done: (blob: Blob) => void) => done(new Blob(["PNG"], { type: "image/png" })) }),
      toast: assert.fail
    }) as Bench;
    await bench.exportAs("png"); await bench.exportAs("svg"); bench.saveProject();
    assert.deepEqual(downloads.map(({ name }) => name), ["Breadboard_front.png", "Breadboard_top.svg", "Breadboard.sbproj"]);
    assert.deepEqual(downloads.map(({ url }) => blobs.get(url)?.type), ["image/png", "image/svg+xml", "application/json"]);
    assert.equal(await blobs.get(downloads[1].url)!.text(), svg);
    assert.equal(normalizeProject(JSON.parse(await blobs.get(downloads[2].url)!.text())).board, undefined);
    assert.equal(revoke.mock.callCount(), 0);
    actions.forEach(action => action());
    assert.equal(revoke.mock.callCount(), 3);
  } finally {
    create.mock.restore(); revoke.mock.restore(); timer.mock.restore();
    if (oldDocument) Object.defineProperty(globalThis, "document", oldDocument);
    else Reflect.deleteProperty(globalThis, "document");
  }
});

test("designer placement-only parts draw leads from the body to pads", () => {
  const def = generatePart({ type: "custom-test-dip", name: "Test DIP", generator: "DIP", pins: 4, rows: 2, pitch: 2.54, spacing: 7.62, body: [5, 4], pad: [1, 1] });
  assert.equal(def.simulation, "placement only");
  const drawing = drawPart(def, { id: "u1", type: def.type, x: 0, y: 0 });
  assert.equal([...drawing.matchAll(/class="cv-lead"/g)].length, def.pins.length);
  assert.equal([...drawing.matchAll(/fill="#dcb56b"/g)].length, def.pins.length);
  for (const pin of def.pins) assert.ok(drawing.includes(`x2="${pin.x}" y2="${pin.y}"`));
});
