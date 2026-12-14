import { assertFileSize } from "../core/budgets.ts";
import { pdfBlob, resourceBlob } from "./resources.ts";
import { diagnostic } from "./diagnostics.ts";
import { bindMomentary } from "./interaction.ts";
import { fingerprint, readCache } from "./identity.ts";
import { measurementsCsv, renderMarkdown, validateDocs, type DocBlock, type DocPage, type FsmTransition, type ScenarioStep } from "../core/docs.ts";
import { $, download, esc, h, storage } from "./dom.ts";
import { t } from "./i18n.ts";
import { icon } from "./icons.ts";
import type { Workbench } from "./workbench.ts";
import { runnerBusy, TestRunner } from "./test-runner.ts";
import { renderDisplay } from "./seg-display.ts";

const templates = (): Record<string, DocBlock> => ({
  markdown: { type: "markdown", text: t("## Title\n\nText with **bold**, `code` and a [link](https://example.com).") },
  note: { type: "note", tone: "info", text: t("Remember to set the switches before running.") },
  signals: { type: "signals", title: t("Live signals"), items: [{ label: t("Port"), port: "ledr", format: "bin" }] },
  controls: { type: "controls", title: t("Controls"), items: [{ label: "SW0", input: "sw", index: 0, action: "toggle" }, { label: "KEY0", input: "key", index: 0, action: "press" }] },
  scenario: { type: "scenario", title: t("Scenario"), steps: [{ label: t("Set SW0"), set: [["sw", 0, 1]], run: 1000, expect: [{ port: "ledr", value: "0b1" }] }] },
  image: { type: "image", src: "data:image/svg+xml;base64,", alt: t("Describe the image") },
  pdf: { type: "pdf", src: "https://example.com/document.pdf", title: t("Document"), height: 640 },
  fsm: { type: "fsm", port: "ledr", width: 1, states: [{ code: 0, name: "S0", x: 80, y: 70 }, { code: 1, name: "S1", x: 300, y: 70 }], transitions: [{ from: 0, to: 1, label: "SW0 = 1", set: [["sw", 0, 1]] }, { from: 1, to: 0, label: "SW0 = 0", set: [["sw", 0, 0]], bend: 40 }] },
  measurements: { type: "measurements", title: t("Measurements"), rows: [{ ref: "C1", pin: "1", net: "+3V3", quantity: t("Resistance to GND"), value: 1200, unit: "Ω" }] },
  display: { type: "display", title: t("Display readings"), positions: ["HEX1", "HEX0"], cases: [{ label: t("Reading"), value: "42", notes: [t("What the left digit means"), t("What the right digit means")] }] }
});

export class Notebook {
  private readonly viewer: boolean;
  readonly root: HTMLElement;
  private pages: DocPage[];
  get docs(): DocPage[] { return structuredClone(this.pages); }
  private current = 0;
  private editing = false;
  private readonly key: string;
  private readonly bench: () => Workbench | null;
  private readonly original: DocPage[];
  private live: (() => void)[] = [];
  private urls: string[] = [];
  private remoteAllowed = new Set<string>();
  private resources = new AbortController();
  private disposed = false;
  private saveFailed = false;
  private runner: TestRunner | null = null;

  private template(kind: string): DocBlock {
    const b = structuredClone(templates()[kind]), bench = this.bench();
    if (!bench) return b;
    const inputs = bench.board?.def.inputs ?? [], toggle = inputs.find((i) => i.mode === "toggle"), button = inputs.find((i) => i.mode === "momentary");
    const port = bench.info?.ports.find((p) => p.dir === "output")?.name;
    const name = (i: { label: string; labels?: string[] }) => i.labels?.[0] ?? `${i.label}0`;
    if (b.type === "signals") b.items = port ? [{ label: port, port, format: "bin" }] : [];
    if (b.type === "controls") b.items = [...(toggle ? [{ label: name(toggle), input: toggle.id, index: 0, action: "toggle" as const }] : []), ...(button ? [{ label: name(button), input: button.id, index: 0, action: "press" as const }] : [])];
    if (b.type === "scenario") {
      const first = toggle ?? button;
      b.steps = [{ label: first ? name(first) : t("Run"), ...(toggle ? { set: [[toggle.id, 0, 1]] } : button ? { press: [button.id, 0] } : {}), run: 1000, ...(port ? { expect: [{ port, value: "0b0" }] } : {}) }];
    }
    return b;
  }

