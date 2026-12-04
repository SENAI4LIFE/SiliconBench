import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync, linkSync, symlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectPackage } from "../../src/core/project.ts";

const root = join(import.meta.dirname, "..", "..");
const { main } = await import(new URL("../../tools/cli/siliconbench-test.mjs", import.meta.url).href);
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

test("CLI reports board-less FPGA scenarios as skipped in JSON and JUnit", async () => {
  const result = await run({ ...quick(), board: undefined, netlist: undefined, constraints: undefined });
  assert.equal(result.status, 0);
  assert.equal(result.report.status, "not-applicable");
  assert.equal(result.report.scenarios[0].status, "not-applicable");
  assert.match(result.xml, /failures="0" errors="0" skipped="1"/);
  assert.match(result.xml, /<skipped>Not applicable without an FPGA board\.<\/skipped>/);
});

test("CLI accepts sbproj and json, runs step and replay suites, and writes JUnit and JSON", async () => {
  const result = await run(counter);
  assert.equal(result.status, 0, result.stderr); assert.equal(result.report.status, "passed");
  assert.equal(result.report.scenarios.length, counter.tests!.flatMap(s => s.scenarios).length);
  assert.match(result.xml, /<testsuites tests="2" failures="0" errors="0" skipped="0" time="[\d.]+" timestamp="[^"]+" hostname="localhost">/);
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

test("CLI protects input and report identities across case, hard links and directory aliases", async () => {
  const dir = mkdtempSync(join(tmpdir(), "siliconbench-cli-identities-"));
  try {
    const inputs = join(dir, "inputs"), boards = join(inputs, "boards"), boardDir = join(boards, counter.board!);
    mkdirSync(boardDir, { recursive: true });
    const project = join(inputs, "project.json"), board = join(boardDir, "board.json");
    const projectText = JSON.stringify(quick()), boardText = readFileSync(join(root, "public", "boards", counter.board!, "board.json"), "utf8");
    writeFileSync(project, projectText); writeFileSync(board, boardText);
    const projectLink = join(dir, "project-link.json"), boardLink = join(dir, "board-link.json");
    linkSync(project, projectLink); linkSync(board, boardLink);
    const alias = join(dir, "alias"); symlinkSync(inputs, alias, process.platform === "win32" ? "junction" : "dir");
    const report = join(dir, "report.xml"), reportAlias = join(dir, "report-alias.xml");
    writeFileSync(report, "sentinel"); linkSync(report, reportAlias);
    const collisions = [
      ["--junit", projectLink], ["--json", boardLink],
      ["--junit", join(alias, "project.json")], ["--json", join(alias, "boards", counter.board!, "board.json")],
      ["--junit", report, "--json", reportAlias],
      ["--junit", join(inputs, "new", "report.xml"), "--json", join(alias, "new", "report.xml")],
      ["--junit", boardLink, "--wat"]
    ];
    if (process.platform === "win32") collisions.push(["--junit", join(inputs, "PROJECT.JSON")], ["--json", join(boardDir, "BOARD.JSON")]);
    for (const args of collisions) {
      assert.equal(await main([project, "--board-dir", boards, ...args], { cwd: dir, log: () => {}, error: () => {} }), 1);
      assert.equal(readFileSync(project, "utf8"), projectText); assert.equal(readFileSync(board, "utf8"), boardText);
      assert.equal(readFileSync(report, "utf8"), "sentinel");
      assert.equal(existsSync(join(dir, "junit.xml")), false);
      assert.equal(existsSync(join(inputs, "new", "report.xml")), false);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("complete passing, failed, incomplete and error reports match the JUnit schema fixtures", async () => {
  const incomplete = quick(); incomplete.tests![0].scenarios[0].steps = [{ label: "setup", run: 1 }];
  const broken = quick(); broken.tests![0].scenarios[0].steps = [{ label: "bad", set: [["unknown", 0, 1]] }];
  for (const [name, project] of [["passing", counter], ["failed", quick("1")], ["incomplete", incomplete], ["scenario-error", broken], ["input-error", "{"]] as const) {
    const report = (await run(project)).xml;
    const normalized = report.replace(/ time="[^"]*"/g, ' time="0.000000"').replace(/ timestamp="[^"]*"/g, ' timestamp="2000-01-01T00:00:00.000Z"');
    assert.equal(normalized, readFileSync(join(import.meta.dirname, "..", "junit", `${name}.xml`), "utf8"));
    for (const duration of report.matchAll(/ time="([^"]*)"/g)) assert.ok(Number(duration[1]) >= 0);
  }
});

test("CLI never writes a report over a project named after an unknown flag", async () => {
  const dir = mkdtempSync(join(tmpdir(), "siliconbench-cli-"));
  try {
    const input = join(dir, "project.json"), text = JSON.stringify(quick());
    writeFileSync(input, text);
    const status = await main(["--junit", input, "--unknown", input], { cwd: dir, log: () => {}, error: () => {} });
    assert.equal(status, 1);
    assert.equal(readFileSync(input, "utf8"), text);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
