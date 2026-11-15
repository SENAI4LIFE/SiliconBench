module seg7 (input [3:0] v, output reg [6:0] s);
  always @(*)
    case (v)
      4'h0: s = 7'b1000000; 4'h1: s = 7'b1111001; 4'h2: s = 7'b0100100; 4'h3: s = 7'b0110000;
      4'h4: s = 7'b0011001; 4'h5: s = 7'b0010010; 4'h6: s = 7'b0000010; 4'h7: s = 7'b1111000;
      4'h8: s = 7'b0000000; 4'h9: s = 7'b0010000; 4'ha: s = 7'b0001000; 4'hb: s = 7'b0000011;
      4'hc: s = 7'b1000110; 4'hd: s = 7'b0100001; 4'he: s = 7'b0000110; default: s = 7'b0001110;
    endcase
endmodule

module counter (input clk, input [9:0] sw, input [3:0] key, output [9:0] ledr, output [7:0] ledg,
                output [6:0] hex0, output [6:0] hex1, output [6:0] hex2, output [6:0] hex3);
  reg [9:0] tick;
  reg [15:0] count;
  initial begin tick = 10'd0; count = 16'd0; end
  always @(posedge clk)
    if (!key[0]) begin tick <= 10'd0; count <= 16'd0; end
    else if (tick == 10'd999) begin tick <= 10'd0; count <= count + {6'd0, sw} + 16'd1; end
    else tick <= tick + 10'd1;
  assign ledr = sw;
  assign ledg = count[7:0];
  seg7 d0 (.v(count[3:0]), .s(hex0));
  seg7 d1 (.v(count[7:4]), .s(hex1));
  seg7 d2 (.v(count[11:8]), .s(hex2));
  seg7 d3 (.v(count[15:12]), .s(hex3));
endmodule
