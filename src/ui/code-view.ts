import type { CircuitCode } from "../circuit/model.ts";
import { jsonErrorLine, jsonRanges, modelSourceMap, parseDecodedLines, parseDiagnostics, summarise, type Diagnostic, type SourceMap } from "../mcu/source-map.ts";
import { AVR_BRIDGE_START, compileSketch, SketchError } from "./avr-link.ts";
import type { CircuitView } from "./circuit-view.ts";
import { esc } from "./dom.ts";
import { bridgeAddress } from "./bridge-address.ts";
import { addTranslations, t } from "./i18n.ts";
import { icon } from "./icons.ts";

addTranslations("pt", {
  "Code": "Código", "Sketch (.ino)": "Sketch (.ino)", "Model (.json)": "Modelo (.json)", "Compile and upload": "Compilar e carregar", "Run": "Executar", "Pause": "Pausar", "Reset": "Reiniciar",
  "Show execution": "Mostrar execução", "Open file": "Abrir arquivo", "AVR bridge address": "Endereço da ponte AVR", "Problems": "Problemas", "Line {n}": "Linha {n}",
  "Serial monitor": "Monitor serial", "Send to serial (Enter)": "Enviar pela serial (Enter)", "Compiling…": "Compilando…", "Build": "Compilação", "Paused; the marks show the last samples.": "Pausado; as marcas mostram as últimas amostras.",
  "Add an Arduino UNO, Nano or Mega 2560 to the circuit to write its code here.": "Adicione um Arduino UNO, Nano ou Mega 2560 ao circuito para escrever o código dele aqui.",
  "Sketches are compiled by arduino-cli on this computer through a local bridge. Start it with: node tools/bridges/avr-bridge.mjs, then paste the address it prints.": "Os sketches são compilados pelo arduino-cli neste computador por uma ponte local. Inicie-a com: node tools/bridges/avr-bridge.mjs e cole o endereço exibido.",
  "Models are quantised and compiled in the browser.": "Os modelos são quantizados e compilados no navegador.",
  "Models run on the ATmega328P of the UNO and the Nano, not on the Mega 2560.": "Os modelos rodam no ATmega328P do UNO e do Nano, não no Mega 2560.",
  "Edited since the last build; compile again to show execution.": "Editado desde a última compilação; compile de novo para mostrar a execução.",
  "This firmware has no line information. Compile it here to show execution.": "Este firmware não tem informação de linha. Compile-o aqui para mostrar a execução.",
  "No line information: {reason}": "Sem informação de linha: {reason}",
  "Waiting for the simulation to run.": "Aguardando a simulação rodar.", "Line {a}–{b}": "Linhas {a}–{b}",
  "Executing: {where} ({share}% of samples)": "Em execução: {where} ({share}% das amostras)", "outside this file: {list}": "fora deste arquivo: {list}", "unmapped {share}%": "sem mapeamento {share}%",
  "Sampled every 500 to 1500 instructions.": "Amostrado a cada 500 a 1500 instruções."
});

const SKETCH = `void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
  Serial.begin(9600);
}

void loop() {
  digitalWrite(LED_BUILTIN, HIGH);
  Serial.println("on");
  delay(500);
  digitalWrite(LED_BUILTIN, LOW);
  delay(500);
}
`;
const LINE_PX = 18;
const BOARD_NAMES = { uno: "UNO", nano: "Nano", mega: "Mega 2560" };

interface Bench { circuit: CircuitView | null; simulationRunning(): boolean; toggleRun(): void; viewer?: boolean }
interface Build { hex: string; text: string; map: SourceMap | null; note?: string }

/** Source of an Arduino part beside the circuit: compile, upload, serial, problems linked to lines and sampled execution. */
export class CodeView {
  private part = "";
  private builds = new Map<string, Build>();
  private problems: Diagnostic[] = [];
  private general = "";
  private busy = false;
  private failed = false;
  private active = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private samples = new Map<number, number>();
  private heat = new Map<string, { start: number; end: number; value: number }>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly root: HTMLElement;
  private readonly bench: Bench;
  constructor(root: HTMLElement, bench: Bench) { this.root = root; this.bench = bench; this.render(); }

