import { PCB_METADATA } from "./pcb-metadata.ts";
import type { PartDef, PinDef } from "./catalog.ts";
import type { BoardPcb } from "./pcb/types.ts";
const nanoPcb = PCB_METADATA["arduino-nano"];
const megaPcb = PCB_METADATA["arduino-mega-2560"];
const icePcb = PCB_METADATA["icebreaker"];

/** An on-board component drawn on a board, in the board's grid units (0.1 in). */
export interface BoardComponent {
  kind: "ic" | "module" | "crystal" | "oscillator" | "button" | "led" | "usb" | "jack" | "regulator" | "jumper" | "connector" | "inductor" | "passive";
  /** Top-left corner and size. */
  x: number; y: number; w: number; h: number;
  /** Silkscreen designator or short name, for example U1 or RESET. */
  ref: string;
  /** Part number or value, for example ATmega328P or 16 MHz. */
  name: string;
  /** What it does on this board. */
  detail: string;
  /** For a LED: the pin label that lights it, for example D13. */
  pin?: string;
  /** PCB body rotation about its centre, and populated face. */
  rot?: number; side?: "top" | "bottom";
}

/** Silkscreen text or mark printed on a board. */
export interface BoardSilk { x: number; y: number; text: string; size: number; rotate?: 0 | 90 | 270; anchor?: "start" | "middle" | "end" }

export interface BoardStyle {
  pcb?: BoardPcb;
  /** Label centres/baselines placed clear of populated bodies. */
  pinLabels?: Record<string, [number, number, number]>;
  /** Board outline as a polygon in grid units; a plain rectangle when absent. */
  outline?: [number, number][];
  /** Mounting holes: x, y, radius in grid units. */
  holes?: [number, number, number][];
  /** Silkscreen texts such as the maker logo, board name and revision as printed on the real board. */
  silk?: BoardSilk[];
  /** Solder mask colour finish: "glossy" or "matte". */
  finish?: "glossy" | "matte";
  color: string; chip?: [number, number, number, number, string]; usb?: [number, number, number, number]; led?: [number, number]; headers: [number, number, number, number][]; components?: BoardComponent[] }

export const legacyPcbPins = new WeakMap<PinDef[], PinDef[]>();
export function pcbPins(pins: PinDef[], pcb: BoardPcb): PinDef[] {
  const result = pins.map(p => {
    const pad = pcb.pads[pcb.pinPads[p.id]];
    if (!pad) throw new Error(`Missing PCB header pad for ${p.id}`);
    return { ...p, x: pad[0], y: pad[1] };
  });
  legacyPcbPins.set(result, pins);
  return result;
}

