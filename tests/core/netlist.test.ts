import { test } from "node:test";
import assert from "node:assert/strict";
import { compile, NetlistError } from "../../src/core/netlist.ts";
import { parsePcf, parseQsf, parseXdc } from "../../src/core/constraints.ts";

const evaluate = (verilog: string, inputs: Record<string, number>, output: string) => {
  const s = compile(verilog);
  for (const k in inputs) s.write(k, inputs[k]);
  s.settle();
  return s.read(output);
};

test("32-bit addition wraps", () => {
  assert.equal(evaluate("module t(input [31:0] a, input [31:0] b, output [31:0] y); assign y = (a + b) + 32'd1; endmodule", { a: 0xffffffff, b: 0 }, "y"), 0);
});
test("result takes the target width", () => {
  assert.equal(evaluate("module t(input [7:0] a, input [7:0] b, output [8:0] y); assign y = a + b; endmodule", { a: 255, b: 1 }, "y"), 256);
});
test("33-bit concatenation switches to BigInt", () => {
  assert.equal(evaluate("module t(input a, output [31:0] y); assign y = {a, 32'b0}; endmodule", { a: 1 }, "y"), 0n);
});
test("64-bit values keep every bit", () => {
  assert.equal(evaluate("module t(input a, output [63:0] y); assign y = a ? 64'h20000000000001 : 64'h0; endmodule", { a: 1 }, "y"), 9007199254740993n);
});
test("bit-level chain is ordered", () => {
  assert.equal(evaluate("module t(input a, output [2:0] y); assign y[0] = a; assign y[1] = y[0]; assign y[2] = y[1]; endmodule", { a: 1 }, "y"), 7);
});
test("combinational loop is rejected", () => {
  assert.throws(() => compile("module t(input a, output y); assign y = ~y; endmodule"), NetlistError);
});
test("inputs are masked to their width", () => {
  assert.equal(evaluate("module t(input a, output y); assign y = |a; endmodule", { a: 2 }, "y"), 0);
});
test("hierarchy with escaped names", () => {
  assert.equal(evaluate("module f(input x, output z); assign z = ~x; endmodule\nmodule t(input a, output y); wire \\u.z ; f u (.x(a), .z(\\u.z )); assign y = \\u.z ; endmodule", { a: 0 }, "y"), 1);
});
test("register updates on the clock edge", () => {
  const s = compile("module t(input clk, input d, output q); reg r; always @(posedge clk) r <= d; initial r = 1'b0; assign q = r; endmodule");
  s.write("d", 1); s.settle(); assert.equal(s.read("q"), 0); s.step(1); assert.equal(s.read("q"), 1);
  s.reset(); assert.equal(s.read("q"), 0);
});
test("case statement with default", () => {
  const v = "module t(input [1:0] s, output reg [3:0] y); always @(*) case (s) 2'd0: y = 4'd1; 2'd1, 2'd2: y = 4'd6; default: y = 4'd15; endcase endmodule";
  assert.equal(evaluate(v, { s: 0 }, "y"), 1);
  assert.equal(evaluate(v, { s: 2 }, "y"), 6);
  assert.equal(evaluate(v, { s: 3 }, "y"), 15);
});
test("qsf with comments, braces and quotes", () => {
  const q = parseQsf('# set_location_assignment PIN_A1 -to SW[0]\nset_location_assignment PIN_B2 -to {SW[1]}\nset_location_assignment PIN_C3 -to "LED"\nset_global_assignment -name TOP_LEVEL_ENTITY "my_top"');
  assert.equal(q.pins.PIN_A1, undefined);
  assert.deepEqual(q.pins.PIN_B2, { port: "SW", bit: 1 });
  assert.equal(q.pins.PIN_C3.port, "LED");
  assert.equal(q.top, "my_top");
});
test("xdc and pcf pin constraints", () => {
  const x = parseXdc("set_property PACKAGE_PIN W5 [get_ports clk]\nset_property -dict { PACKAGE_PIN V17 IOSTANDARD LVCMOS33 } [get_ports {sw[0]}]");
  assert.deepEqual(x.pins.W5, { port: "clk", bit: null });
  assert.deepEqual(x.pins.V17, { port: "sw", bit: 0 });
  const p = parsePcf("set_io -nowarn led[2] 97 # red\nset_io clk 21");
  assert.deepEqual(p.pins["97"], { port: "led", bit: 2 });
  assert.equal(p.pins["21"].port, "clk");
});
test("non-ANSI port declarations take their range from the body", () => {
  assert.equal(evaluate("module t(a, y); input [7:0] a; output [7:0] y; assign y = a; endmodule", { a: 128 }, "y"), 128);
});
test("ANSI ports share the preceding range", () => {
  assert.equal(evaluate("module t(input [7:0] a, b, output [7:0] y); assign y = b; endmodule", { a: 0, b: 128 }, "y"), 128);
});
test("ascending vectors keep bit 0 as the most significant bit", () => {
  assert.equal(evaluate("module t(input [0:7] a, output y, output [0:1] z); assign y = a[0]; assign z = a[6:7]; endmodule", { a: 128 }, "y"), 1);
  assert.equal(evaluate("module t(input [0:7] a, output [0:1] z); assign z = a[6:7]; endmodule", { a: 2 }, "z"), 2);
});
test("blocking assignments in clocked blocks are visible to later statements", () => {
  const s = compile("module t(input clk, input d, output reg q); reg a; always @(posedge clk) begin a = d; q <= a; end endmodule");
  s.write("d", 1); s.step(1);
  assert.equal(s.read("q"), 1);
});
test("register initialisers become initial values", () => {
  const s = compile("module t(input clk, output q); reg a = 1'b1; always @(posedge clk) a <= ~a; assign q = a; endmodule");
  assert.equal(s.read("q"), 1);
  s.step(1);
  assert.equal(s.read("q"), 0);
});
test("pcf options with values and quoted xdc ports", () => {
  assert.deepEqual(parsePcf("set_io -pullup yes led 99").pins["99"], { port: "led", bit: null });
  assert.deepEqual(parseXdc('set_property PACKAGE_PIN W5 [get_ports "clk"]').pins.W5, { port: "clk", bit: null });
});
