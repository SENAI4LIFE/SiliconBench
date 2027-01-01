import { ADCMuxInputType, ADCReference, adcConfig, eepromConfig, portAConfig, portBConfig, portCConfig, portDConfig, portEConfig, portFConfig, portGConfig, portHConfig, portJConfig, portKConfig, portLConfig, spiConfig, timer0Config, timer1Config, timer2Config, twiConfig, usart0Config } from "avr8js";
import type { McuBoard } from "./mcu.ts";
import type { ADCConfig, ADCMuxConfiguration, AVREEPROMConfig, AVRExternalInterrupt, AVRPinChangeInterrupt, AVRPortConfig, AVRTimerConfig, SPIConfig, TWIConfig } from "avr8js";

/** An Arduino board as its sketch sees it: the memories and peripheral registers of the AVR, and the names of the header pins. */
export interface AvrBoard extends McuBoard {
  /** Bytes. */
  eeprom: number;
  /** First and last SRAM address. The registers end below the first one. */
  sram: readonly [first: number, last: number];
  ports: Record<string, AVRPortConfig>;
  timers: AVRTimerConfig[];
  /** The first one is the USB serial port. */
  usarts: (typeof usart0Config)[];
  adc: ADCConfig; spi: SPIConfig; twi: TWIConfig; eepromRegisters: AVREEPROMConfig;
  /** Header pins of the TWI and SPI peripherals. */
  bus: Record<"sda" | "scl" | "sck" | "mosi", string[]>;
  /** Register bits that enable hardware which is not emulated. */
  refused?: { register: number; mask: number; feature: string }[];
}

export const UNO_PINS: Record<string, ["B" | "C" | "D", number]> = (() => {
  const m: Record<string, ["B" | "C" | "D", number]> = {};
  for (let i = 0; i < 8; i++) m[`D${i}`] = ["D", i];
  for (let i = 8; i < 14; i++) m[`D${i}`] = ["B", i - 8];
  for (let i = 0; i < 6; i++) m[`A${i}`] = ["C", i];
  return m;
})();

/** What the Arduino boards have in common. */
const ARDUINO = { hz: 16_000_000, origin: 0, volts: 5, reset: "RESET", analog: /^A(\d+|REF)$/ };

/** ATmega328P on the UNO R3 and the Nano. */
export const UNO: AvrBoard = {
  ...ARDUINO, flash: 0x8000, eeprom: 1024, sram: [0x100, 0x8ff],
  ports: { B: portBConfig, C: portCConfig, D: portDConfig },
  timers: [timer0Config, timer1Config, timer2Config], usarts: [usart0Config],
  adc: adcConfig, spi: spiConfig, twi: twiConfig, eepromRegisters: eepromConfig,
  pins: UNO_PINS, bus: { sda: ["A4", "SDA"], scl: ["A5", "SCL"], sck: ["D13"], mosi: ["D11"] }
};

// ATmega640/1280/1281/2560/2561 datasheet: register summary, interrupt vectors, alternate port functions and ADC channel table.
const INT = (n: number): AVRExternalInterrupt => ({ EICR: n < 4 ? 0x69 : 0x6a, EIMSK: 0x3d, EIFR: 0x3c, index: n, iscOffset: 2 * (n % 4), interrupt: 0x02 + 2 * n });
const PCINT = (group: number, mask = 0xff, offset = 0): AVRPinChangeInterrupt => ({ PCIE: group, PCICR: 0x68, PCIFR: 0x3b, PCMSK: 0x6b + group, pinChangeInterrupt: 0x12 + 2 * group, mask, offset });
/** Timers 1, 3, 4 and 5 differ in the register base, the first vector, the port with OCnA, OCnB and OCnC on adjacent pins, and the clock pin. */
const timer16 = (base: number, TIFR: number, TIMSK: number, vector: number, port: AVRPortConfig, first: number, clock: AVRPortConfig, clockPin: number): AVRTimerConfig => ({
  ...timer1Config, TIFR, TIMSK, TCCRA: base, TCCRB: base + 1, TCCRC: base + 2, TCNT: base + 4, ICR: base + 6, OCRA: base + 8, OCRB: base + 10, OCRC: base + 12, OCFC: 8, OCIEC: 8,
  captureInterrupt: vector, compAInterrupt: vector + 2, compBInterrupt: vector + 4, compCInterrupt: vector + 6, ovfInterrupt: vector + 8,
  compPortA: port.PORT, compPinA: first, compPortB: port.PORT, compPinB: first + 1, compPortC: port.PORT, compPinC: first + 2, externalClockPort: clock.PORT, externalClockPin: clockPin
});
const usart = (base: number, vector: number): typeof usart0Config => ({
  rxCompleteInterrupt: vector, dataRegisterEmptyInterrupt: vector + 2, txCompleteInterrupt: vector + 4, UCSRA: base, UCSRB: base + 1, UCSRC: base + 2, UBRRL: base + 4, UBRRH: base + 5, UDR: base + 6
});
const MEGA_CHANNELS: ADCMuxConfiguration = { 0x1e: { type: ADCMuxInputType.Constant, voltage: 1.1 }, 0x1f: { type: ADCMuxInputType.Constant, voltage: 0 } };
for (const [mux5, channel] of [[0, 0], [0x20, 8]]) {
  for (let i = 0; i < 8; i++) MEGA_CHANNELS[mux5 + i] = { type: ADCMuxInputType.SingleEnded, channel: channel + i };
  // The emulator refuses differential conversions, so their channels and gain do not matter.
  for (let i = 8; i < 0x1e; i++) MEGA_CHANNELS[mux5 + i] = { type: ADCMuxInputType.Differential, positiveChannel: channel, negativeChannel: channel, gain: 1 };
}
/** Port bits of D0 to D53 and of A0 to A15, as in the Arduino AVR core (variants/mega). */
const MEGA_BITS = ("E0 E1 E4 E5 G5 E3 H3 H4 H5 H6 B4 B5 B6 B7 J1 J0 H1 H0 D3 D2 D1 D0 A0 A1 A2 A3 A4 A5 A6 A7 C7 C6 C5 C4 C3 C2 C1 C0 D7 G2 G1 G0 L7 L6 L5 L4 L3 L2 L1 L0 B3 B2 B1 B0 "
  + "F0 F1 F2 F3 F4 F5 F6 F7 K0 K1 K2 K3 K4 K5 K6 K7").split(" ");

