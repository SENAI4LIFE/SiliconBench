import { CONNECTION_HEADERS, connectionRows, latexTable } from "../circuit/connections.ts";
import { buildSchematic, schematicSvg } from "../circuit/schematic.ts";
import { SchematicView } from "./schematic-view.ts";
import { canvasPng, parseArtwork, rasterSvg } from "./drawing-export.ts";
import { svgToPdf } from "./vector-pdf.ts";
import { assertPcb } from "../core/pcb.ts";
import { assertDataBudget } from "../core/budgets.ts";
import { isPcbOnly, normalizeProject } from "../core/project.ts";
import { csv, paneRatio, RECORDING_LIMITS } from "./lifecycle.ts";
import { PcbView } from "./pcb-view/view.ts";
import { VIEWER_BUILD } from "./build-mode.ts";
import { diagnostic } from "./diagnostics.ts";
import { CIRCUIT_GRID, assertCircuitLimits } from "../circuit/model.ts";
import { pdfBlob } from "./resources.ts";
import { analyserControls, analyserDetails, ANALYSER_HELP, LogicAnalyser } from "./analyser/view.ts";
import { bindPaneFocus, inputAccessibility, supportsImageExport, toggleRun } from "./interaction.ts";
import { projectIdentity } from "./identity.ts";
import { inputCount, outputPins, validateBoard, type BoardPackage, type CableLink, type ComponentDef, type InputDef } from "../core/board.ts";
import { bitOffset, type Port } from "../core/netlist.ts";
import type { ProjectPackage } from "../core/project.ts";
import type { EngineInfo, Frame } from "../engine/engine.ts";
import { createHost, type EngineHost } from "../engine/host.ts";
import { BoardView, realPixels, type CableState, type Touch } from "./board-view.ts";
import { CircuitView } from "./circuit-view.ts";
import { $, download, esc, h, storage, svg } from "./dom.ts";
import { t } from "./i18n.ts";
import { icon, type IconName } from "./icons.ts";
import { miniViewer } from "./models3d.ts";
import { Notebook } from "./notebook.ts";
import { TestsView } from "./tests-view.ts";
import type { CodeView } from "./code-view.ts";
import { HardwareView } from "./hardware-view.ts";
import { loadThree, View3D, type BoardPoint } from "./view3d.ts";
import { boardDiagram, componentDiagram, connectionsOf, groupTable } from "./wiring.ts";

export type ViewId = "pcb" | "top" | "bottom" | "3d" | "wiring" | "components" | "electronics" | "analyser" | "layers" | "notes" | "tests" | "circuit" | "schematic" | "hardware" | "code";
const VIEWS: [ViewId, string, IconName][] = [
  ["pcb", "PCB", "layers"], ["top", "Top", "front"], ["bottom", "Bottom", "back"], ["3d", "3D", "cube"], ["wiring", "Wiring", "wiring"], ["circuit", "Circuit", "breadboard"], ["code", "Code", "code"], ["schematic", "Schematic", "wiring"],
  ["components", "Components", "list"], ["electronics", "Electronics", "chip"], ["analyser", "Logic analyser", "wave"], ["layers", "Layers", "layers"], ["tests", "Tests", "check"], ["notes", "Docs", "doc"], ["hardware", "Physical board", "usb"]
];
export type ExportKind = "png" | "svg" | "pdf" | "pdf-physical" | "holes-csv" | "holes-tex" | "components" | "pins" | "layout" | "viewer";
type Tree = number | ["row" | "col", Tree, Tree];
const RECORDING_FORMATS = ["video/webm;codecs=vp9", "video/webm", "video/mp4"];
const LAYOUTS: Record<string, Tree> = { "1": 0, "2v": ["row", 0, 1], "2h": ["col", 0, 1], "3": ["row", 0, ["col", 1, 2]], "4": ["col", ["row", 0, 1], ["row", 2, 3]] };
const leaves = (n: Tree): number => (typeof n === "number" ? 1 : leaves(n[1]) + leaves(n[2]));
interface Layout { layout: string; views: ViewId[]; ratios: Record<string, number>; layers: Record<string, boolean> }
const DEFAULT_LAYOUT: Layout = { layout: "2v", views: ["top", "electronics", "analyser", "3d"], ratios: {}, layers: {} };
const LAYERS: [string, string, boolean][] = [
  ["layer-main", "Main components and connectors", true], ["layer-passive", "Passive and support parts", true], ["layer-silk", "Silkscreen", true],
  ["layer-nets", "Nets with live logic levels", false], ["layer-used", "Highlight parts used by the project", false], ["layer-cover", "Acrylic cover (3D)", true]
];

export interface ViewerLayout { layout: string; views: ViewId[]; focus?: number; maximised?: number | null; ratios?: Record<string, number>; layers?: Record<string, boolean>; cameras?: Partial<Record<ViewId, unknown>> }
export interface WorkbenchOptions {
  viewer?: boolean;
  mainThread?: boolean; onError?: (m: string) => void; onEditHdl?: () => void;
  views?: ViewId[];
  layout?: ViewerLayout;
}
export const CIRCUIT_ONLY_VIEWS: ViewId[] = ["circuit", "schematic", "tests", "notes", "hardware"];
export const PCB_ONLY_VIEWS: ViewId[] = ["pcb", "top", "bottom", "3d", "notes"];

export class Workbench {
  readonly viewer: boolean;
  readonly root: HTMLElement;
  readonly board?: BoardPackage;
  readonly project: ProjectPackage;
  readonly pcbOnly: boolean;
  readonly host?: EngineHost;
  circuitRunning = true;
  info: EngineInfo | null = null;
  readonly ready: Promise<void>;
  private rejectReady!: (error: unknown) => void;
  private resolveReady!: () => void;
  frame: Frame | null = null;
  private readonly front?: BoardView;
  private readonly back: BoardView | null;
  private pcbView: PcbView | null = null;
  private view3d: View3D | null = null;
  private loading3d: Promise<void> | null = null;
  private magnifier = false;
  private layout: Layout;
  private focus = 0;
  private maximised: number | null = null;
  private readonly listeners: (() => void)[] = [];
  private readonly interactions: (() => void)[] = [];
  private analyser: LogicAnalyser | null = null;
  notebook: Notebook | null = null;
  testsView: TestsView | null = null;
  hardware: HardwareView | null = null;
  circuit: CircuitView | null = null;
  code: CodeView | null = null;
  readonly litState: Record<string, boolean> = {};
  testExecution = false;
  readonly externalTicks: (() => void)[] = [];
  private readonly held = new Set<string>();
  private resumeOnShow = false;
  private lastPorts = 0;
  private nets: { pin: string; signal: string; el: SVGGElement; id: string }[] = [];
  private mini: { close(): void } | null = null;
  private readonly onKeyDown: (e: KeyboardEvent) => void;
  private readonly allowed?: ReadonlySet<ViewId>;
  private readonly onKeyUp: (e: KeyboardEvent) => void;

  private savedCameras?: ViewerLayout["cameras"];
  private paneObserver?: ResizeObserver;
  private shortWorkspace = false;
  private schematicUrl: string | null = null;
  private inspectorReturn: HTMLElement | null = null;

