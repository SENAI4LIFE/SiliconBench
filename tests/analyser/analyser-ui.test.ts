import { test } from "node:test";
import assert from "node:assert/strict";
import type { Port } from "../../src/core/netlist.ts";
import type { Frame } from "../../src/engine/engine.ts";
import { LogicAnalyser } from "../../src/ui/analyser/view.ts";
import { getLang, setLang } from "../../src/ui/i18n.ts";

type Handler = (event: Record<string, unknown>) => unknown;

/** Small DOM adapter: exercise actual controller events without a browser dependency. */
class Element {
  value = "";
  textContent = "";
  disabled = false;
  dataset: Record<string, string> = {};
  options: Element[] = [];
  files: { size: number; text(): Promise<string> }[] = [];
  children: Element[] = [];
  attributes = new Map<string, string>();
  fields = new Map<string, Element>();
  classes = new Set<string>();
  events = new Map<string, Handler>();
  onclick: (() => unknown) | null = null;
  onchange: (() => unknown) | null = null;
  clientWidth = 360;
  width = 0;
  height = 0;
  scrollTop = 0;
  style: Record<string, string> = {};
  classList = { toggle: (key: string, on: boolean) => { if (on) this.classes.add(key); else this.classes.delete(key); } };
  private html = "";
  set innerHTML(value: string) {
    this.html = value;
    const names = [...value.matchAll(/data-map="([^"]+)"/g)].map((m) => m[1]);
    this.children = names.map((name) => {
      const row = new Element(), select = row.querySelector("[data-map]"); select.dataset.map = name; return row;
    });
  }
  get innerHTML() { return this.html; }
  querySelector(selector: string): Element { if (!this.fields.has(selector)) this.fields.set(selector, new Element()); return this.fields.get(selector)!; }
  querySelectorAll() { return this.children.map((row) => row.querySelector("[data-map]")); }
  setAttribute(key: string, value: string) { this.attributes.set(key, value); }
  click() { return this.onclick?.(); }
  addEventListener(type: string, handler: Handler) { this.events.set(type, handler); }
  getBoundingClientRect() { return { left: 0, top: 0, width: this.clientWidth }; }
  focus() {}
  setPointerCapture() {}
  coordinates: number[][] = [];
  getContext() {
    const record = (...args: unknown[]) => {
      const numbers = args.filter((v): v is number => typeof v === "number"); assert.ok(numbers.every(Number.isFinite)); this.coordinates.push(numbers);
    };
    return { setTransform: record, clearRect: record, beginPath() {}, moveTo: record, lineTo: record, stroke() {}, fillText: record, save() {}, restore() {}, rect: record, clip() {}, fillRect: record, strokeRect: record, setLineDash() {} };
  }
}

const ports = [{ name: "flag", width: 1, dir: "output", left: 0, right: 0 }, { name: "data", width: 4, dir: "output", left: 3, right: 0 }] as Port[];
const frame = (cycles: number, flag = "0", data = "3", trace: Frame["trace"] = {}): Frame => ({ cycles, ports: { flag, data }, trace, ratio: 1, running: true, powered: true, lit: {}, inputs: {} });

function fixture(hz = 10) {
  const root = new Element(), abort = new AbortController();
  const field = (name: string) => root.querySelector(`[data-an=${name}]`);
  field("port").value = "flag"; field("condition").value = "rising"; field("pre").value = "0.5"; field("value").value = "1";
  field("condition").options = ["rising", "falling", "equals"].map((value) => { const e = new Element(); e.value = value; return e; });
  const analyser = new LogicAnalyser(root as unknown as HTMLElement, ports, hz, abort.signal);
  const canvas = root.querySelector("canvas");
  analyser.setActive(true); analyser.apply(frame(0));
  return { root, abort, field, analyser, canvas, emit: (type: string, event: Record<string, unknown>) => canvas.events.get(type)!({ type, preventDefault() {}, stopPropagation() {}, ...event }) };
}

