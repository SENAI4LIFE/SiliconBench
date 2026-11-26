import type { Port } from "../../core/netlist.ts";
import type { Frame } from "../../engine/engine.ts";
import { $, download, esc } from "../dom.ts";
import { t } from "../i18n.ts";
import { pixelTrace } from "../trace.ts";
import { Capture, clip, cursorValues, gestureRange, matchSignal, mismatches, panRange, valueAt, wheelAction, zoomRange, type Sample, type TimeRange, type Trigger, type Waveform } from "./model.ts";
import { exportVcd, importVcd, MAX_VCD_BYTES } from "./vcd.ts";
import { decimalCycles } from "./time.ts";

export const ANALYSER_HELP = "Wheel to zoom; Shift+wheel or drag to pan; pinch to zoom. Drag vertically to scroll signals. Arrows pan; +/− zoom; Shift+arrows move the selected cursor; Home fits.";
const field = (label: string, content: string) => `<label class="sb-field">${t(label)}${content}</label>`;
const button = (action: string, label: string) => `<button class="sb-btn" data-an="${action}">${t(label)}</button>`;

export function analyserControls(): string {
  return `<div class="sb-analyzer-controls"><div class="sb-analyzer-bar">
      ${field("Window", '<select class="sb-select" data-an="window"><option value="1">1 s</option><option value="2">2 s</option><option value="5" selected>5 s</option><option value="10">10 s</option></select>')}
      <button class="sb-btn" data-an="freeze" aria-pressed="false">${t("Freeze")}</button>
      ${button("clear", "Clear")}
      <details class="sb-analyzer-group"><summary>${t("VCD files")}</summary><div class="sb-analyzer-bar">${button("export", "Export VCD")}${button("import", "Import reference VCD")}
      <input type="file" data-an="file" accept=".vcd,text/plain" hidden>
      ${button("remove", "Remove reference")}</div></details>
    </div>
      <span class="sb-note" data-an="status" role="status">${t("Sampled every clock cycle while this view is open.")}</span>
    <details class="sb-analyzer-trigger sb-analyzer-group"><summary>${t("Trigger")}</summary><div class="sb-analyzer-bar">
      ${field("Port", '<select class="sb-select" data-an="port"></select>')}
      ${field("Condition", `<select class="sb-select" data-an="condition"><option value="rising">${t("Rising edge")}</option><option value="falling">${t("Falling edge")}</option><option value="equals">${t("Equals value")}</option></select>`)}
      ${field("Trigger value", '<input class="sb-input" data-an="value" value="1" inputmode="text" size="8">')}
      ${field("Pre-trigger fraction", '<select class="sb-select" data-an="pre"><option value="0">0%</option><option value="0.25">25%</option><option value="0.5" selected>50%</option><option value="0.75">75%</option><option value="1">100%</option></select>')}
      ${button("arm", "Arm trigger")}${button("disarm", "Disarm trigger")}
    </div></details>
    <details class="sb-analyzer-group"><summary>${t("Navigation")}</summary><div class="sb-analyzer-bar">
      ${button("in", "Zoom in")}${button("out", "Zoom out")}${button("left", "Pan left")}${button("right", "Pan right")}${button("fit", "Fit traces")}${button("follow", "Follow capture")}</div></details>
    <details class="sb-analyzer-group"><summary>${t("Cursors")}</summary><div class="sb-analyzer-bar sb-analyzer-navigation">
      ${field("Selected cursor", '<select class="sb-select" data-an="cursor"><option value="0">A</option><option value="1">B</option></select>')}
      ${field("Cursor A (s)", '<input class="sb-input" data-an="a" type="number" step="any" min="0" value="0">')}
      ${field("Cursor B (s)", '<input class="sb-input" data-an="b" type="number" step="any" min="0" value="0">')}
      <output data-an="delta"></output>
    </div></details></div>`;
}

export function analyserDetails(): string {
  return `<p class="sb-note sb-analyzer-help">${t(ANALYSER_HELP)}</p>
    <div class="sb-scroll"><table class="sb-table"><thead><tr>
        ${["Port", "Dir.", "Width", "Value", "Transitions", "Cursor A", "Cursor B", "Reference", "Reference A", "Reference B", "Comparison"].map((s) => `<th scope="col">${t(s)}</th>`).join("")}
    </tr></thead><tbody data-an="table"></tbody></table></div>`;
}

