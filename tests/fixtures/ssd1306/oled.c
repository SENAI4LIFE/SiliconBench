/* SSD1306 test firmware for SiliconBench (ATmega328P or ATmega2560, 16 MHz).
 * TWI build: Wire-style hardware I2C on A4/A5 of the UNO, D20/D21 of the Mega. -DSOFT: bit-banged open-drain I2C on
 * D2 (SDA) / D3 (SCL) of the UNO, D47/D46 of the Mega.
 * Draws a frame: column 0 fully lit and row 0 fully lit, everything else dark.
 * Build: avr-gcc -mmcu=atmega328p -Os -DF_CPU=16000000UL [-DSOFT] oled.c -o oled.elf && avr-objcopy -O ihex oled.elf oled.hex
 *        The mega-*.hex files use -mmcu=atmega2560. */
#include <avr/io.h>
#include <util/delay.h>
#include <stdint.h>

#ifdef SOFT
#ifdef __AVR_ATmega2560__
#define PORT PORTL
#define DDR  DDRL
#else
#define PORT PORTD
#define DDR  DDRD
#endif
#define SDA_LOW()  (DDR |= _BV(2))
#define SDA_REL()  (DDR &= ~_BV(2))
#define SCL_LOW()  (DDR |= _BV(3))
#define SCL_REL()  (DDR &= ~_BV(3))
static void bit(uint8_t b) { if (b) SDA_REL(); else SDA_LOW(); _delay_us(2); SCL_REL(); _delay_us(2); SCL_LOW(); _delay_us(2); }
static void start(void) { SDA_REL(); SCL_REL(); _delay_us(2); SDA_LOW(); _delay_us(2); SCL_LOW(); }
static void stop(void) { SDA_LOW(); _delay_us(2); SCL_REL(); _delay_us(2); SDA_REL(); _delay_us(2); }
static void put(uint8_t v) { for (uint8_t i = 0; i < 8; i++, v <<= 1) bit(v & 0x80); bit(1); /* ack slot released */ }
static void init(void) { PORT &= ~(_BV(2) | _BV(3)); SDA_REL(); SCL_REL(); }
#else
static void wait(void) { while (!(TWCR & _BV(TWINT))); }
static void start(void) { TWCR = _BV(TWINT) | _BV(TWSTA) | _BV(TWEN); wait(); }
static void stop(void) { TWCR = _BV(TWINT) | _BV(TWSTO) | _BV(TWEN); }
static void put(uint8_t v) { TWDR = v; TWCR = _BV(TWINT) | _BV(TWEN); wait(); }
static void init(void) { TWSR = 0; TWBR = 12; /* 400 kHz */ }
#endif

static const uint8_t setup[] = { 0xAE, 0xD5, 0x80, 0xA8, 0x3F, 0xD3, 0x00, 0x40, 0x8D, 0x14, 0x20, 0x00, 0xA1, 0xC8, 0xDA, 0x12, 0x81, 0xCF, 0xA4, 0xA6, 0x21, 0x00, 0x7F, 0x22, 0x00, 0x07, 0xAF };

int main(void) {
  init();
  _delay_ms(1);
  start(); put(0x3C << 1); put(0x00);
  for (uint8_t i = 0; i < sizeof setup; i++) put(setup[i]);
  stop();
  start(); put(0x3C << 1); put(0x40);
  for (uint16_t i = 0; i < 1024; i++) put((i & 127) == 0 ? 0xFF : i < 128 ? 0x01 : 0x00);
  stop();
  DDRB |= _BV(5); PORTB |= _BV(5); /* D13 of the UNO, D11 of the Mega high: frame sent */
  for (;;) {}
}
