import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { analyserControls } from "../../src/ui/analyser/view.ts";
import { CircuitView } from "../../src/ui/circuit-view.ts";
import { emptyCircuit } from "../../src/circuit/model.ts";
import { MarkupSurface } from "../helpers/ui-surface.ts";

const css = readFileSync(join(import.meta.dirname, "..", "..", "src", "ui", "styles.css"), "utf8");
const rule = (sel: string) => [...css.matchAll(new RegExp("(^|\\n)" + sel.replace(/\./g, "\\.") + "\\s*\\{([^}]*)\\}", "g"))].map((m) => m[2]).join(";");

test("toolbars inside panes wrap instead of overflowing on narrow screens", () => {
  for (const sel of [".sb-nb-bar", ".sb-nb-tools", ".sb-toolbar", ".sb-filters"]) assert.match(rule(sel), /flex-wrap:\s*wrap/, sel);
});

test("analyser secondary controls collapse and share one bounded controls scroller", () => {
  const controls = analyserControls();
  assert.equal((controls.match(/<details /g) ?? []).length, 4);
  assert.doesNotMatch(controls, /<details[^>]*\sopen/);
  for (const action of ["export", "in", "a", "arm"]) assert.match(controls, new RegExp(`<details[^>]*>[\\s\\S]*?data-an="${action}"`));
  assert.match(rule(".sb-analyzer-controls"), /max-height: min\(45%, max\(0px, calc\(100% - 140px\)\)\)/);
  assert.doesNotMatch(rule(".sb-analyzer-trigger"), /overflow|max-height/);
  assert.doesNotMatch(css, /\.sb-analyzer > \.sb-analyzer-bar/);
});

test("instrument sheet uses pane height and leaves the circuit visible in short panes", () => {
  const sheet = rule(".cv-instruments");
  assert.match(sheet, /grid-area: 1 \/ 4/);
  assert.match(rule(".cv-compact .cv-instruments"), /grid-area: 3 \/ 2;[^}]*max-height: min\(180px, 30cqh\)/);
  assert.doesNotMatch(sheet, /\d(?:d?vh|svh|lvh)/);
  assert.match(rule(".cv"), /position: relative; overflow: hidden/);
  assert.doesNotMatch(rule(".cv-body") + rule(".cv-canvas"), /min-height: 260px/);
});

const doc = { ...emptyCircuit(), parts: [{ id: "U1", type: "arduino-uno-r3", x: 0, y: 0 }] };
const markup = () => Reflect.get(CircuitView.prototype, "template").call({ doc, tool: "select", alloy: "Sn63Pb37", tipTemp: 350 }) as string;

