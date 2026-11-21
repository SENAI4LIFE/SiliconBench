module counter(input clk, output [3:0] count, output ledr);
  reg [3:0] value;
  wire [3:0] next_value;
  initial value = 4'b0000;
  assign next_value = value + 4'b0001;
  always @(posedge clk) value <= next_value;
  assign count = value;
  assign ledr = value[0];
endmodule