  private get circuit() { return this.bench.circuit; }
  private field<T extends HTMLElement>(name: string) { return this.root.querySelector<T>(`[data-cd="${name}"]`)!; }
  private code(): CircuitCode { return this.circuit?.codeOf(this.part) ?? { lang: "ino", text: SKETCH }; }
  private tracing() { return !!this.root.querySelector<HTMLInputElement>('[data-cd="trace"]')?.checked; }

  setActive(on: boolean) {
    this.active = on;
    if (on) { this.render(); this.timer ??= setInterval(() => this.tick(), 150); }
    else if (this.timer) { clearInterval(this.timer); this.timer = null; }
    this.syncProfile();
  }

  select(part: string) {
    if (part === this.part || !this.circuit?.mcuParts().some(p => p.id === part)) return;
    this.part = part; this.samples.clear(); this.heat.clear(); this.problems = []; this.general = "";
    this.render(); this.syncProfile();
  }

  dispose() { this.setActive(false); if (this.circuit) this.circuit.onSamples = null; }

  private syncProfile() {
    const c = this.circuit;
    if (!c) return;
    for (const { id } of c.mcuParts()) c.profile(id, this.active && this.tracing() && id === this.part);
    c.onSamples = (id, samples) => { if (id === this.part) for (const [pc, n] of samples) this.samples.set(pc, (this.samples.get(pc) ?? 0) + n); };
  }

  render() {
    const parts = this.circuit?.mcuParts() ?? [];
    if (!parts.some(p => p.id === this.part)) this.part = parts[0]?.id ?? "";
    if (!this.part) { this.root.innerHTML = `<p class="sb-note cd-empty">${t("Add an Arduino UNO, Nano or Mega 2560 to the circuit to write its code here.")}</p>`; return; }
    const code = this.code(), running = this.bench.simulationRunning(), trace = this.tracing();
    this.root.innerHTML = `<div class="cd-root">
      <div class="cd-bar">
        <select class="sb-input" data-cd="part" aria-label="${t("Code")}">${parts.map(p => `<option value="${esc(p.id)}"${p.id === this.part ? " selected" : ""}>${esc(p.id)} · ${BOARD_NAMES[p.board]}</option>`).join("")}</select>
        <select class="sb-input" data-cd="lang"><option value="ino"${code.lang === "ino" ? " selected" : ""}>${t("Sketch (.ino)")}</option><option value="model"${code.lang === "model" ? " selected" : ""}${parts.find(p => p.id === this.part)!.models ? "" : " disabled"}>${t("Model (.json)")}</option></select>
        <button class="sb-btn sb-primary" data-cd="build"${this.busy || this.bench.viewer ? " disabled" : ""}>${icon("upload")}<span>${t(this.busy ? "Compiling…" : "Compile and upload")}</span></button>
        <button class="sb-btn" data-cd="run" title="${t(running ? "Pause" : "Run")}">${icon(running ? "pause" : "play")}<span>${t(running ? "Pause" : "Run")}</span></button>
        <button class="sb-btn" data-cd="reset" title="${t("Reset")}">${icon("restart")}<span>${t("Reset")}</span></button>
        <label class="sb-btn sb-ghost" title="${t("Open file")}">${icon("folder")}<span>${t("Open file")}</span><input type="file" accept=".ino,.json,.txt" class="sb-visually-hidden" data-cd="file"></label>
        <label class="cd-check"><input type="checkbox" data-cd="trace"${trace ? " checked" : ""}> ${t("Show execution")}</label>
      </div>
      ${code.lang === "ino" ? `<label class="cd-bridge">${t("AVR bridge address")}<input class="sb-input" data-cd="url" placeholder="ws://127.0.0.1:8768/?token=…" spellcheck="false" autocomplete="off" value="${esc(bridgeAddress.get("avr-bridge") ?? "")}"></label>
        <p class="sb-note">${t("Sketches are compiled by arduino-cli on this computer through a local bridge. Start it with: node tools/bridges/avr-bridge.mjs, then paste the address it prints.")}</p>`
        : `<p class="sb-note">${t("Models are quantised and compiled in the browser.")}</p>`}
      <div class="cd-editor"><div class="cd-gutter" data-cd="gutter"></div><div class="cd-body"><div class="cd-marks" data-cd="marks"></div><textarea class="cd-text" data-cd="text" spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off" aria-label="${t("Code")}"></textarea></div></div>
      <p class="sb-note cd-status" data-cd="status" aria-live="polite"></p>
      <div data-cd="problems"></div>
      <h4>${t("Serial monitor")}</h4><pre class="cv-serial cd-serial" data-cd="serial"></pre>
      <input class="sb-input" data-cd="in" placeholder="${t("Send to serial (Enter)")}" aria-label="${t("Send to serial (Enter)")}">
    </div>`;
    const text = this.field<HTMLTextAreaElement>("text");
    text.value = code.text;
    text.readOnly = !!this.bench.viewer;
   
    this.wire(text);
    this.paintGutter(); this.paintProblems(); this.paintMarks(); this.tick();
  }

