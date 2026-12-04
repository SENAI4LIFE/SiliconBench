import { test } from "node:test";
import assert from "node:assert/strict";
import { exportVcd, importVcd, MAX_VCD_BYTES, vcdTimescale } from "../../src/ui/analyser/vcd.ts";
import { bits, matchSignal, mismatches, type Sample, type Waveform } from "../../src/ui/analyser/model.ts";

const header = (vars = "$var wire 1 ! flag $end", scale = "1 ns") => `$timescale ${scale} $end\n$scope module tb $end\n${vars}\n$upscope $end\n$enddefinitions $end\n`;

test("analyser VCD timescales use legal 1/10/100 units derived from the simulated clock", () => {
  for (const [hz, expected] of [[1, "1 s"], [10, "100 ms"], [1000, "1 ms"], [50e6, "10 ns"], [100e6, "10 ns"], [1e15, "1 fs"]] as const) assert.equal(vcdTimescale(hz).text, expected);
  assert.equal(vcdTimescale(12e6).text, "1 fs");
  for (const hz of [0, -1, NaN, Infinity, 2e15]) assert.throws(() => vcdTimescale(hz));
});

test("analyser VCD exports scalar and wide bus changes in timestamp order for GTKWave", () => {
  const wave: Waveform = { signals: [{ name: "flag", width: 1 }, { name: "bus", width: 40 }], history: { flag: [[3, "0"], [6, "1"]], bus: [[3, bits("1", 40)], [4, bits("1" + "0".repeat(32), 40)]] }, start: 3, end: 10 };
  const source = exportVcd(wave, 50e6);
  assert.match(source, /\$timescale 10 ns \$end/); assert.match(source, /\$var wire 40 " bus \$end/);
  assert.match(source, /#6\n0!\nb0{39}1 "/); assert.match(source, /#8\nb0000000100000000000000000000000000000000 "/);
  const imported = importVcd(source, 50e6);
  assert.equal(imported.end, 10);
  assert.deepEqual(imported.history["SiliconBench.flag"], [[0, "x"], [3, "0"], [6, "1"]]);
  assert.deepEqual(mismatches(wave.history.bus, imported.history["SiliconBench.bus"], { start: 3, end: 10 }), []);
});

test("analyser VCD import parses GHDL multiline directives, nested scopes and binary unknowns", () => {
  const source = `$date\nexample\n$end\n$version GHDL $end\n$timescale\n 1 fs\n$end\n$scope module tb $end\n$scope module uut $end\n$var reg 8 ! DATA[7:0] $end\n$var wire 1 ? FLAG $end\n$upscope $end\n$upscope $end\n$enddefinitions $end\n$dumpvars\nb1 ! 0?\n$end\n#20000000\nbX ! 1?\n#40000000\nbz1 !\n#60000000\n`;
  const wave = importVcd(source, 50e6);
  assert.deepEqual(wave.signals, [{ name: "tb.uut.DATA", width: 8 }, { name: "tb.uut.FLAG", width: 1 }]);
  assert.deepEqual(wave.history["tb.uut.DATA"], [[0, "00000001"], [1, "xxxxxxxx"], [2, "zzzzzzz1"]]);
  assert.equal(wave.end, 3); assert.equal(matchSignal({ name: "data", width: 8 }, wave.signals), "tb.uut.DATA");
});

test("analyser VCD supports every timescale unit and preserves sub-cycle reference timing", () => {
  for (const [unit, expected] of [["s", 1e9], ["ms", 1e6], ["us", 1e3], ["ns", 1], ["ps", 0.001], ["fs", 0.000001]] as const) {
    const wave = importVcd(header(undefined, `1${unit}`) + "#0 0! #1 1!", 1e9);
    assert.ok(Math.abs(wave.end - expected) <= expected * 1e-14);
  }
  const wave = importVcd(header() + "#0 0! #10 1! #20 0!", 50e6);
  assert.deepEqual(wave.history["tb.flag"], [[0, "0"], [0.5, "1"], [1, "0"]]);
});

test("analyser VCD supports identifier aliases, escaped references, separate ranges and bit names", () => {
  const source = header("$var wire 4 ! \\odd-name [3:0] $end\n$var reg 4 ! alias $end\n$var wire 1 ? flag[0] $end\n$var wire 1 @ flag[1] $end") + "#0 b10 ! 0? 1@ #2 b11 !";
  const wave = importVcd(source, 1e9);
  assert.deepEqual(wave.history["tb.odd-name"], [[0, "0010"], [2, "0011"]]);
  assert.deepEqual(wave.history["tb.alias"], wave.history["tb.odd-name"]);
  assert.deepEqual(wave.history["tb.flag[0]"], [[0, "0"]]);
  assert.deepEqual(wave.history["tb.flag[1]"], [[0, "1"]]);
});

test("analyser VCD export uses unique printable codes beyond 94 ports and escapes references", () => {
  const signals = Array.from({ length: 120 }, (_, i) => ({ name: i ? `p${i}` : "odd-name", width: 1 }));
  const history = Object.fromEntries(signals.map((p, i) => [p.name, [[0, String(i % 2)] as Sample]]));
  const wave = importVcd(exportVcd({ signals, history, start: 0, end: 10 }, 1e6), 1e6);
  assert.equal(wave.signals.length, 120);
  signals.forEach((p, i) => assert.deepEqual(wave.history[`SiliconBench.${p.name}`], [[0, String(i % 2)]]));
});

test("analyser VCD import accepts dump control blocks, aliases and real variables without inventing digital values", () => {
  const source = header("$var real 1 ~ voltage $end\n$var wire 1 ! flag $end") + "$dumpvars r1.25 ~ 0! $end #3 $dumpoff x! $end #4 $dumpon 1! $end #5 $dumpall 1! $end";
  const wave = importVcd(source, 1e9);
  assert.deepEqual(wave.signals, [{ name: "tb.flag", width: 1 }]);
  assert.deepEqual(wave.history["tb.flag"], [[0, "0"], [3, "x"], [4, "1"]]);
});

test("analyser VCD last change at a timestamp wins and unchanged samples are coalesced", () => {
  const wave = importVcd(header() + "#0 0! #2 1! 0! 1! #3 1! #4 0!", 1e9);
  assert.deepEqual(wave.history["tb.flag"], [[0, "0"], [2, "1"], [4, "0"]]);
});

test("analyser VCD rejects malformed, ambiguous or unsafe input", () => {
  for (const source of ["", header().replace("$timescale 1 ns $end", "") + "0!", header(undefined, "2 ns") + "0!", header() + "#2 0! #1 1!", header() + "#-1 0!", header() + "#NaN 0!", header() + "b2 !", header() + "1?", header() + "#9007199254740992 0!", header("$var wire 0 ! flag $end") + "0!", header("$var wire 65537 ! flag $end") + "0!", header("$var wire 1 ! flag $end $var wire 1 ? flag $end") + "0!", header() + "$comment unclosed", header() + "#3"]) {
    assert.throws(() => importVcd(source, 1e9), source.slice(-80));
  }
  assert.throws(() => importVcd(" ".repeat(MAX_VCD_BYTES + 1), 1));
  assert.throws(() => exportVcd({ signals: [], history: {}, start: 0, end: 1e20 }, 1e9));
});

test("analyser VCD limits expanded shorthand vectors as well as input bytes", () => {
  const changes = Array.from({ length: 514 }, (_, i) => `#${i} bx !`).join("\n");
  assert.throws(() => importVcd(header("$var wire 65536 ! wide $end") + changes, 1e9), /too large/);
});

test("analyser VCD round-trip at a fractional clock period stays within half a femtosecond", () => {
  const hz = 12e6, original: Sample[] = [[0, "0"], [1, "1"], [2, "0"], [100, "1"]];
  const wave = importVcd(exportVcd({ signals: [{ name: "flag", width: 1 }], history: { flag: original }, start: 0, end: 101 }, hz), hz);
  wave.history["SiliconBench.flag"].forEach(([c, v], i) => { assert.ok(Math.abs(c - original[i][0]) / hz <= 0.501e-15); assert.equal(v, original[i][1]); });
});

test("analyser VCD femtosecond timestamps remain valid beyond the Number integer limit", () => {
  const hz = 12e6, original: Sample[] = [[120_000_000, "0"], [120_000_001, "1"]];
  const source = exportVcd({ signals: [{ name: "flag", width: 1 }], history: { flag: original }, start: 120_000_000, end: 120_000_002 }, hz);
  assert.match(source, /#10000000000000000\n0!/);
  assert.match(source, /#10000000083333333\n1!/);
  const wave = importVcd(source, hz);
  assert.equal(wave.history["SiliconBench.flag"][1][0], 120_000_000);
  assert.ok(Math.abs(wave.history["SiliconBench.flag"][2][0] - 120_000_001) <= 2e-8);
});

test("VCD preserves separate scalar indices and strips only vector ranges", () => {
  const wave = importVcd(header('$var wire 1 ! data [0] $end\n$var wire 1 ? data [1] $end\n$var wire 4 @ bus [ 3 : 0 ] $end') + '#0 0! 1? b1010 @', 1e9);
  assert.deepEqual(wave.signals.map(p => p.name), ["tb.data[0]", "tb.data[1]", "tb.bus"]);
  assert.deepEqual(wave.history["tb.data[0]"], [[0, "0"]]);
  assert.deepEqual(wave.history["tb.data[1]"], [[0, "1"]]);
  assert.throws(() => importVcd(header('$var wire 1 ! data [bad] $end') + '0!', 1e9));
});

test("VCD retains a femtosecond pulse immediately before two seconds at 1 GHz", () => {
  const wave = importVcd(header(undefined, "1 fs") + '#0 0! #1999999999999999 1! #2000000000000000 0!', 1e9);
  const pulse = wave.history["tb.flag"];
  assert.equal(pulse.length, 3); assert.ok(pulse[1][0] < 2e9); assert.equal(pulse[2][0], 2e9);
  assert.ok(2e9 - pulse[1][0] > 0.5e-6);
});

test("VCD coarse timescales require exact rational period divisibility", () => {
  for (const hz of [9.999999999, 10.000000001, 49_999_999.999, 1.000000000001]) assert.equal(vcdTimescale(hz).text, "1 fs");
  const hz = 9.999999999, source = exportVcd({ signals: [{ name: "flag", width: 1 }], history: { flag: [[1, "1"]] }, start: 1, end: 1 }, hz);
  assert.match(source, /#100000000010000\n1!/);
  const cycle = importVcd(source, hz).history["SiliconBench.flag"].at(-1)![0];
  assert.ok(Math.abs(cycle - 1) / hz <= 0.5e-15);
});

test("VCD dump blocks require exactly one matching terminator", () => {
  for (const directive of ["$dumpvars", "$dumpall", "$dumpon", "$dumpoff"]) {
    assert.doesNotThrow(() => importVcd(header() + `${directive} 0! $end #1 1!`, 1e9));
    for (const body of [`${directive} 0!`, `${directive} 0! $dumpall $end $end`, `${directive} 0! #1 1! $end`]) assert.throws(() => importVcd(header() + body, 1e9), body);
  }
  assert.throws(() => importVcd(header() + '0! $end', 1e9));
  assert.throws(() => importVcd(header() + '$dumpvars 0! $end $end', 1e9));
});
