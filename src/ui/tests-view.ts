import { diagnostic } from "./diagnostics.ts";
import { scenarioComplete, validateTests, type TestScenario, type TestSuite } from "../core/tests.ts";
import { $, download, esc, storage } from "./dom.ts";
import { t } from "./i18n.ts";
import { icon } from "./icons.ts";
import { Cancelled, runnerBusy, TestRunner, type Pace } from "./test-runner.ts";
import type { Workbench } from "./workbench.ts";

export function scrollTestResult(pane: HTMLElement, item: HTMLElement) {
  const frame = pane.getBoundingClientRect(), row = item.getBoundingClientRect();
  const status = pane.querySelector<HTMLElement>("[data-summary]")?.getBoundingClientRect();
  if (row.top < (status?.bottom ?? frame.top)) pane.scrollTop += row.top - (status?.bottom ?? frame.top);
  else if (row.bottom > frame.bottom) pane.scrollTop += row.bottom - frame.bottom;
}

const clampPace = (v: unknown) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(0, Math.min(60_000, n)) : 0; };

export class TestsView {
  private suites: TestSuite[];
  get tests(): TestSuite[] { return structuredClone(this.suites); }
  private runner: TestRunner | null = null;
  private realTime = true;
  private follow = false;
  private readonly pace: Pace = (() => { try { const p = JSON.parse(storage.get("tests-pace") ?? "{}") as Partial<Pace>; return { ms: clampPace(p.ms), step: p.step === true }; } catch { return { ms: 0, step: false }; } })();
  private readonly picked = new Set<string>();

  private readonly root: HTMLElement;
  private readonly bench: Workbench;

  constructor(root: HTMLElement, bench: Workbench) {
    this.root = root;
    this.bench = bench;
    this.suites = bench.project.tests ?? [];
    bench.onInteract(() => { if (this.runner) this.runner.cancel(); });
    this.render();
  }

