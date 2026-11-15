import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(import.meta.dirname, "..", "src", "ui", "styles.css"), "utf8");
const rule = (sel: string) => [...css.matchAll(new RegExp("(^|\\n)" + sel.replace(/\./g, "\\.") + "\\s*\\{([^}]*)\\}", "g"))].map((m) => m[2]).join(";");

test("toolbars inside panes wrap instead of overflowing on narrow screens", () => {
  for (const sel of [".sb-nb-bar", ".sb-nb-tools", ".sb-toolbar", ".sb-filters"]) assert.match(rule(sel), /flex-wrap:\s*wrap/, sel);
});
