/* SSD1306 4-wire SPI test firmware for SiliconBench (ATmega328P or ATmega2560, 16 MHz).
 * Wiring (Adafruit_SSD1306 hardware-SPI example): D13 SCK -> D0, D11 MOSI -> D1, D10 -> CS, D9 -> DC, D8 -> RES.
 * On the Mega: D52 SCK -> D0, D51 MOSI -> D1, D53 -> CS, D10 -> DC, D11 -> RES.
 * Default build: SPI peripheral, mode 0, MSB first, fosc/2 (8 MHz, below the SSD1306 10 MHz limit).
 * -DSOFT: shiftOut-style bit-banged SPI on the same pins.
 * Draws column 0 and row 0 lit, like oled.c. Pulses RES# low for 10 us first (SSD1306 datasheet 8.9: >= 3 us).
 * Build: avr-gcc -mmcu=atmega328p -Os -DF_CPU=16000000UL [-DSOFT] spi.c -o spi.elf && avr-objcopy -O ihex spi.elf spi.hex
 *        mega-spi.hex uses -mmcu=atmega2560. */
#include <avr/io.h>
#include <util/delay.h>
#include <stdint.h>

#ifdef __AVR_ATmega2560__
#define CS _BV(0)
#define DC _BV(4)
#define RES _BV(5)
#define MOSI _BV(2)
#define SCK _BV(1)
#else
#define CS _BV(2)
#define DC _BV(1)
#define RES _BV(0)
#define MOSI _BV(3)
#define SCK _BV(5)
#endif

#ifdef SOFT
static void put(uint8_t v) { for (uint8_t i = 0; i < 8; i++, v <<= 1) { if (v & 0x80) PORTB |= MOSI; else PORTB &= ~MOSI; PORTB |= SCK; PORTB &= ~SCK; } }
static void init(void) {}
#else
static void put(uint8_t v) { SPDR = v; while (!(SPSR & _BV(SPIF))); }
static void init(void) { SPCR = _BV(SPE) | _BV(MSTR); SPSR = _BV(SPI2X); }
#endif

static const uint8_t setup[] = { 0xAE, 0xD5, 0x80, 0xA8, 0x3F, 0xD3, 0x00, 0x40, 0x8D, 0x14, 0x20, 0x00, 0xA1, 0xC8, 0xDA, 0x12, 0x81, 0xCF, 0xA4, 0xA6, 0x21, 0x00, 0x7F, 0x22, 0x00, 0x07, 0xAF };

int main(void) {
  DDRB |= CS | DC | RES | MOSI | SCK;
  PORTB |= CS | RES;
  init();
  _delay_ms(1);
  PORTB &= ~RES; _delay_us(10); PORTB |= RES;
  PORTB &= ~(CS | DC);
  for (uint8_t i = 0; i < sizeof setup; i++) put(setup[i]);
  PORTB |= DC;
  for (uint16_t i = 0; i < 1024; i++) put((i & 127) == 0 ? 0xFF : i < 128 ? 0x01 : 0x00);
  PORTB |= CS;
  for (;;) {}
}
