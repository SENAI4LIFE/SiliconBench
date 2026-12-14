import type { PcbBodyShape } from "./pcb.ts";

export interface PackageHeight { height: number; source: "footprint" | "package" | "default" }

const PACKAGES: [RegExp, number][] = [
  [/MSOP|VSSOP/i, 1.1], [/TSSOP|HTSSOP/i, 1.2], [/(^|[^T])SSOP/i, 2.0], [/QSOP/i, 1.75], [/SOIC|SO-\d+_/i, 1.75],
  [/TSOT/i, 1.0], [/SOT-23-\d/i, 1.45], [/SOT-23(?![-\d])|TO-236/i, 1.12], [/SOT-223/i, 1.8], [/SOT-89/i, 1.6], [/SOT-323|SOT-363|SC-70/i, 1.1],
  [/TO-252|DPAK(?!2)/i, 2.39], [/TO-263|D2PAK/i, 4.83], [/[QD]FN|SON-\d/i, 1.0], [/TQFP/i, 1.2], [/LQFP/i, 1.6], [/SOD-123/i, 1.35], [/SOD-323/i, 1.1],
  [/PinHeader_\dx\d+_P2\.54mm_Vertical|PinSocket_\dx\d+_P2\.54mm_Vertical/i, 8.5]
];
const RESISTOR: Record<string, number> = { "0201": 0.23, "0402": 0.35, "0603": 0.45, "0805": 0.5, "1206": 0.55 };
const CAPACITOR: Record<string, number> = { "0201": 0.3, "0402": 0.5, "0603": 0.8, "0805": 1.25, "1206": 1.6, "1210": 2.5 };
const DEFAULTS: Record<PcbBodyShape, number> = { box: 1.2, cylinder: 8, "slot-dimm": 8, "slot-pcie": 11, "socket-lga": 6, "connector-stacked": 14 };

export function packageShape(footprint: string): PcbBodyShape | undefined {
  if (/DIMM/i.test(footprint)) return "slot-dimm";
  if (/PCI[-_ ]?E(xpress)?\b|PCIe|PCI_Express/i.test(footprint)) return "slot-pcie";
  if (/LGA[-_ ]?\d{3,4}|Socket.*LGA/i.test(footprint)) return "socket-lga";
  if (/(USB|RJ-?45|HDMI|DisplayPort|Audio)/i.test(footprint) && /(Stacked|Dual|Double|Combo|2x1|1x2)/i.test(footprint)) return "connector-stacked";
  if (/^(.*:)?(CP_Elec|CP_Radial|C_Radial|L_Radial|Buzzer)/i.test(footprint)) return "cylinder";
  return undefined;
}

/** Height above the board in mm: a height in the footprint name, else the JEDEC or EIA package maximum, else a typical height for the kind of part. */
export function packageHeight(footprint: string, ref: string, shape?: PcbBodyShape): PackageHeight {
  const name = footprint.replace(/^.*:/, "");
  const h = /_H(\d+(?:\.\d+)?)mm/i.exec(name) ?? /_\d+(?:\.\d+)?x\d+(?:\.\d+)?x(\d+(?:\.\d+)?)mm/i.exec(name) ?? /^CP_Elec_\d+(?:\.\d+)?x(\d+(?:\.\d+)?)/i.exec(name);
  if (h && +h[1] > 0 && +h[1] <= 500) return { height: +h[1], source: "footprint" };
  const chip = /^([RCL]|LED)_(\d{4})_\d{4}Metric/i.exec(name);
  if (chip) {
    const table = chip[1].toUpperCase() === "R" ? RESISTOR : CAPACITOR, height = table[chip[2]];
    if (height) return { height, source: "package" };
  }
  for (const [re, height] of PACKAGES) if (re.test(name)) return { height, source: "package" };
  if (shape) return { height: DEFAULTS[shape], source: "default" };
  return { height: /^(J|P|CN|CON|SW)\d/i.test(ref) ? 6 : 1.2, source: "default" };
}
