/* SSD1351 128x128 RGB OLED test and serial video player (ATmega328P, 16 MHz).
 * Wiring, chosen so the jumpers do not cross: D13 SCK -> CLK, D11 MOSI -> DIN, A4 (SDA pin) -> DC, A5 (SCL pin) -> RST,
 * CS -> GND (only device on the bus, so it stays selected). D10 (SS) is kept an output so the SPI stays master.
 * SPI mode 0, MSB first, fosc/2 = 8 MHz. Initialisation as the Adafruit/CircuitPython SSD1351 driver; argument bytes
 * are sent as data (D/C# high). Draws colour bars and a grey ramp, then streams RGB565 pixels from USART0
 * (2 Mbaud, U2X, UBRR0 = 0) into the window columns 0-127, rows 28-99 (128 x 72, 16:9): 18432 bytes per frame,
 * 92.2 ms at 2 Mbaud (10.8 frames/s); SPI needs 1.2 us per byte, below the 5 us character time. */
#include <avr/io.h>
#include <util/delay.h>
#include <stdint.h>
#define DC _BV(4)  /* PORTC */
#define RST _BV(5) /* PORTC */
static void spi(uint8_t v) { SPDR = v; while (!(SPSR & _BV(SPIF))); }
static void cmd(uint8_t c) { PORTC &= ~DC; spi(c); PORTC |= DC; }
static void cmdn(uint8_t c, const uint8_t *a, uint8_t n) { cmd(c); while (n--) spi(*a++); }
static void window(uint8_t x0, uint8_t x1, uint8_t y0, uint8_t y1) { uint8_t c[2] = { x0, x1 }, r[2] = { y0, y1 }; cmdn(0x15, c, 2); cmdn(0x75, r, 2); cmd(0x5C); }
int main(void) {
  DDRB |= _BV(2) | _BV(3) | _BV(5); DDRC |= DC | RST; PORTC |= RST | DC;
  SPCR = _BV(SPE) | _BV(MSTR); SPSR = _BV(SPI2X);
  UCSR0A = _BV(U2X0); UBRR0 = 0; UCSR0B = _BV(RXEN0); UCSR0C = _BV(UCSZ01) | _BV(UCSZ00);
  _delay_ms(1); PORTC &= ~RST; _delay_us(10); PORTC |= RST; _delay_ms(1);
  static const uint8_t init[] = { 0xFD,1,0x12, 0xFD,1,0xB1, 0xAE,0, 0xB3,1,0xF1, 0xCA,1,0x7F, 0xA0,1,0x74, 0xA1,1,0, 0xA2,1,0, 0xB5,1,0, 0xAB,1,1,
    0xB1,1,0x32, 0xBE,1,0x05, 0xA6,0, 0xC1,3,0xC8,0x80,0xC8, 0xC7,1,0x0F, 0xB4,3,0xA0,0xB5,0x55, 0xB6,1,1, 0xAF,0 };
  for (uint8_t i = 0; i < sizeof init; ) { uint8_t c = init[i++], n = init[i++]; cmdn(c, &init[i], n); i += n; }
  static const uint16_t bars[8] = { 0xFFFF, 0xFFE0, 0x07FF, 0x07E0, 0xF81F, 0xF800, 0x001F, 0x0000 };
  window(0, 127, 0, 127);
  for (uint8_t y = 0; y < 128; y++) for (uint8_t x = 0; x < 128; x++) {
    uint16_t v;
    if (y < 80) v = bars[x >> 4];
    else if (y < 104) { uint8_t g = x >> 2; v = (uint16_t)(g >> 0) << 11 | (uint16_t)(g << 1) << 5 | g; }
    else { uint8_t r = x >> 2, b = 31 - (x >> 2); v = (uint16_t)r << 11 | (uint16_t)((y - 104) * 2) << 5 | b; }
    spi(v >> 8); spi(v);
  }
  window(0, 127, 28, 99);
  for (;;) { while (!(UCSR0A & _BV(RXC0))); spi(UDR0); }
}
