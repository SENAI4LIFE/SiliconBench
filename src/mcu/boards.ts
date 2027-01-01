import { AVR_BOARDS } from "./avr-boards.ts";
import type { McuBoard } from "./mcu.ts";

/** Boards with an emulated microcontroller, by part type. */
export const MCU_BOARDS: ReadonlyMap<string, McuBoard> = AVR_BOARDS;