  constructor(root: HTMLElement, projectName: string, pages: DocPage[] | undefined, bench: () => Workbench | null, compact = false, legacyName = projectName) {
    this.root = root;
    this.bench = bench;
    this.viewer = bench()?.viewer === true;
    this.original = structuredClone(pages ?? []);
    this.key = "docs:" + projectName + ":" + fingerprint(this.original);
    this.bench()?.onInteract(() => this.runner?.cancel());
    const saved = this.viewer ? null : readCache(this.key, "docs:" + legacyName, value => validateDocs(value));
    this.pages = saved ?? structuredClone(this.original);
    root.classList.add("sb-notebook");
    if (compact) root.classList.add("sb-notebook-compact");
    this.render();
  }

  tick() { this.live.forEach((f) => f()); }

  refresh() {
    if (this.viewer) { this.render(); return; }
    if (this.saveFailed) { this.render(); return; }
    try { const raw = storage.get(this.key); this.pages = raw ? validateDocs(JSON.parse(raw)) : structuredClone(this.original); } catch { this.pages = structuredClone(this.original); }
    if (this.current >= this.pages.length) this.current = 0;
    this.render();
  }

  private save() {
    this.saveFailed = !storage.set(this.key, JSON.stringify(this.pages));
    if (this.saveFailed) this.error(t("Changes are shown but could not be saved. Export documentation before closing."));
  }

  private releaseResources() {
    this.resources.abort();
    this.resources = new AbortController();
    this.urls.forEach(url => URL.revokeObjectURL(url));
    this.urls = [];
  }

  dispose() {
    this.disposed = true;
    this.runner?.cancel();
    this.live = [];
    this.releaseResources();
    this.resources.abort();
  }