export function pcbSize(pcb: BoardPcb): { w: number; h: number } {
  const xs = pcb.outline.map(p => p[0]), ys = pcb.outline.map(p => p[1]);
  return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

type ComponentInfo = Pick<BoardComponent, "kind" | "name" | "detail" | "pin">;
export function pcbStyle(pcb: BoardPcb, color: string, info: Record<string, ComponentInfo> = {}, outsideLabels = false): BoardStyle {
  const components = pcb.parts.map(p => {
      const pkg = p.package.toUpperCase();
      const kind: BoardComponent["kind"] = /USB/.test(pkg + p.value.toUpperCase()) ? "usb" : /POWERSUPPLY_DC/.test(pkg) ? "jack"
        : /LED|D_0603/.test(pkg) ? "led" : /^SW\d|^RESET$/.test(p.ref) ? "button"
        : /1117|2985/.test(p.value) ? "regulator" : /^U\d|^IC\d|^ZU\d/.test(p.ref) ? "ic"
        : /^Y\d/.test(p.ref) ? "crystal" : /HEADER|SOCKET|^1X|^2X|HEAD15/.test(pkg) ? "connector"
        : /JUMPER|^SJ$/.test(pkg) ? "jumper" : /^L\d/.test(p.ref) ? "inductor" : "passive";
      // Test points, fiducials and solder jumpers have copper, but no populated body.
      const bare = /FID|^FD-|^TP|^SJ$|(?:^|:)J_|PKL_PADS:/.test(pkg);
      const w = bare ? 0 : p.w, h = bare ? 0 : p.h;
      return { ...(info[p.ref] ?? { kind, name: p.value, detail: `${p.ref}: ${p.package}.` }),
        ref: p.ref, x: p.x - w / 2, y: p.y - h / 2, w, h, rot: p.rot, side: p.side };
    });
  const pinLabels: Record<string, [number, number, number]> = {};
  const pins = Object.entries(pcb.pinPads).map(([id, i]) => ({ id, x: pcb.pads[i][0], y: pcb.pads[i][1] }));
  const near = (x: number, y: number) => pins.some(p => Math.abs(p.x - x) < 0.02 && Math.abs(p.y - y) < 0.02);
  const { w, h } = pcbSize(pcb);
  const bodies = components.filter(c => c.kind !== "passive" && c.w && c.h).map(c => {
    const a = (c.rot ?? 0) * Math.PI / 180, w = Math.abs(Math.cos(a)) * c.w + Math.abs(Math.sin(a)) * c.h, h = Math.abs(Math.sin(a)) * c.w + Math.abs(Math.cos(a)) * c.h;
    return [c.x + c.w / 2 - w / 2, c.y + c.h / 2 - h / 2, w, h];
  });
  const placed: number[][] = [];
  for (const p of pins) {
    const vertical = (near(p.x, p.y + 1) || near(p.x, p.y - 1)) && !near(p.x + 2, p.y) && !near(p.x - 2, p.y);
    const sign = vertical ? near(p.x + 1, p.y) ? -1 : 1 : near(p.x, p.y - 1) ? 1 : near(p.x, p.y + 1) ? -1 : p.y < h / 2 ? 1 : -1;
    const candidates: [number, number][] = [];
    for (const direction of [sign, -sign]) for (const offset of [1, 1.35, 1.7, 2.05, 2.4, 2.75, 3.1, 0.6, 0.67, 0.75]) candidates.push(vertical ? [p.x + direction * offset, p.y + 0.12] : [p.x, p.y + direction * offset + 0.12]);
    if (!vertical && p.y < 0.1) candidates.push([p.x, -0.55]);
    const clear = ([x, y]: [number, number], size: number) => {
      const r = [x - 0.43, y - size, 0.86, size + 0.02];
      return x > -0.5 && x < w - 0.5 && y > -0.6 && y < h - 0.1 && ![...bodies, ...placed].some(b => r[0] < b[0] + b[2] + 0.01 && b[0] < r[0] + r[2] + 0.01 && r[1] < b[1] + b[3] + 0.01 && b[1] < r[1] + r[3] + 0.01);
    };
    if (outsideLabels && !vertical) { const top = p.y < h / 2; pinLabels[p.id] = [p.x, top ? p.y - 0.78 : p.y + 1.12, 0.3]; continue; }
    const sizes = [0.32, 0.24, 0.18];
    const fit = sizes.map(size => ({ size, pos: candidates.find(p => clear(p, size)) })).find(f => f.pos);
    const pos = fit?.pos ?? candidates[0], size = fit?.size ?? 0.32;
    pinLabels[p.id] = [pos[0], pos[1], size]; placed.push([pos[0] - 0.43, pos[1] - size, 0.86, size + 0.02]);
  }
  return { pcb, color, finish: "matte", outline: pcb.outline, holes: pcb.holes, headers: [], components, pinLabels };
}

// A polygonal approximation of rounded PCB corners, using the renderer's -0.5 origin.
const roundedOutline = (w: number, h: number, r = 0.35): [number, number][] => [
  [-0.5 + r, -0.5], [w - 0.5 - r, -0.5], [w - 0.5 - r * 0.3, -0.5 + r * 0.3],
  [w - 0.5, -0.5 + r], [w - 0.5, h - 0.5 - r], [w - 0.5 - r * 0.3, h - 0.5 - r * 0.3],
  [w - 0.5 - r, h - 0.5], [-0.5 + r, h - 0.5], [-0.5 + r * 0.3, h - 0.5 - r * 0.3],
  [-0.5, h - 0.5 - r], [-0.5, -0.5 + r], [-0.5 + r * 0.3, -0.5 + r * 0.3]
];
const rectangularOutline = (w: number, h: number): [number, number][] => [[-0.5, -0.5], [w - 0.5, -0.5], [w - 0.5, h - 0.5], [-0.5, h - 0.5]];

const powerOf = (n: string): 0 | 1 | undefined => (/^(GND|AGND|G)$/.test(n) ? 0 : /^(5V|3V3|3\.3|VIN|IOREF|VBUS|VSYS|3V3\(OUT\))$/.test(n) ? 1 : undefined);
const row = (names: string[], x0: number, y: number, ids?: (n: string, i: number) => string, step = 1): PinDef[] =>
  names.map((n, i) => ({ id: ids ? ids(n, i) : n, label: n, x: x0 + i * step, y, power: powerOf(n) }));
const gnds = (pins: PinDef[]) => pins.filter((p) => p.power === 0).map((p) => p.id);
const supplies = (pins: PinDef[], label: string) => pins.filter((p) => p.label === label).map((p) => p.id);

// Arduino Nano: pins 1-15 on one side, 16-30 on the other, numbered as in the Arduino Nano documentation.
const NANO_A = ["D1", "D0", "RESET", "GND", "D2", "D3", "D4", "D5", "D6", "D7", "D8", "D9", "D10", "D11", "D12"];
const NANO_B = ["D13", "3V3", "AREF", "A0", "A1", "A2", "A3", "A4", "A5", "A6", "A7", "5V", "RESET", "GND", "VIN"];
const nanoPins = [...row(NANO_A, 1, 1, (n, i) => `P${i + 1}`), ...row([...NANO_B].reverse(), 1, 7, (n, i) => `P${30 - i}`)];
export const arduinoNano: PartDef & { style: BoardStyle } = {
  type: "arduino-nano", name: "Arduino Nano", category: "boards", role: "avr", ...pcbSize(nanoPcb), pins: pcbPins(nanoPins, nanoPcb),
  groups: [gnds(nanoPins), supplies(nanoPins, "RESET")],
  style: pcbStyle(nanoPcb, "#1766a3", {
    "Y1": { kind: "crystal", name: "16 MHz", detail: "Provides the ATmega328P clock reference." },
    "PWR": { kind: "led", name: "Power LED", detail: "Indicates that the 5 V rail is powered." },
    "L": { kind: "led", name: "User LED", detail: "Indicates the D13 output state.", pin: "D13" },
    "TX": { kind: "led", name: "Transmit LED", detail: "Shows serial transmit activity controlled by the FT232RL." },
    "RX": { kind: "led", name: "Receive LED", detail: "Shows serial receive activity controlled by the FT232RL." }
  }, true),
  mcu: "ATmega328P, 16 MHz", run: "Runs compiled sketches (.hex) in avr8js.", licence: "CC BY-SA 4.0 (License.txt in Arduino's CAD files)",
  source: { label: "Arduino Nano documentation", url: "https://docs.arduino.cc/hardware/nano/" },
  docs: [{ label: "Official PCB design files", url: nanoPcb.source.url }, { label: "Schematic (PDF)", url: "https://docs.arduino.cc/resources/schematics/A000005-schematics.pdf" }, { label: "Documentation", url: "https://docs.arduino.cc/hardware/nano/" }],
  note: "Pin numbers follow the Arduino documentation. The D13 LED is on the board. PCB geometry and header locations follow the official CAD layout."
};

// Arduino Mega 2560 Rev3.
const MEGA_TOP = ["SCL", "SDA", "AREF", "GND", "D13", "D12", "D11", "D10", "D9", "D8"];
const MEGA_TOP2 = ["D7", "D6", "D5", "D4", "D3", "D2", "D1", "D0"];
const MEGA_COMM = ["D14", "D15", "D16", "D17", "D18", "D19", "D20", "D21"];
const MEGA_POWER = ["NC", "IOREF", "RESET", "3V3", "5V", "GND", "GND", "VIN"];
const megaPins: PinDef[] = [
  ...row(MEGA_TOP, 8, 1, (n) => (n === "GND" ? "GND_t" : n)),
  ...row(MEGA_TOP2, 18.6, 1),
  ...row(MEGA_COMM, 27, 1),
  ...row(MEGA_POWER, 9.6, 20, (n, i) => (n === "GND" ? `GND_${i}` : n === "5V" ? "5V_p" : n)),
  ...row(Array.from({ length: 8 }, (_, i) => `A${i}`), 18.6, 20),
  ...row(Array.from({ length: 8 }, (_, i) => `A${i + 8}`), 27, 20)
];
for (let r = 0; r < 18; r++) {
  const [a, b] = r === 0 ? ["5V", "5V"] : r === 17 ? ["GND", "GND"] : [`D${22 + (r - 1) * 2}`, `D${23 + (r - 1) * 2}`];
  megaPins.push({ id: r === 0 ? "5V_a" : r === 17 ? "GND_a" : a, label: a, x: 37, y: r + 1, power: powerOf(a) }, { id: r === 0 ? "5V_b" : r === 17 ? "GND_b" : b, label: b, x: 38, y: r + 1, power: powerOf(b) });
}
export const arduinoMega: PartDef & { style: BoardStyle } = {
  type: "arduino-mega-2560", name: "Arduino Mega 2560 Rev3", category: "boards", role: "board", ...pcbSize(megaPcb), pins: pcbPins(megaPins, megaPcb),
  groups: [gnds(megaPins), ["SDA", "D20"], ["SCL", "D21"], ["5V_p", "5V_a", "5V_b", "IOREF"]],
  style: pcbStyle(megaPcb, "#00878f", {
    "IC3": { kind: "ic", name: "ATmega2560", detail: "Runs sketches using its internal flash and a 16 MHz clock." },
    "IC4": { kind: "ic", name: "ATmega16U2-MU", detail: "Bridges the USB port to the main processor UART." },
    "X2": { kind: "usb", name: "USB Type-B", detail: "Connects USB power and serial data to the host." },
    "X1": { kind: "jack", name: "2.1 mm DC barrel jack", detail: "Accepts an external supply for the VIN power path." },
    "IC1": { kind: "regulator", name: "5 V LDO regulator", detail: "Regulates the external VIN supply to 5 V." },
    "IC6": { kind: "regulator", name: "LP2985-33 (3.3 V)", detail: "Produces the 3.3 V rail from the 5 V supply." },
    "IC7": { kind: "ic", name: "LMV358", detail: "Controls automatic power selection and buffers the D13 LED." },
    "Y1": { kind: "crystal", name: "16 MHz ceramic resonator", detail: "Provides the ATmega2560 clock reference." },
    "Y2": { kind: "crystal", name: "16 MHz crystal", detail: "Provides the ATmega16U2 USB interface clock reference." },
    "RESET": { kind: "button", name: "Reset button", detail: "Restarts the ATmega2560." },
    "L": { kind: "led", name: "Yellow user LED", detail: "Indicates the buffered D13 output state.", pin: "D13" },
    "TX": { kind: "led", name: "Yellow transmit LED", detail: "Shows serial transmit activity controlled by the ATmega16U2." },
    "RX": { kind: "led", name: "Yellow receive LED", detail: "Shows serial receive activity controlled by the ATmega16U2." },
    "ON": { kind: "led", name: "Green power LED", detail: "Indicates that the 5 V rail is powered." },
    "ICSP": { kind: "connector", name: "2x3 AVR ICSP header", detail: "Exposes SPI and reset for programming the ATmega2560." },
    "ICSP1": { kind: "connector", name: "2x3 USB MCU ICSP header", detail: "Programs the ATmega16U2 USB interface firmware." },
    "RESET-EN": { kind: "jumper", name: "Auto-reset solder jumper", detail: "Enables the USB serial DTR reset path." }
  }),
  mcu: "ATmega2560, 16 MHz", run: "Pinout and wiring only. The ATmega2560 is not emulated yet.", licence: "CC BY-SA 4.0 (License.txt in Arduino's CAD files)",
  source: { label: "Arduino Mega 2560 Rev3 documentation", url: "https://docs.arduino.cc/hardware/mega-2560/" },
  docs: [{ label: "Official PCB design files", url: megaPcb.source.url }, { label: "Schematic (PDF)", url: "https://docs.arduino.cc/resources/schematics/A000067-schematics.pdf" }, { label: "Documentation", url: "https://docs.arduino.cc/hardware/mega-2560/" }],
  note: "Header order from the Arduino documentation; SDA/SCL beside AREF are the same signals as D20/D21. PCB geometry and header locations follow the official CAD layout."
};

// Raspberry Pi Pico: pins 1-20 down one side, 21-40 up the other (pin 40 opposite pin 1).
const PICO_A = ["GP0", "GP1", "GND", "GP2", "GP3", "GP4", "GP5", "GND", "GP6", "GP7", "GP8", "GP9", "GND", "GP10", "GP11", "GP12", "GP13", "GND", "GP14", "GP15"];
const PICO_B = ["GP16", "GP17", "GND", "GP18", "GP19", "GP20", "GP21", "GND", "GP22", "RUN", "GP26", "GP27", "AGND", "GP28", "ADC_VREF", "3V3(OUT)", "3V3_EN", "GND", "VSYS", "VBUS"];
const picoPins = [...row(PICO_A, 1.37 / 2.54 - 0.5, 19.39 / 2.54 - 0.5, (n, i) => `P${i + 1}`), ...row([...PICO_B].reverse(), 1.37 / 2.54 - 0.5, 1.61 / 2.54 - 0.5, (n, i) => `P${40 - i}`)];
export const raspberryPico: PartDef & { style: BoardStyle } = {
  type: "raspberry-pi-pico", name: "Raspberry Pi Pico", category: "boards", role: "board", w: 51 / 2.54, h: 21 / 2.54, pins: picoPins,
  groups: [gnds(picoPins)],
  style: {
    color: "#1f7a3e", finish: "matte",
    // The main header edges are castellated; shallow polygonal scallops show those cutouts.
    outline: [
      [51 / 2.54 - 0.5, -0.5],
      ...Array.from({ length: 20 }, (_, i): [number, number][] => {
        const x = 1.37 / 2.54 - 0.5 + 19 - i;
        return [[x + 0.18, -0.5], [x, -0.32], [x - 0.18, -0.5]];
      }).flat(),
      [-0.5, -0.5], [-0.5, 21 / 2.54 - 0.5],
      ...Array.from({ length: 20 }, (_, i): [number, number][] => {
        const x = 1.37 / 2.54 - 0.5 + i;
        return [[x - 0.18, 21 / 2.54 - 0.5], [x, 21 / 2.54 - 0.68], [x + 0.18, 21 / 2.54 - 0.5]];
      }).flat(),
      [51 / 2.54 - 0.5, 21 / 2.54 - 0.5], [51 / 2.54 - 0.5, -0.5]
    ],
    holes: [[2 / 2.54 - 0.5, 4.8 / 2.54 - 0.5, 1.05 / 2.54], [49 / 2.54 - 0.5, 4.8 / 2.54 - 0.5, 1.05 / 2.54],
      [2 / 2.54 - 0.5, 16.2 / 2.54 - 0.5, 1.05 / 2.54], [49 / 2.54 - 0.5, 16.2 / 2.54 - 0.5, 1.05 / 2.54]],
    silk: [{ x: 11.9, y: 5.8, text: "Raspberry Pi Pico ©2020", size: 0.24 }],
    headers: [[1.37 / 2.54 - 1, 1.61 / 2.54 - 1, 20, 1], [1.37 / 2.54 - 1, 19.39 / 2.54 - 1, 20, 1]],
    components: [
      { kind: "ic", x: 10.5, y: 2.1, w: 2.76, h: 2.76, ref: "U1", name: "RP2040", detail: "Runs user code on two Cortex-M0+ cores in a 7 mm QFN package." },
      { kind: "usb", x: -1.2, y: 2.5, w: 2.8, h: 2.6, ref: "J1", name: "Micro-B USB", detail: "Connects power and data directly to the RP2040 USB controller." },
      { kind: "ic", x: 7.3, y: 2.3, w: 1.2, h: 0.8, ref: "U3", name: "W25Q16JV", detail: "Stores firmware in 2 MB of external QSPI flash." },
      { kind: "crystal", x: 16, y: 3.2, w: 1.3, h: 1, ref: "X1", name: "12 MHz", detail: "Provides the RP2040 reference clock." },
      { kind: "regulator", x: 4, y: 4.8, w: 1.2, h: 1.2, ref: "U2", name: "RT6150 buck-boost (3.3 V)", detail: "Converts VSYS into the regulated 3.3 V rail." },
      { kind: "inductor", x: 5.4, y: 4.6, w: 1.2, h: 0.4, ref: "L1", name: "2.2 uH", detail: "Stores energy for the RT6150 buck-boost converter." },
      { kind: "button", x: 3.7, y: 2.4, w: 1.8, h: 1.6, ref: "SW1", name: "BOOTSEL", detail: "Holds flash chip select low to enter the USB bootloader at startup." },
      { kind: "led", x: 1.9, y: 2.4, w: 0.65, h: 0.35, ref: "D2", name: "Green user LED", detail: "Connects to GP25, which is not exposed on the GPIO headers." },
      { kind: "connector", x: 17.4, y: 2.5, w: 0.8, h: 2.2, ref: "J2", name: "SWD pads (3-pin)", detail: "Exposes SWCLK, ground and SWDIO on unpopulated debug pads." }
    ]
  },
  mcu: "RP2040, dual Cortex-M0+, 133 MHz", run: "Pinout and wiring only. The RP2040 is not emulated yet.", licence: "Unrestricted use, copying, modification and distribution for any purpose, with or without fee (LICENSE.txt in the official design archive)",
  source: { label: "Raspberry Pi Pico datasheet", url: "https://datasheets.raspberrypi.com/pico/pico-datasheet.pdf" },
  docs: [{ label: "Datasheet with schematic (PDF)", url: "https://datasheets.raspberrypi.com/pico/pico-datasheet.pdf" }, { label: "Pinout (PDF)", url: "https://datasheets.raspberrypi.com/pico/Pico-R3-A4-Pinout.pdf" }, { label: "Design files (ZIP)", url: "https://datasheets.raspberrypi.com/pico/RPi-Pico-R3-PUBLIC-20200119.zip" }],
  note: "Pin numbers follow the Raspberry Pi Pico datasheet. The on-board LED is on GP25 (not on a header). Drawing positions are approximate."
};

// STM32F103C8T6 "Blue Pill": two 20-pin headers numbered from the same end (stm32-base.org).
const BP_1 = ["VBAT", "C13", "C14", "C15", "A0", "A1", "A2", "A3", "A4", "A5", "A6", "A7", "B0", "B1", "B10", "B11", "RESET", "3V3", "GND", "GND"];
const BP_2 = ["3V3", "GND", "5V", "B9", "B8", "B7", "B6", "B5", "B4", "B3", "A15", "A12", "A11", "A10", "A9", "A8", "B15", "B14", "B13", "B12"];
const bpPins = [...row(BP_1, 1, 1, (n, i) => `H1_${i + 1}`), ...row(BP_2, 1, 7, (n, i) => `H2_${i + 1}`)];
export const bluePill: PartDef & { style: BoardStyle } = {
  type: "stm32-blue-pill", name: "STM32F103C8T6 Blue Pill", category: "boards", role: "board", w: 22, h: 8, pins: bpPins,
  groups: [gnds(bpPins), supplies(bpPins, "3V3")],
  style: {
    color: "#1d4fd8", finish: "glossy", outline: rectangularOutline(22, 8), holes: [],
    silk: [{ x: 14.3, y: 5.7, text: "BOOT0", size: 0.3 }], headers: [[0.5, 0.5, 20, 1], [0.5, 6.5, 20, 1]],
    components: [
      { kind: "ic", x: 9, y: 2.5, w: 2.8, h: 2.8, ref: "MCU", name: "STM32F103C8T6", detail: "Runs Cortex-M3 code from internal flash with a maximum 72 MHz system clock." },
      { kind: "usb", x: 20.2, y: 2.5, w: 2.8, h: 3, ref: "USB", name: "Micro-B USB", detail: "Connects 5 V power and the STM32 native USB data pins." },
      { kind: "regulator", x: 17.5, y: 4.7, w: 1.2, h: 1.2, ref: "LDO", name: "3.3 V LDO regulator", detail: "Regulates the 5 V input to 3.3 V with a clone-dependent device." },
      { kind: "crystal", x: 5.8, y: 3, w: 2.6, h: 1.2, ref: "HSE", name: "8 MHz", detail: "Provides the external high-speed clock reference for the STM32 PLL." },
      { kind: "crystal", x: 5.5, y: 5.2, w: 2.4, h: 0.7, ref: "LSE", name: "32.768 kHz", detail: "Provides the low-speed clock reference for the real-time clock." },
      { kind: "button", x: 17, y: 2.4, w: 1.8, h: 1.6, ref: "RESET", name: "Reset button", detail: "Pulls NRST low to restart the STM32." },
      { kind: "jumper", x: 12.8, y: 2.4, w: 3, h: 1, ref: "BOOT0", name: "Boot mode jumper", detail: "Selects normal flash boot or an alternate boot source." },
      { kind: "jumper", x: 12.8, y: 3.6, w: 3, h: 1, ref: "BOOT1", name: "Boot mode jumper", detail: "Selects system memory or SRAM when BOOT0 is high." },
      { kind: "led", x: 2.1, y: 2.4, w: 0.65, h: 0.35, ref: "PWR", name: "Power LED", detail: "Indicates that the 3.3 V rail is powered." },
      { kind: "led", x: 2.1, y: 4.8, w: 0.65, h: 0.35, ref: "PC13", name: "User LED", detail: "Lights when PC13 sinks current at logic low.", pin: "C13" },
      { kind: "connector", x: -0.3, y: 2.4, w: 1, h: 3.5, ref: "SWD", name: "4-pin SWD header", detail: "Exposes 3.3 V, SWDIO, SWCLK and ground for programming and debugging." }
    ]
  },
  mcu: "STM32F103C8, Cortex-M3, 72 MHz", run: "Pinout and wiring only. The STM32 is not emulated yet.", licence: "Community clone design with no published licence; pinout reference from STM32-base",
  source: { label: "STM32-base: Blue Pill", url: "https://stm32-base.org/boards/STM32F103C8T6-Blue-Pill" },
  docs: [{ label: "Board reference", url: "https://stm32-base.org/boards/STM32F103C8T6-Blue-Pill" }],
  note: "Header pins are numbered from the same end, as on STM32-base. The LED is on PC13. Clones differ; check your board."
};

// iCEBreaker v1.0e layout: PMOD connectors with FPGA package pins from icebreaker.pcf.
const PMODS: [string, number, (number | string)[]][] = [
  ["P1A", 2, [4, 2, 47, 45, "GND", "3V3", 3, 48, 46, 44, "GND", "3V3"]],
  ["P1B", 11, [43, 38, 34, 31, "GND", "3V3", 42, 36, 32, 28, "GND", "3V3"]],
  ["P2", 20, [27, 25, 21, 19, "GND", "3V3", 26, 23, 20, 18, "GND", "3V3"]]
];
const iceboxPins: PinDef[] = [];
for (const [name, x0, map] of PMODS) map.forEach((v, i) => {
  const n = i + 1, label = typeof v === "number" ? `${name}.${n} · pin ${v}` : v;
  iceboxPins.push({ id: `${name}_${n}`, label, x: x0 + (i % 6), y: i < 6 ? 12 : 13, power: typeof v === "string" ? powerOf(v) : undefined, fpga: typeof v === "number" ? String(v) : undefined });
});
export const iceBreaker: PartDef & { style: BoardStyle } = {
  type: "icebreaker", name: "iCEBreaker v1.0e layout (iCE40UP5K)", category: "boards", role: "board", ...pcbSize(icePcb), pins: pcbPins(iceboxPins, icePcb),
  groups: [gnds(iceboxPins), iceboxPins.filter((p) => p.label === "3V3").map((p) => p.id)],
  style: pcbStyle(icePcb, "#592c82", {
    "U6": { kind: "ic", name: "iCE40UP5K-SG48", detail: "Implements user logic in the Lattice UltraPlus FPGA." },
    "U4": { kind: "ic", name: "FT2232H", detail: "Provides FPGA programming and a USB UART interface." },
    "U1": { kind: "ic", name: "93C46B", detail: "Stores the FT2232H USB configuration in serial EEPROM." },
    "U5": { kind: "ic", name: "W25Q128JV-DTR", detail: "Stores FPGA configuration and user data in 16 MB of QSPI flash." },
    "U7": { kind: "oscillator", name: "12 MHz oscillator", detail: "Supplies the shared FT2232H and FPGA reference clock." },
    "U2": { kind: "regulator", name: "3.3 V LDO regulator", detail: "Supplies the FPGA IO, flash and peripheral power rail." },
    "U3": { kind: "regulator", name: "1.2 V LDO regulator", detail: "Supplies the FPGA core power rail." },
    "SW1": { kind: "button", name: "User button", detail: "Provides an active-low user input on FPGA pin 10." },
    "D1": { kind: "led", name: "Green power LED", detail: "Indicates that the power rail is powered." },
    "D3": { kind: "led", name: "Blue CDONE LED", detail: "Indicates successful FPGA configuration." },
    "D4": { kind: "led", name: "Green user LED", detail: "Provides an active-low indicator on FPGA pin 37." },
    "D5": { kind: "led", name: "Red user LED", detail: "Provides an active-low indicator on FPGA pin 11." },
    "SW2": { kind: "button", name: "Break-off button 1", detail: "Provides a user input on the detachable PMOD section." },
    "SW3": { kind: "button", name: "Break-off button 2", detail: "Provides a second user input on the detachable PMOD section." },
    "SW4": { kind: "button", name: "Break-off button 3", detail: "Provides a third user input on the detachable PMOD section." },
    "D7": { kind: "led", name: "Green break-off LED", detail: "Provides a user indicator on the detachable PMOD section.", pin: "P2.8 · pin 23" },
    "D6": { kind: "led", name: "Green break-off LED", detail: "Provides a user indicator on the detachable PMOD section.", pin: "P2.1 · pin 27" },
    "D8": { kind: "led", name: "Red break-off LED", detail: "Provides a user indicator on the detachable PMOD section.", pin: "P2.7 · pin 26" },
    "D10": { kind: "led", name: "Green break-off LED", detail: "Provides a user indicator on the detachable PMOD section.", pin: "P2.2 · pin 25" },
    "D9": { kind: "led", name: "Green break-off LED", detail: "Provides a user indicator on the detachable PMOD section.", pin: "P2.3 · pin 21" }
  }),
  mcu: "Lattice iCE40UP5K FPGA, 12 MHz clock", run: "Pinout and wiring only. The iCE40 FPGA pins are not simulated in the circuit.", licence: "CC BY-SA 4.0 (KiCad title block)",
  source: { label: "iCEBreaker repository", url: "https://github.com/icebreaker-fpga/icebreaker" },
  docs: [{ label: "Official PCB design files", url: icePcb.source.url }, { label: "Schematic v1.0e (PDF)", url: "https://github.com/icebreaker-fpga/icebreaker/blob/master/hardware/v1.0e/icebreaker-sch.pdf" }, { label: "Pin constraints (icebreaker.pcf)", url: "https://github.com/icebreaker-fpga/icebreaker-verilog-examples/blob/main/icebreaker/icebreaker.pcf" }],
  note: "Drawn from the published v1.0e PCB (internal title block V1.0d), with Micro-B USB and the detachable PMOD section. Pin IDs and FPGA mappings are retained."
};

// Header names and order are transcribed from each linked esp-dev-kits guide.
// Viewed with the antenna at the left: pin 1 is at the left of both rows,
// except DevKitM's single perimeter-numbered table (P18 faces P17).
const S3_J1 = ["3V3", "3V3", "RST", "4", "5", "6", "7", "15", "16", "17", "18", "8", "3", "46", "9", "10", "11", "12", "13", "14", "5V", "G"];
const S3_J3 = ["G", "TX", "RX", "1", "2", "42", "41", "40", "39", "38", "37", "36", "35", "0", "45", "48", "47", "21", "20", "19", "G", "G"];
const C3_J1 = ["GND", "3V3", "3V3", "IO2", "IO3", "GND", "RST", "GND", "IO0", "IO1", "IO10", "GND", "5V", "5V", "GND"];
const C3_J3 = ["GND", "TX", "RX", "GND", "IO9", "IO8", "GND", "IO7", "IO6", "IO5", "IO4", "GND", "IO18", "IO19", "GND"];
const C6_J1 = ["3V3", "RST", "4", "5", "6", "7", "0", "1", "8", "10", "11", "2", "3", "5V", "G", "NC"];
const C6_J3 = ["G", "TX", "RX", "15", "23", "22", "21", "20", "19", "18", "9", "G", "13", "12", "G", "NC"];
const M_PINS = ["GND", "3V3", "I36", "I37", "I38", "I39", "RST", "I34", "I35", "IO32", "IO33", "IO25", "IO26", "IO27", "IO14", "5V", "GND",
  "IO12", "IO13", "IO15", "IO2", "IO0", "IO4", "IO9", "IO10", "IO5", "IO18", "IO23", "IO19", "IO22", "IO21", "RXD0", "TXD0", "GND"];
const S2_J2 = ["3V3", "IO0", "IO1", "IO2", "IO3", "IO4", "IO5", "IO6", "IO7", "IO8", "IO9", "IO10", "IO11", "IO12", "IO13", "IO14", "IO15", "IO16", "IO17", "5V0", "GND"];
// The guide has a numbering typo at IO34/IO33 (16/17/17); these are
// consecutive physical contacts 15/16/17 in the linked schematic and J3 signal order.
const S2_J3 = ["GND", "RST", "IO46", "IO45", "IO44", "IO43", "IO42", "IO41", "IO40", "IO39", "IO38", "IO37", "IO36", "IO35", "IO34", "IO33", "IO26", "IO21", "IO20", "IO19", "IO18"];
const espPins = (a: string[], b: string[], gap: number, first = "J1"): PinDef[] => [
  ...row(a, 0, gap, (_, i) => `${first}_${i + 1}`), ...row(b, 0, 0, (_, i) => `J3_${i + 1}`)
];
// Guide tables use signal names; the PCB prints GPIO numbers and UART abbreviations.
const espMarking = (signal: string): string => signal.replace(/^IO?(\d+)$/, "$1").replace(/^([RT])XD0$/, "$1X").replace(/^5V0$/, "5V");
const printedPins = (pins: PinDef[]): PinDef[] => pins.map((p) => ({ ...p, label: espMarking(p.label!) }));
const guideRoot = "https://docs.espressif.com/projects/esp-dev-kits/en/latest/";
const espDocs = (guide: string, schematic: string, dimensions: string) => [
  { label: "Official user guide", url: guideRoot + guide }, { label: "Schematic (PDF)", url: "https://dl.espressif.com/dl/schematics/" + schematic },
  { label: "Dimensions / PCB layout (PDF)", url: "https://dl.espressif.com/dl/schematics/" + dimensions }
];
const pinoutOnly = "Pinout and wiring only. This chip is not emulated.";
const espLicence = "Espressif reference design; no explicit hardware licence stated in the user guide.";
// Component locations are schematic approximations, rotated to match the horizontal canvas.
const espStyle = (w: number, gap: number, count: number, module: string, moduleLength: number, dualUsb: boolean, rgb?: string, usbC = false,
  { resetAbove = false, moduleRef = "U4", bridgeRef = "U3", regulatorRef = "U2", powerRail = "3.3 V" } = {}): BoardStyle => ({
  color: "#202326", finish: "matte", outline: rectangularOutline(w, gap + 1), holes: [],
  headers: [[-0.5, -0.5, count, 1], [-0.5, gap - 0.5, count, 1]],
  silk: [{ x: moduleLength + 1.5, y: 2.3, text: rgb ? `RGB@IO${rgb}` : "RST", size: 0.28 }],
  components: [
    { kind: "module", x: 0.15, y: 1.5, w: moduleLength, h: gap - 3, ref: moduleRef, name: module, detail: "Shielded MCU and radio module with a PCB antenna at the left end." },
    { kind: "ic", x: moduleLength + 1, y: 3.4, w: 1.6, h: 1.6, ref: bridgeRef, name: "CP2102N-A02-GQFN28", detail: "Connects the UART programming interface to USB." },
    { kind: "regulator", x: moduleLength + 1, y: 6.1, w: 1.5, h: 1, ref: regulatorRef, name: "SGM2212-3.3XKC3G/TR", detail: "Regulates the 5 V supply to 3.3 V." },
    { kind: "button", x: w - 4.3, y: resetAbove ? gap - 3.1 : 1.5, w: 1.3, h: 1.1, ref: "BOOT", name: "Boot button", detail: "Holds the boot strapping signal low to select firmware download mode." },
    { kind: "button", x: w - 4.3, y: resetAbove ? 1.5 : gap - 3.1, w: 1.3, h: 1.1, ref: "RESET", name: "Reset button", detail: "Pulls the module enable signal low to reset the chip." },
    { kind: "usb", x: w - 2.5, y: dualUsb ? gap - 4 : gap / 2 - 1.5, w: 2.4, h: dualUsb ? 2.5 : 3, ref: "USB-UART", name: usbC ? "USB Type-C (UART)" : "Micro-B USB (UART)", detail: "Supplies 5 V power and connects to the USB-to-UART bridge." },
    ...(dualUsb ? [{ kind: "usb" as const, x: w - 2.5, y: 1.5, w: 2.4, h: 2.5, ref: "USB", name: usbC ? "USB Type-C (native)" : "Micro-B USB (native)", detail: "Connects the chip's native USB interface and supplies power." }] : []),
    { kind: "led", x: moduleLength + 3.1, y: 5.5, w: 0.5, h: 0.3, ref: "D5", name: `${powerRail} power LED`, detail: `Indicates that the ${powerRail} rail is powered.` },
    ...(rgb ? [{ kind: "led" as const, x: moduleLength + 3.1, y: 4.1, w: 0.5, h: 0.5, ref: "RGB", name: "Addressable RGB LED", detail: `Driven by GPIO${rgb}.`, pin: rgb }] : [])
  ]
});
const s3Guide = "esp32s3/esp32-s3-devkitc-1/user_guide_v1.1.html";
const s3Pins = espPins(S3_J1, S3_J3, 9);
export const esp32S3DevKitC1: PartDef & { style: BoardStyle } = {
  type: "esp32-s3-devkitc-1", name: "ESP32-S3-DevKitC-1 v1.1", role: "board", category: "boards", w: 62.74 / 2.54, h: 10, pins: s3Pins,
  groups: [gnds(s3Pins), supplies(s3Pins, "3V3")], style: { ...espStyle(62.74 / 2.54, 9, 22, "ESP32-S3-WROOM-1", 10, true, "38"),
    silk: [{ x: 11.5, y: 2.3, text: "RGB@IO38", size: 0.28 }, { x: 16.5, y: 6.4, text: "ESP32-S3-DevKitC-1", size: 0.3 }] },
  mcu: "ESP32-S3, dual Xtensa LX7, up to 240 MHz", run: pinoutOnly, licence: espLicence,
  source: { label: "Espressif user guide v1.1", url: guideRoot + s3Guide },
  docs: espDocs(s3Guide, "SCH_ESP32-S3-DevKitC-1_V1.1_20220413.pdf", "esp_idf/DXF_ESP32-S3-DevKitC-1_V1.1_20220429.pdf"),
  note: "J1/J3 start at the antenna end; 0.9 in row spacing. v1.1 RGB LED is on GPIO38. GPIO35/36/37 are reserved on octal-memory variants. Component positions are approximate."
};
const c3Guide = "esp32c3/esp32-c3-devkitm-1/user_guide.html";
const c3Pins = printedPins(espPins(C3_J1, C3_J3, 9));
export const esp32C3DevKitM1: PartDef & { style: BoardStyle } = {
  type: "esp32-c3-devkitm-1", name: "ESP32-C3-DevKitM-1", role: "board", category: "boards", w: 38.91 / 2.54, h: 10, pins: c3Pins,
  groups: [gnds(c3Pins), supplies(c3Pins, "3V3"), supplies(c3Pins, "5V")], style: espStyle(38.91 / 2.54, 9, 15, "ESP32-C3-MINI-1", 6.1, false, "8", false, { resetAbove: true, powerRail: "5 V" }),
  mcu: "ESP32-C3, RISC-V, up to 160 MHz", run: pinoutOnly, licence: espLicence,
  source: { label: "Espressif user guide", url: guideRoot + c3Guide },
  docs: espDocs(c3Guide, "SCH_ESP32-C3-DEVKITM-1_V1_20200915A.pdf", "DIMENSION_ESP32-C3-DEVKITM-1_V1_20200915AA.pdf"),
  note: "J3 is above J1 with antenna left; numbered from the antenna end, 0.9 in row spacing. Numeric markings denote GPIOs (guide IO0-IO10, IO18/IO19); TX=GPIO21, RX=GPIO20. RGB LED on GPIO8; GPIO2/8/9 are strapping pins. Component positions are approximate."
};
const c6Guide = "esp32c6/esp32-c6-devkitc-1/user_guide.html";
const c6Pins = espPins(C6_J1, C6_J3, 9);
export const esp32C6DevKitC1: PartDef & { style: BoardStyle } = {
  type: "esp32-c6-devkitc-1", name: "ESP32-C6-DevKitC-1 v1.2", role: "board", category: "boards", w: 51.8 / 2.54, h: 10, pins: c6Pins,
  groups: [gnds(c6Pins)],
  style: { ...espStyle(51.8 / 2.54, 9, 16, "ESP32-C6-WROOM-1", 9, true, "8", true), outline: roundedOutline(51.8 / 2.54, 10, 0.2),
    components: [...espStyle(51.8 / 2.54, 9, 16, "ESP32-C6-WROOM-1", 9, true, "8", true).components!,
      { kind: "jumper", x: 13.2, y: 6.1, w: 1, h: 0.7, ref: "J5", name: "Current measurement jumper", detail: "Remove the shunt and insert an ammeter to measure module supply current." }] },
  mcu: "ESP32-C6, RISC-V, up to 160 MHz", run: pinoutOnly, licence: espLicence,
  source: { label: "Espressif user guide v1.2", url: guideRoot + c6Guide },
  docs: espDocs(c6Guide, "esp32-c6-devkitc-1-schematics_v1.2.pdf", "esp32-c6-devkitc-1-dimensions_v1.2.pdf"),
  note: "J1/J3 numbered from the antenna end; 0.9 in row spacing. Both pin 16 contacts are NC and are not connected. RGB LED on GPIO8. J5 is drawn with its factory shunt fitted. Component positions are approximate."
};
const mGuide = "esp32/esp32-devkitm-1/user_guide.html";
const mPins = printedPins([...row(M_PINS.slice(0, 17), 0, 9, (_, i) => `P${i + 1}`), ...row(M_PINS.slice(17).reverse(), 0, 0, (_, i) => `P${34 - i}`)])
  .map((p) => ({ ...p, label: p.id === "P32" ? "TX" : p.id === "P33" ? "RX" : p.label }));
export const esp32DevKitM1: PartDef & { style: BoardStyle } = {
  type: "esp32-devkitm-1", name: "ESP32-DevKitM-1", role: "board", category: "boards", w: 43.81 / 2.54, h: 10, pins: mPins,
  groups: [gnds(mPins)], style: espStyle(43.81 / 2.54, 9, 17, "ESP32-MINI-1", 7.2, false, undefined, false, { resetAbove: true }),
  mcu: "ESP32, Xtensa LX6, up to 240 MHz", run: pinoutOnly, licence: espLicence,
  source: { label: "Espressif user guide", url: guideRoot + mGuide },
  docs: espDocs(mGuide, "SCH_ESP32-DEVKITM-1_V1_20200910A.pdf", "PCB_ESP32-DevKitM-1_V1_20200910AE.pdf"),
  note: "P1-P34 follow the guide's perimeter numbering; P34 faces P1 in the upper row with antenna left. 0.9 in row spacing. Numeric markings denote GPIOs (guide IO<n>, or I34-I39 for input-only pins). PCB UART markings differ from guide signals: P32 prints TX, guide RXD0=GPIO3; P33 prints RX, guide TXD0=GPIO1. Early boards have a single-core module. Component positions are approximate."
};
const s2Guide = "esp32s2/esp32-s2-saola-1/user_guide_v1.2.html";
const s2Pins = printedPins(espPins(S2_J2, S2_J3, 10, "J2").map((p) => p.label === "5V0" ? { ...p, power: 1 as const } : p))
  .map((p) => ({ ...p, label: p.id === "J3_5" ? "RX" : p.id === "J3_6" ? "TX" : p.label }));
export const esp32S2Saola1: PartDef & { style: BoardStyle } = {
  type: "esp32-s2-saola-1", name: "ESP32-S2-Saola-1 v1.2", role: "board", category: "boards", w: 53.9 / 2.54, h: 27.9 / 2.54, pins: s2Pins,
  groups: [gnds(s2Pins)], style: { ...espStyle(53.9 / 2.54, 10, 21, "ESP32-S2-WROVER", 10, false, "18", false, { resetAbove: true, moduleRef: "U1", bridgeRef: "U4", regulatorRef: "U5" }), outline: rectangularOutline(53.9 / 2.54, 27.9 / 2.54) },
  mcu: "ESP32-S2, Xtensa LX7, up to 240 MHz", run: pinoutOnly, licence: espLicence,
  source: { label: "Espressif user guide v1.2", url: guideRoot + s2Guide },
  docs: espDocs(s2Guide, "ESP32-S2-SAOLA-1_V1.1_schematics.pdf", "ESP32-S2-Saola-1_V1.2_Dimensions.pdf"),
  note: "J3 is above J2 with antenna left; numbered from the antenna end, 1.0 in row spacing. Numeric markings denote GPIOs (guide IO<n>); RX=GPIO44 (IO44), TX=GPIO43 (IO43), 5V=guide 5V0. J3 contacts follow table signal order, correcting the numbering typo against the linked schematic: IO34=15, IO33=16, IO26=17. RGB LED on GPIO18. Component positions are approximate."
};

export const EXTRA_BOARDS = [arduinoNano, arduinoMega, raspberryPico, bluePill, iceBreaker,
  esp32S3DevKitC1, esp32C3DevKitM1, esp32C6DevKitC1, esp32DevKitM1, esp32S2Saola1];
