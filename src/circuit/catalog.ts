import { PCB_METADATA } from "./pcb-metadata.ts";
import { PROFESSIONAL_PARTS } from "./parts/library.ts";
const unoPcb = PCB_METADATA["arduino-uno-r3"];
import { EXTRA_BOARDS, addBoardPinDetails, espLicence, espStyle, legacyPcbPins, pcbPins, pcbSize, pcbStyle, type BoardStyle } from "./boards.ts";

export type Role = "breadboard" | "perfboard" | "avr" | "rp2040" | "board" | "esp32-devkitc" | "fpga" | "led" | "resistor" | "button" | "switch" | "seg7" | "capacitor" | "jumper" | "component" | "logic" | "contacts" | "indicator" | "network" | "custom";
/** Boards whose microcontroller runs in the circuit. */
export const runsFirmware = (role: Role | undefined) => role === "avr" || role === "rp2040";
export type PinType = "input" | "output" | "bidirectional" | "power" | "ground" | "passive";

export interface PinDef {
  id: string;
  x: number;
  y: number;
  label?: string;
  power?: 0 | 1;
  fpga?: string;
  detail?: string;
  pull?: { ohms: number; to: 0 | 1; ref: string; source: string };
  kind?: PinType;
  number?: string;
  source?: string;
}

export interface PropDef { label: string; kind: "text" | "select" | "color" | "range"; options?: string[]; range?: [min: number, max: number]; default: string }

export interface PartDef {
  type: string;
  name: string;
  category: "boards" | "prototyping" | "components";
  role: Role;
  w: number;
  h: number;
  pins: PinDef[];
  groups?: string[][];
  solder?: boolean;
  props?: Record<string, PropDef>;
  source?: { label: string; url: string };
  note?: string;
  mcu?: string;
  run?: string;
  licence?: string;
  docs?: { label: string; url: string }[];
  style?: BoardStyle;
  family?: string;
  simulation?: "simulated" | "placement only" | "pinout only";
  logic?: string;
  supply?: [string, string];
  diodes?: { a: string; k: string; key: string; color?: string; maxAmps?: number; maxWatts?: number }[];
  ratings?: { outputAmps?: number; packageAmps?: number; packageWatts?: number; resistorWatts?: number };
  resistors?: [string, string][];
  divider?: boolean;
  contacts?: "dip" | "keypad" | "encoder" | "shunt";
  physical?: { unit: "mm"; body: [number, number]; origin?: [number, number]; pad: [number, number]; pins: { id: string; x: number; y: number; pad?: [number, number] }[]; color?: string; label?: string };
  truthTable?: { inputs: string[]; outputs: string[]; rows: { in: string; out: string }[] };
}


function breadboard(type: string, name: string, cols: number): PartDef {
  const pins: PinDef[] = [], groups: string[][] = [];
  const rowsTop = ["a", "b", "c", "d", "e"], rowsBottom = ["f", "g", "h", "i", "j"];
  for (let c = 1; c <= cols; c++) {
    groups.push(rowsTop.map((r) => `${r}${c}`), rowsBottom.map((r) => `${r}${c}`));
    rowsTop.forEach((r, k) => pins.push({ id: `${r}${c}`, x: c + 1, y: 4 + k }));
    rowsBottom.forEach((r, k) => pins.push({ id: `${r}${c}`, x: c + 1, y: 11 + k }));
  }
  const rail = (id: string, y: number) => {
    const ids: string[] = [];
    for (let c = 1; c <= (cols === 63 ? 60 : cols); c++) { if ((c - 1) % 6 === 5) continue; pins.push({ id: `${id}${c}`, x: c + 1, y }); ids.push(`${id}${c}`); }
    groups.push(ids);
  };
  rail("tp", 1); rail("tn", 2); rail("bp", 18); rail("bn", 19);
  return { type, name, category: "prototyping", role: "breadboard", w: cols + 3, h: 21, pins, groups, note: "Rows a–e and f–j of each column are connected; the + and − rails run along each edge." };
}