  private render() {
    if (this.disposed) return;
    this.live = [];
    this.releaseResources();
    const page = this.pages[this.current];
    this.root.innerHTML = `<div class="sb-nb-bar">
        <div class="sb-seg" role="tablist">${this.pages.map((p, i) => `<button class="sb-btn" role="tab" data-page="${i}" aria-pressed="${i === this.current}">${esc(p.title)}</button>`).join("")}</div>
        ${this.viewer ? "" : `<div class="sb-nb-tools">
          <button class="sb-btn sb-ghost" data-act="new" title="${t("New page")}">${icon("M12 5v14M5 12h14")}<span>${t("New page")}</span></button>
          <button class="sb-btn${this.editing ? " sb-on" : ""}" data-act="edit" aria-pressed="${this.editing}">${icon("M4 20h4L19 9l-4-4L4 16zM14 6l4 4")}<span>${t("Edit")}</span></button>
          <label class="sb-btn sb-ghost" title="${t("Add a PDF page from a file on this device")}">${icon("doc")}<span>${t("Add PDF")}</span><input type="file" accept="application/pdf,.pdf" class="sb-visually-hidden" data-act="pdf"></label>
          <button class="sb-btn sb-ghost sb-icon-only" data-act="export" title="${t("Export documentation (JSON)")}">${icon("download")}</button>
          <label class="sb-btn sb-ghost sb-icon-only" title="${t("Import documentation (JSON)")}">${icon("upload")}<input type="file" accept=".json,application/json" class="sb-visually-hidden" data-act="import"></label>
        </div>`}
      </div>
      <div class="sb-nb-body">${page ? "" : `<div class="sb-nb-empty">${icon("doc")}<p>${t(this.viewer ? "This project has no documentation." : "No documentation yet. Create a page and add text, live signals, controls or test scenarios.")}</p></div>`}</div>
      <div class="sb-error" data-nb-error${this.saveFailed ? "" : " hidden"}>${this.saveFailed ? t("Changes are shown but could not be saved. Export documentation before closing.") : ""}</div>`;
    this.root.querySelectorAll<HTMLElement>("[data-page]").forEach((b) => { b.onclick = () => { this.current = Number(b.dataset.page); this.render(); }; });
    if (!(typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) && !this.viewer) {
    $(this.root, "[data-act=new]").onclick = () => {
      const n = this.pages.length + 1;
      this.pages.push({ id: `page-${Date.now().toString(36)}`, title: `${t("Page")} ${n}`, blocks: [this.template("markdown")] });
      this.current = this.pages.length - 1; this.editing = true; this.save(); this.render();
    };
    $(this.root, "[data-act=edit]").onclick = () => { this.editing = !this.editing; this.render(); };
    $(this.root, "[data-act=export]").onclick = () => download("docs.json", JSON.stringify(this.pages, null, 2), "application/json");
    $<HTMLInputElement>(this.root, "[data-act=import]").onchange = async (e) => {
      const f = (e.target as HTMLInputElement).files?.[0];
      if (!f) return;
      try { assertFileSize(f); const text = await f.text(); if (this.disposed) return; this.pages = validateDocs(JSON.parse(text)); this.current = 0; this.save(); this.render(); } catch (err) { this.error(err); }
    };
    $<HTMLInputElement>(this.root, "[data-act=pdf]").onchange = async (e) => {
      const f = (e.target as HTMLInputElement).files?.[0];
      if (!f) return;
      if (f.size > 20 * 1024 * 1024) { this.error(t("PDF files larger than 20 MB are not embedded; link them with an https URL instead.")); return; }
      const src = await new Promise<string>((ok, fail) => { const r = new FileReader(); r.onload = () => ok(String(r.result).replace(/^data:[^;]*;/, "data:application/pdf;")); r.onerror = fail; r.readAsDataURL(f); });
      if (this.disposed) return;
      const title = f.name.replace(/\.pdf$/i, "");
      this.pages.push({ id: `pdf-${Date.now().toString(36)}`, title, blocks: [{ type: "pdf", src, title }] });
      this.current = this.pages.length - 1;
      this.save();
      this.render();
    };
    }
    if (!page) return;
    const body = $(this.root, ".sb-nb-body");
    if (!this.viewer && this.editing) this.renderEditor(body, page);
    else page.blocks.forEach((b) => body.appendChild(this.block(b)));
  }

  private error(e: unknown) { const el = $(this.root, "[data-nb-error]"); el.hidden = false; el.textContent = diagnostic(e); }