  private wire(text: HTMLTextAreaElement) {
    this.field<HTMLSelectElement>("part").onchange = (e) => this.select((e.target as HTMLSelectElement).value);
    this.field<HTMLSelectElement>("lang").onchange = (e) => {
      const lang = (e.target as HTMLSelectElement).value as CircuitCode["lang"];
      this.circuit?.setCode(this.part, { lang, text: lang === this.code().lang ? text.value : lang === "ino" ? SKETCH : "" });
      this.problems = []; this.general = ""; this.render();
    };
    this.field("build").onclick = () => void this.build();
    this.field("run").onclick = () => { this.bench.toggleRun(); this.render(); };
    this.field("reset").onclick = () => { this.circuit?.resetMcu(this.part); };
    this.field<HTMLInputElement>("trace").onchange = () => { this.samples.clear(); this.heat.clear(); this.syncProfile(); this.paintMarks(); this.tick(); };
    this.field<HTMLInputElement>("file").onchange = async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file || file.size > 512 * 1024) return;
      const lang = /\.json$/i.test(file.name) ? "model" : "ino";
      this.circuit?.setCode(this.part, { lang, text: await file.text() }); this.render();
    };
    this.root.querySelector<HTMLInputElement>('[data-cd="url"]')?.addEventListener("change", (e) => bridgeAddress.set("avr-bridge", (e.target as HTMLInputElement).value.trim()));
    const serialIn = this.field<HTMLInputElement>("in");
    serialIn.onkeydown = (e) => { if (e.key === "Enter") { this.circuit?.sendSerial(this.part, new TextEncoder().encode(serialIn.value + "\n")); serialIn.value = ""; } };
    text.onscroll = () => this.scrollLayers();
    text.oninput = () => {
      this.paintGutter(); this.paintMarks();
      if (this.saveTimer) clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => this.circuit?.setCode(this.part, { lang: this.code().lang, text: text.value }), 300);
    };
  }

  private scrollLayers() {
    const text = this.field<HTMLTextAreaElement>("text"), y = `translateY(${-text.scrollTop}px)`;
    this.field("gutter").style.transform = y; this.field("marks").style.transform = `translate(${-text.scrollLeft}px, ${-text.scrollTop}px)`;
  }

  private paintGutter() {
    const lines = this.field<HTMLTextAreaElement>("text").value.split("\n").length, bad = new Set(this.problems.filter(p => p.severity === "error").map(p => p.line));
    this.field("gutter").innerHTML = Array.from({ length: lines }, (_, i) => `<span${bad.has(i + 1) ? ' class="cd-bad"' : ""}>${i + 1}</span>`).join("");
    this.scrollLayers();
  }

  private paintProblems() {
    const items = this.problems.map(p => `<li class="cd-${p.severity}"><button class="sb-link" data-line="${p.line}">${t("Line {n}", { n: p.line })}</button> ${esc(p.message)}</li>`).join("");
    this.field("problems").innerHTML = this.general || items ? `<h4>${t(this.failed || items ? "Problems" : "Build")}</h4>${this.general ? `<pre class="cd-log${this.failed && !this.problems.length ? " sb-error" : ""}">${esc(this.general)}</pre>` : ""}${items ? `<ul class="cd-problems">${items}</ul>` : ""}` : "";
    this.field("problems").querySelectorAll<HTMLButtonElement>("[data-line]").forEach(b => { b.onclick = () => this.jump(Number(b.dataset.line)); });
    this.paintGutter();
  }

  /** Selects a line and scrolls it into view. */
  jump(line: number) {
    const text = this.field<HTMLTextAreaElement>("text"), rows = text.value.split("\n"), n = Math.max(1, Math.min(rows.length, line));
    const start = rows.slice(0, n - 1).reduce((s, r) => s + r.length + 1, 0);
    text.focus({ preventScroll: true }); text.setSelectionRange(start, start + rows[n - 1].length);
    text.scrollTop = Math.max(0, (n - 1) * LINE_PX - text.clientHeight / 3); this.scrollLayers();
  }

  private async build() {
    const circuit = this.circuit, doc = circuit?.doc, part = this.part, text = this.field<HTMLTextAreaElement>("text").value, lang = this.code().lang;
    if (!circuit || this.busy) return;
    circuit.setCode(part, { lang, text });
    this.busy = true; this.failed = false; this.problems = []; this.general = ""; this.render();
    try {
      let build: Build;
      const { board, models } = circuit.mcuParts().find(p => p.id === part)!;
      if (lang === "model") {
        if (!models) throw new Error(t("Models run on the ATmega328P of the UNO and the Nano, not on the Mega 2560."));
        build = await this.buildModel(text);
      } else {
        const url = this.root.querySelector<HTMLInputElement>('[data-cd="url"]')?.value.trim() ?? "";
        if (url) bridgeAddress.set("avr-bridge", url);
        if (!url) throw new Error(AVR_BRIDGE_START);
        const r = await compileSketch(url, text, board);
        this.problems = parseDiagnostics(r.log, "sketch.ino").filter(p => p.severity === "warning");
        const rows = r.lines ? parseDecodedLines(r.lines) : [];
        build = { hex: r.hex, text, map: rows.some(x => x.file === "sketch.ino") ? { file: "sketch.ino", rows } : null, note: r.note ?? (r.lines ? undefined : "no line table") };
        this.general = r.log.trim().split("\n").slice(-3).join("\n");
      }
      if (circuit.doc !== doc || !circuit.mcuParts().some(p => p.id === part)) return;
      this.builds.set(part, build);
      circuit.uploadFirmware(part, build.hex);
      this.samples.clear(); this.heat.clear();
    } catch (error) {
      if (this.part !== part) return;
      this.failed = true;
      const message = error instanceof Error ? error.message : String(error), log = error instanceof SketchError ? error.log : "";
      this.problems = log ? parseDiagnostics(log, "sketch.ino") : this.modelProblems(text, message);
      this.general = this.problems.length ? (log ? message : "") : [message, log.trim()].filter(Boolean).join("\n");
    } finally {
      this.busy = false;
      if (this.part === part) { this.render(); this.syncProfile(); }
    }
  }

  private async buildModel(text: string): Promise<Build> {
    const { compileModel, formatReport } = await import("../ml/compile.ts");
    const { image, report } = compileModel(JSON.parse(text));
    this.general = formatReport(report);
    return { hex: image.hex, text, map: modelSourceMap(text, image.regions) };
  }

  /** JSON syntax errors carry a position; model errors that name a layer point at its entry. */
  private modelProblems(text: string, message: string): Diagnostic[] {
    const at = jsonErrorLine(text, message);
    if (at && /JSON/i.test(message)) return [{ line: at, column: 1, severity: "error", message }];
    const layer = /layer (\d+)/i.exec(message);
    if (layer) { try { const r = jsonRanges(text).get(`layers.${Number(layer[1]) - 1}`); if (r) return [{ line: r.start, column: 1, severity: "error", message }]; } catch { } }
    return [];
  }

  private tick() {
    if (!this.root.isConnected || !this.circuit) return;
    const ids = this.circuit.mcuParts().map(p => p.id).join();
    if (ids !== this.root.dataset.parts) { this.root.dataset.parts = ids; this.render(); this.syncProfile(); return; }
    if (!this.part) return;
    const mcu = this.circuit.mcuState(this.part), out = this.root.querySelector<HTMLElement>('[data-cd="serial"]');
    if (out) { const serial = mcu?.serial ?? ""; if (out.textContent !== serial) { out.textContent = serial; out.scrollTop = out.scrollHeight; } }
    const run = this.root.querySelector<HTMLElement>('[data-cd="run"]'), running = this.bench.simulationRunning();
    if (run && run.dataset.on !== String(running)) { run.dataset.on = String(running); run.title = t(running ? "Pause" : "Run"); run.innerHTML = `${icon(running ? "pause" : "play")}<span>${t(running ? "Pause" : "Run")}</span>`; }
    this.traceTick();
  }

  private traceTick() {
    const status = this.root.querySelector<HTMLElement>('[data-cd="status"]');
    if (!status) return;
    if (!this.tracing()) { status.textContent = ""; return; }
    const build = this.builds.get(this.part), text = this.field<HTMLTextAreaElement>("text").value;
    const current = build && build.hex === this.circuit?.firmwareOf(this.part);
    if (!current) { status.textContent = t("This firmware has no line information. Compile it here to show execution."); this.clearMarks(); return; }
    if (build.text !== text) { status.textContent = t("Edited since the last build; compile again to show execution."); this.clearMarks(); return; }
    if (!build.map) { status.textContent = t("No line information: {reason}", { reason: build.note ?? "" }); this.clearMarks(); return; }
    const heat = summarise(build.map, this.samples);
    this.samples.clear();
    for (const h of this.heat.values()) h.value *= 0.6;
    for (const r of heat.ranges) { const k = `${r.start}:${r.end}`, h = this.heat.get(k) ?? { start: r.start, end: r.end, value: 0 }; h.value += 0.4 * r.share; this.heat.set(k, h); }
    for (const [k, h] of this.heat) if (h.value < 0.01) this.heat.delete(k);
    this.paintMarks();
    if (!heat.total) { status.textContent = t(this.bench.simulationRunning() ? "Waiting for the simulation to run." : "Paused; the marks show the last samples."); return; }
    const top = heat.ranges[0], pct = (x: number) => Math.round(x * 100);
    const parts = [top ? t("Executing: {where} ({share}% of samples)", { where: top.start === top.end ? t("Line {n}", { n: top.start }) : t("Line {a}–{b}", { a: top.start, b: top.end }), share: pct(top.share) }) : "",
      heat.outside.length ? t("outside this file: {list}", { list: heat.outside.slice(0, 3).map(o => `${o.file} ${pct(o.share)}%`).join(", ") }) : "",
      heat.unmapped >= 0.01 ? t("unmapped {share}%", { share: pct(heat.unmapped) }) : ""];
    status.innerHTML = `${parts.map((p, i) => i === 0 && p ? `<button class="sb-link cd-goto" data-line="${top.start}">${esc(p)}</button>` : esc(p)).filter(Boolean).join(" · ")}. ${esc(t("Sampled every 500 to 1500 instructions."))}`;
    status.querySelector<HTMLButtonElement>("[data-line]")?.addEventListener("click", () => this.jump(top.start));
  }

  private clearMarks() { if (this.heat.size) { this.heat.clear(); this.paintMarks(); } }

  private paintMarks() {
    const marks = this.root.querySelector<HTMLElement>('[data-cd="marks"]');
    if (!marks) return;
    const list = [...this.heat.values()].sort((a, b) => a.value - b.value), hottest = list.at(-1);
    marks.innerHTML = list.map(h => `<div class="cd-mark${h === hottest ? " cd-hot" : ""}" style="top:${(h.start - 1) * LINE_PX}px;height:${(h.end - h.start + 1) * LINE_PX}px;opacity:${Math.min(1, 0.25 + h.value * 1.5).toFixed(2)}"></div>`).join("");
  }
}
