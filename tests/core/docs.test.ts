import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expectedValue, renderMarkdown, validateDocs } from "../../src/core/docs.ts";
import { normalizeProject } from "../../src/core/project.ts";
import { Engine } from "../../src/engine/engine.ts";
import type { BoardDef } from "../../src/core/board.ts";

test("markdown is escaped and supports headings, lists, tables, code and links", () => {
  const html = renderMarkdown("# Title\n\nText with **bold**, `<b>` and [a](https://x.org) [b](javascript:alert(1))\n\n- one\n- two\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```\n<script>\n```");
  assert.match(html, /<h2>Title<\/h2>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<code>&lt;b&gt;<\/code>/);
  assert.match(html, /<a href="https:\/\/x.org" target="_blank" rel="noopener noreferrer">a<\/a>/);
  assert.doesNotMatch(html, /href="javascript/);
  assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  assert.match(html, /<td>1<\/td><td>2<\/td>/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
});

test("documentation pages are validated", () => {
  assert.throws(() => validateDocs({}), /array/);
  assert.throws(() => validateDocs([{ id: "A b", title: "x", blocks: [] }]), /id must/);
  assert.throws(() => validateDocs([{ id: "a", title: "x", blocks: [{ type: "image", src: "javascript:alert(1)", alt: "" }] }]), /src/);
  assert.throws(() => validateDocs([{ id: "a", title: "x", blocks: [{ type: "video" }] }]), /unknown type/);
  assert.throws(() => validateDocs([{ id: "a", title: "x", blocks: [] }, { id: "a", title: "y", blocks: [] }]), /Duplicate/);
  assert.throws(() => validateDocs([{ id: "a", title: "x", blocks: [{ type: "note", text: "x", tone: "bad tone" }] }]), /tone/);
  assert.throws(() => validateDocs([{ id: "a", title: "x", blocks: [{ type: "scenario", title: "s", steps: [{ label: "l", run: 1e309 }] }] }]), /run must/);
  assert.throws(() => validateDocs([{ id: "a", title: "x", blocks: [{ type: "scenario", title: "s", steps: [{ label: "l", set: [["sw", 0, 2]] }] }] }]), /set must/);
  assert.throws(() => validateDocs([{ id: "a", title: "x", blocks: [{ type: "scenario", title: "s", steps: [{ label: "l", expect: [{ port: "p", value: "zz" }] }] }] }]), /Invalid expected/);
  assert.equal(validateDocs([{ id: "a", title: "x", blocks: [{ type: "markdown", text: "hi" }] }]).length, 1);
  assert.equal(validateDocs([{ id: "p", title: "x", blocks: [{ type: "pdf", src: "data:application/pdf;base64,JVBERi0=", title: "Manual" }] }]).length, 1);
  assert.throws(() => validateDocs([{ id: "p", title: "x", blocks: [{ type: "pdf", src: "javascript:alert(1)", title: "x" }] }]), /pdf needs/);
  assert.throws(() => validateDocs([{ id: "p", title: "x", blocks: [{ type: "pdf", src: "data:application/pdf;base64,!", title: "x" }] }]), /pdf needs/);
});

test("expected values accept numbers, binary and hex", () => {
  assert.equal(expectedValue(5), 5n);
  assert.equal(expectedValue("0b101"), 5n);
  assert.equal(expectedValue("101"), 5n);
  assert.equal(expectedValue("0x1F"), 31n);
  assert.equal(expectedValue("12"), 12n);
  assert.throws(() => expectedValue("zz"));
});

test("the counter example scenario passes on the engine", () => {
  const root = join(import.meta.dirname, "..", "..", "public");
  const board = JSON.parse(readFileSync(join(root, "boards", "c5g", "board.json"), "utf8")) as BoardDef;
  const p = normalizeProject(JSON.parse(readFileSync(join(root, "examples", "counter", "counter.json"), "utf8")));
  const scenario = p.docs!.flatMap((d) => d.blocks).find((b) => b.type === "scenario");
  assert.ok(scenario && scenario.type === "scenario");
  const e = new Engine(board, p);
  for (const s of scenario.steps) {
    for (const [id, i, v] of s.set ?? []) e.setInput(id, i, v);
    if (s.press) { e.setInput(s.press[0], s.press[1], 1); e.setInput(s.press[0], s.press[1], 0); }
    if (s.run) e.run(s.run);
    for (const x of s.expect ?? []) assert.equal(BigInt(e.sim.read(x.port!)), expectedValue(x.value), s.label);
  }
});

test("project packages with malformed fields are rejected", () => {
  const base = { format: "siliconbench-project", formatVersion: 1, name: "p", board: "c5g", clockHz: 1000, netlist: "module t; endmodule", constraints: { name: "p.qsf", text: "" } };
  assert.equal(normalizeProject(base).name, "p");
  assert.throws(() => normalizeProject({ ...base, board: 5 }), /board id must be a non-empty string/);
  assert.throws(() => normalizeProject({ ...base, details: [["a", { toString: 1 }]] }), /details/);
  assert.throws(() => normalizeProject({ ...base, roles: ["x"] }), /roles/);
  assert.throws(() => normalizeProject({ ...base, constraints: { text: "" } }), /constraints/);
});

test("display blocks need one character and one note per position", async () => {
  const { validateDocs } = await import("../../src/core/docs.ts");
  const { litSegments } = await import("../../src/ui/seg-display.ts");
  const page = (b: unknown) => [{ id: "p", title: "P", blocks: [b] }];
  const ok = { type: "display", positions: ["HEX3", "HEX2"], cases: [{ label: "Erro 6", value: "6F", notes: ["código", "FALHA"] }] };
  assert.doesNotThrow(() => validateDocs(page(ok)));
  assert.throws(() => validateDocs(page({ ...ok, cases: [{ ...ok.cases[0], value: "6" }] })), /one character/);
  assert.throws(() => validateDocs(page({ ...ok, cases: [{ ...ok.cases[0], value: "6<" }] })), /one character/);
  assert.throws(() => validateDocs(page({ ...ok, cases: [{ ...ok.cases[0], notes: ["x"] }] })), /one text per position/);
  assert.throws(() => validateDocs(page({ ...ok, positions: Array(9).fill("H") })), /1 to 8/);
  assert.equal(litSegments("6"), "acdefg");
  assert.equal(litSegments("F"), "aefg");
  assert.equal(litSegments(" "), "");
});
