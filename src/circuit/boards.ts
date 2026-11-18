import type { PartDef, PinDef } from "./catalog.ts";

export interface BoardStyle { color: string; chip?: [number, number, number, number, string]; usb?: [number, number, number, number]; led?: [number, number]; headers: [number, number, number, number][] }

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
  type: "arduino-nano", name: "Arduino Nano", category: "boards", role: "avr", w: 17, h: 8, pins: nanoPins,
  groups: [gnds(nanoPins), supplies(nanoPins, "RESET")],
  style: { color: "#0f6f8f", chip: [5.5, 2.6, 4, 2.8, "ATmega328P"], usb: [-0.9, 2.8, 2.4, 2.4], led: [12, 3.4], headers: [[0.5, 0.5, 15, 1], [0.5, 6.5, 15, 1]] },
  mcu: "ATmega328P, 16 MHz", run: "Runs compiled sketches (.hex) in avr8js.", licence: "Creative Commons BY-SA (Arduino reference design; the version is on the schematic)",
  source: { label: "Arduino Nano documentation", url: "https://docs.arduino.cc/hardware/nano/" },
  docs: [{ label: "Schematic (PDF)", url: "https://docs.arduino.cc/resources/schematics/A000005-schematics.pdf" }, { label: "Documentation", url: "https://docs.arduino.cc/hardware/nano/" }],
  note: "Pin numbers follow the Arduino documentation. The D13 LED is on the board. Drawing positions are approximate."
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
  megaPins.push({ id: r === 0 ? "5V_a" : r === 17 ? "GND_a" : a, label: a, x: 37, y: r + 2, power: powerOf(a) }, { id: r === 0 ? "5V_b" : r === 17 ? "GND_b" : b, label: b, x: 38, y: r + 2, power: powerOf(b) });
}
export const arduinoMega: PartDef & { style: BoardStyle } = {
  type: "arduino-mega-2560", name: "Arduino Mega 2560 Rev3", category: "boards", role: "board", w: 40, h: 21, pins: megaPins,
  groups: [gnds(megaPins), ["SDA", "D20"], ["SCL", "D21"], ["5V_p", "5V_a", "5V_b", "IOREF"]],
  style: { color: "#00878f", chip: [16, 8.5, 6, 6, "ATmega2560"], usb: [-1.4, 2.5, 4.6, 4.6], headers: [[7.5, 0.5, 10, 1], [18.1, 0.5, 8, 1], [26.5, 0.5, 8, 1], [9.1, 19.5, 8, 1], [18.1, 19.5, 8, 1], [26.5, 19.5, 8, 1], [36.5, 1.5, 2, 18]] },
  mcu: "ATmega2560, 16 MHz", run: "Pinout and wiring only. The ATmega2560 is not emulated yet.", licence: "Creative Commons BY-SA (Arduino reference design; the version is on the schematic)",
  source: { label: "Arduino Mega 2560 Rev3 documentation", url: "https://docs.arduino.cc/hardware/mega-2560/" },
  docs: [{ label: "Schematic (PDF)", url: "https://docs.arduino.cc/resources/schematics/A000067-schematics.pdf" }, { label: "Documentation", url: "https://docs.arduino.cc/hardware/mega-2560/" }],
  note: "Header order from the Arduino documentation; SDA/SCL beside AREF are the same signals as D20/D21. Drawing positions are approximate."
};

// Raspberry Pi Pico: pins 1-20 down one side, 21-40 up the other (pin 40 opposite pin 1).
const PICO_A = ["GP0", "GP1", "GND", "GP2", "GP3", "GP4", "GP5", "GND", "GP6", "GP7", "GP8", "GP9", "GND", "GP10", "GP11", "GP12", "GP13", "GND", "GP14", "GP15"];
const PICO_B = ["GP16", "GP17", "GND", "GP18", "GP19", "GP20", "GP21", "GND", "GP22", "RUN", "GP26", "GP27", "AGND", "GP28", "ADC_VREF", "3V3(OUT)", "3V3_EN", "GND", "VSYS", "VBUS"];
const picoPins = [...row(PICO_A, 1, 1, (n, i) => `P${i + 1}`), ...row([...PICO_B].reverse(), 1, 8, (n, i) => `P${40 - i}`)];
export const raspberryPico: PartDef & { style: BoardStyle } = {
  type: "raspberry-pi-pico", name: "Raspberry Pi Pico", category: "boards", role: "board", w: 22, h: 10, pins: picoPins,
  groups: [gnds(picoPins)],
  style: { color: "#1f7a3e", chip: [8, 3, 4, 4, "RP2040"], usb: [-1.2, 3.4, 2.6, 2.2], headers: [[0.5, 0.5, 20, 1], [0.5, 7.5, 20, 1]] },
  mcu: "RP2040, dual Cortex-M0+, 133 MHz", run: "Pinout and wiring only. The RP2040 is not emulated yet.", licence: "Design files published by Raspberry Pi Ltd (see the datasheet for terms)",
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
  style: { color: "#1d4fd8", chip: [8, 2.4, 4, 3.2, "STM32F103"], usb: [20.4, 2.8, 2.4, 2.4], headers: [[0.5, 0.5, 20, 1], [0.5, 6.5, 20, 1]] },
  mcu: "STM32F103C8, Cortex-M3, 72 MHz", run: "Pinout and wiring only. The STM32 is not emulated yet.", licence: "Community clone design with no published licence; pinout reference from STM32-base",
  source: { label: "STM32-base: Blue Pill", url: "https://stm32-base.org/boards/STM32F103C8T6-Blue-Pill" },
  docs: [{ label: "Board reference", url: "https://stm32-base.org/boards/STM32F103C8T6-Blue-Pill" }],
  note: "Header pins are numbered from the same end, as on STM32-base. The LED is on PC13. Clones differ; check your board."
};

// iCEBreaker v1.1a: PMOD connectors with FPGA package pins from icebreaker.pcf.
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
  type: "icebreaker", name: "iCEBreaker v1.1a (iCE40UP5K)", category: "boards", role: "board", w: 28, h: 15, pins: iceboxPins,
  groups: [gnds(iceboxPins), iceboxPins.filter((p) => p.label === "3V3").map((p) => p.id)],
  style: { color: "#3b2a6b", chip: [11, 4, 5, 5, "iCE40UP5K"], usb: [-1, 4.5, 2.6, 2.2], headers: [[1.5, 11.5, 6, 2], [10.5, 11.5, 6, 2], [19.5, 11.5, 6, 2]] },
  mcu: "Lattice iCE40UP5K FPGA, 12 MHz clock", run: "Pinout and wiring only. The iCE40 FPGA pins are not simulated in the circuit.", licence: "Open hardware; design files on GitHub (no licence file in the repository)",
  source: { label: "iCEBreaker repository", url: "https://github.com/icebreaker-fpga/icebreaker" },
  docs: [{ label: "Schematic v1.1a (PDF)", url: "https://github.com/icebreaker-fpga/icebreaker/blob/master/hardware/v1.1a/icebreaker-sch.pdf" }, { label: "Pin constraints (icebreaker.pcf)", url: "https://github.com/icebreaker-fpga/icebreaker-verilog-examples/blob/main/icebreaker/icebreaker.pcf" }],
  note: "Each PMOD label shows its FPGA package pin from icebreaker.pcf. Pins 5 and 11 are GND, 6 and 12 are 3.3 V. Connector positions are approximate."
};

export const EXTRA_BOARDS = [arduinoNano, arduinoMega, raspberryPico, bluePill, iceBreaker];