function perfboard(type: string, name: string, cols: number, rows: number, strips: boolean): PartDef {
  const pins: PinDef[] = [], groups: string[][] = [];
  for (let r = 0; r < rows; r++) {
    const row: string[] = [];
    for (let c = 0; c < cols; c++) { const id = `h${r}_${c}`; pins.push({ id, x: c + 1, y: r + 1 }); row.push(id); }
    if (strips) groups.push(row);
  }
  return { type, name, category: "prototyping", role: "perfboard", w: cols + 1, h: rows + 1, pins, groups, solder: true, note: strips ? "Each row is one copper strip. Parts connect to a hole only once it is soldered." : "Holes are isolated pads. Parts connect only once soldered; join pads with wires or solder bridges." };
}

const UNO_TOP = ["SCL", "SDA", "AREF", "GND", "D13", "D12", "D11", "D10", "D9", "D8"];
const UNO_TOP2 = ["D7", "D6", "D5", "D4", "D3", "D2", "D1", "D0"];
const UNO_POWER = ["NC", "IOREF", "RESET", "3V3", "5V", "GND", "GND", "VIN"];
const UNO_ANALOG = ["A0", "A1", "A2", "A3", "A4", "A5"];
const powerOf = (n: string): 0 | 1 | undefined => (n === "GND" ? 0 : /^(5V|3V3|VIN|IOREF)$/.test(n) ? 1 : undefined);

const arduinoUno: PartDef = {
  type: "arduino-uno-r3", name: "Arduino UNO R3", category: "boards", role: "avr", ...pcbSize(unoPcb),
  pins: pcbPins([
    ...UNO_TOP.map((n, i): PinDef => ({ id: `${n}${n === "GND" ? "_t" : ""}`, label: n, x: 8 + i, y: 1, power: powerOf(n) })),
    ...UNO_TOP2.map((n, i): PinDef => ({ id: n, label: n, x: 18.6 + i, y: 1 })),
    ...UNO_POWER.map((n, i): PinDef => ({ id: `${n}${n === "GND" ? `_${i}` : ""}`, label: n, x: 9.6 + i, y: 20, power: powerOf(n) })),
    ...UNO_ANALOG.map((n, i): PinDef => ({ id: n, label: n, x: 18.6 + i, y: 20 }))
  ], unoPcb),
  style: pcbStyle(unoPcb, "#00878f", {
    ZU4: { kind: "ic", name: "ATmega328P", detail: "Runs sketches using internal flash and a 16 MHz clock." },
    L: { kind: "led", name: "User LED", detail: "Indicates the buffered D13 state.", pin: "D13" },
    RESET: { kind: "button", name: "Reset button", detail: "Restarts the ATmega328P." }
  }),
  groups: [["GND_t", "GND_5", "GND_6"], ["SDA", "A4"], ["SCL", "A5"], ["5V", "IOREF"]],
  source: { label: "Arduino UNO R3 documentation", url: "https://docs.arduino.cc/hardware/uno-rev3/" },
  mcu: "ATmega328P, 16 MHz", run: "Runs compiled sketches (.hex) in avr8js.", licence: "CC BY-SA 4.0 (License.txt in Arduino's CAD files)",
  docs: [{ label: "Official PCB design files", url: unoPcb.source.url }, { label: "Schematic (PDF)", url: "https://docs.arduino.cc/resources/schematics/A000066-schematics.pdf" }, { label: "Documentation", url: "https://docs.arduino.cc/hardware/uno-rev3/" }],
  note: "ATmega328P at 16 MHz. The L LED is on D13. Running a sketch needs a compiled .hex file."
};