/** ATmega2560 on the Mega 2560 Rev3. */
export const MEGA: AvrBoard = {
  ...ARDUINO, flash: 0x40000, eeprom: 4096, sram: [0x200, 0x21ff],
  ports: {
    A: portAConfig,
    B: { ...portBConfig, pinChange: PCINT(0) },
    C: { ...portCConfig, pinChange: undefined },
    D: { ...portDConfig, pinChange: undefined, externalInterrupts: [INT(0), INT(1), INT(2), INT(3)] },
    E: { ...portEConfig, pinChange: PCINT(1, 0x01), externalInterrupts: [null, null, null, null, INT(4), INT(5), INT(6), INT(7)] },
    F: portFConfig, G: portGConfig, H: portHConfig,
    J: { ...portJConfig, pinChange: PCINT(1, 0x7f, 1) },
    K: { ...portKConfig, pinChange: PCINT(2) },
    L: portLConfig
  },
  timers: [
    { ...timer0Config, compAInterrupt: 0x2a, compBInterrupt: 0x2c, ovfInterrupt: 0x2e, compPortA: portBConfig.PORT, compPinA: 7, compPortB: portGConfig.PORT, compPinB: 5, externalClockPin: 7 },
    timer16(0x80, 0x36, 0x6f, 0x20, portBConfig, 5, portDConfig, 6),
    { ...timer2Config, compAInterrupt: 0x1a, compBInterrupt: 0x1c, ovfInterrupt: 0x1e, compPortA: portBConfig.PORT, compPinA: 4, compPortB: portHConfig.PORT, compPinB: 6 },
    timer16(0x90, 0x38, 0x71, 0x3e, portEConfig, 3, portEConfig, 6),
    timer16(0xa0, 0x39, 0x72, 0x52, portHConfig, 3, portHConfig, 7),
    timer16(0x120, 0x3a, 0x73, 0x5c, portLConfig, 3, portLConfig, 2)
  ],
  usarts: [usart(0xc0, 0x32), usart(0xc8, 0x48), usart(0xd0, 0x66), usart(0x130, 0x6c)],
  adc: { ...adcConfig, adcInterrupt: 0x3a, numChannels: 16, muxInputMask: 0x3f, muxChannels: MEGA_CHANNELS, adcReferences: [ADCReference.AREF, ADCReference.AVCC, ADCReference.Internal1V1, ADCReference.Internal2V56] },
  spi: { ...spiConfig, spiInterrupt: 0x30 }, twi: { ...twiConfig, twiInterrupt: 0x4e }, eepromRegisters: { ...eepromConfig, eepromReadyInterrupt: 0x3c },
  pins: Object.fromEntries(MEGA_BITS.map((bit, i) => [i < 54 ? `D${i}` : `A${i - 54}`, [bit[0], Number(bit[1])]])),
  bus: { sda: ["D20", "SDA"], scl: ["D21", "SCL"], sck: ["D52"], mosi: ["D51"] },
  refused: [{ register: 0x74, mask: 0x80, feature: "external memory interface" }] // SRE in XMCRA
};

/** Boards with an emulated AVR, by part type. */
export const AVR_BOARDS: ReadonlyMap<string, AvrBoard> = new Map([["arduino-uno-r3", UNO], ["arduino-nano", UNO], ["arduino-mega-2560", MEGA]]);
/** Model files compile to ATmega328P firmware. */
export const runsModels = (type: string) => AVR_BOARDS.get(type) === UNO;
