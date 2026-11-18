import type { PartDef, PinDef } from "./catalog.ts";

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
}

export interface BoardStyle { color: string; chip?: [number, number, number, number, string]; usb?: [number, number, number, number]; led?: [number, number]; headers: [number, number, number, number][]; components?: BoardComponent[] }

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
  style: {
    color: "#0f6f8f", headers: [[0.5, 0.5, 15, 1], [0.5, 6.5, 15, 1]],
    components: [
      { kind: "ic", x: 6.4, y: 2.5, w: 2.8, h: 2.8, ref: "U1", name: "ATmega328P", detail: "Runs sketches using its internal flash and a 16 MHz clock." },
      { kind: "usb", x: -0.9, y: 2.5, w: 3, h: 3, ref: "USB", name: "Mini-B USB", detail: "Connects USB power and serial data to the host." },
      // Underside parts are offset into free space in this single-face drawing.
      { kind: "ic", x: 2.5, y: 2.4, w: 3.4, h: 1.5, ref: "U2", name: "FT232RL", detail: "Provides USB-to-UART conversion and the 3.3 V output from the underside." },
      { kind: "regulator", x: 10.4, y: 4.6, w: 2.5, h: 1.3, ref: "U3", name: "LM1117IMPX-5.0 (5 V)", detail: "Regulates VIN to 5 V from the underside of the board." },
      { kind: "crystal", x: 6.8, y: 5.4, w: 2, h: 0.5, ref: "Y1", name: "16 MHz", detail: "Provides the ATmega328P clock reference." },
      { kind: "button", x: 10.4, y: 2.4, w: 2, h: 1.5, ref: "RESET", name: "Reset button", detail: "Restarts the ATmega328P." },
      { kind: "led", x: 3, y: 4.3, w: 0.65, h: 0.35, ref: "PWR", name: "Power LED", detail: "Indicates that the 5 V rail is powered." },
      { kind: "led", x: 4.3, y: 4.3, w: 0.65, h: 0.35, ref: "L", name: "User LED", detail: "Indicates the D13 output state.", pin: "D13" },
      { kind: "led", x: 3, y: 4.85, w: 0.65, h: 0.35, ref: "TX", name: "Transmit LED", detail: "Shows serial transmit activity controlled by the FT232RL." },
      { kind: "led", x: 4.3, y: 4.85, w: 0.65, h: 0.35, ref: "RX", name: "Receive LED", detail: "Shows serial receive activity controlled by the FT232RL." },
      { kind: "connector", x: 13.8, y: 2.5, w: 2, h: 3, ref: "ICSP", name: "2x3 AVR ICSP header", detail: "Exposes SPI and reset for programming the ATmega328P." }
    ]
  },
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
  style: {
    color: "#00878f", headers: [[7.5, 0.5, 10, 1], [18.1, 0.5, 8, 1], [26.5, 0.5, 8, 1], [9.1, 19.5, 8, 1], [18.1, 19.5, 8, 1], [26.5, 19.5, 8, 1], [36.5, 1.5, 2, 18]],
    components: [
      { kind: "ic", x: 18, y: 8, w: 6.3, h: 6.3, ref: "IC3", name: "ATmega2560", detail: "Runs sketches using its internal flash and a 16 MHz clock." },
      { kind: "ic", x: 6, y: 4.5, w: 2.8, h: 2.8, ref: "IC4", name: "ATmega16U2-MU", detail: "Bridges the USB port to the main processor UART." },
      { kind: "usb", x: -1.4, y: 2.5, w: 6.2, h: 4.8, ref: "X2", name: "USB Type-B", detail: "Connects USB power and serial data to the host." },
      { kind: "jack", x: -1, y: 15.2, w: 5.5, h: 3.5, ref: "X1", name: "2.1 mm DC barrel jack", detail: "Accepts an external supply for the VIN power path." },
      { kind: "regulator", x: 2.5, y: 11.5, w: 2.6, h: 1.8, ref: "IC1", name: "5 V LDO regulator", detail: "Regulates the external VIN supply to 5 V." },
      { kind: "regulator", x: 8, y: 15.5, w: 1.2, h: 1.2, ref: "IC6", name: "LP2985-33 (3.3 V)", detail: "Produces the 3.3 V rail from the 5 V supply." },
      { kind: "ic", x: 9.6, y: 12.2, w: 1.2, h: 1.2, ref: "IC7", name: "LMV358", detail: "Controls automatic power selection and buffers the D13 LED." },
      { kind: "crystal", x: 15.3, y: 9, w: 1.8, h: 0.8, ref: "Y1", name: "16 MHz ceramic resonator", detail: "Provides the ATmega2560 clock reference." },
      { kind: "crystal", x: 6, y: 8.1, w: 2.6, h: 1.1, ref: "Y2", name: "16 MHz crystal", detail: "Provides the ATmega16U2 USB interface clock reference." },
      { kind: "button", x: 4.5, y: 0.2, w: 2.2, h: 1.8, ref: "RESET", name: "Reset button", detail: "Restarts the ATmega2560." },
      { kind: "led", x: 10, y: 2.5, w: 0.65, h: 0.35, ref: "L", name: "Yellow user LED", detail: "Indicates the buffered D13 output state.", pin: "D13" },
      { kind: "led", x: 10, y: 4, w: 0.65, h: 0.35, ref: "TX", name: "Yellow transmit LED", detail: "Shows serial transmit activity controlled by the ATmega16U2." },
      { kind: "led", x: 10, y: 5.5, w: 0.65, h: 0.35, ref: "RX", name: "Yellow receive LED", detail: "Shows serial receive activity controlled by the ATmega16U2." },
      { kind: "led", x: 30, y: 3, w: 0.65, h: 0.35, ref: "ON", name: "Green power LED", detail: "Indicates that the 5 V rail is powered." },
      { kind: "connector", x: 29, y: 9, w: 2, h: 3, ref: "ICSP", name: "2x3 AVR ICSP header", detail: "Exposes SPI and reset for programming the ATmega2560." },
      { kind: "connector", x: 5.5, y: 10, w: 3, h: 2, ref: "ICSP1", name: "2x3 USB MCU ICSP header", detail: "Programs the ATmega16U2 USB interface firmware." },
      { kind: "jumper", x: 11.5, y: 7, w: 1, h: 0.5, ref: "RESET-EN", name: "Auto-reset solder jumper", detail: "Enables the USB serial DTR reset path." }
    ]
  },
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
  style: {
    color: "#1f7a3e", headers: [[0.5, 0.5, 20, 1], [0.5, 7.5, 20, 1]],
    components: [
      { kind: "ic", x: 10.8, y: 3.1, w: 2.76, h: 2.76, ref: "U1", name: "RP2040", detail: "Runs user code on two Cortex-M0+ cores in a 7 mm QFN package." },
      { kind: "usb", x: -1.2, y: 3.3, w: 2.8, h: 3, ref: "J1", name: "Micro-B USB", detail: "Connects power and data directly to the RP2040 USB controller." },
      { kind: "ic", x: 7.3, y: 2.3, w: 1.2, h: 0.8, ref: "U3", name: "W25Q16JV", detail: "Stores firmware in 2 MB of external QSPI flash." },
      { kind: "crystal", x: 16, y: 3.2, w: 1.3, h: 1, ref: "X1", name: "12 MHz", detail: "Provides the RP2040 reference clock." },
      { kind: "regulator", x: 4, y: 5.2, w: 1.2, h: 1.2, ref: "U2", name: "RT6150 buck-boost (3.3 V)", detail: "Converts VSYS into the regulated 3.3 V rail." },
      { kind: "inductor", x: 4, y: 6.5, w: 1.2, h: 0.4, ref: "L1", name: "2.2 uH", detail: "Stores energy for the RT6150 buck-boost converter." },
      { kind: "button", x: 3.7, y: 2.4, w: 1.8, h: 1.6, ref: "SW1", name: "BOOTSEL", detail: "Holds flash chip select low to enter the USB bootloader at startup." },
      { kind: "led", x: 1.9, y: 2.4, w: 0.65, h: 0.35, ref: "D2", name: "Green user LED", detail: "Connects to GP25, which is not exposed on the GPIO headers." },
      { kind: "connector", x: 20.5, y: 3, w: 0.8, h: 3, ref: "J2", name: "SWD pads (3-pin)", detail: "Exposes SWCLK, ground and SWDIO on unpopulated debug pads." }
    ]
  },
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
  style: {
    color: "#1d4fd8", headers: [[0.5, 0.5, 20, 1], [0.5, 6.5, 20, 1]],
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
  style: {
    color: "#3b2a6b", headers: [[1.5, 11.5, 6, 2], [10.5, 11.5, 6, 2], [19.5, 11.5, 6, 2]],
    components: [
      { kind: "ic", x: 12, y: 4, w: 2.8, h: 2.8, ref: "U6", name: "iCE40UP5K-SG48", detail: "Implements user logic in the Lattice UltraPlus FPGA." },
      { kind: "usb", x: -1, y: 4.3, w: 3.2, h: 3.5, ref: "J1", name: "USB Type-C", detail: "Connects USB power and data to the FT2232H on revision v1.1a." },
      { kind: "ic", x: 4, y: 3.5, w: 3.9, h: 3.9, ref: "U4", name: "FT2232H", detail: "Provides FPGA programming and a USB UART interface." },
      { kind: "ic", x: 3.5, y: 1.5, w: 1.2, h: 0.8, ref: "U1", name: "93C46B", detail: "Stores the FT2232H USB configuration in serial EEPROM." },
      { kind: "ic", x: 15.7, y: 3.5, w: 2.1, h: 2.5, ref: "U5", name: "W25Q128JV-DTR", detail: "Stores FPGA configuration and user data in 16 MB of QSPI flash." },
      { kind: "ic", x: 15.7, y: 7, w: 2.1, h: 2.5, ref: "U8", name: "LY68L6400", detail: "Provides 8 MB of external QSPI pseudo-static RAM." },
      { kind: "oscillator", x: 9, y: 4.8, w: 1.3, h: 1, ref: "U7", name: "12 MHz oscillator", detail: "Supplies the shared FT2232H and FPGA reference clock." },
      { kind: "regulator", x: 4, y: 8.5, w: 1.2, h: 1.2, ref: "U2", name: "3.3 V LDO regulator", detail: "Supplies the FPGA IO, flash and peripheral power rail." },
      { kind: "regulator", x: 10, y: 7.5, w: 1.2, h: 1.2, ref: "U3", name: "1.2 V LDO regulator", detail: "Supplies the FPGA core power rail." },
      { kind: "button", x: 12.2, y: 8, w: 1.6, h: 1.2, ref: "SW1", name: "User button", detail: "Provides an active-low user input on FPGA pin 10." },
      { kind: "button", x: 18.5, y: 1, w: 1.6, h: 1.2, ref: "SW5", name: "CRESET button", detail: "Pulls CRESET low to restart FPGA configuration." },
      { kind: "led", x: 1, y: 1.5, w: 0.65, h: 0.35, ref: "D1", name: "Green power LED", detail: "Indicates that the 3.3 V rail is powered." },
      { kind: "led", x: 18.7, y: 3.3, w: 0.65, h: 0.35, ref: "D3", name: "Blue CDONE LED", detail: "Indicates successful FPGA configuration." },
      { kind: "led", x: 12, y: 1.8, w: 0.65, h: 0.35, ref: "D4", name: "Green user LED", detail: "Provides an active-low indicator on FPGA pin 37." },
      { kind: "led", x: 13.8, y: 1.8, w: 0.65, h: 0.35, ref: "D5", name: "Red user LED", detail: "Provides an active-low indicator on FPGA pin 11." },
      { kind: "led", x: 18.7, y: 5, w: 0.8, h: 0.8, ref: "D2", name: "FM-B2020RGBA-HG RGB LED", detail: "Connects to the dedicated FPGA RGB current-driver outputs." },
      // PMOD mating bodies sit above the separately drawn header contact strips.
      { kind: "connector", x: 1.5, y: 9.9, w: 6, h: 1, ref: "P1A", name: "12-pin PMOD", detail: "Exposes eight FPGA signals with 3.3 V and ground contacts." },
      { kind: "connector", x: 10.5, y: 9.9, w: 6, h: 1, ref: "P1B", name: "12-pin PMOD", detail: "Exposes a second group of eight FPGA signals and power." },
      { kind: "connector", x: 19.5, y: 9.9, w: 6, h: 1, ref: "P2", name: "12-pin PMOD", detail: "Connects eight FPGA signals to the detachable LED and button section." },
      { kind: "button", x: 21, y: 3, w: 1.6, h: 1.2, ref: "SW2", name: "Break-off button 1", detail: "Provides a user input on the detachable PMOD section." },
      { kind: "button", x: 21, y: 5, w: 1.6, h: 1.2, ref: "SW3", name: "Break-off button 2", detail: "Provides a second user input on the detachable PMOD section." },
      { kind: "button", x: 21, y: 7, w: 1.6, h: 1.2, ref: "SW4", name: "Break-off button 3", detail: "Provides a third user input on the detachable PMOD section." },
      { kind: "led", x: 24, y: 3, w: 0.65, h: 0.35, ref: "D7", name: "Green break-off LED", detail: "Provides a user indicator on the detachable PMOD section.", pin: "P2.8 · pin 23" },
      { kind: "led", x: 23, y: 5, w: 0.65, h: 0.35, ref: "D6", name: "Green break-off LED", detail: "Provides a user indicator on the detachable PMOD section.", pin: "P2.1 · pin 27" },
      { kind: "led", x: 24, y: 5, w: 0.65, h: 0.35, ref: "D8", name: "Red break-off LED", detail: "Provides a user indicator on the detachable PMOD section.", pin: "P2.7 · pin 26" },
      { kind: "led", x: 25, y: 5, w: 0.65, h: 0.35, ref: "D10", name: "Green break-off LED", detail: "Provides a user indicator on the detachable PMOD section.", pin: "P2.2 · pin 25" },
      { kind: "led", x: 24, y: 7, w: 0.65, h: 0.35, ref: "D9", name: "Green break-off LED", detail: "Provides a user indicator on the detachable PMOD section.", pin: "P2.3 · pin 21" }
    ]
  },
  mcu: "Lattice iCE40UP5K FPGA, 12 MHz clock", run: "Pinout and wiring only. The iCE40 FPGA pins are not simulated in the circuit.", licence: "Open hardware; design files on GitHub (no licence file in the repository)",
  source: { label: "iCEBreaker repository", url: "https://github.com/icebreaker-fpga/icebreaker" },
  docs: [{ label: "Schematic v1.1a (PDF)", url: "https://github.com/icebreaker-fpga/icebreaker/blob/master/hardware/v1.1a/icebreaker-sch.pdf" }, { label: "Pin constraints (icebreaker.pcf)", url: "https://github.com/icebreaker-fpga/icebreaker-verilog-examples/blob/main/icebreaker/icebreaker.pcf" }],
  note: "Each PMOD label shows its FPGA package pin from icebreaker.pcf. Pins 5 and 11 are GND, 6 and 12 are 3.3 V. Connector positions are approximate."
};

export const EXTRA_BOARDS = [arduinoNano, arduinoMega, raspberryPico, bluePill, iceBreaker];