const J2 = ["3V3", "EN", "VP", "VN", "IO34", "IO35", "IO32", "IO33", "IO25", "IO26", "IO27", "IO14", "IO12", "GND", "IO13", "D2", "D3", "CMD", "5V"];
const J3 = ["GND", "IO23", "IO22", "TX", "RX", "IO21", "GND", "IO19", "IO18", "IO5", "IO17", "IO16", "IO4", "IO0", "IO2", "IO15", "D1", "D0", "CLK"];
const devkitcPins = (x: number, y2: number, y3: number): PinDef[] => [
  ...J2.map((n, i): PinDef => ({ id: `J2_${i + 1}`, label: n, x: x - i, y: y2, power: powerOf(n) })),
  ...J3.map((n, i): PinDef => ({ id: `J3_${i + 1}`, label: n, x: x - i, y: y3, power: powerOf(n) }))
];
const esp32: PartDef = {
  type: "esp32-devkitc-v4", name: "ESP32-DevKitC V4", category: "boards", role: "esp32-devkitc", w: 19, h: 11,
  style: espStyle("esp32-devkitc-v4", 19, 10, 19),
  pins: devkitcPins(18, 0, 10),
  groups: [["J2_14", "J3_1", "J3_7"]],
  source: { label: "ESP32-DevKitC V4 user guide (Espressif)", url: "https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32/esp32-devkitc/user_guide.html" },
  mcu: "ESP32-WROOM-32, dual Xtensa LX6, 240 MHz", run: "Serial output through Espressif QEMU and the local bridge; GPIO is not emulated.", licence: espLicence,
  docs: [{ label: "Official reference design (PADS, Gerber, BOM)", url: "https://documentation.espressif.com/esp32-devkitc-v4_reference_design.zip" }, { label: "Schematic (PDF)", url: "https://dl.espressif.com/dl/schematics/esp32_devkitc_v4-sch.pdf" }, { label: "User guide", url: "https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32/esp32-devkitc/user_guide.html" }],
  note: "D0–D3, CMD and CLK are used by the SPI flash. GPIO0 is the Boot button. Running firmware needs the local ESP32 bridge. J2 and J3 are 1.0 in apart."
};

// Circuits saved before version 3 place this board with 0.9 in between J2 and J3.
legacyPcbPins.set(esp32.pins, devkitcPins(19, 1, 10));
addBoardPinDetails(esp32);

export const GPIO_HEADER: string[] = (() => {
  const out: string[] = [];
  let g = 0;
  for (let p = 1; p <= 40; p++) out.push(p === 11 ? "5V" : p === 29 ? "3V3" : p === 12 || p === 30 ? "GND" : `GPIO${g++}`);
  return out;
})();

export function fpgaTemplate(boardName: string, gpioPins: Record<string, string>, headerDesignator?: string): PartDef {
  return {
    type: "fpga-board", name: `${boardName} (GPIO header)`, category: "boards", role: "fpga", w: 26, h: 11,
    pins: GPIO_HEADER.map((n, i): PinDef => ({ id: `P${i + 1}`, number: String(i + 1), label: n.replace(/^GPIO(\d+)$/, "GPIO[$1]"), x: 3 + Math.floor(i / 2), y: i % 2 ? 6 : 5, power: powerOf(n), fpga: gpioPins[n] })),
    style: { color: "#235d8a", finish: "matte", headers: [[2.5, 4.5, 20, 2]], outline: [[-.5,-1.5],[25.5,-1.5],[25.5,10.5],[-.5,10.5]],
      silk: [{ x: 12.5, y: -.75, text: boardName, size: 0.5 }, { x: 12.5, y: .3, text: `${headerDesignator ? `${headerDesignator} · ` : ""}GPIO 2x20`, size: 0.45 }] },
    groups: [GPIO_HEADER.map((n, i) => (n === "GND" ? `P${i + 1}` : "")).filter(Boolean)],
    note: "Your HDL design runs on this board. Its GPIO header pins follow the board pin tables and your constraints."
  };
}

