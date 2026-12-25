import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDecodedLines, parseDiagnostics } from "../../src/mcu/source-map.ts";
import { compileSketch, SketchError } from "../../src/ui/avr-link.ts";

const HEX = ":0400000000C0FFCF62\n:00000001FF\n";
const FAKE_CLI = `import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const a = process.argv.slice(2), dir = a.at(-1), sketch = readFileSync(join(dir, "sketch.ino"), "utf8");
if (!a.includes("--output-dir")) process.exit(2);
if (sketch.includes("bad")) { process.stderr.write(join(dir, "sketch.ino") + ":3:5: error: 'bad' was not declared in this scope\\n"); process.exit(1); }
const out = a[a.indexOf("--output-dir") + 1];
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "sketch.ino.hex"), ${JSON.stringify(HEX)});
writeFileSync(join(out, "sketch.ino.elf"), "ELF");
console.log("Sketch uses 4 bytes (0%) of program storage space. Board " + a[a.indexOf("--fqbn") + 1]);
`;
const FAKE_OBJDUMP = `console.log("File name    Line number    Starting address    View    Stmt");
console.log("sketch.ino            1               0x0               x");
console.log("sketch.ino            -               0x4");
`;

test("the AVR bridge returns firmware, the line table and compiler diagnostics", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sb-avr-bridge-"));
  writeFileSync(join(dir, "cli.mjs"), FAKE_CLI);
  writeFileSync(join(dir, "objdump.mjs"), FAKE_OBJDUMP);
  const bridge = spawn(process.execPath, [join(import.meta.dirname, "..", "..", "tools", "bridges", "avr-bridge.mjs"), "--port", "0", "--arduino-cli", join(dir, "cli.mjs"), "--objdump", join(dir, "objdump.mjs")], { stdio: ["ignore", "pipe", "pipe"] });
  try {
    const url = await new Promise<string>((resolve, reject) => {
      let out = "";
      bridge.stdout.on("data", (d) => { out += d; const m = /(ws:\/\/\S+\?token=\S+)/.exec(out); if (m) resolve(m[1]); });
      bridge.once("exit", (code) => reject(new Error(`bridge exited with ${code}`)));
    });
    const build = await compileSketch(url, "void setup() {}\nvoid loop() {}\n", "nano", { timeoutMs: 30_000 });
    assert.equal(build.hex, HEX);
    assert.match(build.log, /arduino:avr:nano:cpu=atmega328/);
    assert.deepEqual(parseDecodedLines(build.lines!).map(r => [r.addr, r.start]), [[0, 1], [4, 0]]);
    const failed = await compileSketch(url, "void setup() {}\nvoid loop() {\n  bad();\n}\n", "uno").then(() => null, (e: unknown) => e);
    assert.ok(failed instanceof SketchError);
    assert.equal(failed.message, "Compilation failed");
    assert.deepEqual(parseDiagnostics(failed.log, "sketch.ino").map(d => [d.line, d.column, d.severity]), [[3, 5, "error"]]);
    assert.match((await compileSketch(url, "void setup() {}\nvoid loop() {}\n", "mega")).log, /arduino:avr:mega:cpu=atmega2560/);
    await assert.rejects(compileSketch(url, "x", "due" as "uno"), /Board must be one of: uno, nano, mega/);
  } finally { bridge.kill(); rmSync(dir, { recursive: true, force: true }); }
});

test("the sketch client accepts only the loopback address with a bridge token", async () => {
  await assert.rejects(compileSketch("ws://example.com:8768/?token=" + "a".repeat(32), "", "uno"), /ws:\/\/127\.0\.0\.1/);
});