test("analyser controller, keyboard, touch and import lifecycle", async (context) => {
  const keys = ["ResizeObserver", "devicePixelRatio", "getComputedStyle"] as const;
  const descriptors = keys.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
  let disconnected = 0;
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class { observe() {} disconnect() { disconnected++; } } });
  Object.defineProperty(globalThis, "devicePixelRatio", { configurable: true, value: 1 });
  Object.defineProperty(globalThis, "getComputedStyle", { configurable: true, value: () => ({ getPropertyValue: () => "#123456" }) });
  const lang = getLang(); setLang("en");
  try {
    await context.test("decimal cursor times select the value at the exact transition boundary", () => {
      const { analyser, field } = fixture(100);
      analyser.apply(frame(100, "1", "3", { flag: [[58, "1"]] }));
      field("a").value = "0.58"; field("a").onchange!();
      assert.equal(field("table").children[0].querySelector("[data-a]").textContent, "1");
      field("a").value = "0.579999999999"; field("a").onchange!();
      assert.equal(field("table").children[0].querySelector("[data-a]").textContent, "0");
    });
    await context.test("renders finite canvas coordinates at widths below 400 px", () => {
      const { analyser, canvas, field } = fixture();
      analyser.apply(frame(12, "1", "5", { flag: [[6, "1"]], data: [[8, "5"]] })); analyser.draw(true);
      assert.equal(canvas.width, 360); assert.ok(canvas.coordinates.length > 20);
      assert.equal(field("table").children[1].querySelector("[data-value]").textContent, "0101");
      const mapping = field("table").children[0].querySelector("[data-map]");
      analyser.apply(frame(13)); analyser.draw(true);
      assert.equal(field("table").children[0].querySelector("[data-map]"), mapping, "live redraw keeps focused selects mounted");
    });
    await context.test("trigger freezes displayed values, preserves capture across hidden panes and resumes with a sampling gap", () => {
      const { analyser, field, abort } = fixture(); field("arm").click();
      analyser.apply(frame(10, "0", "7", { flag: [[4, "1"], [5, "0"]], data: [[3, "5"], [7, "7"]] }));
      assert.equal(analyser.capture.frozen, false); assert.equal(analyser.capture.fired, 4);
      analyser.apply(frame(35, "0", "9", { data: [[25, "8"], [30, "9"]] }));
      assert.equal(analyser.capture.frozen, true); assert.equal(analyser.capture.end, 29);
      assert.equal(field("freeze").attributes.get("aria-pressed"), "true");
      assert.equal(field("table").children[1].querySelector("[data-value]").textContent, "1000");
      analyser.setActive(false); analyser.apply(frame(40)); analyser.setActive(true); assert.equal(analyser.capture.end, 29);
      field("freeze").click(); assert.equal(analyser.capture.frozen, false); assert.equal(analyser.capture.start, 0); assert.equal(analyser.capture.end, 40); assert.equal(analyser.capture.trigger, null);
      assert.deepEqual(analyser.capture.history.data.slice(-2), [[30, "xxxx"], [40, "0011"]]);
      abort.abort(); assert.ok(disconnected > 0);
    });
    await context.test("18 retains an unfrozen buffer, cursor and zoom across views and clears explicitly", () => {
      const { analyser, field } = fixture();
      analyser.apply(frame(10, "1", "5", { flag: [[5, "1"]] }));
      field("a").value = "0.5"; field("a").onchange!();
      field("in").click();
      const range = Reflect.get(analyser, "range");
      analyser.setActive(false);
      analyser.apply(frame(20));
      analyser.setActive(true);
      assert.equal(Reflect.get(analyser, "range"), range);
      assert.equal(field("a").value, "0.5");
      assert.deepEqual(analyser.capture.history.flag, [[0, "0"], [5, "1"]]);
      analyser.apply(frame(21));
      assert.deepEqual(analyser.capture.history.flag, [[0, "0"], [5, "1"], [11, "x"], [21, "0"]]);
      assert.match(field("status").textContent, /Sampling gap/);
      field("clear").click();
      assert.deepEqual(analyser.capture.history.flag, [[21, "0"]]);
    });
    await context.test("validates bus equals values before replacing an existing capture", () => {
      const { analyser, field } = fixture();
      field("port").value = "data"; field("port").onchange!();
      assert.equal(field("condition").value, "equals"); assert.equal(field("condition").options[0].disabled, true);
      field("value").value = "16"; field("arm").click(); assert.equal(analyser.capture.trigger, null);
      assert.match(field("status").textContent, /fits the port width/);
      field("value").value = "0x5"; field("arm").click();
      analyser.apply(frame(8, "0", "5", { data: [[6, "5"]] })); assert.equal(analyser.capture.fired, 6);
    });
    await context.test("keyboard and pointer interaction updates both cursor readouts and their delta", () => {
      const { analyser, field, emit } = fixture();
      analyser.apply(frame(10, "1", "5", { flag: [[6, "1"]], data: [[8, "5"]] }));
      field("a").value = "0.5"; field("a").onchange!(); field("b").value = "0.8"; field("b").onchange!();
      assert.equal(field("delta").textContent, "Δt: 300 ms");
      const rows = field("table").children;
      assert.equal(rows[0].querySelector("[data-a]").textContent, "0"); assert.equal(rows[0].querySelector("[data-b]").textContent, "1");
      assert.equal(rows[1].querySelector("[data-b]").textContent, "0101");
      field("cursor").value = "1"; field("cursor").onchange!(); emit("keydown", { key: "ArrowRight", shiftKey: true });
      assert.equal(field("b").value, "0.9");
      emit("pointerdown", { button: 0, pointerId: 1, clientX: 108, clientY: 10 }); emit("pointerup", { pointerId: 1, clientX: 108, clientY: 10 });
      assert.equal(field("b").value, "0"); assert.equal(field("a").value, "0.5");
      field("b").value = "999"; field("b").onchange!(); assert.equal(rows[0].querySelector("[data-b]").textContent, "—");
      field("a").value = ""; field("a").onchange!(); assert.equal(field("a").value, "0.5");
    });
    await context.test("VCD imports update overlays, mismatch markers and reference cursor values", async () => {
      const { analyser, field } = fixture();
      analyser.apply(frame(10, "1", "3", { flag: [[6, "1"]] }));
      const source = "$timescale 100 ms $end $scope module tb $end $var wire 1 ! flag $end $upscope $end $enddefinitions $end #0 0! #5 1! #10";
      field("file").files = [{ size: source.length, text: async () => source }]; await field("file").onchange!();
      const row = field("table").children[0]; assert.equal(row.querySelector("[data-comparison]").textContent, "Mismatch");
      assert.equal(row.classes.has("sb-analyzer-mismatch"), true);
      field("a").value = "0.5"; field("a").onchange!(); assert.equal(row.querySelector("[data-ra]").textContent, "1");
      field("remove").click(); assert.equal(field("table").children[0].querySelector("[data-comparison]").textContent, "No reference");
    });
    await context.test("vertical touch drags scroll the signal list without moving a cursor", () => {
      const { root, field, emit } = fixture();
      emit("pointerdown", { button: 0, pointerId: 1, clientX: 200, clientY: 100 });
      emit("pointermove", { pointerId: 1, clientX: 201, clientY: 50 });
      emit("pointerup", { pointerId: 1, clientX: 201, clientY: 50 });
      assert.equal(root.querySelector(".sb-analyzer-content").scrollTop, 50);
      assert.equal(field("a").value, "0");
    });
    await context.test("late or failed file reads do not replace a removed reference or touch a disposed view", async () => {
      const { field, abort } = fixture(); let resolve!: (source: string) => void;
      field("file").files = [{ size: 1, text: () => new Promise<string>((r) => { resolve = r; }) }];
      const pending = field("file").onchange!(); field("remove").click(); resolve("invalid"); await pending;
      assert.equal(field("status").textContent, "Reference removed");
      field("file").files = [{ size: 1, text: async () => "invalid" }]; await field("file").onchange!();
      assert.match(field("status").textContent, /Could not read VCD/);
      field("file").files = [{ size: 1, text: () => new Promise<string>((r) => { resolve = r; }) }];
      const disposed = field("file").onchange!(), before = field("status").textContent; abort.abort(); resolve("invalid"); await disposed;
      assert.equal(field("status").textContent, before);
    });
  } finally {
    keys.forEach((key, i) => { if (descriptors[i]) Object.defineProperty(globalThis, key, descriptors[i]!); else Reflect.deleteProperty(globalThis, key); });
    setLang(lang);
  }
});
