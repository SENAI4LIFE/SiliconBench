export type Protocol = "stk500" | "esp-rom" | "micropython" | "uf2" | "stm32" | "quartus" | "ice40" | "serial";

export interface HwTarget {
  key: string;
  name: string;
  protocols: Protocol[];
  baud: number;
  bauds?: number[];
  family?: number;
  usb?: { usbVendorId: number }[];
  /** Plain statements of what the board's protocols cannot do. */
  limits: string[];
}

const FTDI = 0x0403, WCH = 0x1a86, SILABS = 0x10c4, ARDUINO = 0x2341, RPI = 0x2e8a, ESPRESSIF = 0x303a;
const SOURCE = "A board stores compiled machine code; the source code cannot be recovered from it.";
const ESP_LIMITS = ["Flash reads use the boot ROM's 64-byte READ_FLASH_SLOW command (about 4 KB/s); esptool's stub is faster.", SOURCE];
const ESP_OTHER = ["Chip identification and MicroPython work; flash reading and writing are offered for the classic ESP32 only. Use esptool for this chip's flash.", SOURCE];
const PICO = ["Reading compiled C firmware back needs picotool over the boot ROM's USB interface, which is not offered here.", "UF2 files are copied to the RPI-RP2 or RP2350 drive that appears in BOOTSEL mode."];

export const MCU_TARGETS: Record<string, Omit<HwTarget, "key" | "name">> = {
  "arduino-uno-r3": { protocols: ["stk500", "serial"], baud: 115200, usb: [{ usbVendorId: ARDUINO }, { usbVendorId: WCH }, { usbVendorId: FTDI }], limits: ["Optiboot cannot read fuses, lock bits or EEPROM; an ISP programmer can.", SOURCE] },
  "arduino-nano": { protocols: ["stk500", "serial"], baud: 115200, bauds: [115200, 57600], usb: [{ usbVendorId: FTDI }, { usbVendorId: WCH }], limits: ["Boards with the old bootloader answer at 57600 baud.", "The bootloader cannot read fuses, lock bits or EEPROM; an ISP programmer can.", SOURCE] },
  "arduino-mega-2560": { protocols: ["serial"], baud: 115200, usb: [{ usbVendorId: ARDUINO }, { usbVendorId: WCH }], limits: ["The Mega 2560 bootloader speaks STK500 version 2, which is not supported yet; use the Arduino IDE or avrdude to upload."] },
  "esp32-devkitc-v4": { protocols: ["esp-rom", "micropython", "serial"], baud: 115200, usb: [{ usbVendorId: SILABS }, { usbVendorId: WCH }, { usbVendorId: FTDI }], limits: ESP_LIMITS },
  "esp32-devkitm-1": { protocols: ["esp-rom", "micropython", "serial"], baud: 115200, usb: [{ usbVendorId: SILABS }, { usbVendorId: WCH }], limits: ESP_LIMITS },
  "esp32-s2-saola-1": { protocols: ["esp-rom", "micropython", "serial"], baud: 115200, usb: [{ usbVendorId: SILABS }, { usbVendorId: ESPRESSIF }], limits: ESP_OTHER },
  "esp32-s3-devkitc-1": { protocols: ["esp-rom", "micropython", "serial"], baud: 115200, usb: [{ usbVendorId: SILABS }, { usbVendorId: ESPRESSIF }, { usbVendorId: WCH }], limits: ESP_OTHER },
  "esp32-c3-devkitm-1": { protocols: ["esp-rom", "micropython", "serial"], baud: 115200, usb: [{ usbVendorId: SILABS }, { usbVendorId: ESPRESSIF }], limits: ESP_OTHER },
  "esp32-c6-devkitc-1": { protocols: ["esp-rom", "micropython", "serial"], baud: 115200, usb: [{ usbVendorId: SILABS }, { usbVendorId: ESPRESSIF }, { usbVendorId: WCH }], limits: ESP_OTHER },
  "raspberry-pi-pico": { protocols: ["uf2", "micropython", "serial"], baud: 115200, family: 0xe48bff56, usb: [{ usbVendorId: RPI }], limits: PICO },
  "raspberry-pi-pico-2-w": { protocols: ["uf2", "micropython", "serial"], baud: 115200, family: 0xe48bff59, usb: [{ usbVendorId: RPI }], limits: [...PICO, "The CYW43439 Wi-Fi and Bluetooth chip is not reachable from the boot ROM; MicroPython's network module can use it."] },
  "stm32-blue-pill": { protocols: ["stm32", "serial"], baud: 115200, limits: ["The Blue Pill has no USB-serial bridge: connect a 3.3 V USB-UART adapter to PA9 (TX) and PA10 (RX), set BOOT0 to 1 and press RESET.", "Readout protection (RDP level 1) blocks reading; removing it erases the flash.", SOURCE] },
  icebreaker: { protocols: ["ice40"], baud: 115200, limits: ["The FT2232H programmer is driven through the local bridge with iceprog or openFPGALoader.", "A configured FPGA cannot be read back as HDL; the SPI flash holds only the bitstream."] }
};

const FPGA_LIMITS = [
  "Browsers cannot drive the USB-Blaster II: programming goes through the local bridge and the Quartus Programmer installed on this computer.",
  "Programming a .sof configures the FPGA's SRAM and is lost at power-off. Permanent EPCQ flash programming (.jic) is not offered here; use the Quartus Programmer.",
  "A configured FPGA cannot be read back as a bitstream or HDL."
];

export function fpgaTarget(def: { id: string; name: string; vendor?: string; device?: { family: string; part: string } }): HwTarget | null {
  const intel = /cyclone|max ?10|arria|stratix|agilex/i.test(def.device?.family ?? "") || /terasic|intel|altera/i.test(def.vendor ?? "");
  if (!intel) return null;
  return { key: "fpga", name: def.name, protocols: ["quartus", "serial"], baud: 115200, usb: [{ usbVendorId: FTDI }], limits: FPGA_LIMITS };
}

export function mcuTarget(partId: string, type: string, name: string): HwTarget | null {
  const t = MCU_TARGETS[type];
  return t ? { key: `part:${partId}`, name: `${name} (${partId})`, ...t } : null;
}
