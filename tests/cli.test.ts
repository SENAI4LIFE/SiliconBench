import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectPackage } from "../src/core/project.ts";

const root = join(import.meta.dirname, "..");
const { main } = await import(new URL("../tools/siliconbench-test.mjs", import.meta.url).href);
const counter = JSON.parse(readFileSync(join(root, "public", "examples", "counter", "counter.json"), "utf8")) as ProjectPackage;
async function run(project: unknown, args: string[] = [], extension = "sbproj", lang = "en") {
  const dir = mkdtempSync(join(tmpdir(), "siliconbench-cli-"));
  try {
    const input = join(dir, `project.${extension}`), json = join(dir, "out.json");
    writeFileSync(input, typeof project === "string" ? project : JSON.stringify(project));
    const stdout: string[] = [], stderr: string[] = [];
    const status = await main([input, "--board-dir", join(root, "public", "boards"), "--json", json, ...args], { cwd: dir, lang, log: (s: string) => stdout.push(s), error: (s: string) => stderr.push(s) });
    return { status, stdout: stdout.join("\n"), stderr: stderr.join("\n"),
      xml: readFileSync(join(dir, "junit.xml"), "utf8"), report: JSON.parse(readFileSync(json, "utf8")), input: readFileSync(input, "utf8") };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const quick = (expect = "0"): ProjectPackage => ({ ...counter, tests: [{ name: "suite", scenarios: [{ name: "scenario", steps: [{ label: "initial", expect: [{ port: "ledg", value: expect }] }] }] }] });

test("CLI accepts sbproj and json, runs step and replay suites, and writes JUnit and JSON", async () => {
  const result = await run(counter);
  assert.equal(result.status, 0, result.stderr); assert.equal(result.report.status, "passed");
  assert.equal(result.report.scenarios.length, counter.tests!.flatMap(s => s.scenarios).length);
  assert.match(result.xml, /<testsuites tests="2" failures="0" errors="0">/);
  assert.equal((await run(quick(), [], "json")).status, 0);
});

test("CLI fails assertions, escapes XML attributes and text, and continues other scenarios", async () => {
  const p = quick("1"); p.tests![0].name = `a&<>"'`; p.tests![0].scenarios[0].name = "failure<>&";
  p.tests![0].scenarios.push(quick().tests![0].scenarios[0]);
  const result = await run(p);
  assert.equal(result.status, 1); assert.deepEqual(result.report.scenarios.map((s: { status: string }) => s.status), ["failed", "passed"]);
  assert.match(result.xml, /classname="a&amp;&lt;&gt;&quot;&apos;"/); assert.match(result.xml, /<failure type="failed"/); assert.match(result.xml, /initial: ledg/);
});

test("CLI treats assertion-free step and replay scenarios and empty checks as incomplete", async () => {
  for (const scenario of [
    { name: "empty", steps: [{ label: "setup", run: 1 }] },
    { name: "empty", from: 0, to: 1, checks: [] },
    { name: "empty", from: 0, to: 1, checks: [{ at: 1, label: "empty", expect: [] }] },
    { name: "empty", steps: [{ label: "empty", expect: [{ leds: "ledr", indices: [], value: "" }] }] }
  ]) {
    const result = await run({ ...counter, tests: [{ name: "empty", stimulus: [], scenarios: [scenario] }] });
    assert.equal(result.status, 1); assert.equal(result.report.scenarios[0].status, "incomplete"); assert.match(result.xml, /type="incomplete"/);
  }
});

test("CLI reports missing suites, malformed JSON, invalid packages and missing boards", async () => {
  for (const p of [{ ...counter, tests: [] }, "{", {}, { ...counter, board: "missing" }, { ...counter, board: "../outside" }]) {
    const result = await run(p); assert.equal(result.status, 1); assert.equal(result.report.errors.length, 1); assert.match(result.xml, /<error type="error"/);
  }
});

test("CLI records engine errors and continues to the next scenario", async () => {
  const p = quick(); p.tests![0].scenarios.unshift({ name: "bad input", steps: [{ label: "bad", set: [["unknown", 0, 1]] }] });
  const result = await run(p); assert.equal(result.status, 1);
  assert.deepEqual(result.report.scenarios.map((s: { status: string }) => s.status), ["error", "passed"]);
  assert.match(result.xml, /unknown input/);
});

test("CLI validates arguments, supports explicit report paths, default board dir and translated help", async () => {
  const dir = mkdtempSync(join(tmpdir(), "siliconbench-cli-options-"));
  try {
    const project = join(dir, "project.json"), xml = join(dir, "nested", "out.xml"), json = join(dir, "out.json");
    writeFileSync(project, JSON.stringify(quick()));
    const invoke = async (args: string[], lang = "en") => {
      const stdout: string[] = [];
      const status = await main(args, { cwd: root, lang, log: (s: string) => stdout.push(s), error: () => {} });
      return { status, stdout: stdout.join("\n") };
    };
    assert.equal((await invoke([project, "--junit", xml, "--json", json])).status, 0); assert.match(readFileSync(xml, "utf8"), /<testcase/);
    for (const extra of [["--wat"], ["--board-dir"], ["--json", json, "--json", json]]) assert.equal((await invoke([project, "--junit", xml, ...extra])).status, 1);
    const help = await invoke(["--help"], "pt_BR.UTF-8"); assert.equal(help.status, 0); assert.match(help.stdout, /Uso:/);
    const before = readFileSync(project, "utf8");
    assert.equal((await invoke([project, "--junit", project])).status, 1); assert.equal(readFileSync(project, "utf8"), before);
    assert.equal((await invoke([project, "--junit", project, "--wat"])).status, 1); assert.equal(readFileSync(project, "utf8"), before);
    assert.equal((await invoke([project, "--junit", xml, "--json", xml])).status, 1);
    assert.equal((await invoke([project, "--junit", dir])).status, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