  private renderEditor(body: HTMLElement, page: DocPage) {
    if (typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) return;
    body.innerHTML = `<div class="sb-nb-editor">
      <div class="sb-nb-edit-head"><label class="sb-field">${t("Title")}<input class="sb-input" data-ed="title" value="${esc(page.title)}"></label>
        <label class="sb-field">${t("Add block")}<select class="sb-select" data-ed="add"><option value="">…</option>${Object.keys(templates()).map((k) => `<option value="${k}">${k}</option>`).join("")}</select></label>
        <button class="sb-btn sb-ghost" data-ed="delete">${icon("trash")}<span>${t("Delete page")}</span></button>
        <button class="sb-btn sb-ghost" data-ed="revert">${icon("restart")}<span>${t("Restore original")}</span></button></div>
      <textarea class="sb-nb-json" spellcheck="false" aria-label="${t("Blocks (JSON)")}">${esc(JSON.stringify(page.blocks, null, 2))}</textarea>
      <div class="sb-nb-preview"></div></div>`;
    const area = $<HTMLTextAreaElement>(body, "textarea"), preview = $(body, ".sb-nb-preview"), err = $(this.root, "[data-nb-error]");
    const apply = () => {
      try {
        const blocks = JSON.parse(area.value);
        const [checked] = validateDocs([{ ...page, blocks }]);
        page.blocks = checked.blocks;
        err.hidden = !this.saveFailed;
        this.live = [];
        this.releaseResources();
        preview.innerHTML = "";
        page.blocks.forEach((b) => preview.appendChild(this.block(b)));
        this.save();
      } catch (e) { this.error(e); }
    };
    area.addEventListener("input", apply);
    apply();
    $<HTMLInputElement>(body, "[data-ed=title]").oninput = (e) => { page.title = (e.target as HTMLInputElement).value || page.title; this.save(); };
    $<HTMLSelectElement>(body, "[data-ed=add]").onchange = (e) => {
      const k = (e.target as HTMLSelectElement).value;
      if (!k) return;
      page.blocks.push(this.template(k));
      area.value = JSON.stringify(page.blocks, null, 2);
      (e.target as HTMLSelectElement).value = "";
      apply();
    };
    $(body, "[data-ed=delete]").onclick = () => { this.pages.splice(this.current, 1); this.current = 0; this.save(); this.render(); };
    $(body, "[data-ed=revert]").onclick = () => { this.pages = structuredClone(this.original); this.current = 0; this.save(); this.render(); };
  }

  private value(item: { port?: string; pin?: string }): bigint | null {
    const b = this.bench();
    if (!b?.frame || !b.info) return null;
    if (item.pin) { const v = b.pinState(item.pin); return v === null ? null : BigInt(v); }
    const raw = b.frame.ports[item.port ?? ""];
    return raw === undefined ? null : BigInt(raw);
  }