test("circuit text and selection occupy bounded siblings of the canvas", () => {
  const html = markup();
  const toolbar = html.match(/<div class="cv-bar">([\s\S]*?)<\/div>\s*<div class="cv-popover/)!;
  assert.doesNotMatch(toolbar[1], /data-status|data-assembly-checks|data-circuit-text/);
  assert.match(html, /<footer class="cv-footer">[\s\S]*data-status[\s\S]*data-crossing-count/);
  assert.match(html, /<aside class="cv-inspector[\s\S]*data-props[\s\S]*data-circuit-text/);
  assert.match(rule(".cv-bar"), /flex-wrap:\s*nowrap/);
  assert.match(rule(".cv"), /grid-template-rows:\s*var\(--cv-bar-height\) minmax\(0, 1fr\) var\(--cv-status-height\)/);
  assert.match(rule(".cv-body"), /grid-template-rows:\s*minmax\(0, 1fr\)/);
  assert.match(rule(".cv-popover"), /position:\s*absolute/);
  assert.match(rule(".cv-compact .cv-inspector"), /grid-area:\s*2 \/ 2/);
  assert.doesNotMatch(rule(".cv-compact .cv-inspector"), /position:\s*absolute/);
  assert.match(rule(".cv-inspector"), /width:\s*var\(--cv-inspector-width\)/);
  assert.match(css, /\.cv-scroll, \.cv-lib \{[^}]*overflow:\s*hidden auto;[^}]*overflow-wrap:\s*anywhere/);
  const pixels = (block: string, property: string) => Number(new RegExp(`${property}:\\s*(\\d+)px`).exec(block)?.[1]);
  const frame = 700 - 52 - 130;
  const canvas = frame - 2 - pixels(rule(".sb-pane > header"), "height") - pixels(rule(".cv"), "--cv-bar-height") - pixels(rule(".cv"), "--cv-status-height");
  assert.ok(canvas / frame >= .6, `${canvas}px canvas in a ${frame}px pane`);
});

test("headless browser measures a stable canvas and wrapping properties", { skip: !process.env.SILICONBENCH_HEADLESS_BROWSER }, t => {
  const props = Object.assign(new MarkupSurface(), { dataset: {}, addEventListener() {} });
  const input = (selector: string) => {
    const node = MarkupSurface.prototype.querySelector.call(props, selector);
    return node && Object.assign(node, { addEventListener() {} });
  };
  props.querySelector = input;
  const view = Object.assign(Object.create(CircuitView.prototype), { doc, selected: "U1", extra: [], remoteMcus: new Map(), modelReports: new Map(), root: { querySelector: () => props } });
  view.renderProps();
  const directory = mkdtempSync(join(import.meta.dirname, ".headless-layout-"));
  try {
    const file = join(directory, "layout.html");
    const browserTest = `
      const q = selector => document.querySelector(selector);
      const canvas = q(".cv-canvas"), pane = q(".sb-pane"), props = q("[data-props]");
      const rect = () => JSON.stringify(canvas.getBoundingClientRect());
      const before = rect();
      const check = (condition, message) => { if (!condition) throw new Error(message); };
      try {
        check(canvas.clientHeight >= .6 * pane.clientHeight, "canvas height");
        check(canvas.getBoundingClientRect().right <= q(".cv-inspector").getBoundingClientRect().left, "inspector dock");
        check(document.documentElement.scrollHeight === innerHeight, "workspace document scroll");
        q("[data-status]").textContent = "Long simulation warning ".repeat(120);
        check(rect() === before, "status resized canvas");
        q("[data-crossing-count]").textContent = "10000 crossings";
        check(rect() === before, "crossings resized canvas");
        props.innerHTML = ${JSON.stringify(props.innerHTML)};
        props.querySelectorAll("details").forEach(section => section.open = true);
        const source = document.createElement("a");
        source.className = "sb-btn cv-doc";
        source.innerHTML = "<span>" + "longboarddocumentationlink".repeat(20) + "</span>";
        props.append(source);
        check(rect() === before, "selection resized canvas");
        check(props.scrollWidth === props.clientWidth, "properties overflow");
        q(".cv").classList.add("cv-compact");
        const inspector = q(".cv-inspector");
        inspector.hidden = true;
        const mobile = canvas.clientHeight;
        inspector.hidden = false;
        check(canvas.clientHeight < mobile, "drawer must reserve space");
        check(canvas.getBoundingClientRect().bottom <= inspector.getBoundingClientRect().top, "drawer overlays canvas");
        const instruments = q("[data-instruments]");
        instruments.innerHTML = "<div>" + "<p>Probe</p>".repeat(25) + "</div>";
        instruments.hidden = false;
        check(canvas.clientHeight > 60 && inspector.getBoundingClientRect().bottom <= instruments.getBoundingClientRect().top, "probe sheet reserves interaction");
        document.body.dataset.result = "pass";
      } catch (error) { document.body.dataset.result = error.message; }
    `;
    const viewport = (content: string) => `<!doctype html><meta charset="utf-8"><style>${css}</style><div class="sb-app"><header class="sb-topbar"></header><main class="sb-main"><section class="sb-page sb-visible"><div data-app><div class="sb-workbench"><div class="sb-toolbar">Toolbar</div><nav class="sb-viewbar"><button>Views</button></nav><div class="sb-area"><section class="sb-pane"><header>Circuit</header><div class="sb-pane-body">${content}</div></section></div></div></div></section></main></div>`;
    writeFileSync(file, viewport(markup()) + `<script>${browserTest}</script>`);
    const start = (profile: string) => spawnSync(process.env.SILICONBENCH_HEADLESS_BROWSER!, [
      "--headless", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--no-first-run",
      "--no-default-browser-check", "--disable-extensions", "--disable-crash-reporter", "--disable-features=msEdgeSidebarV2,msEdgeRewards,MediaRouter", "--host-resolver-rules=MAP * ~NOTFOUND", "--window-size=1280,720", "--force-device-scale-factor=1",
      `--user-data-dir=${join(directory, profile)}`, "--dump-dom", pathToFileURL(file).href,
    ], { encoding: "utf8", windowsHide: true, timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
    let result = start("profile");
    // Chrome has hung on a Windows runner of CI, where it usually finishes in 5 to 11 s.
    if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") {
      t.diagnostic("The browser did not finish within 30 s and was started again.");
      result = start("second-profile");
    }
    assert.ifError(result.error);
    assert.equal(result.status, 0);
    assert.equal(result.stdout.match(/<body[^>]*data-result="([^"]+)"/)?.[1], "pass");
  } finally { rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
