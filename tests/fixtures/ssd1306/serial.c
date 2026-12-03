/* Serial-to-SSD1306 test firmware for SiliconBench (ATmega328P, 16 MHz).
 * USART0 at 115200 baud with U2X (UBRR0 = 16, as the Arduino core sets it). Every received byte is written as GDDRAM data through the TWI (400 kHz, A4/A5) in one open data transfer (9 SCL periods = 22.5 us per
 * byte, below the 86.8 us character time), so a 1024-byte file sent from the PC is a full frame.
 * Build: avr-gcc -mmcu=atmega328p -Os -DF_CPU=16000000UL serial.c -o serial.elf && avr-objcopy -O ihex serial.elf serial.hex */
#include <avr/io.h>
#include <util/delay.h>
#include <stdint.h>

static void wait(void) { while (!(TWCR & _BV(TWINT))); }
static void start(void) { TWCR = _BV(TWINT) | _BV(TWSTA) | _BV(TWEN); wait(); }
static void stop(void) { TWCR = _BV(TWINT) | _BV(TWSTO) | _BV(TWEN); }
static void put(uint8_t v) { TWDR = v; TWCR = _BV(TWINT) | _BV(TWEN); wait(); }

static const uint8_t setup[] = { 0xAE, 0x8D, 0x14, 0xA1, 0xC8, 0x20, 0x00, 0x21, 0x00, 0x7F, 0x22, 0x00, 0x07, 0xAF };

int main(void) {
  TWSR = 0; TWBR = 12;
  UCSR0A = _BV(U2X0); UBRR0 = 16; UCSR0B = _BV(RXEN0); UCSR0C = _BV(UCSZ01) | _BV(UCSZ00);
  _delay_ms(1);
  start(); put(0x3C << 1); put(0x00);
  for (uint8_t i = 0; i < sizeof setup; i++) put(setup[i]);
  stop();
  start(); put(0x3C << 1); put(0x40);
  for (;;) {
    while (!(UCSR0A & _BV(RXC0)));
    uint8_t b = UDR0;
    put(b);
  }
}