  private block(b: DocBlock): HTMLElement {
    const el = h("section", { class: `sb-nb-block sb-nb-${b.type}` });
    if ((b.type === "image" || b.type === "pdf") && /^https:\/\//i.test(b.src) && !this.remoteAllowed.has(b.src)) {
      let host = "";
      try { host = new URL(b.src).host; } catch { }
      el.innerHTML = `<p class="sb-note"><b>${esc(b.type === "pdf" ? b.title : b.caption || b.alt)}</b> ${esc(t("This block loads content from {host}.", { host }))}</p><button class="sb-btn" type="button">${t("Load")}</button>`;
      $<HTMLButtonElement>(el, "button").onclick = () => { this.remoteAllowed.add(b.src); el.replaceWith(this.block(b)); };
      return el;
    }
    switch (b.type) {
      case "markdown": el.innerHTML = renderMarkdown(b.text); break;
      case "note": el.classList.add(`sb-tone-${b.tone ?? "info"}`); el.innerHTML = `${icon(b.tone === "warning" ? "warning" : "info")}<div>${renderMarkdown(b.text)}</div>`; break;
      case "image": el.innerHTML = `<figure><img src="${esc(b.src)}" alt="${esc(b.alt)}" loading="lazy">${b.caption ? `<figcaption>${esc(b.caption)}</figcaption>` : ""}</figure>`; break;
      case "pdf": {
        el.innerHTML = `<div class="sb-nb-pdf-head"><h4>${esc(b.title)}</h4><a class="sb-btn sb-ghost" target="_blank" rel="noopener noreferrer">${icon("external")}<span>${t("Open in a new tab")}</span></a></div><iframe sandbox="" class="sb-nb-pdf-frame" title="${esc(b.title)}" style="height:${Math.min(2000, Math.max(240, b.height ?? 720))}px" hidden></iframe><p class="sb-note" data-pdf-status></p>`;
        const signal = this.resources.signal;
        const anchor = $<HTMLAnchorElement>(el, "a");
        if (!b.src.startsWith("data:")) anchor.href = b.src;
        void resourceBlob(b.src, signal).then(pdfBlob).then(blob => {
          if (this.disposed || signal.aborted) return;
          const url = URL.createObjectURL(blob);
          this.urls.push(url);
          const frame = $<HTMLIFrameElement>(el, "iframe");
          frame.src = url;
          frame.hidden = false;
          anchor.href = url;
        }).catch(() => { if (!signal.aborted && !this.disposed) $(el, "[data-pdf-status]").textContent = t("This PDF could not be read."); });
        break;
      }
      case "signals": {
        el.innerHTML = `${b.title ? `<h4>${esc(b.title)}</h4>` : ""}<div class="sb-nb-sigs">${b.items.map((it, i) => `<div class="sb-nb-signal"><span>${esc(it.label)}</span><code class="sb-bus-value" tabindex="0" aria-label="${esc(it.label)}" data-sig="${i}">—</code></div>`).join("")}</div>`;
        const cells = [...el.querySelectorAll<HTMLElement>("[data-sig]")];
        const update = () => b.items.forEach((it, i) => {
          const v = this.value(it), port = this.bench()?.info?.ports.find((p) => p.name === it.port);
          let txt = "—";
          if (v !== null) txt = it.format === "hex" ? "0x" + v.toString(16).toUpperCase() : it.format === "dec" ? v.toString() : it.format === "level" || it.pin ? (v ? "1 (high)" : "0 (low)") : v.toString(2).padStart(port?.width ?? 1, "0");
          if (cells[i].textContent !== txt) cells[i].textContent = txt;
        });
        update();
        this.live.push(update);
        break;
      }
      case "controls": {
        el.innerHTML = `${b.title ? `<h4>${esc(b.title)}</h4>` : ""}<div class="sb-dips">${b.items.map((it, i) => `<button class="sb-btn" data-ctl="${i}">${esc(it.label)}</button>`).join("")}</div>`;
        el.querySelectorAll<HTMLElement>("[data-ctl]").forEach((btn) => {
          const it = b.items[Number(btn.dataset.ctl)];
          if (it.action === "toggle") btn.onclick = () => this.bench()?.toggleInput(it.input, it.index);
          else bindMomentary(btn, value => this.bench()?.setInput(it.input, it.index, value));
        });
        const update = () => el.querySelectorAll<HTMLElement>("[data-ctl]").forEach((btn) => { const it = b.items[Number(btn.dataset.ctl)]; btn.setAttribute("aria-pressed", String(!!this.bench()?.frame?.inputs[it.input]?.[it.index])); });
        update();
        this.live.push(update);
        break;
      }
      case "display": renderDisplay(el, b.title, b.positions, b.cases); break;
      case "measurements": {
        const head = [t("Ref."), t("Pin"), t("Net"), t("Quantity"), t("Value"), t("Note")];
        el.innerHTML = `<div class="sb-nb-scn-head"><h4>${esc(b.title ?? t("Measurements"))}</h4><button class="sb-btn sb-ghost" data-csv>${icon("download")}<span>${t("Export CSV")}</span></button></div><div class="sb-markdown-table" tabindex="0"><table class="sb-table"><thead><tr>${head.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>${b.rows.map((r, i) => `<tr><td>${r.ref ? `<button class="sb-btn sb-ghost sb-nb-ref" data-ref="${i}" title="${esc(t("Show {ref} on the PCB", { ref: r.ref }))}">${esc(r.ref)}</button>` : ""}</td><td>${esc(r.pin ?? "")}</td><td>${esc(r.net ?? "")}</td><td>${esc(r.quantity)}</td><td class="sb-num">${esc(String(r.value))}${r.unit ? ` ${esc(r.unit)}` : ""}</td><td>${esc(r.note ?? "")}</td></tr>`).join("")}</tbody></table></div><p class="sb-note" data-ref-status aria-live="polite"></p>`;
        $(el, "[data-csv]").onclick = () => download(`${(b.title ?? "measurements").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "measurements"}.csv`, measurementsCsv(b.rows), "text/csv;charset=utf-8");
        el.querySelectorAll<HTMLButtonElement>("[data-ref]").forEach((btn) => {
          btn.onclick = () => {
            const ref = b.rows[Number(btn.dataset.ref)].ref;
            $(el, "[data-ref-status]").textContent = this.bench()?.focusPart(ref) ? "" : t("{ref} is not on this PCB.", { ref });
          };
        });
        break;
      }
      case "fsm": {
        el.innerHTML = `${b.title ? `<h4>${esc(b.title)}</h4>` : ""}${fsmSvg(b.states, b.transitions)}<p class="sb-note" data-fsm-detail></p>`;
        const mask = (1n << BigInt(b.width ?? 4)) - 1n, detail = $(el, "[data-fsm-detail]");
        el.querySelectorAll<SVGGElement>("[data-edge]").forEach((edge) => {
          const tr = b.transitions[Number(edge.dataset.edge)];
          edge.onclick = () => this.fire(tr);
          edge.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); this.fire(tr); } };
        });
        const update = () => {
          const v = this.value({ port: b.port }), code = v === null ? null : Number((v >> BigInt(b.lsb ?? 0)) & mask);
          const state = b.states.find((x) => x.code === code);
          el.querySelectorAll<SVGGElement>("[data-state]").forEach((node) => node.classList.toggle("sb-fsm-on", Number(node.dataset.state) === code));
          el.querySelectorAll<SVGGElement>("[data-edge]").forEach((edge) => edge.classList.toggle("sb-fsm-next", b.transitions[Number(edge.dataset.edge)].from === code));
          const txt = state ? `${state.name}${state.detail ? ` · ${state.detail}` : ""}` : code === null ? "—" : `${code}`;
          if (detail.textContent !== txt) detail.textContent = txt;
        };
        update();
        this.live.push(update);
        break;
      }
      case "scenario": {
        if (this.bench()?.board === undefined) {
          el.innerHTML = `<h4>${esc(b.title)}</h4>${b.description ? renderMarkdown(b.description) : ""}<p class="sb-note">${t("Not applicable without an FPGA board.")}</p>`;
          break;
        }
        el.innerHTML = `<div class="sb-nb-scn-head"><h4>${esc(b.title)}</h4><button class="sb-btn sb-primary" data-run>${icon("play")}<span>${t("Run scenario")}</span></button></div>${b.description ? renderMarkdown(b.description) : ""}
          <p class="sb-note">${t("Tests isolate FPGA inputs from the circuit and suspend MCUs; connected-system tests are not supported.")}</p><ol class="sb-nb-steps">${b.steps.map((s, i) => `<li data-step="${i}"><span>${esc(s.label)}</span><code data-got></code><b data-res></b></li>`).join("")}</ol><p class="sb-note" data-sum></p>`;
        $(el, "[data-run]").onclick = () => void this.runScenario(el, b.steps);
        break;
      }
    }
    return el;
  }

  /** Set switches before holding the press past the input filter. */
  private fire(tr: FsmTransition) {
    const b = this.bench();
    if (!b?.host) return;
    for (const [input, index, value] of tr.set ?? []) b.setInput(input, index, value);
    if (!tr.press) return;
    const [input, index] = tr.press, wait = tr.set?.length ? 150 : 0;
    setTimeout(() => { if (!this.disposed) b.setInput(input, index, 1); }, wait);
    setTimeout(() => { if (!this.disposed) b.setInput(input, index, 0); }, wait + 200);
  }

  private async runScenario(el: HTMLElement, steps: ScenarioStep[]) {
    const b = this.bench();
    if (!b?.host || !b.board || this.runner || runnerBusy()) return;
    const wasRunning = b.frame?.running ?? true;
    el.querySelectorAll<HTMLElement>("[data-step]").forEach((li) => { li.className = ""; li.querySelector("[data-got]")!.textContent = ""; li.querySelector("[data-res]")!.textContent = ""; });
    const buttons = [...document.querySelectorAll<HTMLButtonElement>("[data-run]")];
    buttons.forEach((x) => { x.disabled = true; });
    let ok = 0, checked = 0;
    try {
      this.runner = new TestRunner(b);
      await this.runner.runSteps(steps, (i, results) => {
        const li = el.querySelector<HTMLElement>(`[data-step="${i}"]`)!;
        if (!results) return;
        checked++;
        const pass = results.every((r) => r.pass);
        if (pass) ok++;
        li.querySelector("[data-got]")!.textContent = results.map((r) => r.text).join(" ");
        li.querySelector("[data-res]")!.textContent = pass ? "✓" : "✗";
        li.classList.add(pass ? "sb-pass" : "sb-fail");
      }, true);
      $(el, "[data-sum]").textContent = t("{ok} of {n} checks passed", { ok, n: checked });
    } catch (e) {
      $(el, "[data-sum]").textContent = e instanceof Error ? t(e.message) : String(e);
    } finally {
      if (!this.runner?.wasCancelled) b.host.send({ type: "running", value: wasRunning });
      this.runner = null;
      buttons.forEach((x) => { x.disabled = false; });
    }
  }

}

