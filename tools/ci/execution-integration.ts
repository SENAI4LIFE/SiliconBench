import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, copyFileSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { checkCounter, checkAvr } from "../../tests/helpers/execution-checks.ts";

const fixtures = resolve("tests/fixtures/execution"), family = process.argv[2];
const work = mkdtempSync(resolve("tests/execution-"));
const run = (command: string, args: string[], cwd = work) => {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", timeout: 180_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, IDF_COMPONENT_MANAGER: "0" } });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${command} failed: ${result.stderr.slice(-8000)}`);
  return result.stdout;
};

async function verifyUart(file: string) {
  const qemu = spawn(process.env.SB_QEMU ?? "qemu-system-xtensa", ["-nographic", "-machine", "esp32", "-drive", `file=${file},if=mtd,format=raw`, "-serial", "stdio", "-monitor", "none"], { stdio: ["ignore", "pipe", "pipe"] });
  try {
    await new Promise<void>((ok, fail) => {
      let output = "";
      const timer = setTimeout(() => fail(Error("ESP32 UART fixture timed out")), 30_000);
      const done = (error?: Error) => { clearTimeout(timer); if (error) fail(error); else ok(); };
      qemu.on("error", done);
      qemu.on("exit", code => done(Error(`QEMU exited before UART marker: ${code}`)));
      qemu.stdout.on("data", bytes => { output = (output + bytes.toString()).slice(-65536); if (output.includes("SB_UART_OK")) done(); });
      qemu.stderr.resume();
    });
  } finally {
    if (qemu.exitCode === null) {
      const closed = new Promise<void>(ok => qemu.once("close", () => ok()));
      qemu.kill();
      const force = setTimeout(() => qemu.kill("SIGKILL"), 2000);
      await closed;
      clearTimeout(force);
    }
  }
}

try {
  if (family === "hdl") {
    const yosys = process.env.SB_YOSYS ?? "yosys", ghdl = process.env.GHDL ?? "ghdl";
    copyFileSync(join(fixtures, "counter.sv"), join(work, "counter.sv"));
    run(yosys, ["-Q", "-T", "-p", "read_verilog -sv counter.sv; hierarchy -check -top counter; proc; flatten; opt; write_verilog -noattr synthesized.v"]);
    checkCounter(readFileSync(join(work, "synthesized.v"), "utf8"));
    run(ghdl, ["-a", "--std=08", join(fixtures, "counter.vhd")]);
    checkCounter(run(ghdl, ["--synth", "--std=08", "--out=verilog", "counter"]));
  } else if (family === "avr") {
    run(process.env.SB_AVR_GCC ?? "avr-gcc", ["-mmcu=atmega328p", "-DF_CPU=16000000UL", "-Os", join(fixtures, "gpio.c"), "-o", "gpio.elf"]);
    run(process.env.SB_AVR_OBJCOPY ?? "avr-objcopy", ["-O", "ihex", "-R", ".eeprom", "gpio.elf", "gpio.hex"]);
    checkAvr(readFileSync(join(work, "gpio.hex"), "utf8"));
  } else if (family === "esp32") {
    const python = process.env.SB_PYTHON ?? "python3";
    assert.ok(process.env.IDF_PATH, "IDF_PATH must name an offline ESP-IDF toolchain");
    const idf = join(process.env.IDF_PATH!, "tools/idf.py"), project = join(fixtures, "esp32");
    run(python, [idf, "-C", project, "-B", work, "-D", `SDKCONFIG=${join(work, "sdkconfig")}`, "build"]);
    run(python, [idf, "-C", project, "-B", work, "-D", `SDKCONFIG=${join(work, "sdkconfig")}`, "merge-bin", "-o", "flash.bin"]);
    const image = readFileSync(join(work, "flash.bin")), flash = Buffer.alloc(4 * 1024 * 1024, 255);
    assert.ok(image.length <= flash.length, "ESP32 firmware exceeds 4 MiB");
    image.copy(flash);
    writeFileSync(join(work, "qemu-flash.bin"), flash);
    await verifyUart(join(work, "qemu-flash.bin"));
  } else throw Error("Choose hdl, avr or esp32");
  console.log(`${family}: executable-board integration passed`);
} finally {
  assert.ok(work.startsWith(resolve("tests") + sep));
  rmSync(work, { recursive: true, force: true });
}
