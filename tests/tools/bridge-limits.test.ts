import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { qsfSources, tools } from "../../tools/mcp/tools.ts";
import { receiveLines } from "../../tools/mcp/server.ts";
import { serialSink, MAX_SERIAL_QUEUE } from "../../tools/bridges/serial-flow.ts";

test("2: every QSF line separator is validated before starting Python", () => {
  const root = join(import.meta.dirname, "..", ".."), dir = mkdtempSync(join(tmpdir(), "siliconbench-source-test-"));
  try {
    for (const separator of ["\n", "\r", "\v", "\f", "\x1c", "\x1d", "\x1e", "\u0085", "\u2028", "\u2029"]) {
      const text = `# comment${separator}set_global_assignment -name VHDL_FILE "../../../outside.vhd"`;
      assert.deepEqual(qsfSources(text), ["../../../outside.vhd"]);
      const constraints = join(dir, "project.qsf"); writeFileSync(constraints, text);
      assert.throws(() => tools.find((t) => t.name === "package_project")!.run({ constraints, out: join(dir, "out.json") }, { root, allow: [dir] }), /outside the folders/);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("21: unterminated oversized requests are rejected while receiving bytes", () => {
  const stream = new PassThrough(), lines: string[] = [];
  let errors = 0;
  receiveLines(stream, (line) => lines.push(line), () => errors++, 8);
  stream.write(Buffer.from("12345678")); assert.equal(errors, 0);
  stream.write(Buffer.from("9")); assert.equal(errors, 1); assert.deepEqual(lines, []);
  stream.write(Buffer.alloc(100000, 65)); assert.equal(errors, 1);
  stream.write("\nok\n"); assert.deepEqual(lines, ["ok"]);
  stream.write("ééééé"); assert.equal(errors, 2);
  stream.end();
});

test("22: serial backpressure pauses parsing and caps queued bytes", () => {
  class Serial extends EventEmitter {
    writableLength = 0;
    writes = 0;
    write(data: Uint8Array) { this.writableLength += data.length; this.writes++; return false; }
  }
  const serial = new Serial(); let paused = false, destroyed = false, pending = 3;
  const incoming = { pause: () => { paused = true; }, resume: () => { paused = false; }, destroy: () => { destroyed = true; } };
  const sink = serialSink(incoming, serial, () => { if (pending--) sink.write(Buffer.alloc(4096)); });
  sink.write(Buffer.alloc(4096)); assert.equal(paused, true); assert.equal(serial.writes, 1);
  serial.writableLength = 0; serial.emit("drain"); assert.equal(serial.writes, 2); assert.equal(paused, true);
  sink.dispose(); assert.equal(paused, false); serial.emit("drain"); assert.equal(serial.writes, 2);
  const capped = serialSink(incoming, serial, () => {});
  serial.writableLength = MAX_SERIAL_QUEUE;
  capped.write(Buffer.alloc(1)); assert.equal(destroyed, true); assert.equal(serial.writes, 2);
  capped.dispose();
});
