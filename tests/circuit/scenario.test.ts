import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCircuit } from "../../src/circuit/model.ts";
import { runCircuitTests, validateCircuitTests, type CircuitTestSuite } from "../../src/circuit/scenario.ts";

const root = join(import.meta.dirname, "..", "..");
const dir = join(root, "public", "examples", "tinyml");
const project = JSON.parse(readFileSync(join(dir, "joystick.sbproj"), "utf8"));
const suite = JSON.parse(readFileSync(join(dir, "joystick.tests.json"), "utf8")) as CircuitTestSuite;
const doc = readCircuit(project.circuit);
const one = (steps: unknown[]) => ({ format: "siliconbench-circuit-test", version: 1, name: "s", cases: [{ name: "c", steps }] }) as CircuitTestSuite;

test("the example circuit tests pass on the joystick classifier", () => {
  const results = runCircuitTests(doc, suite);
  assert.deepEqual(results.map(r => [r.scenario, r.status]), [["Centre", "passed"], ["Right", "passed"], ["Up", "passed"]]);
  assert.match(results[1].serial.u, /right\r\n$/);
});

test("each case starts from the stored circuit", () => {
  const results = runCircuitTests(doc, { ...suite, cases: [suite.cases[1], { name: "Stored", steps: [{ waitSerial: "u", line: "center", timeout: 50 }] }] });
  assert.deepEqual(results.map(r => r.status), ["passed", "passed"]);
  assert.equal(doc.parts.find(p => p.id === "px")!.props!.position, "50");
});

test("failed expectations name the step, the simulated time and the value seen", () => {
  const [wait] = runCircuitTests(doc, one([{ waitSerial: "u", line: "left", timeout: 20 }]));
  assert.equal(wait.status, "failed");
  assert.match(wait.detail!, /Step 1 at 20 ms: u: no line equal to "left" within 20 ms/);
  const [pin] = runCircuitTests(doc, one([{ run: 10 }, { expect: "u:D2", level: 0 }]));
  assert.equal(pin.status, "failed");
  assert.match(pin.detail!, /Step 2 at 10 ms: u:D2 is 1, expected 0/);
  const [volts] = runCircuitTests(doc, one([{ run: 1 }, { expect: "u:A0", volts: 3, tolerance: 0.1 }]));
  assert.match(volts.detail!, /u:A0 is 2\.500 V, expected 3 ± 0\.1 V/);
});

test("serial matching consumes lines, so a wait needs a new line", () => {
  const [r] = runCircuitTests(doc, one([{ waitSerial: "u", line: "center", timeout: 50 }, { waitSerial: "u", contains: "cent", timeout: 50 }]));
  assert.equal(r.status, "passed");
  assert.ok(r.ms > 0);
});

test("a missing part or pin is an error, not a failure", () => {
  assert.equal(runCircuitTests(doc, one([{ press: "nobody", pressed: true }]))[0].status, "error");
  assert.equal(runCircuitTests(doc, one([{ expect: "u:D99", level: 1 }]))[0].status, "error");
  assert.equal(runCircuitTests(doc, one([{ press: "px", pressed: true }]))[0].status, "error");
});

test("circuit test files are validated before they run", () => {
  assert.throws(() => validateCircuitTests({ ...one([{ run: 1 }]), format: "x" }), /format/);
  assert.throws(() => validateCircuitTests(one([{ run: 0 }])), /step 1/);
  assert.throws(() => validateCircuitTests(one([{ run: 1, extra: true }])), /step 1/);
  assert.throws(() => validateCircuitTests(one([{ waitSerial: "u", line: "a", contains: "b", timeout: 5 }])), /step 1/);
  assert.throws(() => validateCircuitTests(one([{ expect: "u:D2", level: 1, volts: 5 }])), /step 1/);
  assert.throws(() => validateCircuitTests(one([{ run: 60_001 }])), /exceeds 60000 ms/);
  assert.doesNotThrow(() => validateCircuitTests(suite));
});

test("the project CLI runs circuit tests and reports failures in JUnit", async () => {
  const { main } = await import(new URL("../../tools/cli/siliconbench-test.mjs", import.meta.url).href);
  const tmp = mkdtempSync(join(tmpdir(), "sb-circuit-cli-"));
  try {
    const tests = join(tmp, "t.json");
    const runCli = async (s: unknown) => {
      writeFileSync(tests, JSON.stringify(s));
      const status = await main([join(dir, "joystick.sbproj"), "--circuit-tests", tests, "--junit", join(tmp, "j.xml")], { cwd: tmp, lang: "en", log: () => { }, error: () => { } });
      return { status, xml: readFileSync(join(tmp, "j.xml"), "utf8") };
    };
    const pass = await runCli(suite);
    assert.equal(pass.status, 0);
    assert.match(pass.xml, /tests="3" failures="0" errors="0"/);
    const fail = await runCli(one([{ waitSerial: "u", line: "left", timeout: 20 }]));
    assert.equal(fail.status, 1);
    assert.match(fail.xml, /<failure type="failed" message="Step 1 at 20 ms: u: no line equal to &quot;left&quot; within 20 ms">/);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test("Arduino sources are saved with the circuit and invalid entries are dropped", () => {
  const code = { u: { lang: "ino", text: "void setup() {}\nvoid loop() {}\n" }, px: { lang: "model", text: "{}" }, ghost: { lang: "ino", text: "" }, bad: { lang: "c", text: "" }, big: { lang: "ino", text: "x".repeat(512 * 1024 + 1) } };
  const read = readCircuit({ ...project.circuit, code: { ...code, big: { ...code.big } } });
  assert.deepEqual(read.code, { u: code.u, px: code.px });
  assert.equal(readCircuit(project.circuit).code, undefined);
});