export function timeLabel(seconds: number): string {
  const abs = Math.abs(seconds);
  const [factor, unit] = abs === 0 || abs >= 1 ? [1, "s"] : abs >= 1e-3 ? [1e3, "ms"] : abs >= 1e-6 ? [1e6, "µs"] : abs >= 1e-9 ? [1e9, "ns"] : abs >= 1e-12 ? [1e12, "ps"] : [1e15, "fs"];
  return `${Number((seconds * Number(factor)).toPrecision(6))} ${unit}`;
}

export class LogicAnalyser {
  readonly capture: Capture;
  private readonly root: HTMLElement;
  private readonly ports: Port[];
  private readonly hz: number;
  private readonly signal: AbortSignal;
  private frame: Frame | null = null;
  private reference: Waveform | null = null;
  private mapping: Record<string, string> = Object.create(null) as Record<string, string>;
  private range: TimeRange | null = null;
  private windowS = 5;
  private cursors: [number, number] = [0, 0];
  private selected = 0;
  private active = false;
  private samplingGap = false;
  private rawCycle = 0;
  private epoch = 0;
  private lastDraw = 0;
  private importGeneration = 0;
  private tableKey = "";
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private gesture: { range: TimeRange; x: number; y: number; scroll: number; axis: "x" | "y" | null; distance: number; moved: boolean } | null = null;

