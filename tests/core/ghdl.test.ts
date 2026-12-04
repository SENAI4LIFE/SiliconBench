import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { isVhdl, synthesize, synthesizeVhdl, validateSources, type VhdlBackend } from "../../src/core/synth.ts";
import { normalizeProject } from "../../src/core/project.ts";
import { compile } from "../../src/core/netlist.ts";
import { ghdlBridge, validGhdlUrl } from "../../src/ui/ghdl-link.ts";
import { diagnostic } from "../../src/ui/diagnostics.ts";
import { getLang, setLang, t } from "../../src/ui/i18n.ts";

const counter = { name: "cnt.vhd", text: `library ieee; use ieee.std_logic_1164.all; use ieee.numeric_std.all;
entity cnt is generic (N : natural := 8); port (clk, rst : in std_logic; q : out std_logic_vector(N-1 downto 0)); end;
architecture rtl of cnt is signal r : unsigned(N-1 downto 0) := (others => '0'); begin
process(clk) begin if rising_edge(clk) then if rst = '1' then r <= (others => '0'); else r <= r + 1; end if; end if; end process;
q <= std_logic_vector(r); end;` };

test("VHDL sources validate, never mix with Verilog and never reach Yosys", async () => {
  assert.deepEqual(validateSources([counter, { name: "pkg.vhdl", text: "" }]).map(f => f.name), ["cnt.vhd", "pkg.vhdl"]);
  assert.ok(isVhdl("A.VHD") && !isVhdl("a.v"));
  assert.throws(() => validateSources([counter, { name: "top.v", text: "" }]), /all Verilog or all VHDL/);
  await assert.rejects(synthesize([counter], "cnt", { async run() { assert.fail("VHDL reached Yosys"); } }), /synthesised by GHDL/);
});

test("GHDL synthesis passes ordered files, standard and generics and checks its inputs first", async () => {
  const seen: unknown[] = [];
  const backend: VhdlBackend = { async run(request) { seen.push(request); return { netlist: "module cnt(input clk); endmodule", log: "ok" }; } };
  assert.deepEqual(await synthesizeVhdl([counter], "cnt", { std: "08", generics: ["N=4"] }, backend), { netlist: "module cnt(input clk); endmodule", log: "ok" });
  assert.deepEqual(seen, [{ files: [counter], top: "cnt", std: "08", generics: ["N=4"] }]);
  const never: VhdlBackend = { async run() { assert.fail("invalid input reached GHDL"); } };
  await assert.rejects(synthesizeVhdl([counter], "1cnt", { std: "08", generics: [] }, never), /VHDL identifier/);
  await assert.rejects(synthesizeVhdl([counter], "cnt", { std: "2019" as "08", generics: [] }, never), /standard/);
  for (const g of ["N", "N=4;rm", "N=$(x)", "-gN=4", "N=4 5"]) await assert.rejects(synthesizeVhdl([counter], "cnt", { std: "08", generics: [g] }, never), /NAME=VALUE/);
  await assert.rejects(synthesizeVhdl([{ name: "top.v", text: "" }], "top", { std: "08", generics: [] }, never), /\.vhd/);
  await assert.rejects(synthesizeVhdl([counter], "cnt", { std: "08", generics: [] }, { async run() { return { netlist: "", log: "cnt.vhd:1: error" }; } }), /did not produce a Verilog netlist: cnt.vhd:1/);
  await assert.rejects(synthesizeVhdl([counter], "cnt", { std: "08", generics: [] }, { async run() { throw new Error("ghdl -a cnt.vhd failed"); } }), /GHDL synthesis failed: ghdl -a/);
});

test("projects keep GHDL settings and reject malformed ones", () => {
  const base = { format: "siliconbench-project", formatVersion: 1, name: "c", board: "c5g", top: "cnt", clockHz: 1000, netlist: "module cnt; endmodule", constraints: { name: "p.qsf", text: "" }, sources: [counter] };
  assert.deepEqual(normalizeProject({ ...base, vhdl: { std: "93c", generics: ["N=4"] } }).vhdl, { std: "93c", generics: ["N=4"] });
  assert.throws(() => normalizeProject({ ...base, vhdl: { std: "08", generics: "N=4" } }), /NAME=VALUE/);
});

test("the GHDL client accepts only the loopback address with a bridge token", async () => {
  const token = "a".repeat(32);
  assert.ok(validGhdlUrl(`ws://127.0.0.1:8767/?token=${token}`));
  for (const url of [`wss://127.0.0.1:8767/?token=${token}`, `ws://example.com:8767/?token=${token}`, "ws://127.0.0.1:8767/", `ws://127.0.0.1:8767/x?token=${token}`, "not a url"])
    assert.equal(validGhdlUrl(url), false, url);
  await assert.rejects(ghdlBridge("ws://example.com/").run({ files: [counter], top: "cnt", std: "08", generics: [] }), /token/);
});

test("GHDL strings have Brazilian Portuguese translations", () => {
  const lang = getLang();
  try {
    setLang("pt");
    for (const text of ["VHDL with GHDL", "GHDL bridge address", "VHDL standard", "Synthesising VHDL with GHDL", "HDL source"]) assert.notEqual(t(text), text);
    assert.match(diagnostic("Sources must be all Verilog or all VHDL"), /todas Verilog ou todas VHDL/);
    assert.match(diagnostic("GHDL synthesis failed: ghdl --synth failed"), /Falha na síntese com GHDL: ghdl --synth failed/);
  } finally { setLang(lang); }
});

const ghdl = process.env.GHDL || "ghdl";
const hasGhdl = spawnSync(ghdl, ["--version"]).status === 0;

test("the local bridge synthesises VHDL with GHDL into a netlist the simulator runs", { skip: !hasGhdl && "GHDL is not installed" }, async () => {
  const bridge = spawn(process.execPath, [join(import.meta.dirname, "..", "..", "tools", "bridges", "ghdl-bridge.mjs"), "--port", "0", "--ghdl", ghdl]);
  try {
    const url = await new Promise<string>((resolve, reject) => {
      let out = "";
      bridge.stdout.on("data", (d) => { out += d; const m = /(ws:\/\/\S+\?token=\S+)/.exec(out); if (m) resolve(m[1]); });
      bridge.once("exit", (code) => reject(new Error(`bridge exited with ${code}`)));
    });
    const { netlist } = await synthesizeVhdl([counter], "cnt", { std: "08", generics: ["N=4"] }, ghdlBridge(url, { timeoutMs: 60_000 }));
    const sim = compile(netlist);
    assert.equal(sim.top, "cnt");
    sim.write("rst", 0n as never); sim.step(18);
    assert.equal(Number(sim.read("q")), 18 % 16);
    await assert.rejects(synthesizeVhdl([{ name: "bad.vhd", text: "entity bad is" }], "bad", { std: "08", generics: [] }, ghdlBridge(url)), /ghdl -a bad.vhd failed[\s\S]*bad.vhd/);
  } finally { bridge.kill(); }
});