const NODE_H = 26;
const halfWidth = (name: string) => Math.max(48, name.length * 3.6 + 12);
function fsmSvg(states: { code: number; name: string; x: number; y: number }[], transitions: FsmTransition[]): string {
  const at = new Map(states.map((x) => [x.code, x]));
  const w = Math.max(...states.map((x) => x.x + halfWidth(x.name))) + 16, hgt = Math.max(...states.map((x) => x.y)) + NODE_H + 16;
  const edges = transitions.map((tr, i) => {
    const a = at.get(tr.from)!, z = at.get(tr.to)!, dx = z.x - a.x, dy = z.y - a.y, len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len, bend = tr.bend ?? 0;
    const cx = (a.x + z.x) / 2 + nx * bend * 2, cy = (a.y + z.y) / 2 + ny * bend * 2;
    const border = (p: { x: number; y: number; name: string }, gap: number) => {
      const ux = cx - p.x, uy = cy - p.y, k = Math.min(halfWidth(p.name) / Math.abs(ux || 1e-9), NODE_H / Math.abs(uy || 1e-9));
      const l = Math.hypot(ux, uy) || 1;
      return [p.x + ux * k + ux / l * gap, p.y + uy * k + uy / l * gap];
    };
    const [x1, y1] = border(a, 0), [x2, y2] = border(z, 3), lx = (a.x + z.x) / 2 + nx * bend, ly = (a.y + z.y) / 2 + ny * bend;
    const lw = tr.label.length * 6.2 + 12;
    return `<g class="sb-fsm-edge" data-edge="${i}" role="button" tabindex="0" aria-label="${esc(tr.label)}"><path d="M${x1} ${y1}Q${cx} ${cy} ${x2} ${y2}" marker-end="url(#sb-fsm-arrow)"/><rect x="${lx - lw / 2}" y="${ly - 10}" width="${lw}" height="20" rx="10"/><text x="${lx}" y="${ly + 4}">${esc(tr.label)}</text></g>`;
  }).join("");
  const nodes = states.map((x) => `<g class="sb-fsm-state" data-state="${x.code}"><rect x="${x.x - halfWidth(x.name)}" y="${x.y - NODE_H}" width="${2 * halfWidth(x.name)}" height="${2 * NODE_H}" rx="14"/><text x="${x.x}" y="${x.y - 4}" class="sb-fsm-code">${x.code.toString(16).toUpperCase()}</text><text x="${x.x}" y="${x.y + 13}">${esc(x.name)}</text></g>`).join("");
  return `<svg class="sb-fsm" viewBox="0 0 ${w} ${hgt}" role="img"><defs><marker id="sb-fsm-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z"/></marker></defs>${edges}${nodes}</svg>`;
}
