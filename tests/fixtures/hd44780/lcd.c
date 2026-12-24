/* HD44780 16x2 LCD test firmware for SiliconBench (ATmega328P, 16 MHz).
 * Default build: 4-bit bus, write only, timed as the Arduino LiquidCrystal library. RS D12, E D11, DB4-DB7 on D5-D2, R/W to GND.
 * -DPOLL: 8-bit bus, DB0-DB7 on D0-D7, RS D8, R/W D9, E D10. Waits on the busy flag, never on a delay after the first
 * initialisation, then reads "Busy" back from DDRAM and writes it on the second row.
 * -DEARLY: as the default build without the 50 ms power-on delay and with no delay after clearing the display.
 * Build: avr-gcc -mmcu=atmega328p -Os -DF_CPU=16000000UL [-DPOLL|-DEARLY] lcd.c -o lcd.elf && avr-objcopy -O ihex lcd.elf lcd.hex */
#include <avr/io.h>
#include <util/delay.h>
#include <stdint.h>

#ifdef POLL
#define RS _BV(0)
#define RW _BV(1)
#define E  _BV(2)
static uint8_t get(uint8_t rs) {
  DDRD = 0; PORTD = 0;
  PORTB = RW | (rs ? RS : 0); _delay_us(1);
  PORTB |= E; _delay_us(1);
  uint8_t v = PIND;
  PORTB &= ~E; _delay_us(1);
  return v;
}
static void put(uint8_t v, uint8_t rs) {
  while (get(0) & 0x80) {}
  PORTB = rs ? RS : 0; PORTD = v; DDRD = 0xFF; _delay_us(1);
  PORTB |= E; _delay_us(1); PORTB &= ~E; _delay_us(1);
}
#else
#define RS _BV(4)
#define E  _BV(3)
static void nibble(uint8_t v) {
  for (uint8_t i = 0; i < 4; i++) if (v & (1 << i)) PORTD |= _BV(5 - i); else PORTD &= ~_BV(5 - i);
  PORTB &= ~E; _delay_us(1); PORTB |= E; _delay_us(1); PORTB &= ~E; _delay_us(100);
}
static void put(uint8_t v, uint8_t rs) { if (rs) PORTB |= RS; else PORTB &= ~RS; nibble(v >> 4); nibble(v & 15); }
#endif
static void text(const char *s) { while (*s) put(*s++, 1); }

int main(void) {
#ifdef POLL
  DDRB = RS | RW | E;
  put(0x38, 0); put(0x0C, 0); put(0x01, 0); put(0x06, 0);
  text("Busy flag");
  put(0x80, 0);
  char back[5] = { 0 };
  for (uint8_t i = 0; i < 4; i++) { while (get(0) & 0x80) {} back[i] = get(1); }
  put(0xC0, 0); text(back);
#else
  DDRB = RS | E; DDRD = 0x3C;
#ifndef EARLY
  _delay_ms(50);
#endif
  nibble(3); _delay_us(4500); nibble(3); _delay_us(4500); nibble(3); _delay_us(150); nibble(2);
  put(0x28, 0); put(0x0C, 0); put(0x01, 0);
#ifndef EARLY
  _delay_ms(2);
#endif
  put(0x06, 0);
  put(0x40, 0); /* custom character 0: a heart */
  static const uint8_t heart[8] = { 0x00, 0x0A, 0x1F, 0x1F, 0x0E, 0x04, 0x00, 0x00 };
  for (uint8_t i = 0; i < 8; i++) put(heart[i], 1);
  put(0x80, 0); text("SiliconBench "); put(0, 1);
  put(0xC0, 0); text("Hello, 16x2!");
#endif
  DDRB |= _BV(5); PORTB |= _BV(5); /* D13 high: text sent */
  for (;;) {}
}