  private render() {
    const r = this.root;
    const unavailable = !this.bench.board;
    r.innerHTML = `<div class="sb-tests">
      <div class="sb-nb-bar"><h3 class="sb-tests-title">${icon("check")}${t("Tests")}</h3>
        <div class="sb-nb-tools">
          <div class="sb-seg"><button class="sb-btn" data-mode="real" aria-pressed="${this.realTime}">${t("Real time")}</button><button class="sb-btn" data-mode="fast" aria-pressed="${!this.realTime}">${t("Fast")}</button></div>
          <button class="sb-btn sb-primary" data-all${this.suites.length && !unavailable ? "" : " disabled"}>${icon("play")}<span>${t("Run all")}</span></button>
          <label class="sb-test-follow"><input type="checkbox" data-test-follow${this.follow ? " checked" : ""}> ${t("Follow test run")}</label>
          <button class="sb-btn" data-run-picked disabled>${icon("play")}<span>${t("Run selected")}</span></button>
          <button class="sb-btn" data-stop disabled>${icon("pause")}<span>${t("Stop")}</span></button>
          ${this.bench.viewer ? "" : `<button class="sb-btn sb-ghost sb-icon-only" data-export title="${t("Export tests (JSON)")}">${icon("download")}</button>
          <label class="sb-btn sb-ghost sb-icon-only" title="${t("Import tests (JSON)")}">${icon("upload")}<input type="file" accept=".json,application/json" class="sb-visually-hidden" data-import></label>
          `}
        </div></div>
      ${this.suites.length && !unavailable ? `<div class="sb-test-pace" role="group" aria-label="${t("Test pace")}">
        <label for="sb-pace-range">${t("Pause between steps")}</label>
        <input type="range" id="sb-pace-range" min="0" max="5000" step="100" value="${Math.min(this.pace.ms, 5000)}" data-pace-range aria-describedby="sb-pace-note">
        <input type="number" min="0" max="60000" step="100" value="${this.pace.ms}" data-pace-ms aria-label="${t("Pause between steps in milliseconds")}"><span>ms</span>
        <label class="sb-test-follow"><input type="checkbox" data-step-mode${this.pace.step ? " checked" : ""}> ${t("Step by step")}</label>
        <button class="sb-btn" data-next disabled>${t("Next step")}</button>
        <p class="sb-note" id="sb-pace-note">${t("The pause is real time between steps or checks; the simulated time between them does not change.")}</p>
      </div>` : ""}
      <p class="sb-note">${this.suites.length ? t(unavailable ? "Not applicable without an FPGA board." : "Each scenario powers the board off and on, then replays its inputs and checks the outputs.") : t(this.bench.viewer ? "This project has no tests." : "This project has no tests. Import a tests.json or add tests to the project package.")}</p>
      ${unavailable ? "" : `<p class="sb-note">${t("Tests isolate FPGA inputs from the circuit and suspend MCUs; connected-system tests are not supported.")}</p>`}
      <output class="sb-test-status" data-summary aria-live="polite"></output>
      <div class="sb-error" data-err hidden></div>
      ${this.suites.map((s, si) => `<section class="sb-panel sb-suite"><div class="sb-nb-scn-head"><h3>${esc(s.name)}</h3><button class="sb-btn" data-run-suite="${si}"${unavailable ? " disabled" : ""}>${icon("play")}<span>${t("Run suite")}</span></button></div>${s.description ? `<p class="sb-note">${esc(s.description)}</p>` : ""}
        ${s.scenarios.map((sc, ci) => `<div class="sb-scn" data-scn="${si}:${ci}"><div class="sb-nb-scn-head"><input type="checkbox" data-pick="${si}:${ci}" aria-label="${t("Select {name}", { name: sc.name })}"${this.picked.has(`${si}:${ci}`) ? " checked" : ""}${unavailable ? " disabled" : ""}><b>${esc(sc.name)}</b><span class="sb-scn-res" data-res>${unavailable ? t("Not applicable") : ""}</span><button class="sb-btn" data-run="${si}:${ci}"${unavailable ? " disabled" : ""}>${icon("play")}<span>${t("Run")}</span></button></div>
          ${sc.description ? `<p class="sb-note">${esc(sc.description)}</p>` : ""}
          <ol class="sb-nb-steps">${this.items(sc).map((label, k) => `<li data-item="${k}"><span>${esc(label)}</span><code data-got></code><b data-mark></b></li>`).join("")}</ol></div>`).join("")}</section>`).join("")}
    </div>`;
    r.querySelectorAll<HTMLElement>("[data-mode]").forEach((b) => { b.onclick = () => { this.realTime = b.dataset.mode === "real"; r.querySelectorAll("[data-mode]").forEach((o) => o.setAttribute("aria-pressed", String(o === b))); }; });
    r.querySelectorAll<HTMLElement>("[data-run]").forEach((b) => { b.onclick = () => { const [si, ci] = b.dataset.run!.split(":").map(Number); void this.run([[si, ci]]); }; });
    $(r, "[data-all]").onclick = () => void this.run(this.suites.flatMap((s, si) => s.scenarios.map((_, ci) => [si, ci] as [number, number])));
    $(r, "[data-stop]").onclick = () => this.runner?.cancel();
    r.querySelectorAll<HTMLElement>("[data-run-suite]").forEach((b) => { const si = Number(b.dataset.runSuite); b.onclick = () => void this.run(this.suites[si].scenarios.map((_, ci) => [si, ci] as [number, number])); });
    const pickedButton = $<HTMLButtonElement>(r, "[data-run-picked]");
    const syncPicked = () => { pickedButton.disabled = !this.picked.size || !!this.runner; };
    r.querySelectorAll<HTMLInputElement>("[data-pick]").forEach((c) => { c.onchange = () => { if (c.checked) this.picked.add(c.dataset.pick!); else this.picked.delete(c.dataset.pick!); syncPicked(); }; });
    syncPicked();
    pickedButton.onclick = () => void this.run([...this.picked].map((k) => k.split(":").map(Number) as [number, number]).sort((a, b) => a[0] - b[0] || a[1] - b[1]));
    const range = r.querySelector<HTMLInputElement>("[data-pace-range]"), ms = r.querySelector<HTMLInputElement>("[data-pace-ms]"), step = r.querySelector<HTMLInputElement>("[data-step-mode]");
    const savePace = () => { storage.set("tests-pace", JSON.stringify(this.pace)); };
    if (range && ms && step) {
      range.oninput = () => { this.pace.ms = clampPace(Number(range.value)); ms.value = String(this.pace.ms); savePace(); };
      ms.onchange = () => { this.pace.ms = clampPace(Number(ms.value)); ms.value = String(this.pace.ms); range.value = String(Math.min(this.pace.ms, 5000)); savePace(); };
      step.onchange = () => { this.pace.step = step.checked; savePace(); if (!step.checked) this.runner?.next(); };
    }
    const next = r.querySelector<HTMLButtonElement>("[data-next]");
    if (next) next.onclick = () => this.runner?.next();
    const follow = $<HTMLInputElement>(r, "[data-test-follow]");
    follow.onchange = () => { this.follow = follow.checked; };
    if (!this.bench.viewer) {
    $(r, "[data-export]").onclick = () => download("tests.json", JSON.stringify(this.suites, null, 2), "application/json");
    $<HTMLInputElement>(r, "[data-import]").onchange = async (e) => {
      const f = (e.target as HTMLInputElement).files?.[0];
      if (!f) return;
      if (this.runner) { this.runner.cancel(); return; }
      try { this.suites = validateTests(JSON.parse(await f.text()), this.bench.board?.def); this.render(); }
      catch (err) { const el = $(r, "[data-err]"); el.hidden = false; el.textContent = diagnostic(err); }
    };
    }
  }

