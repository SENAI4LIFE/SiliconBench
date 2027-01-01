import { AVR_BOARDS } from "./avr-boards.ts";
import type { McuBoard } from "./mcu.ts";

/** GP23 to GP25 and GP29 stay on the board. */
export const PICO_GPIO = [...Array(23).keys(), 26, 27, 28];

/** Raspberry Pi Pico. 125 MHz is the clock that the Pico SDK sets; a program can set another one. */
export const PICO: McuBoard = {
  hz: 125_000_000, flash: 0x200000, origin: 0x10000000, volts: 3.3, reset: "RUN", analog: /^(GP2[678]|ADC_VREF|VSYS)$/, thresholds: [0.8, 2],
  pins: Object.fromEntries(PICO_GPIO.map(n => [`GP${n}`, ["GP", n] as const]))
};

/** Boards with an emulated microcontroller, by part type. */
export const MCU_BOARDS: ReadonlyMap<string, McuBoard> = new Map<string, McuBoard>([...AVR_BOARDS, ["raspberry-pi-pico", PICO]]);
