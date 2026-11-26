import { partDef } from "../../circuit/catalog.ts";
import type { CircuitDoc } from "../../circuit/model.ts";
import { pinKey } from "../../circuit/model.ts";
import type { Nets } from "../../circuit/nets.ts";
import type { CircuitState, SimInput } from "../../circuit/sim.ts";
import { esc } from "../dom.ts";
import { t } from "../i18n.ts";
import { drawPlot, SERIES_COLORS } from "./canvas.ts";
import { inspectNet } from "./probe.ts";
import { SerialPlot } from "./serial.ts";

export interface InstrumentSnapshot {
  doc: CircuitDoc; nets: Nets; state: CircuitState | null; input: SimInput; opaquePins: Set<string>; serial: Map<string, string>;
  serialOffsets?: Map<string, number | undefined>; serialStartsLine?: Map<string, boolean | undefined>;
}

export class InstrumentPanel {
  private key = "";
  private pinSignature = "";
  private boardSignature = "";
  private readonly plots = new Map<string, SerialPlot>();
  private readonly pin: HTMLSelectElement;
  private readonly board: HTMLSelectElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly observer: ResizeObserver;
  private readonly root: HTMLElement;
  private readonly snapshot: () => InstrumentSnapshot;
  private readonly highlight: (key: string) => void;

  constructor(root: HTMLElement, snapshot: () => InstrumentSnapshot, highlight: (key: string) => void) {
    this.root = root; this.snapshot = snapshot; this.highlight = highlight;
    root.innerHTML = `<button class="sb-btn cv-instrument-close" data-close-instruments>${t("Close instruments")}</button><div class="cv-instrument"><h4>${t("Logic probe / multimeter")}</h4>
      <label class="sb-field">${t("Probe pin")}<select class="sb-select" data-probe-pin></select></label>
      <p class="sb-note">${t("Click a pin or wire, or select a pin here.")}</p>
      <dl class="cv-facts"><dt>${t("Net")}</dt><dd data-probe-net></dd><dt>${t("Logic level")}</dt><dd data-probe-level></dd><dt>${t("DC voltage")}</dt><dd data-probe-voltage></dd><dt>${t("Branch current")}</dt><dd data-probe-current></dd><dt>${t("Part power")}</dt><dd data-probe-power></dd><dt>${t("Drivers")}</dt><dd data-probe-drivers></dd></dl><p class="sb-note">${t("DC estimates use heuristic source resistance and LED curves; see Circuit model sources. Current follows the component branch; power is the part total.")}</p></div>
      <div class="cv-instrument"><h4>${t("Serial plotter")}</h4><label class="sb-field">${t("Arduino board")}<select class="sb-select" data-plot-board></select></label>
      <p class="sb-note">${t("Numbers separated by commas, spaces or tabs; optional name:value. Last 300 samples, up to 8 series. Autoscale.")}</p>
      <button class="sb-btn" data-plot-pause aria-pressed="false">${t("Pause plot")}</button>
      <canvas class="cv-plot" role="img" aria-label="${t("Serial plotter")}"></canvas><p class="sb-note" data-plot-values></p><div class="cv-plot-legend" data-plot-legend></div></div>`;
    this.pin = root.querySelector("[data-probe-pin]")!; this.board = root.querySelector("[data-plot-board]")!;
    this.canvas = root.querySelector("canvas")!;
    this.pin.onchange = () => this.select(this.pin.value);
    this.board.onchange = () => this.update();
    root.querySelector<HTMLButtonElement>("[data-plot-pause]")!.onclick = () => {
      const plot = this.plots.get(this.board.value); if (!plot) return;
      // Consume the monitor at the transition so paused samples are never replayed.
      this.consume(plot, this.snapshot(), this.board.value); plot.paused = !plot.paused; this.update();
    };
    this.observer = new ResizeObserver(() => { if (!root.hidden) this.update(); }); this.observer.observe(this.canvas);
  }

