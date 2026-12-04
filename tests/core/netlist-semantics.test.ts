import { test } from "node:test";
import assert from "node:assert/strict";
import { compile, MAX_LITERAL_DIGITS, MAX_EXPANDED_STATEMENTS } from "../../src/core/netlist.ts";

test("1: clock phases settle aliases before an edge samples the clock", () => {
  const s = compile("module t(input clk, output reg q, output c); assign c = clk; always @(posedge clk) q <= c; endmodule");
  s.step(); assert.equal(s.read("q"), 1); assert.equal(s.read("clk"), 0);
  s.step(); assert.equal(s.read("q"), 1);
});

test("3: blocking slices never expose deferred bits", () => {
  for (const w of [2, 64]) {
    const s = compile(`module t(input clk, output reg [${w - 1}:0] q, output reg r); always @(posedge clk) begin q[0]<=1; q[1]=0; r<=q[0]; end endmodule`);
    s.step(); assert.equal(Number(s.read("q")), 1); assert.equal(Number(s.read("r")), 0);
    s.step(); assert.equal(Number(s.read("r")), 1);
  }
});

test("4: overlapping process drivers are rejected; disjoint drivers remain valid", () => {
  for (const body of ["assign y=0; assign y=1;", "always @(posedge clk) y<=0; always @(posedge clk) y<=1;", "always @* y=0; assign y=1;"]) {
    assert.throws(() => compile(`module t(input clk, output reg y); ${body} endmodule`), /Model limit: overlapping drivers/);
  }
  const s = compile("module t(input clk, output reg [1:0] y); always @(posedge clk) y[0]<=1; always @(posedge clk) y[1]<=0; endmodule");
  s.step(); assert.equal(s.read("y"), 1);
});

test("5: X and Z never become driven zeroes", () => {
  for (const literal of ["1'bz", "8'hxz", "'z"]) assert.throws(() => compile(`module t(output y); assign y=${literal}; endmodule`), /Model limit: high-impedance/);
  assert.throws(() => compile("module t(output y); assign y='x; endmodule"), /Model limit: unsized fill/);
  for (const literal of ["1'bx", "4'hx"]) assert.doesNotThrow(() => compile(`module t(output y); assign y=${literal}; endmodule`), "X is a synthesis don't-care, taken as 0");
});

test("6: signed semantics follow Verilog: mixed operands are unsigned, real sign extension is a model limit", () => {
  for (const expression of ["8'shff", "(8'shff + 0) < 1", "8'sh80 >>> 1"]) assert.throws(() => compile(`module t(output [15:0] y); assign y=${expression}; endmodule`), /Model limit: Signed/);
  const mixed = compile("module t(input [7:0] a, output [7:0] y, output z, output [7:0] c); assign y = a + 8'sh01; assign z = a < 8'shff; assign c = {8'shff}; endmodule");
  mixed.write("a", 7); mixed.settle();
  assert.equal(mixed.read("y"), 8);
  assert.equal(mixed.read("z"), 1);
  assert.equal(mixed.read("c"), 255);
  assert.throws(() => compile("module t(input signed [7:0] a, output y); assign y=a; endmodule"), /Model limit: Signed ports/);
  for (const expression of ["-1", "~0", "1-2", "1 << 31", "-(1 ? 1 : 0)", "4294967295", "4294967296"]) assert.throws(() => compile(`module t(output [63:0] y); assign y=${expression}; endmodule`), /Model limit:.*[Ss]igned/);
  const unsigned = compile("module t(output [63:0] y); assign y=-64'd1; endmodule");
  assert.equal(unsigned.read("y"), 0xffffffffffffffffn);
});

test("7: procedural self feedback is rejected while ordered local writes work", () => {
  for (const body of ["y=~y;", "if (y) y=0; else y=1;", "case(y) 0:y=1; default:y=0; endcase"]) assert.throws(() => compile(`module t(output reg y); always @* begin ${body} end endmodule`), /Combinational loop/);
  const s = compile("module t(output reg y); always @* begin y=0; y=~y; end endmodule");
  s.settle(); assert.equal(s.read("y"), 1);
  const chain = compile("module t(output reg [1:0] y); always @* begin y[0]=1; y[1]=y[0]; end endmodule");
  assert.equal(chain.read("y"), 3);
});

test("8: huge BigInt shifts return zero without allocating the intermediate", () => {
  const s = compile("module t(input [63:0] n, output [63:0] y); assign y=64'd1 << n; endmodule");
  for (const n of [63n, 64n, 0xffffffffffffffffn]) { s.write("n", n); s.settle(); assert.equal(s.read("y"), n === 63n ? 1n << 63n : 0n); }
});

test("9: empty hierarchy and statement expansion have independent limits", () => {
  const levels = ["module m0(); endmodule", ...Array.from({ length: 16 }, (_, i) => `module m${i + 1}(); m${i} a(); m${i} b(); endmodule`)];
  assert.throws(() => compile(levels.join("\n")), /expanded instances/);
  assert.throws(() => compile(`module t(); initial begin ${";".repeat(MAX_EXPANDED_STATEMENTS)} end endmodule`), /expanded statements/);
});

test("10: literals have bounded work and truncate during accumulation", () => {
  assert.throws(() => compile(`module t(output y); assign y=1'd${"9".repeat(MAX_LITERAL_DIGITS + 1)}; endmodule`), /Model limit: literals/);
  assert.equal(compile(`module t(output y); assign y=1'd${"9".repeat(10000)}; endmodule`).read("y"), 1);
});

test("11: clocks resolve to a real top-level input bit", () => {
  assert.throws(() => compile("module t(output reg q); wire clk; always @(posedge clk) q<=~q; endmodule"), /top-level clock input bit/);
  assert.throws(() => compile("module c(input clk, output reg q); always @(posedge clk) q<=~q; endmodule module t(output q); c u(.q(q)); endmodule"), /top-level clock input bit/);
  const s = compile("module c(input clk, output reg q); always @(posedge clk) q<=clk; endmodule module t(input [3:2] bus, output q); wire [3:2] w; assign w=bus; c u(.clk(w[3]), .q(q)); endmodule");
  assert.equal(s.clock, "bus"); assert.equal(s.clockBit, 1); s.step(); assert.equal(s.read("q"), 1);
});

test("13: named connections must be declared and unique", () => {
  for (const connection of [".typo(y)", ".y(y), .y(y)"]) assert.throws(() => compile(`module c(output y); assign y=1; endmodule module t(output y); c u(${connection}); endmodule`), /Unknown connection|Duplicate connection/);
});

test("registers that read a clock-derived signal sample it high; plain designs and wire copies keep their values", () => {
  const derived = compile("module t(input clk, output [3:0] q, output o); reg [3:0] r; wire k; assign k = clk; assign o = k; assign q = r; always @(posedge clk) r <= r + {3'b0, k}; endmodule");
  derived.step(5);
  assert.equal(derived.read("q"), 5);
  assert.equal(derived.read("o"), 0);
  const copies = compile("module t(input clk, input [3:0] a, output [3:0] q, output [3:0] b); reg [3:0] r; wire [3:0] x, y; assign x = a; assign y = x; assign b = y; assign q = r; always @(posedge clk) r <= r + y; endmodule");
  copies.write("a", 3); copies.step(2);
  assert.equal(copies.read("b"), 3);
  assert.equal(copies.signal("x"), 3);
  assert.equal(copies.read("q"), 6);
  copies.write("a", 1); copies.step(1);
  assert.equal(copies.read("q"), 7);
});
