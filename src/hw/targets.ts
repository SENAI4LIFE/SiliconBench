export type Protocol = "stk500" | "esp-rom" | "micropython" | "uf2" | "stm32" | "quartus" | "ice40" | "serial";

export interface HwTarget {
  key: string;
  name: string;
  protocols: Protocol[];
  baud: number;
  bauds?: number[];
  family?: number;
  espFlash?: boolean;
  limits: string[];
}

const SOURCE = "A board stores compiled machine code; the source code cannot be recovered from it.";
const ESP_LIMITS = ["ESP32 ROM reads use 64-byte blocks. Writing requires known capacity and unprotected flash.", SOURCE];
const ESP_OTHER = ["Use esptool for flash access on this chip.", SOURCE];
const PICO = ["Use picotool for Pico flash readback.", "UF2 files are copied to the RPI-RP2 or RP2350 drive that appears in BOOTSEL mode."];

export const MCU_TARGETS: Record<string, Omit<HwTarget, "key" | "name">> = {
  "arduino-uno-r3": { protocols: ["stk500", "serial"], baud: 115200, limits: ["This tool uses a 30 KiB upload limit for stock ATmega328P bootloaders.", "An ISP programmer can read AVR fuses, lock bits and EEPROM.", SOURCE] },
  "arduino-nano": { protocols: ["stk500", "serial"], baud: 115200, bauds: [115200, 57600], limits: ["Boards with the old bootloader answer at 57600 baud.", "This tool uses a 30 KiB upload limit for stock ATmega328P bootloaders.", "An ISP programmer can read AVR fuses, lock bits and EEPROM.", SOURCE] },
  "arduino-mega-2560": { protocols: ["serial"], baud: 115200, limits: ["The Mega 2560 bootloader speaks STK500 version 2. Use the Arduino IDE or avrdude to upload."] },
  "esp32-devkitc-v4": { protocols: ["esp-rom", "micropython", "serial"], baud: 115200, espFlash: true, limits: ESP_LIMITS },
  "esp32-devkitm-1": { protocols: ["esp-rom", "micropython", "serial"], baud: 115200, espFlash: true, limits: ESP_LIMITS },
  "esp32-s2-saola-1": { protocols: ["esp-rom", "micropython", "serial"], baud: 115200, limits: ESP_OTHER },
  "esp32-s3-devkitc-1": { protocols: ["esp-rom", "micropython", "serial"], baud: 115200, limits: ESP_OTHER },
  "esp32-c3-devkitm-1": { protocols: ["esp-rom", "micropython", "serial"], baud: 115200, limits: ESP_OTHER },
  "esp32-c6-devkitc-1": { protocols: ["esp-rom", "micropython", "serial"], baud: 115200, limits: ESP_OTHER },
  "raspberry-pi-pico": { protocols: ["uf2", "micropython", "serial"], baud: 115200, family: 0xe48bff56, limits: PICO },
  "raspberry-pi-pico-2-w": { protocols: ["uf2", "micropython", "serial"], baud: 115200, family: 0xe48bff59, limits: [...PICO, "Use a Pico SDK or vendor UF2 for RP2350. On A2, partitioned flash can require the E10 workaround.", "Use MicroPython's network module for the CYW43439."] },
  "stm32-blue-pill": { protocols: ["stm32", "serial"], baud: 115200, limits: ["For the Blue Pill, use 3.3 V UART on PA9 (TX) and PA10 (RX). Set BOOT0 to 1 and reset.", "Flash access supports the first 64 KiB of STM32F103C8/CB. Readout protection blocks verification.", SOURCE] },
  icebreaker: { protocols: ["ice40"], baud: 115200, limits: ["Use the local bridge and connect one iCEBreaker at a time.", "A configured FPGA cannot be read back as HDL; the SPI flash holds only the bitstream."] }
};

const FPGA_LIMITS = [
  "USB-Blaster II requires the local bridge and Quartus Programmer.",
  "Use Quartus directly for persistent EPCQ programming (.jic).",
  "A configured FPGA cannot be read back as a bitstream or HDL."
];

export function fpgaTarget(def: { id: string; name: string; vendor?: string; device?: { family: string; part: string } }): HwTarget | null {
  const intel = /cyclone|max ?10|arria|stratix|agilex/i.test(def.device?.family ?? "") || /terasic|intel|altera/i.test(def.vendor ?? "");
  if (!intel) return null;
  return { key: "fpga", name: def.name, protocols: ["quartus", "serial"], baud: 115200, limits: FPGA_LIMITS };
}

export function mcuTarget(partId: string, type: string, name: string): HwTarget | null {
  const t = Object.hasOwn(MCU_TARGETS, type) ? MCU_TARGETS[type] : undefined;
  return t ? { key: `part:${partId}`, name: `${name} (${partId})`, ...t } : null;
}
