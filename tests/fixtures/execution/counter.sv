module counter(input clk, output [3:0] count, output ledr);
  reg [3:0] value = 0;
  always @(posedge clk) value <= value + 1'b1;
  assign count = value;
  assign ledr = value[0];
endmodule
