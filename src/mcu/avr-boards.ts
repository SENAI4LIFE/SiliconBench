import { adcConfig, eepromConfig, portBConfig, portCConfig, portDConfig, spiConfig, timer0Config, timer1Config, timer2Config, twiConfig, usart0Config } from "avr8js";
import type { ADCConfig, AVREEPROMConfig, AVRPortConfig, AVRTimerConfig, SPIConfig, TWIConfig } from "avr8js";

/** An Arduino board as its sketch sees it: the memories and peripheral registers of the AVR, and the names of the header pins. */
export interface AvrBoard {
  hz: number;
  /** Bytes. */
  flash: number; eeprom: number;
  /** First and last SRAM address. The registers end below the first one. */
  sram: readonly [first: number, last: number];
  ports: Record<string, AVRPortConfig>;
  timers: AVRTimerConfig[];
  /** The first one is the USB serial port. */
  usarts: (typeof usart0Config)[];
  adc: ADCConfig; spi: SPIConfig; twi: TWIConfig; eepromRegisters: AVREEPROMConfig;
  /** Header pin → port and bit. */
  pins: Record<string, [port: string, bit: number]>;
  /** Header pins of the TWI and SPI peripherals. */
  bus: Record<"sda" | "scl" | "sck" | "mosi", string[]>;
}

export const UNO_PINS: Record<string, ["B" | "C" | "D", number]> = (() => {
  const m: Record<string, ["B" | "C" | "D", number]> = {};
  for (let i = 0; i < 8; i++) m[`D${i}`] = ["D", i];
  for (let i = 8; i < 14; i++) m[`D${i}`] = ["B", i - 8];
  for (let i = 0; i < 6; i++) m[`A${i}`] = ["C", i];
  return m;
})();

/** ATmega328P on the UNO R3 and the Nano. */
export const UNO: AvrBoard = {
  hz: 16_000_000, flash: 0x8000, eeprom: 1024, sram: [0x100, 0x8ff],
  ports: { B: portBConfig, C: portCConfig, D: portDConfig },
  timers: [timer0Config, timer1Config, timer2Config], usarts: [usart0Config],
  adc: adcConfig, spi: spiConfig, twi: twiConfig, eepromRegisters: eepromConfig,
  pins: UNO_PINS, bus: { sda: ["A4", "SDA"], scl: ["A5", "SCL"], sck: ["D13"], mosi: ["D11"] }
};

/** Boards with an emulated AVR, by part type. */
export const AVR_BOARDS: ReadonlyMap<string, AvrBoard> = new Map([["arduino-uno-r3", UNO], ["arduino-nano", UNO]]);
