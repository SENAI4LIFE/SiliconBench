import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { analyserControls } from "../src/ui/analyser/view.ts";

const css = readFileSync(join(import.meta.dirname, "..", "src", "ui", "styles.css"), "utf8");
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
  assert.match(sheet, /position: absolute/); assert.match(sheet, /max-height: min\(35%, max\(0px, calc\(100% - 160px\)\)\)/);
  assert.doesNotMatch(sheet, /\d(?:d?vh|svh|lvh)/);
  assert.match(rule(".cv"), /position: relative; overflow: hidden/);
  assert.doesNotMatch(rule(".cv-body") + rule(".cv-canvas"), /min-height: 260px/);
});