  constructor(root: HTMLElement, board: BoardPackage | undefined, project: ProjectPackage, opt: WorkbenchOptions = {}) {
    project = normalizeProject(project);
    if (!project.board) board = undefined;
    else if (!board) throw new Error(t("The viewer has no embedded project or board."));
    if (board) {
      assertDataBudget(board);
      const errors = validateBoard(board.def);
      if (errors.length) throw new Error(errors.join("\n"));
      if (board.pcbDocument) assertPcb(board.pcbDocument);
    }
    this.pcbOnly = !!board && isPcbOnly(project);
    if (this.pcbOnly && !board?.pcbDocument) throw new Error(t("A project without a netlist needs a board with a PCB document."));
    this.root = root;
    this.board = board;
    this.project = project;
    this.viewer = VIEWER_BUILD || opt.viewer === true;
    // Validate untrusted embedded view and layout options.
    const known = (v: unknown): v is ViewId => typeof v === "string" && VIEWS.some((x) => x[0] === v) && (v !== "bottom" || !!board?.back);
    const requested = Array.isArray(opt.views) ? opt.views.filter(known) : [];
    const pcbViews = PCB_ONLY_VIEWS.filter(known), chosen = requested.filter(v => pcbViews.includes(v));
    const allowed = !board ? (this.viewer ? CIRCUIT_ONLY_VIEWS : [...CIRCUIT_ONLY_VIEWS, "code" as const]) : this.pcbOnly ? (chosen.length ? chosen : pcbViews) : requested;
    if (allowed.length) this.allowed = new Set(allowed);
    const def = board?.def;
    try {
      root.classList.add("sb-workbench");
      root.innerHTML = this.template();
      this.back = board?.back ? new BoardView(board.back, "back", t("Board bottom")) : null;
      if (board && def) {
        this.front = new BoardView(board.front, "front", def.name);
        root.querySelector(".sb-lens use")?.setAttribute("href", "#" + this.front.root.id);
        this.front.addCables(def.model3d?.cables ?? [], def.units.mmPerUnit);
        $(root, '[data-v="top"] .sb-board-frame').appendChild(this.front.svg);
      }
      if (this.back) $(root, '[data-v="bottom"] .sb-board-frame').appendChild(this.back.svg);
      else root.querySelector('[data-view="bottom"]')?.remove();
      const saved = this.viewer ? null : (() => { try { return JSON.parse(storage.get(this.layoutKey()) ?? "null") as Layout | null; } catch { return null; } })();
      const raw = opt.layout;
      this.savedCameras = raw?.cameras;
      const normalize = (value: unknown): Layout => {
        const r = value && typeof value === "object" ? value as Partial<Layout> : {};
        return {
          layout: typeof r.layout === "string" && Object.hasOwn(LAYOUTS, r.layout) ? r.layout : DEFAULT_LAYOUT.layout,
          views: Array.isArray(r.views) && r.views.some(known) ? r.views.filter(known).slice(0, 4) : [...DEFAULT_LAYOUT.views],
          ratios: Object.fromEntries(Object.entries(r.ratios && typeof r.ratios === "object" ? r.ratios : {}).filter(([k,v]) => /^[01]{0,3}$/.test(k) && typeof v === "number" && Number.isFinite(v)).map(([k,v]) => [k, Math.max(.1, Math.min(.9, v))])),
          layers: Object.fromEntries(Object.entries(r.layers && typeof r.layers === "object" ? r.layers : {}).filter(([k,v]) => LAYERS.some(l => l[0] === k) && typeof v === "boolean"))
        };
      };
      const index = (n: unknown, panes: number) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n < panes ? n : null;
      const given = raw ? normalize(raw) : null;
      this.layout = given ?? normalize(saved);
      if (this.allowed && !given && (board || !saved)) this.layout = { layout: "1", views: [...this.allowed], ratios: {}, layers: {} };
      this.layout.views = this.layout.views.map((v) => (this.views().includes(v) ? v : this.views()[0]));
      if (given) { const panes = leaves(LAYOUTS[given.layout]); this.maximised = index(raw!.maximised, panes); this.focus = this.maximised ?? index(raw!.focus, panes) ?? 0; }
      while (this.layout.views.length < 4) this.layout.views.push(this.views()[this.layout.views.length % this.views().length]);
      this.layout.layers ??= {};
      if (this.allowed) {
        const count = this.allowed.size;
        for (const o of root.querySelectorAll<HTMLOptionElement>("[data-act=layout] option")) if (leaves(LAYOUTS[o.value]) > count) o.remove();
        if (leaves(LAYOUTS[this.layout.layout]) > count) { this.layout.layout = "1"; this.maximised = null; this.focus = 0; }
      }

      this.ready = new Promise((ok, fail) => { this.resolveReady = ok; this.rejectReady = fail; });
      void this.ready.catch(() => {});
      if (def && !this.pcbOnly) {
        this.host = createHost(!opt.mainThread);
        this.host.onReply((r) => {
          if (this.disposer.signal.aborted) return;
          if (r.type === "error") { this.rejectReady(new Error(r.message)); this.cancels.forEach((c) => c(r.message)); opt.onError?.(diagnostic(r.message)); this.toast(diagnostic(r.message)); return; }
          if (r.type === "ready") { try { this.info = r.info; this.setup(); this.apply(r.frame); this.resolveReady(); } catch (error) { this.rejectReady(error); } return; }
          this.apply(r.frame);
          if (r.ack !== undefined) this.acks.forEach((f) => f(r));
        });
        this.host.send({ type: "init", board: def, project });
      }
      const pcbRoot = $(root, "[data-pcb-view]");
      if (board?.pcbDocument) this.pcbView = new PcbView(pcbRoot, board.pcbDocument);
      else pcbRoot.innerHTML = `<p class="sb-note sb-empty-view">${t("No PCB document on this board. Import a PCB to inspect its layers.")}</p>`;
      this.wireControls();
      const editHdl = root.querySelector<HTMLElement>("[data-act=edit-hdl]");
      if (editHdl) editHdl.onclick = () => opt.onEditHdl?.();
      this.wireBoards();
      if (this.savedCameras) {
        this.front?.restoreNav(this.savedCameras.top);
        this.back?.restoreNav(this.savedCameras.bottom);
        this.pcbView?.restoreNav(this.savedCameras.pcb);
      }
      this.phone.addEventListener("change", () => { if (this.info || !this.host) this.mount(); }, { signal: this.disposer.signal });
      this.onKeyDown = (e) => this.key(e, true);
      this.onKeyUp = (e) => this.key(e, false);
      document.addEventListener("keydown", this.onKeyDown);
      document.addEventListener("keyup", this.onKeyUp);
      window.addEventListener("blur", () => this.releaseHeld(), { signal: this.disposer.signal });
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) this.releaseHeld();
        if (document.hidden) { this.resumeOnShow = !!this.frame?.running; if (this.resumeOnShow) this.host?.send({ type: "running", value: false }); }
        else if (this.resumeOnShow) { this.resumeOnShow = false; this.host?.send({ type: "running", value: true }); }
      }, { signal: this.disposer.signal });
      if (!this.host) { this.setup(); this.resolveReady(); }
    } catch (error) { this.dispose(); throw error; }
  }

  get circuitOnly(): boolean { return !!this.allowed && !this.allowed.has("top") && !this.allowed.has("pcb"); }

  private views(): ViewId[] { return VIEWS.map((v) => v[0]).filter((v) => (v !== "bottom" || !!this.back) && (!this.allowed || this.allowed.has(v)) && (v !== "code" || !this.viewer)); }

  private template(): string {
    const def = this.board?.def;
    const back = def?.inputs.filter((i) => i.side === "back") ?? [];
    return `
    <div class="sb-toolbar" role="toolbar" aria-label="${t("Simulator")}">
      <div class="sb-group"${this.pcbOnly ? " hidden" : ""}>
        <button class="sb-btn sb-primary" data-act="run" title="${t("Run or pause")} (Space)" aria-label="${t("Pause")}">${icon("pause")}<span>${t("Pause")}</span></button>
        ${def ? `<button class="sb-btn" data-act="reset" title="${t("Power cycle")}">${icon("restart")}<span>${t("Power cycle")}</span></button>
        <button class="sb-btn" data-act="power" aria-pressed="true" title="${t("Power")}">${icon("power")}<span>${t("Power")}</span></button>` : ""}
      </div>
      ${this.viewer ? "" : `<div class="sb-group">
        <button class="sb-btn" data-act="save-project" title="${t("Save project")} (.sbproj)">${icon("download")}<span>${t("Save project")}</span></button>
        ${def && this.project.sources?.length ? `<button class="sb-btn" data-act="edit-hdl">${t("Edit HDL")}</button>` : ""}
      </div>`}
      ${def ? `<div class="sb-group"${this.pcbOnly ? " hidden" : ""}>
        <label class="sb-field">${t("Speed")}<select class="sb-select" data-act="speed" data-acao="velocidade"><option value="0.25">0.25×</option><option value="1" selected>1×</option><option value="4">4×</option><option value="10">10×</option></select></label>
      </div>
      <div class="sb-group">
        <button class="sb-btn" data-act="zoom" aria-pressed="false" title="${t("Magnifier")}">${icon("zoom")}<span>${t("Magnifier")}</span></button>
        <button class="sb-btn" data-act="real" aria-pressed="false" title="${t("Real size")}">${icon("ruler")}<span>${t("Real size")}</span></button><button class="sb-btn sb-icon-only" data-act="calibrate" title="${t("Calibrate real size")}" aria-label="${t("Calibrate real size")}">${icon("ruler")}</button>
      </div>` : ""}
      <div class="sb-group">
        <label class="sb-field">${icon("layout")}<select class="sb-select" data-act="layout" aria-label="${t("Layout")}"><option value="1">${t("1 pane")}</option><option value="2v">${t("2 side by side")}</option><option value="2h">${t("2 stacked")}</option><option value="3">${t("3 panes")}</option><option value="4">${t("4 panes")}</option></select></label>
        ${this.viewer ? "" : `<button class="sb-btn sb-ghost sb-icon-only" data-act="default-layout" title="${t("Reset layout")}" aria-label="${t("Reset layout")}">${icon("restart")}</button>`}
      </div>
      <div class="sb-status"${this.pcbOnly ? " hidden" : ""}><span class="sb-dot" aria-hidden="true"></span><span data-field="status" data-campo="status" role="status">${t("Running")}</span>${def ? `<span class="sb-elapsed"><span aria-hidden="true"> · </span><span data-field="time">0.000 s</span></span>` : ""}</div>
    </div>
    <nav class="sb-viewbar" aria-label="${t("Views")}">${VIEWS.filter(([id]) => !this.allowed || this.allowed.has(id)).map(([id, name, ic]) => `<button data-view="${id}" title="${t("Show")} ${t(name)} ${t("in the focused pane")}">${icon(ic)}<span>${t(name)}</span></button>`).join("")}</nav>
    <div class="sb-area"></div>
    <div class="sb-stash">
      <div class="sb-view" data-v="pcb"><div data-pcb-view></div></div>
      <div class="sb-view sb-board-pane" data-v="top"><div class="sb-board-frame"></div><button class="sb-btn sb-board-fit" data-board-fit>${t("Fit to view")}</button></div>
      <div class="sb-view sb-board-pane" data-v="bottom"><div class="sb-board-frame"></div><button class="sb-btn sb-board-fit" data-board-fit>${t("Fit to view")}</button></div>
      <div class="sb-view sb-board-pane" data-v="3d"><div class="sb-3d"></div></div>
      <div class="sb-view sb-scroll" data-v="wiring">
        <div class="sb-list-head"><div><h2>${t("Wiring")}</h2><p>${esc(def?.wiring?.note ?? "")} ${t("Click a block to list its pins.")}</p></div>
          <div class="sb-filters"><label class="sb-btn">${icon("doc")}<span>${t("Open the official schematic (PDF)")}</span><input type="file" accept="application/pdf,.pdf" class="sb-visually-hidden" data-schematic></label>${def?.docs?.schematic ? `<a class="sb-btn sb-ghost" href="${esc(def.docs.schematic.url)}" target="_blank" rel="noopener noreferrer">${icon("external")}<span>${esc(def.docs.schematic.label)}</span></a>` : ""}</div></div>
        <p class="sb-note" data-schematic-note>${esc(def?.docs?.schematic?.note ?? t("Open your copy of the official schematic to view it here. It stays on this device."))}</p>
        <div class="sb-diagram-tools"><button class="sb-btn" data-diagram="out">${t("Zoom out")}</button><button class="sb-btn" data-diagram="in">${t("Zoom in")}</button></div>
        <div data-field="diagram" tabindex="0" role="region" aria-label="${t("Wiring")}"></div><div data-field="group"></div></div>
      <div class="sb-view sb-scroll" data-v="components"><div data-field="library"></div></div>
      <div class="sb-view sb-scroll" data-v="electronics"><div class="sb-cards">
        <section class="sb-panel"><h3>${icon("info")}${t("Project")}</h3><dl data-field="project"></dl></section>
        <section class="sb-panel"><h3>${icon("pin")}${t("Top-level ports")}</h3><div data-field="ports"></div></section>
        ${back.map((i) => `<section class="sb-panel"><h3>${icon("switch")}${esc(i.title ?? i.label)}</h3><div class="sb-dips">${Array.from({ length: inputCount(i) }, (_, k) => `<button class="sb-btn" data-toggle="${esc(i.id)}" data-index="${k}" aria-pressed="${i.initial ? "true" : "false"}">${esc(i.labels?.[k] ?? `${i.label}${k}`)}<b>${i.initial ? "ON" : "OFF"}</b></button>`).join("")}</div></section>`).join("")}
        <section class="sb-panel" data-field="warnings-card" hidden><h3>${icon("warning")}${t("Warnings")}</h3><ul class="sb-warnings" data-field="warnings"></ul></section>
      </div></div>
      <div class="sb-view sb-analyzer" data-v="analyser">
        ${analyserControls()}
        <div class="sb-analyzer-content"><canvas class="sb-waves" tabindex="0" role="img" aria-label="${t("Logic analyser waveforms")}" aria-description="${t(ANALYSER_HELP)}"></canvas>
          ${analyserDetails()}
        </div>
      </div>
      <div class="sb-view" data-v="circuit"><div data-circuit class="cv-host"></div></div>
      <div class="sb-view sb-scroll" data-v="code"><div data-code></div></div>
      <div class="sb-view sb-circuit-schematic" data-v="schematic"></div>
      <div class="sb-view sb-scroll" data-v="tests"><div data-tests></div></div>
      <div class="sb-view sb-scroll" data-v="hardware"><div data-hardware></div></div>
      <div class="sb-view sb-scroll" data-v="notes"><div data-notes></div></div>
      <div class="sb-view sb-scroll" data-v="layers"><div class="sb-layers">
        ${LAYERS.filter(([c]) => c !== "layer-cover" || def?.model3d?.cover).map(([c, name, on]) => `<label><input type="checkbox" data-layer="${c}"${on ? " checked" : ""}> ${t(name)}</label>`).join("")}
        <p class="sb-note">${t("Each net links a peripheral pin to its FPGA pin. Yellow is 1, blue is 0, dashed grey has no driver. Layers apply to the top, bottom and 3D views.")}</p>
      </div></div>
    </div>
    <div class="sb-loupe" hidden><svg class="sb-lens" viewBox="0 0 140 87"><use href="#art-front"></use></svg><div class="sb-loupe-info"></div></div>
    <div class="sb-card" hidden role="dialog" aria-modal="false"></div>
    <dialog class="sb-dialog sb-wiring-pdf" aria-label="${t("Official schematic")}"><form method="dialog"><b>${t("Official schematic")}</b><button class="sb-btn">${t("Close")}</button></form><iframe class="sb-schematic" data-schematic-frame title="${t("Official schematic")}" sandbox=""></iframe></dialog>
    <dialog class="sb-dialog sb-calibration"><form><h3>${t("Calibrate real size")}</h3><p>${t("Measure the reference line with a ruler and enter its length in millimetres.")}</p><div class="sb-calibration-ruler"><div></div></div><label class="sb-field">${t("Measured length (mm)")}<input class="sb-input" type="number" min="25" max="400" step="any" value="100" required></label><div class="sb-links"><button class="sb-btn sb-primary">${t("Apply")}</button><button class="sb-btn" type="button" data-calibrate-close>${t("Cancel")}</button></div></form></dialog>
    <div class="sb-tip" hidden></div>`;
  }

  private setup() {
    const info = this.info, def = this.board?.def, p = this.project;
    assertCircuitLimits(p.circuit);
    if (info && def) {
      const rows: [string, string][] = [
        [t("Project"), p.name || info.top], [t("Top entity"), info.top], [t("Board"), def.name],
        [t("Simulated clock"), `${p.clockHz.toLocaleString()} Hz · ${def.clock.pin}`], [t("Netlist"), `${info.registers} ${t("registers")}, ${info.signals} ${t("signals")}`],
        [t("Constraint pins"), String(Object.keys(info.pins).length)], [t("Engine"), this.host?.mode === "worker" ? t("Web Worker") : t("main thread")]
      ];
      $(this.root, "[data-field=project]").innerHTML = rows.concat(p.details ?? []).map(([a, b]) => `<dt>${esc(a)}</dt><dd>${esc(b)}</dd>`).join("");
      if (info.warnings.length) { $(this.root, "[data-field=warnings-card]").hidden = false; $(this.root, "[data-field=warnings]").innerHTML = info.warnings.map((w) => `<li>${esc(diagnostic(w))}</li>`).join(""); }
      $(this.root, "[data-field=ports]").innerHTML = this.ports().map((x) => `<div class="sb-port"><span class="sb-dir ${x.dir === "input" ? "in" : "out"}">${x.dir === "input" ? "IN" : "OUT"}</span><code>${esc(x.name)}${x.width > 1 ? `[${x.left}:${x.right}]` : ""}</code><code class="sb-value sb-bus-value" tabindex="0" aria-label="${esc(x.name)}" data-port="${esc(x.name)}"></code></div>`).join("");
      this.analyser = new LogicAnalyser($(this.root, '[data-v="analyser"]'), this.ports(), this.project.clockHz, this.disposer.signal);
    }
    this.notebook = new Notebook($(this.root, "[data-notes]"), projectIdentity(this.project), this.project.docs, () => this, true, this.project.name);
    this.testsView = new TestsView($(this.root, "[data-tests]"), this);
    this.circuit = new CircuitView($(this.root, "[data-circuit]"), this);
    this.hardware = new HardwareView($(this.root, "[data-hardware]"), this);
    if (!(typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) && !this.viewer) void import("./code-view.ts").then(({ CodeView }) => {
      if (this.disposer.signal.aborted) return;
      this.code = new CodeView($(this.root, "[data-code]"), this);
      if (this.mountedViews().includes("code")) this.code.setActive(true);
    });
    this.circuit.restoreNav(this.savedCameras?.circuit);
    if (info && def) {
      this.buildNets();
      this.buildLibrary($(this.root, "[data-field=library]"));
    }
    this.mount();
    const area = $(this.root, ".sb-area");
    this.paneObserver = new ResizeObserver(() => {
      const short = area.clientHeight > 0 && area.clientHeight < 420;
      if (short !== this.shortWorkspace) { this.shortWorkspace = short; this.mount(); }
    });
    this.paneObserver.observe(area);
    for (const [c] of LAYERS) { const el = this.root.querySelector<HTMLInputElement>(`[data-layer="${c}"]`); if (!el) continue; if (c in this.layout.layers) el.checked = this.layout.layers[c]; this.setLayer(c, el.checked); }
    this.listeners.forEach((f) => f());
  }

  private ports(): Port[] { return (this.info?.ports ?? []).filter((x) => x.name !== this.info?.clockPort); }

  private apply(f: Frame) {
    Object.assign(this.litState, f.lit);
    for (const k in f.lit) { this.front?.setIo(k, f.lit[k]); this.back?.setIo(k, f.lit[k]); }
    for (const id in f.inputs) f.inputs[id].forEach((v, i) => {
      const key = `${id}:${i}:0`;
      (this.back?.hasIo(key) ? this.back : this.front)?.setIo(key, !!v);
      this.root.querySelectorAll<HTMLElement>(`[data-toggle="${id}"][data-index="${i}"]`).forEach((b) => { b.setAttribute("aria-pressed", String(!!v)); const s = b.querySelector("b"); if (s) s.textContent = v ? "ON" : "OFF"; });
    });
    this.analyser?.apply(f);
    for (const view of [this.front, this.back]) for (const touch of view?.touches ?? []) {
      const mode = this.inputDef(touch.id)?.mode;
      inputAccessibility(touch.el, mode ?? "", f.inputs[touch.id]?.[touch.index] ?? 0);
    }
    this.frame = f;
    this.circuit?.frameChanged();
    this.view3d?.setPowered(f.powered);
    this.front?.setCables(f.powered);
    const tb = this.root.querySelector(".sb-toolbar")!;
    tb.classList.toggle("sb-paused", !f.running);
    tb.classList.toggle("sb-off", !f.powered);
    const status = $(this.root, "[data-field=status]");
    const message = !f.powered ? t("Off") : f.running ? t("Running") : t("Paused");
    if (status.textContent !== message) status.textContent = message;
    this.paintRun(f.running);
    $(this.root, "[data-act=power]").setAttribute("aria-pressed", String(f.powered));
    const hz = this.project.clockHz;
    $(this.root, "[data-field=time]").textContent = `${(f.cycles / hz).toFixed(3)} s` + (f.running && f.powered && f.ratio < 0.95 ? ` · ${Math.round(f.ratio * 100)}% ${t("of real time")}` : "");
    const now = performance.now();
    if (now - this.lastPorts > 100) { this.lastPorts = now; this.updatePorts(); this.updateNets(); this.notebook?.tick(); this.externalTicks.forEach((g) => g()); }
    this.listeners.forEach((g) => g());
  }

  private paintRun(running: boolean) {
    const run = $(this.root, "[data-act=run]");
    const label = running ? t("Pause") : t("Run");
    if (run.dataset.state !== label) {
      run.dataset.state = label;
      run.setAttribute("aria-label", label);
      run.innerHTML = `${icon(running ? "pause" : "play")}<span>${label}</span>`;
    }
  }

  simulationRunning(): boolean { return this.host ? !!this.frame?.running : this.circuitRunning; }
  toggleRun() { this.toggleSimulation(); }

  private toggleSimulation() {
    if (this.host) { toggleRun({ frame: this.frame, host: this.host, interact: () => this.interact() }); return; }
    this.interact();
    this.circuitRunning = !this.circuitRunning;
    this.paintRun(this.circuitRunning);
    $(this.root, ".sb-toolbar").classList.toggle("sb-paused", !this.circuitRunning);
    $(this.root, "[data-field=status]").textContent = t(this.circuitRunning ? "Running" : "Paused");
    this.circuit?.frameChanged();
  }

  private portBit(pin: string): number | null {
    const f = this.frame, info = this.info;
    if (!f || !info) return null;
    const l = info.pins[pin];
    const port = l && info.ports.find((x) => x.name === l.port);
    if (!port || port.dir !== "output") return null;
    return Number((BigInt(f.ports[port.name] ?? "0") >> BigInt(l.bit === null ? 0 : bitOffset(port, l.bit))) & 1n);
  }

  private inputLevel(pin: string): number | null {
    for (const i of this.board?.def.inputs ?? []) { const k = i.pins?.indexOf(pin) ?? -1; if (k >= 0 && this.frame) return this.frame.inputs[i.id][k] ? (i.active ?? 1) : 1 - (i.active ?? 1); }
    return null;
  }

  private updatePorts() {
    if (!this.frame) return;
    this.root.querySelectorAll<HTMLElement>("[data-port]").forEach((e) => {
      const p = this.info!.ports.find((x) => x.name === e.dataset.port)!;
      const txt = BigInt(this.frame!.ports[p.name] ?? "0").toString(2).padStart(p.width, "0");
      if (e.textContent !== txt) e.textContent = txt;
    });
  }

  private buildNets() {
    const def = this.board!.def, info = this.info!;
    const pads = def.pads ?? {};
    const fpga = def.components.find((c) => c.category === "fpga");
    const used = svg("g", { class: "layer-used" });
    for (const c of def.components) {
      if (c.passive || c === fpga) continue;
      const rows = connectionsOf(def, c.id);
      if (!rows?.some((r) => info.pins[r[1]])) continue;
      const [x, y, w, hh] = c.rect;
      svg("rect", { x: x - 3, y: y - 3, width: w + 6, height: hh + 6, rx: 5, fill: "rgba(255,216,77,0.12)", stroke: "#ffd84d", "stroke-width": 2 }, used);
    }
    this.front!.root.appendChild(used);
    const signal: Record<string, string> = {};
    for (const g in def.wiring?.tables ?? {}) for (const r of def.wiring!.tables[g]) signal[r[1]] ??= r[0];
    const list = Object.entries(pads).map(([pin, pos]) => ({ pin, pos })).sort((a, b) => a.pos[0] - b.pos[0]);
    const g = svg("g", { class: "layer-nets" });
    if (fpga && list.length) {
      const [fx, fy, fw, fh] = fpga.rect, bottom = fy + fh;
      list.forEach((r, n) => {
        const ex = fx + 8 + ((n + 0.5) * (fw - 16)) / list.length, lane = bottom + 10 + (n % 24) * 2.6;
        const [px, py] = r.pos;
        const net = svg("g", { class: "sb-net sb-live" }, g);
        svg("path", { d: `M${px} ${py} V${lane} H${ex} V${bottom - 2}`, fill: "none", stroke: "#6b7280", "stroke-dasharray": "3 3" }, net);
        svg("circle", { cx: px, cy: py, r: 2.6, fill: "#c9a24b", stroke: "#6b5320", "stroke-width": 0.6 }, net);
        svg("circle", { cx: ex, cy: bottom - 2, r: 1.6, fill: "#c9a24b" }, net);
        this.nets.push({ pin: r.pin, signal: signal[r.pin] ?? r.pin, el: net, id: r.pin === def.clock.pin ? "clock" : "" });
      });
    }
    this.front!.root.appendChild(g);
    const tip = $(this.root, ".sb-tip");
    for (const n of this.nets) {
      n.el.addEventListener("pointermove", (e) => {
        const lv = n.el.dataset.level, u = info.pins[n.pin];
        tip.innerHTML = `<b>${esc(n.signal)}</b> · ${esc(n.pin)}<br>${lv === "1" ? t("High (1)") : lv === "0" ? t("Low (0)") : "—"}${u ? `<br>${t("Project port")}: <code>${esc(u.port)}${u.bit === null ? "" : `[${u.bit}]`}</code>` : ""}`;
        tip.hidden = false; tip.style.left = `${e.clientX + 14}px`; tip.style.top = `${e.clientY + 14}px`;
      });
      n.el.addEventListener("pointerleave", () => { tip.hidden = true; });
    }
  }

  private updateNets() {
    if (this.layout.layers["layer-nets"] === false || !this.nets.length) return;
    for (const n of this.nets) {
      let v = this.inputLevel(n.pin);
      if (v === null) v = this.portBit(n.pin);
      if (v === null && n.id === "clock") v = this.frame?.powered ? 1 : 0;
      const k = v === null ? "x" : String(v);
      if (n.el.dataset.level === k) continue;
      n.el.dataset.level = k;
      const [path, a, b] = n.el.children;
      path.setAttribute("stroke", k === "1" ? "#ffd84d" : k === "0" ? "#3a7bd5" : "#6b7280");
      path.setAttribute("stroke-dasharray", k === "x" ? "3 3" : "none");
      for (const c of [a, b]) c.setAttribute("fill", k === "1" ? "#ffe98a" : "#c9a24b");
    }
  }

  private wireControls() {
    const r = this.root;
    $(r, "[data-act=run]").onclick = () => this.toggleSimulation();
    if (!this.viewer) $(r, "[data-act=save-project]").onclick = () => this.saveProject();
    if (this.board) {
      const def = this.board.def;
      $(r, "[data-act=reset]").onclick = () => { this.fire(); this.powerCycle(); };
      $(r, "[data-act=power]").onclick = () => { this.fire(); this.host?.send({ type: "power", value: !(this.frame?.powered ?? true) }); };
      $<HTMLSelectElement>(r, "[data-act=speed]").onchange = (e) => this.host?.send({ type: "speed", value: Number((e.target as HTMLSelectElement).value) });
      const zoom = $(r, "[data-act=zoom]");
      zoom.onclick = () => { this.magnifier = !this.magnifier; zoom.setAttribute("aria-pressed", String(this.magnifier)); for (const v of [this.front, this.back]) v?.svg.classList.toggle("sb-zoom", this.magnifier); if (!this.magnifier) $(r, ".sb-loupe").hidden = true; };
      const real = $(r, "[data-act=real]");
      const dialog = $<HTMLDialogElement>(r, ".sb-calibration"), reference = $(dialog, ".sb-calibration-ruler > div");
      const measured = $<HTMLInputElement>(dialog, "input");
      const referenceMm = 80;
      reference.style.width = `${realPixels(referenceMm, 1)}px`;
      measured.value = String(referenceMm);
      let calibration = Number(storage.get("board-scale"));
      if (!(calibration >= .2 && calibration <= 3.2)) calibration = 1;
      const updateReal = (on: boolean) => {
        r.classList.toggle("sb-real", on);
        real.setAttribute("aria-pressed", String(on));
        for (const view of [this.front, this.back]) view?.setRealSize(on, def.units.mmPerUnit, calibration);
      };
      real.onclick = () => updateReal(real.getAttribute("aria-pressed") !== "true");
      $(r, "[data-act=calibrate]").onclick = () => { measured.value = String(Number((referenceMm / calibration).toFixed(2))); dialog.showModal(); };
      $(dialog, "[data-calibrate-close]").onclick = () => dialog.close();
      $(dialog, "form").onsubmit = event => {
        event.preventDefault();
        if (!measured.reportValidity()) return;
        calibration = referenceMm / measured.valueAsNumber;
        storage.set("board-scale", String(calibration));
        updateReal(true);
        dialog.close();
      };
    }
    $<HTMLSelectElement>(r, "[data-act=layout]").onchange = (e) => { this.layout.layout = (e.target as HTMLSelectElement).value; this.maximised = null; this.mount(); };
    if (!this.viewer) $(r, "[data-act=default-layout]").onclick = () => {
      this.layout = structuredClone(DEFAULT_LAYOUT); this.maximised = null; this.focus = 0;
      if (this.allowed) this.layout = { layout: "1", views: [...this.allowed], ratios: {}, layers: {} };
      while (this.layout.views.length < 4) this.layout.views.push(this.views()[this.layout.views.length % this.views().length]);
      r.querySelectorAll<HTMLInputElement>("[data-layer]").forEach((c) => { const on = LAYERS.find((l) => l[0] === c.dataset.layer)![2]; c.checked = on; this.setLayer(c.dataset.layer!, on); });
      this.mount();
    };
    r.querySelectorAll<HTMLElement>("[data-view]").forEach((b) => { b.onclick = () => this.choose(this.focus, b.dataset.view as ViewId); });
    r.querySelectorAll<HTMLElement>("[data-toggle]").forEach((b) => { b.onclick = () => this.toggleInput(b.dataset.toggle!, Number(b.dataset.index)); });
    r.querySelectorAll<HTMLInputElement>("[data-layer]").forEach((c) => { c.onchange = () => { this.setLayer(c.dataset.layer!, c.checked); this.save(); }; });
    const schematic = $<HTMLInputElement>(r, "[data-schematic]");
    schematic.onchange = async () => {
      const f = schematic.files?.[0];
      schematic.value = "";
      if (!f) return;
      const frame = $<HTMLIFrameElement>(r, "[data-schematic-frame]");
      let pdf: Blob;
      try { pdf = await pdfBlob(f); } catch (error) { this.toast(String(error)); return; }
      if (this.disposer.signal.aborted) return;
      if (this.schematicUrl) URL.revokeObjectURL(this.schematicUrl);
      this.schematicUrl = URL.createObjectURL(pdf);
      frame.src = this.schematicUrl;
      $<HTMLDialogElement>(r, ".sb-wiring-pdf").showModal();
      $(r, "[data-schematic-note]").textContent = `${f.name} · ${t("local file, not uploaded")}`;
    };
    const card = $(r, ".sb-card");
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !card.hidden) this.closeCard(); }, { signal: this.disposer.signal });
  }

  powerCycle() { this.host?.send({ type: "reset" }); }

  interact() { this.fire(); }

  private fire() { this.interactions.forEach((f) => f()); }

  private inputDef(id: string): InputDef | undefined { return this.board?.def.inputs.find((i) => i.id === id); }

  setInput(id: string, index: number, value: number) { this.fire(); this.host?.send({ type: "input", id, index, value }); }
  toggleInput(id: string, index: number) { this.setInput(id, index, this.frame?.inputs[id]?.[index] ? 0 : 1); }

  private press(tch: Touch, down: boolean) { this.setInput(tch.id, tch.index, down ? 1 : 0); }

  private wireBoards() {
    for (const v of [this.front, this.back]) {
      if (!v) continue;
      v.svg.setAttribute("role", "group");
      for (const tch of v.touches) {
        const def = this.inputDef(tch.id);
        if (!def) continue;
        if (def.mode === "toggle") tch.el.addEventListener("click", (e) => { if (this.magnifier) return; e.stopPropagation(); this.toggleInput(tch.id, tch.index); });
        else {
          const up = () => this.press(tch, false);
          tch.el.addEventListener("pointerdown", (e) => { if (this.magnifier) return; e.preventDefault(); try { tch.el.setPointerCapture(e.pointerId); } catch { /* capture unsupported */ } this.press(tch, true); });
          tch.el.addEventListener("pointerup", up);
          tch.el.addEventListener("pointercancel", up);
        }
        tch.el.setAttribute("tabindex", "0");
        tch.el.setAttribute("role", def.mode === "toggle" ? "switch" : "button");
        tch.el.setAttribute(def.mode === "toggle" ? "aria-checked" : "aria-pressed", String(!!this.frame?.inputs[tch.id]?.[tch.index]));
        tch.el.setAttribute("aria-label", tch.el.querySelector("title")?.textContent ?? `${def.label}${tch.index}`);
        tch.el.addEventListener("keydown", (e) => {
          if (e.key !== " " && e.key !== "Enter") return;
          e.preventDefault(); e.stopPropagation();
          if (def.mode === "toggle") { if (!e.repeat) this.toggleInput(tch.id, tch.index); } else if (!e.repeat) this.press(tch, true);
        });
        tch.el.addEventListener("keyup", (e) => { if ((e.key === " " || e.key === "Enter") && def.mode === "momentary") { e.stopPropagation(); this.press(tch, false); } });
        tch.el.addEventListener("blur", () => { if (def.mode === "momentary" && this.frame?.inputs[tch.id]?.[tch.index]) this.press(tch, false); });
      }
      v.svg.addEventListener("pointermove", (e) => { if (this.magnifier) { const p = v.toBoard(e.clientX, e.clientY); this.showLoupe({ ...p, back: v.side === "back" }, e.clientX, e.clientY); } });
      v.svg.addEventListener("pointerleave", () => { $(this.root, ".sb-loupe").hidden = true; });
      v.svg.addEventListener("pointerdown", (e) => { if (this.magnifier && e.pointerType !== "mouse") { const p = v.toBoard(e.clientX, e.clientY); this.showLoupe({ ...p, back: v.side === "back" }, e.clientX, e.clientY); } });
      v.svg.addEventListener("contextmenu", (e) => e.preventDefault());
      const fit = () => {
        if ($(this.root, "[data-act=real]").getAttribute("aria-pressed") === "true") $(this.root, "[data-act=real]").click();
        v.resetZoom();
      };
      v.enablePanZoom(() => this.magnifier, fit);
      $(this.root, `[data-v="${v.side === "front" ? "top" : "bottom"}"] [data-board-fit]`).onclick = fit;
      v.svg.addEventListener("click", (e) => { if (!this.magnifier) return; const p = v.toBoard(e.clientX, e.clientY); this.openCard(this.componentAt({ ...p, back: v.side === "back" })); });
    }
  }

  private key(e: KeyboardEvent, down: boolean) {
    const k = e.key.toLowerCase();
    if (!down) {
      for (const i of this.board?.def.inputs ?? []) { const n = (i.keys ?? "").indexOf(k); const id = `${i.id}:${n}`; if (n >= 0 && i.mode === "momentary" && this.held.delete(id)) this.setInput(i.id, n, 0); }
      return;
    }
    if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || !this.root.offsetParent) return;
    const active = document.activeElement as HTMLElement | null;
    // Suppress hidden FPGA shortcuts in circuit-only viewers.
    if (this.circuitOnly && e.key !== " ") return;
    if (active && active !== document.body && active.closest("input, select, textarea, button, a, [role=button], [role=switch], [role=menuitem], [contenteditable], [data-v=schematic]")) return;
    if (k === " ") { e.preventDefault(); this.toggleSimulation(); return; }
    for (const i of this.board?.def.inputs ?? []) {
      const n = (i.keys ?? "").indexOf(k);
      if (n < 0 || e.repeat) continue;
      if (i.mode === "toggle") this.toggleInput(i.id, n);
      else { this.held.add(`${i.id}:${n}`); this.setInput(i.id, n, 1); }
    }
  }

  private releaseHeld() {
    for (const id of this.held) { const [input, n] = id.split(":"); this.setInput(input, Number(n), 0); }
    this.held.clear();
  }

  private componentAt(p: BoardPoint): ComponentDef | undefined {
    const list = p.back ? this.board!.def.componentsBack ?? [] : this.board!.def.components;
    const pad = (c: ComponentDef) => (c.passive ? 2 : 0);
    return list.filter((c) => p.x >= c.rect[0] - pad(c) && p.x <= c.rect[0] + c.rect[2] + pad(c) && p.y >= c.rect[1] - pad(c) && p.y <= c.rect[1] + c.rect[3] + pad(c)).sort((a, b) => a.rect[2] * a.rect[3] - b.rect[2] * b.rect[3])[0];
  }

  private pinsOf(c: ComponentDef): string {
    const def = this.board!.def, pins = this.info?.pins ?? {};
    let list: [string, string][] = [];
    if (c.id === "clock") list = [[def.clock.name, def.clock.pin]];
    const i = def.inputs.find((x) => x.id === c.id), o = def.outputs.find((x) => x.id === c.id);
    if (i?.pins) list = i.pins.map((p, k) => [i.pins!.length > 1 ? `${i.label}${k}` : i.label, p]);
    if (o) list = o.kind === "segments" ? (o.groups ?? []).flatMap((g, hh) => g.map((p, k): [string, string] => [`${o.label}${hh}[${k}]`, p])) : outputPins(o).map((p, k) => [`${o.label}${k}`, p]);
    if (!list.length) return "";
    const used = list.filter(([, p]) => pins[p]);
    if (!used.length) return `<p class="sb-note">${t("No pin of this part is used by the project.")}</p>`;
    return `<div class="sb-pins">${used.slice(0, 10).map(([n, p]) => { const u = pins[p]; return `<span><b>${esc(n)}</b> ${esc(p)} → ${esc(u.port)}${u.bit === null ? "" : `[${u.bit}]`}</span>`; }).join("")}${used.length > 10 ? `<span>${t("and {n} more", { n: used.length - 10 })}</span>` : ""}</div>`;
  }

  private role(c: ComponentDef) {
    const r = this.project.roles?.[c.id];
    return r ? `<p class="sb-role"><b>${esc(this.project.roleLabel ?? t("In the project"))}:</b> ${esc(r)}</p>` : "";
  }

  private showLoupe(p: BoardPoint, cx: number, cy: number) {
    const loupe = $(this.root, ".sb-loupe"), lens = $<SVGSVGElement>(this.root, ".sb-lens"), info = $(this.root, ".sb-loupe-info");
    const c = this.componentAt(p), z = 70;
    lens.querySelector("use")!.setAttribute("href", "#" + (p.back && this.back ? this.back : this.front!).root.id);
    lens.style.transform = p.back ? "scaleX(-1)" : "";
    lens.setAttribute("viewBox", `${p.x - z} ${p.y - z * 0.62} ${2 * z} ${2 * z * 0.62}`);
    const cat = (c && this.board!.def.categories[c.category]) || null;
    info.innerHTML = c
      ? `<div class="sb-card-head"><span class="sb-badge-icon">${icon(cat?.icon ?? "chip")}</span><b>${esc(c.name)}</b></div><p>${esc(c.description)}</p>${this.pinsOf(c)}${this.role(c)}<p class="sb-note">${t("Click for the component card and datasheet.")}</p>`
      : `<div class="sb-card-head"><span class="sb-badge-icon">${icon("zoom")}</span><b>${p.back ? t("Board bottom") : t("Printed circuit board")}</b></div><p>${t("Move over a component.")}</p>`;
    loupe.hidden = false;
    let x = cx + 18, y = cy + 18;
    if (x + loupe.offsetWidth > innerWidth - 8) x = cx - loupe.offsetWidth - 18;
    if (y + loupe.offsetHeight > innerHeight - 8) y = Math.max(8, cy - loupe.offsetHeight - 18);
    loupe.style.left = `${Math.max(8, x)}px`;
    loupe.style.top = `${y}px`;
  }

  private closeCard() { $(this.root, ".sb-card").hidden = true; this.mini?.close(); this.mini = null; this.inspectorReturn?.focus(); this.inspectorReturn = null; }

  openCard(c: ComponentDef | undefined) {
    if (!c) return;
    const def = this.board!.def, card = $(this.root, ".sb-card");
    const doc = def.docs?.components?.[c.id], cat = def.categories[c.category];
    const diagram = this.info ? componentDiagram(def, c, this.info.pins) : "";
    card.innerHTML = `<header><span class="sb-badge-icon">${icon(cat?.icon ?? "chip")}</span><b>${esc(c.name)}</b><button class="sb-btn sb-ghost sb-icon-only" data-close title="${t("Close")}">${icon("close")}</button></header>
      <div class="sb-card-body"><div class="sb-mini3d"><span class="sb-hint">${t("Drag to rotate")}</span></div><p>${esc(c.description)}</p>
      ${diagram ? `<h4>${t("Connections to the FPGA")}${def.wiring ? ` · ${esc(def.wiring.source)}` : ""}</h4>${diagram}` : ""}${this.pinsOf(c)}${this.role(c)}
      <div class="sb-links">${doc ? `<a class="sb-btn sb-primary" href="${esc(doc)}" target="_blank" rel="noopener noreferrer">${icon("doc")}<span>${t("Datasheet")}</span></a>` : ""}${def.docs?.manual ? `<a class="sb-btn" href="${esc(def.docs.manual.url)}" target="_blank" rel="noopener noreferrer">${icon("external")}<span>${esc(def.docs.manual.label)}</span></a>` : ""}</div></div>`;
    if (card.hidden) this.inspectorReturn = document.activeElement as HTMLElement | null;
    const pane = this.root.querySelector<HTMLElement>(`.sb-area .sb-focus .sb-board-pane`);
    if (pane) pane.appendChild(card);
    card.setAttribute("aria-label", c.name);
    card.hidden = false;
    $(card, "[data-close]").focus();
    $(card, "[data-close]").onclick = () => this.closeCard();
    this.mini?.close();
    const box = $(card, ".sb-mini3d");
    loadThree().then((THREE) => { if (box.isConnected && !card.hidden) this.mini = miniViewer(THREE, box, c); }).catch(() => box.remove());
  }

  private ensure3d() {
    if (this.view3d) { this.view3d.show(true); return; }
    if (this.loading3d) return;
    const box = $(this.root, ".sb-3d");
    box.innerHTML = `<div class="sb-loading"><div><div class="sb-spinner"></div>${t("Loading 3D view")}</div></div>`;
    this.loading3d = loadThree().then((THREE) => {
      if (this.disposer.signal.aborted) return;
      box.innerHTML = "";
      const probe = document.createElement("canvas");
      if (!(probe.getContext("webgl2") ?? probe.getContext("webgl"))) throw new Error("no-webgl");
      this.view3d = new View3D(THREE, box, this.board!.def, this.front!, this.back, {
        magnifier: () => this.magnifier,
        hover: (p, e) => this.showLoupe(p, e.clientX, e.clientY),
        leave: () => { $(this.root, ".sb-loupe").hidden = true; },
        pick: (p) => this.openCard(this.componentAt(p)),
        press: (tch, down) => this.press(tch, down),
        toggle: (tch) => this.toggleInput(tch.id, tch.index),
        isToggle: (tch) => this.inputDef(tch.id)?.mode === "toggle",
        coverChange: on => this.setLayer("layer-cover", on)
      });
      this.view3d.restoreNav(this.savedCameras?.["3d"]);
      this.view3d.setBlocks(this.layout.layers["layer-main"] !== false);
      this.view3d.setCover(this.layout.layers["layer-cover"] !== false);
      this.view3d.setPowered(this.frame?.powered ?? true);
      this.view3d.show(this.mountedViews().includes("3d"));
      this.markView();
    }).catch((e) => { box.innerHTML = `<div class="sb-loading">${e instanceof Error && e.message === "no-webgl" ? t("3D needs WebGL, which this browser has turned off. Turn on hardware acceleration and reload.") : t("The 3D view could not start.")}</div>`; this.view3d = null; this.loading3d = null; });
  }

  private setLayer(cls: string, on: boolean) {
    this.layout.layers[cls] = on;
    if (cls === "layer-cover") {
      this.view3d?.setCover(on);
      const checkbox = this.root.querySelector<HTMLInputElement>('[data-layer="layer-cover"]');
      if (checkbox) checkbox.checked = on;
      this.save();
      return;
    }
    this.front?.setLayer(cls, on);
    this.back?.setLayer(cls, on);
    if (cls === "layer-main") this.view3d?.setBlocks(on);
    if (cls === "layer-nets" && on) this.updateNets();
    this.view3d?.invalidate();
  }

  private layoutKey() { return "layout:" + (this.board?.def.id ?? "circuit"); }

  private save() { if (!this.viewer) storage.set(this.layoutKey(), JSON.stringify(this.layout)); }

  private mountedViews(): ViewId[] {
    return [...this.root.querySelectorAll<HTMLElement>(".sb-area .sb-view")].filter(view =>
      !view.closest(".sb-has-max") || !!view.closest(".sb-max")).map(view => view.dataset.v as ViewId);
  }

  private shown(id: ViewId, on: boolean) {
    if (id === "3d") { if (on) this.ensure3d(); else this.view3d?.show(false); }
    if (id === "wiring" && on) this.drawWiring();
    if (id === "notes" && on) this.notebook?.refresh();
    if (id === "circuit" && on) this.circuit?.shown();
    if (id === "schematic" && on) this.updateSchematic();
    if (id === "hardware" && on) this.hardware?.shown();
    if (id === "code") this.code?.setActive(on);
    if (id === "analyser") { this.host?.send({ type: "trace", value: on }); this.analyser?.setActive(on); }
  }

  private readonly phone = matchMedia("(max-width: 760px)");

  private singlePane(): boolean {
    return this.phone.matches || this.shortWorkspace && ["2h", "3", "4"].includes(this.layout.layout);
  }

  private mount() {
    const area = $(this.root, ".sb-area"), stash = $(this.root, ".sb-stash");
    const before = this.mountedViews();
    area.querySelectorAll(".sb-view").forEach((e) => stash.appendChild(e));
    area.innerHTML = "";
    const layout = this.layout.layout, total = leaves(LAYOUTS[layout]);
    if (this.focus >= total) this.focus = 0;
    const maximised = this.singlePane() ? this.focus : this.maximised;
    const seen = new Set<ViewId>();
    for (let k = 0; k < total; k++) {
      if (seen.has(this.layout.views[k])) { const free = this.views().find((v) => !seen.has(v) && !this.layout.views.slice(0, total).includes(v)); if (free) this.layout.views[k] = free; }
      seen.add(this.layout.views[k]);
    }
    let leaf = 0;
    const pane = (): HTMLElement => {
      const k = leaf++;
      const el = h("section", { class: `sb-pane${k === this.focus ? " sb-focus" : ""}${maximised === k ? " sb-max" : ""}`, "data-k": k });
      const view = VIEWS.find((x) => x[0] === this.layout.views[k])!;
      el.innerHTML = `<header><span class="sb-pane-title">${icon(view[2])}${t(view[1])}</span><button class="sb-btn sb-ghost sb-icon-only" data-max title="${this.maximised === k ? t("Restore") : t("Maximise")}">${icon(this.maximised === k ? "restore" : "maximize")}</button></header><div class="sb-pane-body"></div>`;
      $(el, "[data-max]").onclick = () => { this.maximised = this.maximised === k ? null : k; this.mount(); };
      const focusPane = () => { if (this.focus !== k) { this.focus = k; area.querySelectorAll(".sb-pane").forEach((p) => p.classList.toggle("sb-focus", Number((p as HTMLElement).dataset.k) === k)); this.markView(); } };
      bindPaneFocus(el, focusPane);
      const v = this.root.querySelector(`.sb-stash [data-v="${this.layout.views[k]}"]`);
      if (v) $(el, ".sb-pane-body").appendChild(v);
      return el;
    };
    const branch = (node: Tree, path: string): HTMLElement => {
      if (typeof node === "number") return pane();
      const [dir, a, b] = node;
      const el = h("div", { class: `sb-split sb-${dir}` });
      const ratio = this.layout.ratios[path] ?? 0.5;
      const ea = branch(a, path + "0"), eb = branch(b, path + "1");
      ea.style.flex = `${ratio} 1 0`; eb.style.flex = `${1 - ratio} 1 0`;
      const div = h("div", { class: "sb-divider", tabindex: "0", "aria-label": t("Resize panes"), "aria-valuemin": "10", "aria-valuemax": "90", "aria-valuenow": String(Math.round(ratio * 100)), role: "separator", "aria-orientation": dir === "row" ? "vertical" : "horizontal" });
      const resize = (q: number) => { this.layout.ratios[path] = q; ea.style.flex = `${q} 1 0`; eb.style.flex = `${1 - q} 1 0`; div.setAttribute("aria-valuenow", String(Math.round(q * 100))); };
      div.addEventListener("keydown", e => { const q = paneRatio(e.key, this.layout.ratios[path] ?? .5); if (q !== null) { e.preventDefault(); resize(q); this.save(); } });
      div.addEventListener("pointerdown", (e) => {
        e.preventDefault(); div.setPointerCapture(e.pointerId);
        const box = el.getBoundingClientRect();
        const span = dir === "row" ? box.width : box.height, min = Math.min(0.45, (dir === "row" ? 280 : 200) / span);
        const move = (ev: PointerEvent) => { const q = Math.min(1 - min, Math.max(min, dir === "row" ? (ev.clientX - box.left) / box.width : (ev.clientY - box.top) / box.height)); resize(q); };
        const end = () => { div.removeEventListener("pointermove", move); div.removeEventListener("pointerup", end); this.save(); };
        div.addEventListener("pointermove", move); div.addEventListener("pointerup", end);
      });
      div.title = t("Double-click for equal sizes");
      div.addEventListener("dblclick", () => { resize(.5); this.save(); });
      el.append(ea, div, eb);
      return el;
    };
    area.appendChild(branch(LAYOUTS[layout], ""));
    area.classList.toggle("sb-has-max", maximised !== null);
    area.classList.toggle("sb-single-pane", this.singlePane());
    area.dataset.layout = maximised !== null ? "1" : layout;
    const now = this.mountedViews();
    const card = $(this.root, ".sb-card");
    const cardView = card.closest<HTMLElement>("[data-v]")?.dataset.v as ViewId | undefined;
    if (cardView && !now.includes(cardView)) { card.hidden = true; this.root.appendChild(card); this.mini?.close(); }
    before.filter((v) => !now.includes(v)).forEach((v) => this.shown(v, false));
    now.filter((v) => !before.includes(v)).forEach((v) => this.shown(v, true));
    if (now.includes("3d")) this.view3d?.show(true);
    $<HTMLSelectElement>(this.root, "[data-act=layout]").value = this.layout.layout;
    if (this.focus >= total) this.focus = 0;
    this.markView();
    this.save();
  }

  private markView() {
    this.root.querySelectorAll<HTMLElement>("[data-view]").forEach(b => b.setAttribute("aria-current", String(b.dataset.view === this.focusedView())));
    this.root.dispatchEvent(new Event("siliconbench:actions"));
    if (this.captureBar?.isConnected && !this.canExport("png") && !this.canRecord()) void this.capture(false);
    if (this.captureBar?.isConnected) {
      $<HTMLButtonElement>(this.captureBar, '[data-c="png"]').hidden = !this.canExport("png");
      $<HTMLButtonElement>(this.captureBar, '[data-c="rec"]').hidden = !this.canRecord();
    }
  }

  private choose(k: number, id: ViewId) {
    if (!this.views().includes(id)) return;
    const total = leaves(LAYOUTS[this.layout.layout]), other = this.layout.views.slice(0, total).indexOf(id);
    if (other >= 0 && other !== k) this.layout.views[other] = this.layout.views[k];
    this.layout.views[k] = id;
    this.focus = k;
    this.mount();
  }

  showView(id: ViewId) {
    if (!this.views().includes(id)) return;
    const total = leaves(LAYOUTS[this.layout.layout]), k = this.layout.views.slice(0, total).indexOf(id);
    if (k < 0) { this.choose(this.focus, id); return; }
    if (k === this.focus && this.mountedViews().includes(id)) return;
    this.focus = k;
    if (this.maximised !== null && !this.singlePane()) this.maximised = k;
    this.mount();
  }

  /** Shows a view in a second pane next to the focused one; phones switch to it. */
  showBeside(id: ViewId, part?: string) {
    if (!this.views().includes(id)) return;
    if (part) this.code?.select(part);
    if (this.singlePane()) { this.showView(id); return; }
    if (this.layout.layout === "1") this.layout.layout = "2v";
    const total = leaves(LAYOUTS[this.layout.layout]), shown = this.layout.views.slice(0, total).indexOf(id);
    if (shown < 0) this.choose(this.focus === 0 ? 1 : 0, id); else { this.maximised = null; this.mount(); }
    this.save();
  }

  focusedView(): ViewId { return this.layout.views[this.focus]; }

  /** Shows the PCB view and centres it on a part. */
  focusPart(ref: string): boolean {
    if (!this.pcbView?.hasPart(ref) || !this.views().includes("pcb")) return false;
    if (!this.mountedViews().includes("pcb")) this.showBeside("pcb");
    return this.pcbView.focusPart(ref);
  }

  speed(): number { return Number(this.root.querySelector<HTMLSelectElement>("[data-act=speed]")?.value) || 1; }

  private drawWiring() {
    const box = $(this.root, '[data-v="wiring"]');
    if (box.dataset.ready || !this.info) return;
    box.dataset.ready = "1";
    const stage = $(box, "[data-field=diagram]");
    stage.innerHTML = boardDiagram(this.board!.def, this.info.pins);
    let width = 1080;
    const zoom = (factor: number) => {
      const center = (stage.scrollLeft + stage.clientWidth / 2) / stage.scrollWidth;
      width = Math.max(980, Math.min(3200, width * factor));
      stage.style.setProperty("--sb-wiring-width", `${width}px`);
      stage.scrollLeft = center * stage.scrollWidth - stage.clientWidth / 2;
    };
    $(box, "[data-diagram=in]").onclick = () => zoom(1.25);
    $(box, "[data-diagram=out]").onclick = () => zoom(.8);
    box.querySelectorAll<SVGGElement>(".d-block").forEach((b) => {
      const open = () => { box.querySelectorAll(".d-block").forEach((o) => o.classList.toggle("active", o === b)); $(box, "[data-field=group]").innerHTML = `<h4>${esc(b.dataset.group)}</h4>` + groupTable(this.board!.def, b.dataset.group!, this.info!.pins); };
      b.addEventListener("click", open);
      b.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
    });
  }

  private buildLibrary(el: HTMLElement) {
    const def = this.board!.def, pins = this.info?.pins ?? {};
    const items = def.components.map((c) => ({ c, back: false })).concat((def.componentsBack ?? []).map((c) => ({ c, back: true })));
    const main = items.filter((i) => !i.c.passive).length;
    const row = ({ c, back }: { c: ComponentDef; back: boolean }, k: number) => {
      const conn = connectionsOf(def, c.id), used = conn ? conn.filter((r) => pins[r[1]]).length : 0;
      const cat = def.categories[c.category];
      return `<tr data-k="${k}" tabindex="0"><td><span class="sb-badge-icon">${icon(cat?.icon ?? "chip")}</span></td><td><b>${esc(c.name)}</b>${back ? ` <span class="sb-tag">${t("bottom")}</span>` : ""}</td><td>${esc(c.passive ? t("Passives") : cat?.label ?? c.category)}</td><td>${conn ? conn.length : ""}</td><td>${used ? `<span class="sb-tag sb-used">${used}</span>` : ""}</td><td>${def.docs?.components?.[c.id] ? `<a href="${esc(def.docs.components[c.id])}" target="_blank" rel="noopener noreferrer">${t("datasheet")}</a>` : ""}</td></tr>`;
    };
    el.innerHTML = `<div class="sb-list-head"><div><h2>${t("Board components")}</h2><p>${esc(def.name)} · ${main} ${t("Main").toLowerCase()} · ${items.length - main} ${t("Passives").toLowerCase()}</p></div>
      <div class="sb-filters"><input class="sb-input" type="search" placeholder="${t("Search name, designator or type")}" data-search aria-label="${t("Search name, designator or type")}">
      <div class="sb-seg">${["All", "Main", "Passives"].map((f, i) => `<button class="sb-btn" data-filter="${f}" aria-pressed="${i === 0}">${t(f)}</button>`).join("")}</div>
      <label class="sb-field"><input type="checkbox" data-used> ${t("Used by the project only")}</label></div></div>
      <table class="sb-table sb-lib"><thead><tr><th></th><th>${t("Component")}</th><th>${t("Type")}</th><th>${t("FPGA pins")}</th><th>${t("Used")}</th><th>${t("Docs")}</th></tr></thead><tbody>${items.map(row).join("")}</tbody></table>`;
    let filter = "All";
    const apply = () => {
      const q = el.querySelector<HTMLInputElement>("[data-search]")!.value.trim().toLowerCase(), only = el.querySelector<HTMLInputElement>("[data-used]")!.checked;
      el.querySelectorAll<HTMLTableRowElement>("tbody tr").forEach((tr) => {
        const { c } = items[Number(tr.dataset.k)];
        const group = c.passive ? "Passives" : "Main";
        tr.hidden = !((filter === "All" || filter === group) && (!q || (tr.textContent + " " + c.description).toLowerCase().includes(q)) && (!only || tr.querySelector(".sb-used")));
      });
    };
    el.querySelector("[data-search]")!.addEventListener("input", apply);
    el.querySelector("[data-used]")!.addEventListener("change", apply);
    el.querySelectorAll<HTMLElement>("[data-filter]").forEach((b) => { b.onclick = () => { filter = b.dataset.filter!; el.querySelectorAll("[data-filter]").forEach((o) => o.setAttribute("aria-pressed", String(o === b))); apply(); }; });
    const open = (tr: HTMLTableRowElement) => {
      const { c, back } = items[Number(tr.dataset.k)];
      document.dispatchEvent(new CustomEvent("siliconbench:show-simulator"));
      this.showView(back ? "bottom" : "top");
      this.openCard(c);
      const board = back ? this.back : this.front;
      board?.centerOn(c.rect);
      board?.highlight(c.rect);
    };
    el.querySelectorAll<HTMLTableRowElement>("tbody tr").forEach((tr) => {
      tr.addEventListener("click", (e) => { if (!(e.target as Element).closest("a")) open(tr); });
      tr.addEventListener("keydown", (e) => { if (e.key === "Enter") open(tr); });
    });
  }

  setCableState(link: CableLink, state: CableState) { this.front?.setCableState(link, state); }

  toast(message: string) {
    const el = h("div", { class: "sb-toast", role: "status" });
    el.textContent = message;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3000);
  }

  private schematicArtwork(): string {
    const circuit = this.circuit!;
    return schematicSvg(buildSchematic(circuit.doc, circuit.definitions, t), t("Schematic"), t("Place parts to draw a schematic."));
  }

  updateSchematic() {
    const view = this.root.querySelector<HTMLElement>('.sb-area [data-v="schematic"]');
    if (view && this.circuit) {
      const diagram = buildSchematic(this.circuit.doc, this.circuit.definitions, t);
      const artwork = schematicSvg(diagram, t("Schematic"), t("Place parts to draw a schematic."));
      if (artwork !== this.lastSchematic) {
        if (!this.schematicView) {
          this.schematicView = new SchematicView(view);
          this.schematicView.restoreNav(this.savedCameras?.schematic);
        }
        this.schematicView.paint(artwork, diagram.width, diagram.height);
        this.lastSchematic = artwork;
      }
    }
  }

  private lastSchematic = "";
  private schematicView?: SchematicView;

  async rasterBoard(view: BoardView, scale = 2): Promise<HTMLCanvasElement> {
    const [, , width, height] = view.viewBox();
    return rasterSvg(view.serialize(), width, height, false, scale);
  }

  canExport(kind: string): boolean {
    if (["png", "svg", "pdf", "pdf-physical"].includes(kind)) {
      const view = this.focusedView();
      if (view === "pcb" && !this.pcbView || view === "3d" && !this.view3d) return false;
      return supportsImageExport(view, kind as "png" | "svg" | "pdf" | "pdf-physical");
    }
    if (kind === "holes-csv" || kind === "holes-tex") return !!this.circuit;
    if (this.viewer) return false;
    if (kind === "components" || kind === "pins") return !!this.board;
    return kind === "viewer" || kind === "layout";
  }

  canRecord(): boolean {
    const view = this.focusedView();
    return (view === "top" || view === "bottom" || view === "analyser" || view === "3d" && !!this.view3d)
      && typeof HTMLCanvasElement !== "undefined" && typeof HTMLCanvasElement.prototype.captureStream === "function"
      && typeof MediaRecorder !== "undefined" && RECORDING_FORMATS.some(type => MediaRecorder.isTypeSupported(type));
  }

  async exportAs(kind: ExportKind) {
    if (this.viewer && (kind === "components" || kind === "pins" || kind === "layout" || kind === "viewer")) return;
    if (kind === "viewer") { await this.exportViewer(); return; }
    const def = this.board?.def, base = (this.project.name || "siliconbench").replace(/[^\w.-]+/g, "_");
    const view = this.focusedView();
    try {
      if (kind === "holes-csv" || kind === "holes-tex") {
        if (!this.circuit) return;
        const rows = [CONNECTION_HEADERS.map(key => t(key)), ...connectionRows(this.circuit.doc, this.circuit.definitions)];
        if (kind === "holes-csv") download(`${base}_connections.csv`, csv(rows), "text/csv;charset=utf-8");
        else download(`${base}_connections.tex`, latexTable(rows), "application/x-tex;charset=utf-8");
        return;
      }
      if (kind === "png" || kind === "svg" || kind === "pdf" || kind === "pdf-physical") {
        if (!this.canExport(kind)) { this.toast(t("Open Circuit or Schematic to export PDF. PNG and SVG also support board drawings.")); return; }
        if (view === "circuit" || view === "schematic") {
          const artwork = view === "circuit" ? this.circuit!.artwork() : this.schematicArtwork();
          const file = kind === "pdf-physical" ? `${base}_${view}_1-1.pdf` : `${base}_${view}.${kind}`;
          if (kind === "svg") download(file, artwork, "image/svg+xml");
          else {
            const svg = parseArtwork(artwork);
            if (kind === "pdf" || kind === "pdf-physical") download(file, new Blob([svgToPdf(svg, kind === "pdf-physical" ? 2.54 / CIRCUIT_GRID : undefined)], { type: "application/pdf" }));
            else {
              const w = Number(svg.getAttribute("width")), h = Number(svg.getAttribute("height"));
              download(file, await canvasPng(await rasterSvg(artwork, w, h)));
            }
          }
        } else if (view === "pcb" && this.pcbView) {
          download(`${base}_pcb.png`, await canvasPng(this.pcbView.pngCanvas()));
        } else if (view === "3d" && this.view3d) {
          download(`${base}_3d.png`, await (await fetch(this.view3d.snapshot())).blob());
        } else if (view === "analyser") {
          const canvas = this.root.querySelector<HTMLCanvasElement>(".sb-area .sb-waves");
          if (canvas) download(`${base}_analyser.png`, await canvasPng(canvas));
        } else if (view === "top" || view === "bottom") {
          const board = view === "bottom" ? this.back : this.front;
          if (!board) return;
          if (kind === "svg") download(`${base}_${view}.svg`, board.serialize(), "image/svg+xml");
          else download(`${base}_${board.side}.png`, await canvasPng(await this.rasterBoard(board)));
        } else this.toast(t("The drawing could not be rendered."));
        return;
      }
      if (kind === "components" && def) {
        const items = def.components.map((c) => ({ c, side: "top" })).concat((def.componentsBack ?? []).map((c) => ({ c, side: "bottom" })));
        download(`${base}_components.csv`, csv([["name", "category", "side", "x", "y", "w", "h", "fpga_pins", "used", "datasheet"], ...items.map(({ c, side }) => { const conn = connectionsOf(def, c.id) ?? []; return [c.name, c.category, side, ...c.rect, conn.length, conn.filter((r) => this.info?.pins[r[1]]).length, def.docs?.components?.[c.id] ?? ""]; })]), "text/csv");
      } else if (kind === "pins" && def) {
        const rows: (string | number)[][] = [["group", "signal", "pin", "standard", "shared", "port"]];
        for (const g in def.wiring?.tables ?? {}) for (const r of def.wiring!.tables[g]) { const u = this.info?.pins[r[1]]; rows.push([g, r[0], r[1], r[2] ?? "", r[3] ?? "", u ? `${u.port}${u.bit === null ? "" : `[${u.bit}]`}` : ""]); }
        download(`${base}_pins.csv`, csv(rows), "text/csv");
      } else if (kind === "layout") download(`${base}_layout.json`, JSON.stringify(this.layout, null, 2), "application/json");
    } catch (error) { this.toast(diagnostic(error)); }
  }

  async capture(on?: boolean) {
    const active = on ?? !document.body.classList.contains("sb-capturing");
    if (active && !this.canExport("png") && !this.canRecord()) return;
    document.body.classList.toggle("sb-capturing", active);
    this.captureAbort?.abort();
    this.captureAbort = new AbortController();
    this.captureBar?.remove();
    if (!active) { this.captureBar = null; this.stopRecording(); return; }
    const bar = h("div", { class: "sb-capture-bar" });
    bar.innerHTML = `<button class="sb-btn" data-c="png">${icon("camera")}<span>${t("Save PNG")}</span></button><button class="sb-btn" data-c="rec">${icon("record")}<span>${t("Record video")}</span></button><button class="sb-btn sb-ghost" data-c="exit">${icon("close")}<span>${t("Exit")}</span></button>`;
    this.captureBar = bar;
    document.body.appendChild(bar);
    $(bar, '[data-c="png"]').onclick = () => void this.exportAs("png");
    $(bar, '[data-c="exit"]').onclick = () => void this.capture(false);
    const rec = $(bar, '[data-c="rec"]');
    $(bar, '[data-c="png"]').hidden = !this.canExport("png");
    rec.hidden = !this.canRecord();
    rec.onclick = () => { if (this.recorder) { this.stopRecording(); rec.innerHTML = `${icon("record")}<span>${t("Record video")}</span>`; } else if (this.startRecording()) rec.innerHTML = `${icon("record", "sb-icon sb-rec")}<span>${t("Stop recording")}</span>`; };
    const esc2 = (e: KeyboardEvent) => { if (e.key === "Escape") { document.removeEventListener("keydown", esc2); void this.capture(false); } };
    document.addEventListener("keydown", esc2, { signal: this.captureAbort.signal });
  }

  private captureAbort: AbortController | null = null;
  private captureBar: HTMLElement | null = null;
  private captureStream: MediaStream | null = null;
  private releaseRecording: (() => void) | null = null;
  private recordDeadline = 0;
  private recorder: MediaRecorder | null = null;
  private recordTimer = 0;

  private startRecording(): boolean {
    if (typeof MediaRecorder === "undefined") { this.toast("MediaRecorder unavailable"); return false; }
    const view = this.focusedView();
    if (!["top", "bottom", "3d", "analyser"].includes(view)) { this.toast(t("Recording supports Top, Bottom, 3D and Logic analyser.")); return false; }
    let source: HTMLCanvasElement | null = view === "3d" && this.view3d ? this.view3d.canvas : view === "analyser" ? this.root.querySelector<HTMLCanvasElement>(".sb-area .sb-waves") : null;
    if (!source && (view === "top" || view === "bottom")) {
      const v = view === "bottom" && this.back ? this.back : this.front!;
      source = document.createElement("canvas");
      const vb = (v.svg.getAttribute("viewBox") ?? `0 0 ${v.width} ${v.height}`).split(/\s+/).map(Number);
      source.width = Math.round(vb[2] * 1.5); source.height = Math.round(vb[3] * 1.5);
      const target = source, g = target.getContext("2d")!;
      const paint = () => void this.rasterBoard(v, 1.5).then(c => { g.clearRect(0, 0, target.width, target.height); g.drawImage(c, 0, 0, target.width, target.height); }, error => { this.stopRecording(true); this.toast(diagnostic(error)); });
      paint();
      this.recordTimer = window.setInterval(paint, 120);
    }
    if (!source) return false;
    const type = typeof MediaRecorder === "undefined" || typeof source.captureStream !== "function" ? undefined : RECORDING_FORMATS.find((m) => MediaRecorder.isTypeSupported(m));
    const chunks: Blob[] = [];
    let bytes = 0;
    try {
      if (!type) throw new Error("unsupported");
      this.captureStream = source.captureStream(30);
      const stream = this.captureStream;
      let released = false;
      const release = () => { if (released) return; released = true; stream.getTracks().forEach(track => track.stop()); };
      this.releaseRecording = release;
      const recorder = this.recorder = new MediaRecorder(stream, { mimeType: type });
      const kind = type.split(";")[0];
      recorder.ondataavailable = (e) => {
        if (this.disposer.signal.aborted) return;
        if (bytes + e.data.size > RECORDING_LIMITS.bytes) { if (this.recorder === recorder) this.stopRecording(); this.toast(t("Recording limit reached")); return; }
        if (e.data.size) { chunks.push(e.data); bytes += e.data.size; }
      };
      recorder.onstop = () => {
        release();
        if (this.recorder === recorder) this.stopRecording();
        if (!this.disposer.signal.aborted) download(`${(this.project.name || "siliconbench").replace(/[^\w.-]+/g, "_")}_${view}.${kind === "video/mp4" ? "mp4" : "webm"}`, new Blob(chunks, { type: kind }));
        chunks.length = 0;
        recorder.onstop = null;
        recorder.ondataavailable = null;
        recorder.onerror = null;
      };
      recorder.onerror = () => { if (this.recorder === recorder) this.stopRecording(true); release(); chunks.length = 0; };
      recorder.start(500);
      this.recordDeadline = window.setTimeout(() => { this.stopRecording(); this.toast(t("Recording limit reached")); }, RECORDING_LIMITS.milliseconds);
    } catch {
      this.stopRecording();
      this.toast(t("This browser cannot record video."));
      return false;
    }
    this.toast(t("Recording"));
    return true;
  }

  private stopRecording(discard = false) {
    clearTimeout(this.recordDeadline);
    this.recordDeadline = 0;
    if (discard && this.recorder) { this.recorder.ondataavailable = null; this.recorder.onstop = null; this.recorder.onerror = null; }
    if (this.recordTimer) clearInterval(this.recordTimer);
    this.recordTimer = 0;
    try { if (this.recorder && this.recorder.state !== "inactive") this.recorder.stop(); } catch { }
    if (this.releaseRecording) this.releaseRecording();
    else this.captureStream?.getTracks().forEach(track => track.stop());
    this.releaseRecording = null;
    this.captureStream = null;
    this.recorder = null;
  }

  onUpdate(f: () => void) { this.listeners.push(f); }

  private seq = 0;
  settled(timeoutMs = 60_000): Promise<void> {
    const host = this.host;
    if (!host) return Promise.resolve();
    const id = ++this.seq;
    return new Promise((ok, fail) => {
      const done = (err?: Error) => { clearTimeout(timer); this.acks.delete(wait); this.cancels.delete(cancel); if (err) fail(err); else ok(); };
      const wait = (r: { type: string; ack?: number }) => { if (r.type === "frame" && r.ack === id) done(); };
      const cancel = (why: string) => done(new Error(why));
      const timer = setTimeout(() => cancel("The simulation did not answer in time"), timeoutMs);
      this.acks.add(wait);
      this.cancels.add(cancel);
      host.send({ type: "frame", seq: id });
    });
  }
  private readonly disposer = new AbortController();
  private readonly cancels = new Set<(why: string) => void>();
  private readonly acks = new Set<(r: { type: string; ack?: number }) => void>();
  onInteract(f: () => void) { this.interactions.push(f); }

  pinState(pin: string): number | null {
    return this.inputLevel(pin) ?? this.pinLevel(pin);
  }

  pinLevel(pin: string): number | null {
    const e = this.host?.engine();
    return e ? e.pinLevel(pin) : this.portBit(pin);
  }

  redraw() {
    const e = this.host?.engine();
    if (e) this.apply(e.frame(true));
    else this.host?.send({ type: "frame" });
  }

  async exportViewer() {
    if (typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) return;
    if (this.viewer) return;
    try {
      const { viewerTemplate, buildViewer, isCircuitOnly } = await import("./viewer-export.ts");
      const template = await viewerTemplate(import.meta.env.BASE_URL);
      const project = this.projectFile();
      const circuitOnly = isCircuitOnly(project);
      const title = document.querySelector("[data-title]")?.textContent?.trim(), subtitle = document.querySelector("[data-subtitle]")?.textContent?.trim();
      const layout: ViewerLayout = circuitOnly && !this.circuitOnly
        ? { layout: "1", views: CIRCUIT_ONLY_VIEWS, focus: 0, maximised: null }
        : { layout: this.layout.layout, views: [...this.layout.views], focus: this.focus, maximised: this.maximised, ratios: { ...this.layout.ratios }, layers: { ...this.layout.layers } };
      layout.cameras = {
        top: this.front?.navState(), bottom: this.back?.navState(), "3d": this.view3d?.navState(), pcb: this.pcbView?.navState(),
        circuit: this.circuit?.navState(), schematic: this.schematicView?.navState()
      };
      const html = await buildViewer(template, this.board, project, {
        title: title && title !== "SiliconBench" ? title : `${project.name || "SiliconBench"} · SiliconBench`,
        subtitle: circuitOnly ? `${project.name} · ${t("Circuit")}` : subtitle || `${project.name} · ${this.board!.def.name}`,
        layout, ...(circuitOnly ? { views: CIRCUIT_ONLY_VIEWS } : {})
      });
      download(`${(project.name || "project").replace(/[^\w.-]+/g, "_").slice(0, 60)}.html`, html, "text/html");
    } catch (e) { this.toast(diagnostic(e)); }
  }

  projectFile(): ProjectPackage {
    return { ...this.project, ...(this.notebook ? { docs: this.notebook.docs } : {}), ...(this.testsView ? { tests: this.testsView.tests } : {}), ...(this.circuit ? { circuit: this.circuit.doc } : {}) };
  }

  saveProject() {
    if (this.viewer) return;
    const name = (this.project.name || "project").replace(/[^\w.-]+/g, "_").slice(0, 60);
    download(`${name}.sbproj`, JSON.stringify(this.projectFile(), null, 1), "application/json");
  }

  dispose() {
    if (this.disposer.signal.aborted) return;
    this.disposer.abort();
    this.rejectReady?.(new Error("The project was closed"));
    this.paneObserver?.disconnect();
    this.pcbView?.dispose();
    this.notebook?.dispose();
    if (this.schematicUrl) URL.revokeObjectURL(this.schematicUrl);
    this.schematicUrl = null;
    this.captureAbort?.abort();
    this.captureBar?.remove();
    this.captureBar = null;
    document.body.classList.remove("sb-capturing");
    this.stopRecording(true);
    this.cancels.forEach((c) => c("The project was closed"));
    this.circuit?.dispose();
    this.hardware?.dispose();
    this.code?.dispose();
    this.schematicView?.dispose();
    this.host?.close();
    this.mini?.close();
    this.view3d?.dispose();
    this.view3d = null;
    document.removeEventListener("keydown", this.onKeyDown);
    document.removeEventListener("keyup", this.onKeyUp);
    this.listeners.length = 0;
    this.interactions.length = 0;
    this.externalTicks.length = 0;
    this.root.innerHTML = "";
  }
}