  private items(sc: TestScenario): string[] {
    return sc.checks ? sc.checks.map((c) => `${(c.at - sc.from!) / 1000 >= 0 ? ((c.at - sc.from!) / 1000).toFixed(3) : "0.000"} s · ${c.label}`) : (sc.steps ?? []).map((s) => s.label);
  }

  private async run(list: [number, number][]) {
    if (runnerBusy() || !this.bench.board || !this.bench.host) return;
    const r = this.root;
    const buttons = [...r.querySelectorAll<HTMLButtonElement>("[data-run], [data-all], [data-run-suite], [data-run-picked]")];
    buttons.forEach((b) => { b.disabled = true; });
    $<HTMLButtonElement>(r, "[data-stop]").disabled = false;
    let passed = 0, total = 0, completed = 0, unsuccessful = 0;
    const summary = $(r, "[data-summary]");
    const counts = (ok: number, n: number) => t("{ok} of {n} checks passed", { ok, n });
    summary.classList.remove("sb-fail");
    summary.textContent = t("Running");
    const wasRunning = this.bench.frame?.running ?? true;
    try {
      for (const [si, ci] of list) {
        const suite = this.suites[si], sc = suite.scenarios[ci], box = $(r, `[data-scn="${si}:${ci}"]`);
        box.querySelectorAll<HTMLElement>("[data-item]").forEach((li) => { li.className = ""; li.querySelector("[data-got]")!.textContent = ""; li.querySelector("[data-mark]")!.textContent = ""; });
        const res = $(box, "[data-res]");
        res.textContent = t("Running");
        let ok = 0, n = 0;
        const checks: { pass: boolean; text: string }[][] = [];
        const mark = (k: number, results: { pass: boolean; text: string }[] | null) => {
          const li = box.querySelector<HTMLElement>(`[data-item="${k}"]`);
          if (!li || !results) return;
          checks.push(results);
          const pass = results.length > 0 && results.every((x) => x.pass);
          n++; if (pass) ok++;
          li.querySelector("[data-got]")!.textContent = results.map((x) => x.text).join("  ");
          li.querySelector("[data-mark]")!.textContent = pass ? "✓" : "✗";
          li.classList.add(pass ? "sb-pass" : "sb-fail");
          box.querySelectorAll(".sb-active").forEach((x) => x.classList.remove("sb-active"));
          li.classList.add("sb-active");
          summary.textContent = counts(passed + ok, total + n);
          if (this.follow) {
            const pane = r.closest<HTMLElement>("[data-v=tests]");
            if (pane) scrollTestResult(pane, li);
          }
        };
        this.runner = new TestRunner(this.bench);
        this.runner.pace = this.pace;
        this.runner.onWaiting = (waiting) => { const b = r.querySelector<HTMLButtonElement>("[data-next]"); if (b) { b.disabled = !waiting; if (waiting) b.focus({ preventScroll: true }); } summary.textContent = waiting ? t("Waiting for Next step") : summary.textContent; };
        try {
          if (sc.checks) await this.runner.runReplay(suite, sc, this.realTime, mark);
          else await this.runner.runSteps(sc.steps ?? [], mark, true, this.realTime);
          const complete = scenarioComplete(sc, checks);
          res.textContent = complete ? t("{ok} of {n} checks passed", { ok, n }) : t("Scenario has no complete checks.");
          res.className = `sb-scn-res ${complete && ok === n ? "sb-pass" : "sb-fail"}`;
          passed += ok; total += n; completed++; if (!complete || ok !== n) unsuccessful++;
        } catch (e) {
          unsuccessful++;
          res.textContent = e instanceof Cancelled ? t("Stopped") : diagnostic(e);
          res.className = "sb-scn-res sb-fail";
          if (e instanceof Cancelled) break;
        }
      }
      if (list.length) {
        summary.textContent = t("{ok} of {n} checks passed", { ok: passed, n: total }) + " · " + t("{done} of {all} scenarios completed", { done: completed, all: list.length }) + (unsuccessful || completed !== list.length ? " · " + t("Unsuccessful test run") : "");
        summary.classList.toggle("sb-fail", !!unsuccessful || completed !== list.length);
      }
    } finally {
      const cancelled = this.runner?.wasCancelled;
      this.runner = null;
      buttons.forEach((b) => { b.disabled = b.hasAttribute("data-run-picked") && !this.picked.size; });
      const next = r.querySelector<HTMLButtonElement>("[data-next]");
      if (next) next.disabled = true;
      $<HTMLButtonElement>(r, "[data-stop]").disabled = true;
      if (!cancelled) this.bench.host.send({ type: "running", value: wasRunning });
    }
  }
}