const led: PartDef = {
  type: "led", name: "LED", category: "components", role: "led", w: 2, h: 3,
  pins: [{ id: "A", label: "anode (+)", x: 0, y: 2 }, { id: "K", label: "cathode (−)", x: 1, y: 2 }],
  props: { color: { label: "Colour", kind: "select", options: ["red", "green", "yellow", "blue", "white"], default: "red" }, label: { label: "Label", kind: "text", default: "" } }
};
const resistor: PartDef = {
  type: "resistor", name: "Resistor", category: "components", role: "resistor", w: 5, h: 1,
  pins: [{ id: "1", x: 0, y: 0 }, { id: "2", x: 4, y: 0 }],
  props: { value: { label: "Value", kind: "text", default: "330 Ω" }, label: { label: "Label", kind: "text", default: "" } }
};
const button: PartDef = {
  type: "button", name: "Push button", category: "components", role: "button", w: 3, h: 3,
  pins: [{ id: "1", x: 0, y: 0 }, { id: "2", x: 2, y: 0 }, { id: "3", x: 0, y: 2 }, { id: "4", x: 2, y: 2 }],
  groups: [["1", "2"], ["3", "4"]],
  props: { label: { label: "Label", kind: "text", default: "" } },
  note: "Pins 1–2 and 3–4 are always joined; pressing joins the two pairs."
};
const sw: PartDef = {
  type: "switch", name: "Slide switch", category: "components", role: "switch", w: 3, h: 2,
  pins: [{ id: "1", x: 0, y: 1 }, { id: "C", x: 1, y: 1 }, { id: "2", x: 2, y: 1 }],
  props: { label: { label: "Label", kind: "text", default: "" } },
  note: "The common pin C joins pin 1 or pin 2."
};
const SEG_TOP = ["g", "f", "COM", "a", "b"], SEG_BOTTOM = ["e", "d", "COM2", "c", "dp"];
const seg7: PartDef = {
  type: "seg7", name: "7-segment display", category: "components", role: "seg7", w: 5, h: 7,
  pins: [...SEG_TOP.map((n, i): PinDef => ({ id: n, label: n === "COM" ? "COM" : n, x: i, y: 0 })), ...SEG_BOTTOM.map((n, i): PinDef => ({ id: n, label: n === "COM2" ? "COM" : n, x: i, y: 6 }))],
  groups: [["COM", "COM2"]],
  props: { common: { label: "Common", kind: "select", options: ["anode", "cathode"], default: "cathode" }, color: { label: "Colour", kind: "select", options: ["red", "green", "blue", "white"], default: "red" } }
};

export const CATALOG: PartDef[] = [
  arduinoUno, ...EXTRA_BOARDS, esp32,
  breadboard("breadboard-full", "Breadboard, 830 points", 63), breadboard("breadboard-half", "Breadboard, 400 points", 30),
  perfboard("perfboard", "Perfboard (pads)", 30, 20, false), perfboard("stripboard", "Stripboard", 30, 20, true),
  led, resistor, button, sw, seg7, ...PROFESSIONAL_PARTS,
  { type: "capacitor", name: "Electrolytic capacitor", category: "components", role: "capacitor", w: 3, h: 4,
    pins: [{ id: "+", x: 0, y: 3 }, { id: "-", x: 2, y: 3 }],
    simulation: "placement only", family: "Passives", source: { label: "Datasheet", url: "https://www.nichicon.co.jp/english/products/pdfs/e-uvr.pdf" },
    note: "DC open circuit. Reverse voltage above 1 V vents the capacitor (heuristic)." },
  { type: "jumper", name: "Jumper", category: "components", role: "jumper", w: 3, h: 1,
    pins: [{ id: "1", x: 0, y: 0 }, { id: "2", x: 2, y: 0 }],
    props: { state: { label: "State", kind: "select", options: ["closed", "open"], default: "closed" } } }
];

export const partDef = (type: string, extra: PartDef[] = []): PartDef | undefined => extra.find((d) => d.type === type) ?? CATALOG.find((d) => d.type === type);