  constructor(root: HTMLElement, ports: Port[], hz: number, signal: AbortSignal) {
    this.root = root; this.ports = ports; this.hz = hz; this.signal = signal;
    this.capture = new Capture(ports);
    $(root, "[data-an=port]").innerHTML = ports.map((p) => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join("");
    this.wire();
    this.syncCursors();
    const observer = new ResizeObserver(() => this.draw(true)); observer.observe(root);
    signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  }

  setActive(on: boolean) {
    if (this.active && !on) this.samplingGap = true;
    this.active = on;
    if (on) this.draw(true);
  }

  apply(frame: Frame) {
    const reset = this.frame !== null && frame.cycles < this.rawCycle;
    if (reset) { this.epoch += this.rawCycle + 1; this.samplingGap = true; }
    this.rawCycle = frame.cycles;
    const cycle = frame.cycles + this.epoch;
    this.frame = { ...frame, cycles: cycle };
    if (this.capture.frozen || !this.active) return;
    if (this.samplingGap) {
      this.capture.resumeAfterGap(cycle, frame.ports);
      this.samplingGap = false;
      this.status("Sampling gap in capture");
    } else {
      const trace = this.epoch && frame.trace ? Object.fromEntries(Object.entries(frame.trace).map(([port, changes]) =>
        [port, changes.map(([time, value]) => [time + this.epoch, value] as [number, string])])) : frame.trace;
      this.capture.ingest(cycle, trace ?? {}, frame.ports);
    }
    if (this.capture.fired !== null && this.capture.trigger) {
      this.range = this.triggerRange();
      this.status("Trigger fired"); this.freezeButton();
    } else if (this.capture.overrun) this.status("Trace buffer filled; uncertain earlier samples were discarded.");
    this.draw(this.capture.frozen);
  }

  private triggerRange(): TimeRange {
    const start = Math.max(0, this.capture.fired! - this.capture.trigger!.pre * this.capture.span);
    return { start, end: start + this.capture.span };
  }

  private currentRange(): TimeRange {
    if (this.range) return this.range;
    const end = Math.max(this.windowS * this.hz, this.capture.end);
    return { start: end - this.windowS * this.hz, end };
  }

  private bounds(): TimeRange {
    const current = this.currentRange();
    return { start: Math.min(this.capture.start, this.reference?.start ?? this.capture.start, current.start), end: Math.max(this.capture.end, this.reference?.end ?? 0, current.end, this.capture.start + 1) };
  }

  private status(key: string) { $(this.root, "[data-an=status]").textContent = t(key); }
  private freezeButton() {
    const button = $(this.root, "[data-an=freeze]");
    button.textContent = t(this.capture.frozen ? "Resume" : "Freeze"); button.setAttribute("aria-pressed", String(this.capture.frozen));
  }

  private clear() {
    this.capture.reset(this.frame?.cycles ?? 0, this.frame?.ports ?? {});
    this.samplingGap = false;
    this.range = null; this.cursors = [this.capture.start, this.capture.end]; this.syncCursors();
    this.status(this.capture.frozen ? "Capture frozen" : this.capture.trigger ? "Trigger armed" : "Sampled every clock cycle while this view is open.");
    this.draw(true);
  }

  private syncCursors() {
    (["a", "b"] as const).forEach((key, i) => { $<HTMLInputElement>(this.root, `[data-an=${key}]`).value = String(this.cursors[i] / this.hz); });
    $(this.root, "[data-an=delta]").textContent = t("Δt: {time}", { time: timeLabel((this.cursors[1] - this.cursors[0]) / this.hz) });
  }

  private zoom(factor: number, anchor = 0.5) { this.range = zoomRange(this.currentRange(), factor, anchor, this.bounds()); this.draw(true); }
  private pan(fraction: number) { const r = this.currentRange(); this.range = panRange(r, (r.end - r.start) * fraction, this.bounds()); this.draw(true); }

  private wire() {
    const root = this.root, read = (key: string) => $<HTMLInputElement>(root, `[data-an=${key}]`).value;
    const click = (action: string, fn: () => void) => { $(root, `[data-an=${action}]`).onclick = fn; };
    $<HTMLSelectElement>(root, "[data-an=window]").onchange = () => { this.windowS = Number(read("window")); this.range = null; this.draw(true); };
    click("freeze", () => {
      this.capture.frozen = !this.capture.frozen;
      if (!this.capture.frozen) {
        this.capture.trigger = null; this.capture.fired = null;
        if (this.frame) this.capture.resumeAfterGap(this.frame.cycles, this.frame.ports);
        this.samplingGap = false;
        this.status("Sampling gap in capture");
      } else this.status("Capture frozen");
      this.freezeButton(); this.draw(true);
    });
    click("clear", () => this.clear());
    click("export", () => {
      try { download("capture.vcd", exportVcd(this.capture, this.hz), "text/plain"); }
      catch { this.status("Could not export VCD."); }
    });
    click("import", () => $<HTMLInputElement>(root, "[data-an=file]").click());
    $<HTMLInputElement>(root, "[data-an=file]").onchange = async () => {
      const input = $<HTMLInputElement>(root, "[data-an=file]"), file = input.files?.[0], generation = ++this.importGeneration; input.value = "";
      if (!file) return;
      try {
        if (file.size > MAX_VCD_BYTES) { this.status("VCD files must be at most 20 MB."); return; }
        const source = await file.text();
        if (this.signal.aborted || generation !== this.importGeneration) return;
        const reference = importVcd(source, this.hz);
        this.reference = reference;
        this.mapping = Object.fromEntries(this.ports.map((p) => [p.name, matchSignal(p, reference.signals) ?? ""]));
        this.tableKey = ""; this.status("Reference loaded; dashed waveforms show the reference."); this.draw(true);
      } catch { if (!this.signal.aborted && generation === this.importGeneration) this.status("Could not read VCD. Check its timescale and signal declarations."); }
    };
    click("remove", () => { ++this.importGeneration; this.reference = null; this.mapping = Object.create(null) as Record<string, string>; this.tableKey = ""; this.status("Reference removed"); this.draw(true); });
    const condition = $<HTMLSelectElement>(root, "[data-an=condition]");
    const updateCondition = () => {
      const bus = this.ports.find((p) => p.name === read("port"))?.width !== 1;
      for (const option of condition.options) option.disabled = bus && option.value !== "equals";
      if (bus) condition.value = "equals";
      $<HTMLInputElement>(root, "[data-an=value]").disabled = condition.value !== "equals";
    };
    $<HTMLSelectElement>(root, "[data-an=port]").onchange = updateCondition; condition.onchange = updateCondition; updateCondition();
    click("arm", () => {
      try {
        const trigger: Trigger = { port: read("port"), condition: condition.value as Trigger["condition"], value: condition.value === "equals" ? read("value") : "0", pre: Number(read("pre")) };
        this.capture.arm(trigger, this.windowS * this.hz);
        if (this.frame) this.capture.resumeAfterGap(this.frame.cycles, this.frame.ports);
        this.status("Trigger armed"); this.freezeButton(); this.draw(true);
      } catch { this.status("Enter a decimal, 0x hexadecimal or 0b binary value that fits the port width."); }
    });
    click("disarm", () => { this.capture.trigger = null; this.capture.fired = null; this.range = null; this.status("Trigger disarmed"); });
    click("in", () => this.zoom(0.5)); click("out", () => this.zoom(2));
    click("left", () => this.pan(-0.25)); click("right", () => this.pan(0.25));
    click("fit", () => {
      this.range = { start: Math.min(this.capture.start, this.reference?.start ?? this.capture.start), end: Math.max(this.capture.start + 1, this.capture.end, this.reference?.end ?? 0) }; this.draw(true);
    });
    click("follow", () => { this.range = this.capture.fired !== null && this.capture.trigger ? this.triggerRange() : null; this.draw(true); });
    $<HTMLSelectElement>(root, "[data-an=cursor]").onchange = () => { this.selected = Number(read("cursor")); };
    (["a", "b"] as const).forEach((key, i) => {
      $<HTMLInputElement>(root, `[data-an=${key}]`).onchange = () => {
        try {
          const cycle = decimalCycles(read(key), this.hz);
          if (Number.isFinite(cycle) && cycle >= 0 && cycle <= Number.MAX_SAFE_INTEGER) this.cursors[i] = cycle;
        } catch { /* Keep the cursor when the input is invalid. */ }
        this.syncCursors(); this.draw(true);
      };
    });
    this.wireCanvas();
  }

  private wireCanvas() {
    const canvas = $<HTMLCanvasElement>(this.root, "canvas");
    const geometry = () => { const rect = canvas.getBoundingClientRect(), left = Math.min(130, rect.width * 0.3); return { rect, left, width: Math.max(1, rect.width - left - 10) }; };
    const anchor = (x: number) => { const { rect, left, width } = geometry(); return Math.max(0, Math.min(1, (x - rect.left - left) / width)); };
    canvas.addEventListener("wheel", (event) => {
      event.preventDefault();
      const action = wheelAction(event.deltaX, event.deltaY, event.deltaMode, event.shiftKey, geometry().width);
      if ("pan" in action) this.pan(action.pan);
      else this.zoom(action.zoom, anchor(event.clientX));
    }, { passive: false, signal: this.signal });
    canvas.addEventListener("keydown", (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (!["ArrowLeft", "ArrowRight", "+", "=", "-", "Home", " "].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      if (event.key === "+" || event.key === "=") this.zoom(0.5);
      else if (event.key === "-") this.zoom(2);
      else if (event.key === "Home") $(this.root, "[data-an=fit]").click();
      else if (event.key !== " ") {
        const direction = event.key === "ArrowLeft" ? -1 : 1;
        if (event.shiftKey) {
          this.cursors[this.selected] = Math.max(0, this.cursors[this.selected] + direction * Math.max(1, (this.currentRange().end - this.currentRange().start) / 100)); this.syncCursors(); this.draw(true);
        } else this.pan(direction * 0.1);
      }
    }, { signal: this.signal });
    const begin = () => {
      const points = [...this.pointers.values()];
      this.gesture = { range: this.currentRange(), x: points.reduce((sum, p) => sum + p.x, 0) / points.length, y: points.reduce((sum, p) => sum + p.y, 0) / points.length, scroll: $(this.root, ".sb-analyzer-content").scrollTop, axis: null, distance: points.length > 1 ? Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y) : 0, moved: points.length > 1 };
    };
    canvas.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      canvas.focus(); canvas.setPointerCapture(event.pointerId); this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY }); begin();
    }, { signal: this.signal });
    canvas.addEventListener("pointermove", (event) => {
      if (!this.pointers.has(event.pointerId) || !this.gesture) return;
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const points = [...this.pointers.values()], x = points.reduce((sum, p) => sum + p.x, 0) / points.length, y = points.reduce((sum, p) => sum + p.y, 0) / points.length, gesture = this.gesture;
      const dx = x - gesture.x, dy = y - gesture.y;
      if (Math.max(Math.abs(dx), Math.abs(dy)) > 3 || points.length > 1) gesture.moved = true;
      if (!gesture.moved) return;
      if (points.length === 1) {
        gesture.axis ??= Math.abs(dy) > Math.abs(dx) ? "y" : "x";
        if (gesture.axis === "y") { $(this.root, ".sb-analyzer-content").scrollTop = gesture.scroll - dy; return; }
      }
      const distance = points.length > 1 ? Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y) : 0;
      this.range = gestureRange(gesture.range, distance > 0 && gesture.distance > 0 ? gesture.distance / distance : 1, anchor(gesture.x), (x - gesture.x) / geometry().width, this.bounds()); this.draw(true);
    }, { signal: this.signal });
    const end = (event: PointerEvent) => {
      if (!this.pointers.has(event.pointerId)) return;
      if (event.type === "pointerup" && this.gesture && !this.gesture.moved) {
        const range = this.currentRange(); this.cursors[this.selected] = range.start + anchor(event.clientX) * (range.end - range.start); this.syncCursors(); this.draw(true);
      }
      this.pointers.delete(event.pointerId);
      if (this.pointers.size) { begin(); this.gesture!.moved = true; } else this.gesture = null;
    };
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) canvas.addEventListener(type, end as EventListener, { signal: this.signal });
  }

  draw(force = false) {
    const now = performance.now();
    if (!this.active || (!force && now - this.lastDraw < 66)) return;
    this.lastDraw = now;
    const canvas = $<HTMLCanvasElement>(this.root, "canvas"), W = canvas.clientWidth;
    if (!W) return;
    const range = this.currentRange(), span = Math.max(1, range.end - range.start), L = this.reference ? 42 : 28, H = this.ports.length * L + 28;
    const dpr = Math.min(2, devicePixelRatio || 1);
    canvas.style.height = `${H}px`;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
    const g = canvas.getContext("2d"); if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    const cs = getComputedStyle(this.root), col = (name: string) => cs.getPropertyValue(name).trim();
    const x0 = Math.min(130, W * 0.3), width = Math.max(1, W - x0 - 10), xOf = (cycle: number) => x0 + (cycle - range.start) / span * width;
    g.font = "11px ui-monospace, Consolas, monospace"; g.lineWidth = 1;
    const ticks = Math.max(1, Math.min(8, Math.floor(width / 100)));
    for (let i = 0; i <= ticks; i++) {
      const cycle = range.start + span * i / ticks, x = xOf(cycle);
      g.strokeStyle = col("--sb-border"); g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H - 20); g.stroke();
      g.fillStyle = col("--sb-text-3"); g.textAlign = i === ticks ? "right" : "left"; g.fillText(timeLabel(cycle / this.hz), x, H - 6);
    }
    g.textAlign = "left";
    const comparisons = new Map<string, TimeRange[]>();
    this.ports.forEach((p, index) => {
      const y = index * L + 4, referenceName = this.mapping[p.name], ref = this.reference?.history[referenceName];
      const overlap = { start: Math.max(range.start, this.capture.start, this.reference?.start ?? 0), end: Math.min(range.end, this.capture.end, this.reference?.end ?? this.capture.end) };
      const errors = ref ? mismatches(this.capture.history[p.name] ?? [], ref, overlap) : [];
      comparisons.set(p.name, errors);
      g.fillStyle = col("--sb-text"); g.save(); g.beginPath(); g.rect(0, y, x0 - 4, L); g.clip(); g.fillText(p.name, 8, y + 15); g.restore();
      g.save(); g.beginPath(); g.rect(x0, y, width, L); g.clip();
      for (const error of errors) { g.fillStyle = col("--sb-danger"); g.globalAlpha = 0.15; g.fillRect(xOf(error.start), y, Math.max(2, xOf(error.end) - xOf(error.start)), L - 2); g.globalAlpha = 1; }
      const draw = (samples: Sample[], start: number, end: number, reference: boolean) => {
        const from = Math.max(range.start, start), to = Math.min(range.end, end); if (to < from) return;
        const points = pixelTrace(clip(samples, from, to), from, to, Math.ceil(width));
        g.strokeStyle = col(reference ? "--sb-warn" : "--sb-accent"); g.fillStyle = col(reference ? "--sb-warn" : "--sb-text"); g.lineWidth = 1.5; g.setLineDash(reference ? [4, 3] : []);
        const base = y + (reference ? 18 : 0), high = base + 3, low = base + 17;
        if (p.width === 1) {
          g.beginPath(); points.forEach(([c, v], i) => {
            const a = xOf(c), b = xOf(points[i + 1]?.[0] ?? to), level = v === "1" ? high : v === "0" ? low : (high + low) / 2;
            if (!i) g.moveTo(a, level); else g.lineTo(a, level); g.lineTo(b, level);
            if (/[xz]/.test(v) && b - a > 10) g.fillText(v, a + 2, base + 12);
          }); g.stroke();
        } else points.forEach(([c, v], i) => {
          const a = xOf(c), b = xOf(points[i + 1]?.[0] ?? to);
          g.strokeRect(a, high, Math.max(0, b - a), low - high);
          const label = /[xz]/.test(v) ? v : BigInt("0b" + v).toString(16).toUpperCase();
          if (b - a > label.length * 7 + 8) g.fillText(label, a + 4, base + 13);
        }); g.setLineDash([]);
      };
      draw(this.capture.history[p.name] ?? [], this.capture.start, this.capture.end, false);
      if (ref && this.reference) draw(ref, this.reference.start, this.reference.end, true);
      g.restore();
    });
    const marker = (cycle: number, label: string, color: string) => {
      if (cycle < range.start || cycle > range.end) return;
      const x = xOf(cycle); g.strokeStyle = col(color); g.fillStyle = col(color); g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H - 20); g.stroke(); g.fillText(label, Math.min(x + 3, W - 12), 11);
    };
    this.cursors.forEach((cycle, i) => marker(cycle, i ? "B" : "A", i ? "--sb-warn" : "--sb-ok"));
    if (this.capture.fired !== null) marker(this.capture.fired, "T", "--sb-danger");
    this.updateTable(comparisons, range);
  }

  private updateTable(comparisons: Map<string, TimeRange[]>, range: TimeRange) {
    const table = $(this.root, "[data-an=table]");
    // Keep mapping controls mounted while values update so keyboard focus survives live capture.
    const key = JSON.stringify([this.reference?.signals ?? [], this.ports]);
    if (key !== this.tableKey) {
      this.tableKey = key;
      table.innerHTML = this.ports.map((p) => `<tr><th scope="row"><code>${esc(p.name)}</code></th><td>${p.dir === "input" ? "IN" : "OUT"}</td><td>${p.width}</td><td data-value></td><td data-transitions></td><td data-a></td><td data-b></td><td><select class="sb-select" data-map="${esc(p.name)}" aria-label="${esc(t("Reference for {signal}", { signal: p.name }))}"><option value="">${t("No reference")}</option>${(this.reference?.signals ?? []).filter((s) => s.width === p.width).map((s) => `<option value="${esc(s.name)}"${this.mapping[p.name] === s.name ? " selected" : ""}>${esc(s.name)}</option>`).join("")}</select></td><td data-ra></td><td data-rb></td><td data-comparison></td></tr>`).join("");
      table.querySelectorAll<HTMLSelectElement>("[data-map]").forEach((select) => { select.onchange = () => { this.mapping[select.dataset.map!] = select.value; this.draw(true); }; });
    }
    const a = cursorValues(this.capture, this.cursors[0]), b = cursorValues(this.capture, this.cursors[1]);
    const ra = this.reference ? cursorValues(this.reference, this.cursors[0]) : {}, rb = this.reference ? cursorValues(this.reference, this.cursors[1]) : {};
    this.ports.forEach((p, i) => {
      const row = table.children[i], samples = this.capture.history[p.name] ?? [], ref = this.mapping[p.name];
      const set = (attr: string, value: string) => { row.querySelector(`[data-${attr}]`)!.textContent = value; };
      set("value", valueAt(samples, this.capture.end) ?? "—");
      set("transitions", String(samples.filter(([c]) => c > Math.max(this.capture.start, range.start) && c <= Math.min(this.capture.end, range.end)).length));
      set("a", a[p.name] ?? "—"); set("b", b[p.name] ?? "—"); set("ra", ra[ref] ?? "—"); set("rb", rb[ref] ?? "—");
      const overlap = this.reference && Math.min(range.end, this.capture.end, this.reference.end) >= Math.max(range.start, this.capture.start, this.reference.start, samples[0]?.[0] ?? Infinity, this.reference.history[ref]?.[0]?.[0] ?? Infinity);
      const error = !!comparisons.get(p.name)?.length;
      set("comparison", t(!ref ? "No reference" : !overlap ? "No overlap" : error ? "Mismatch" : "Match"));
      row.classList.toggle("sb-analyzer-mismatch", error);
    });
  }
}
