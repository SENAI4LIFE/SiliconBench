import { test } from "node:test";
import assert from "node:assert/strict";
import { CATALOG, type PartDef } from "../../src/circuit/catalog.ts";
import { boardThumbnail, CircuitView, drawPart, drawThumbnail } from "../../src/ui/circuit-view.ts";
import { decimalCycles } from "../../src/ui/analyser/time.ts";
import { svgThumbnail } from "../../src/ui/thumbnail.ts";

test("decimal cursor conversion preserves exact boundaries and real fractional cycles", () => {
  assert.equal(decimalCycles("0.58", 100), 58);
  assert.equal(decimalCycles("5.8e-1", 100), 58);
  assert.equal(decimalCycles(".29", 100), 29);
  assert.equal(decimalCycles(".585", 100), 58.5);
  assert.ok(decimalCycles("0.579999999999", 100) < 58);
  for (const text of ["", "NaN", "Infinity", "0x10", "1e10000"]) assert.throws(() => decimalCycles(text, 100));
});

test("each board thumbnail caches the full drawing and one raster per data revision", async () => {
  const boards = CATALOG.filter(d => d.category === "boards");
  const drawings = new Set<string>();
  for (const original of boards) {
    const def = { ...original, type: `thumbnail-test-${original.type}` };
    const drawing = drawThumbnail(def);
    assert.equal(drawing, drawPart(def, { id: "preview", type: def.type, x: 0, y: 0 }));
    drawings.add(drawing);
    let calls = 0;
    const rasterize = async (svg: string) => { calls++; assert.ok(svg.includes(drawing)); return "data:image/png;base64,cHJldmlldw=="; };
    const first = boardThumbnail(def, rasterize), second = boardThumbnail(def, rasterize);
    assert.equal(first, second); assert.equal(await first, await second); assert.equal(calls, 1);
    def.w += 0.1;
    await boardThumbnail(def, rasterize); assert.equal(calls, 2);
  }
  assert.equal(drawings.size, boards.length);
  const failing: PartDef = { ...boards[0], type: "thumbnail-failing" };
  let failures = 0;
  const fail = async () => { failures++; throw new Error("No canvas"); };
  assert.equal(await boardThumbnail(failing, fail), null);
  assert.equal(await boardThumbnail(failing, fail), null); assert.equal(failures, 1);
  assert.ok(drawThumbnail(failing).includes("<"), "full SVG remains available as fallback");
});

test("SVG thumbnail rasterization fits all artwork, draws a small PNG and releases resources", async () => {
  const keys = ["document", "Image", "XMLSerializer", "getComputedStyle"] as const;
  const saved = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  const create = URL.createObjectURL, revoke = URL.revokeObjectURL;
  const attributes = new Map<string, string>(), drawn: unknown[][] = [];
  let removed = 0, revoked = 0, failImage = false, failCanvas = false;
  const svg = { setAttribute: (key: string, value: string) => attributes.set(key, value), getBBox: () => ({ x: -2, y: -1, width: 30, height: 20 }),
    querySelectorAll: () => [], style: { setProperty() {} } };
  const canvas = { width: 0, height: 0, getContext: () => failCanvas ? null : ({ drawImage: (...args: unknown[]) => drawn.push(args) }), toDataURL: () => "data:image/png;base64,cGl4ZWxz" };
  try {
    Object.defineProperty(globalThis, "document", { configurable: true, value: {
      body: { append() {} }, createElement: (tag: string) => tag === "canvas" ? canvas : { style: {}, innerHTML: "", querySelector: () => svg, remove: () => removed++ }
    } });
    Object.defineProperty(globalThis, "Image", { configurable: true, value: class {
      onload = () => {}; onerror = () => {};
      set src(_value: string) { if (failImage) this.onerror(); else this.onload(); }
    } });
    Object.defineProperty(globalThis, "XMLSerializer", { configurable: true, value: class { serializeToString() { return "<svg/>"; } } });
    Object.defineProperty(globalThis, "getComputedStyle", { configurable: true, value: () => ({ getPropertyValue: () => "#123456" }) });
    URL.createObjectURL = () => "blob:thumbnail"; URL.revokeObjectURL = () => { revoked++; };
    assert.match(await svgThumbnail("<svg/>"), /^data:image\/png;/);
    assert.equal(canvas.width, 88); assert.equal(canvas.height, 60);
    assert.equal(attributes.get("viewBox"), "-2.3 -1.3 30.6 20.6");
    assert.deepEqual(drawn[0].slice(1), [0, 0, 88, 60]);
    failImage = true; await assert.rejects(svgThumbnail("<svg/>"));
    failImage = false; failCanvas = true; await assert.rejects(svgThumbnail("<svg/>"));
    assert.equal(removed, 3); assert.equal(revoked, 3);
  } finally {
    URL.createObjectURL = create; URL.revokeObjectURL = revoke;
    keys.forEach((key, i) => { if (saved[i]) Object.defineProperty(globalThis, key, saved[i]!); else Reflect.deleteProperty(globalThis, key); });
  }
});

test("The primary editing tools stay on the toolbar and Probe shares the overflow with the independent plotter toggle", () => {
  const template = Reflect.get(CircuitView.prototype, "template").call({ fpga: CATALOG.find(d => d.category === "boards"), tool: "select", alloy: "Sn63Pb37", tipTemp: 350 }) as string;
  const segment = /<div class="sb-seg">([\s\S]*?)<\/div>/.exec(template)![1];
  assert.deepEqual([...segment.matchAll(/data-tool="([^"]+)"/g)].map(m => m[1]), ["select", "wire"]);
  const overflow = /data-drawer="more" hidden>\s*<div class="cv-actions">([\s\S]*?)<\/div>/.exec(template)![1];
  assert.deepEqual([...overflow.matchAll(/data-tool="([^"]+)"/g)].map(m => m[1]), ["solder", "delete", "probe"]);
  assert.match(template, /data-act="instruments" aria-expanded="false">[^<]+<\/button>/);
  const nodes = new Map<string, { hidden: boolean; dataset: Record<string, string>; setAttribute(key: string, value: string): void; attributes: Map<string, string> }>();
  const node = (key: string) => {
    if (!nodes.has(key)) nodes.set(key, { hidden: true, dataset: {}, attributes: new Map(), setAttribute(k, v) { this.attributes.set(k, v); } });
    return nodes.get(key)!;
  };
  const context = { root: { querySelector: node, querySelectorAll: () => [] }, overlay: { innerHTML: "" }, state: null,
    showInstruments(visible: boolean) { Reflect.get(CircuitView.prototype, "showInstruments").call(this, visible); } };
  const setTool = (tool: string) => Reflect.get(CircuitView.prototype, "setTool").call(context, tool);
  setTool("probe"); assert.equal(node("[data-instruments]").hidden, false);
  for (const tool of ["select", "wire", "solder", "delete"]) { setTool(tool); assert.equal(node("[data-instruments]").hidden, false); }
  context.showInstruments(false); setTool("wire"); assert.equal(node("[data-instruments]").hidden, true);
  context.showInstruments(true); assert.equal(node("[data-act=instruments]").attributes.get("aria-expanded"), "true");
});