  select(key: string) { this.key = key; this.update(); this.highlight(key); }

  update() {
    if (this.root.hidden) return;
    const s = this.snapshot();
    const pins = s.doc.parts.flatMap(p => (s.nets.defs.get(p.id)?.pins ?? []).map(q => ({ key: pinKey(p.id, q.id), label: `${p.id} · ${q.label ?? q.id}` })));
    const signature = JSON.stringify(pins);
    if (signature !== this.pinSignature) {
      this.pinSignature = signature;
      this.pin.innerHTML = `<option value="">${t("Choose a pin")}</option>` + pins.map(p => `<option value="${esc(p.key)}">${esc(p.label)}</option>`).join("");
    }
    if (!pins.some(p => p.key === this.key)) this.key = "";
    this.pin.value = this.key;
    const probe = inspectNet(s.doc, s.nets, s.state, this.key, s.input, s.opaquePins);
    const put = (field: string, value: string) => { this.root.querySelector(`[data-probe-${field}]`)!.textContent = value; };
    put("net", probe?.net ?? t("Choose a pin"));
    put("level", probe?.level === 1 ? t("High (1)") : probe?.level === 0 ? t("Low (0)") : t("not modelled"));
    put("voltage", probe?.voltage == null ? t("not modelled") : `${Number(probe.voltage.toPrecision(5))} V`);
    put("current", probe?.current == null ? t("not modelled") : `${(probe.current * 1000).toPrecision(5)} mA`);
    put("power", probe?.power == null ? t("not modelled") : `${probe.power.toPrecision(5)} W`);
    put("drivers", probe ? [...probe.drivers.map(d => `${d.key} (${t(d.kind)})`), ...(!probe.driversKnown ? [t("not modelled")] : [])].join(", ") || t("No modelled drivers") : t("not modelled"));
    const boards = s.doc.parts.filter(p => partDef(p.type)?.role === "avr");
    this.board.title = t("Only boards with an executable AVR runtime provide serial data; other boards are placement only.");
    const boardSignature = JSON.stringify(boards.map(p => [p.id, p.type]));
    if (boardSignature !== this.boardSignature) {
      this.boardSignature = boardSignature; const previous = this.board.value;
      this.board.innerHTML = boards.length ? boards.map(p => `<option value="${esc(p.id)}">${esc(p.id)} · ${esc(t(s.nets.defs.get(p.id)?.name ?? p.type))}</option>`).join("") : `<option value="">${t("Add an Arduino board")}</option>`;
      if (boards.some(p => p.id === previous)) this.board.value = previous;
      for (const id of this.plots.keys()) if (!boards.some(p => p.id === id)) this.plots.delete(id);
    }
    const id = this.board.value;
    if (!this.plots.has(id)) this.plots.set(id, new SerialPlot());
    const plot = this.plots.get(id)!; this.consume(plot, s, id);
    const pause = this.root.querySelector<HTMLButtonElement>("[data-plot-pause]")!;
    pause.disabled = !id; pause.setAttribute("aria-pressed", String(plot.paused)); pause.textContent = t(plot.paused ? "Resume plot" : "Pause plot");
    const latest = plot.rows.at(-1);
    this.root.querySelector("[data-plot-values]")!.textContent = latest ? [...latest].map(([name, value]) => `${name}: ${value}`).join(", ") : t("Waiting for numeric serial lines.");
    this.root.querySelector("[data-plot-legend]")!.innerHTML = plot.names.map((name, i) => `<span><i style="background:var(${SERIES_COLORS[i]})"></i>${i + 1}: ${esc(name)}</span>`).join("");
    drawPlot(this.canvas, plot);
  }

  private consume(plot: SerialPlot, s: InstrumentSnapshot, id: string) {
    plot.update(s.serial.get(id) ?? "", s.serialOffsets?.get(id), s.serialStartsLine?.get(id));
  }

  dispose() { this.observer.disconnect(); }
}
