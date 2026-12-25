/* ATmega2560 test firmware for SiliconBench (Arduino Mega 2560, 16 MHz).
 * Each byte received by USART0 at 1 Mbaud runs one test, which answers with one line. Between tests D22 (PA0) is high while
 * D53 (PB0, pull-up) is low.
 *   p  drives each bit of PORTA to PORTL high in turn, with its port and bit in GPIOR0
 *   c  phase-correct PWM on the 16-bit timers and timer 2, fast PWM on timer 0
 *   f  fast PWM with ICRn as TOP on the 16-bit timers, the same width on the three channels
 *   t  interrupts of the compare channels in CTC mode, then TIFR3 while OCF3C and OCF3A are cleared one at a time, then the
 *      interrupts of channel C when it is enabled after its flag
 *   i  edges counted on INT0 to INT5 and on the three pin change groups since the last i, k  leaves only PCINT9 in group 1
 *   v  numbers of the interrupt vectors of the other peripherals, the last one for the byte that follows v
 *   a  A0 to A15 against AVCC, then A8, the 1.1 V reference and 0 V against AVCC, then A8 against 1.1 V and 2.56 V
 *   u  one byte through USART1, USART2 and USART3
 *   e  EEPROM bytes 1023 and 4095
 *   m  a constant above 128 KiB, and a call that returns to 128 KiB
 *   x  external memory interface, d  differential ADC input: both are not emulated
 * Build: avr-gcc -mmcu=atmega2560 -Os -DF_CPU=16000000UL -Wl,--section-start=.edge=0x1fffc,--section-start=.last=0x3fff8 mega.c -o mega.elf
 *        && avr-objcopy -O ihex mega.elf mega.hex */
#include <avr/eeprom.h>
#include <avr/interrupt.h>
#include <avr/io.h>
#include <avr/pgmspace.h>
#include <stdint.h>
#include <stdlib.h>
#include <util/delay.h>

static void put(char c) { while (!(UCSR0A & _BV(UDRE0))) {} UDR0 = c; }
static void text(const char *s) { while (*s) put(*s++); }
static void number(uint16_t n) { char digits[6]; text(utoa(n, digits, 10)); put(' '); }

static void pins(void) {
  static volatile uint8_t *const ports[] = { &PORTA, &PORTB, &PORTC, &PORTD, &PORTE, &PORTF, &PORTG, &PORTH, &PORTJ, &PORTK, &PORTL };
  for (uint8_t i = 0; i < 11; i++) for (uint8_t bit = 0; bit < 8; bit++) {
    volatile uint8_t *port = ports[i], *ddr = port - 1;
    uint8_t oldPort = *port, oldDdr = *ddr;
    GPIOR0 = i << 4 | bit;
    *port &= ~_BV(bit); *ddr |= _BV(bit); *port |= _BV(bit); *port &= ~_BV(bit);
    *ddr = oldDdr; *port = oldPort;
  }
}

#define EACH_TIMER16(DO) DO(1) DO(3) DO(4) DO(5)
#define STOP(n) TCCR##n##B = 0; TCCR##n##A = 0; TIMSK##n = 0; TCNT##n = 0; TIFR##n = 0xFF;
static void outputs(void) {
  EACH_TIMER16(STOP) STOP(0) STOP(2)
  DDRB |= 0xF0; DDRE |= 0x38; DDRG |= 0x20; DDRH |= 0x78; DDRL |= 0x38;
}
#define NON_INVERTING(n) (_BV(COM##n##A1) | _BV(COM##n##B1) | _BV(COM##n##C1))
static void phaseCorrect(void) {
  outputs();
  OCR3B = 10; OCR3C = 26; OCR0B = 42; OCR3A = 58; OCR4A = 74; OCR4B = 90; OCR4C = 106; OCR2B = 122; /* D2 to D9 */
  OCR2A = 138; OCR1A = 154; OCR1B = 170; OCR0A = 186; OCR5C = 202; OCR5B = 218; OCR5A = 234;       /* D10 to D13, D44 to D46 */
#define PHASE_CORRECT(n) TCCR##n##A = NON_INVERTING(n) | _BV(WGM##n##0); TCCR##n##B = _BV(CS##n##0);
  EACH_TIMER16(PHASE_CORRECT)
  TCCR1A &= ~_BV(COM1C1); /* OC1C shares D13 with OC0A */
  TCCR2A = _BV(COM2A1) | _BV(COM2B1) | _BV(WGM20); TCCR2B = _BV(CS20);
  TCCR0A = _BV(COM0A1) | _BV(COM0B1) | _BV(WGM01) | _BV(WGM00); TCCR0B = _BV(CS00);
}
static void fast(void) {
  outputs();
#define FAST(n) ICR##n = 999; OCR##n##A = OCR##n##B = OCR##n##C = 100 * n; TCCR##n##A = NON_INVERTING(n) | _BV(WGM##n##1); TCCR##n##B = _BV(WGM##n##3) | _BV(WGM##n##2) | _BV(CS##n##0);
  EACH_TIMER16(FAST)
}

static volatile uint8_t compares[12], edges[9];
#define COUNT_COMPARES(n, first) ISR(TIMER##n##_COMPA_vect) { compares[first]++; } ISR(TIMER##n##_COMPB_vect) { compares[first + 1]++; } ISR(TIMER##n##_COMPC_vect) { compares[first + 2]++; }
COUNT_COMPARES(1, 0) COUNT_COMPARES(3, 3) COUNT_COMPARES(4, 6) COUNT_COMPARES(5, 9)
static void compareInterrupts(void) {
  outputs();
#define CTC(n) OCR##n##A = 249; OCR##n##B = 100; OCR##n##C = 200; TIMSK##n = _BV(OCIE##n##A) | _BV(OCIE##n##B) | _BV(OCIE##n##C); TCCR##n##B = _BV(WGM##n##2) | _BV(CS##n##1) | _BV(CS##n##0);
  EACH_TIMER16(CTC)
  _delay_us(5500); /* five and a half periods of 250 counts at 250 kHz */
  outputs();
  for (uint8_t i = 0; i < 12; i++) { number(compares[i]); compares[i] = 0; }
  OCR3A = 100; OCR3B = 200; OCR3C = 300; TCCR3B = _BV(CS31);
  while (!(TIFR3 & _BV(OCF3C))) {}
  number(TIFR3); TIFR3 = _BV(OCF3C); number(TIFR3); TIFR3 = _BV(OCF3A); number(TIFR3);
  TCNT3 = 290; while (!(TIFR3 & _BV(OCF3C))) {}
  TIMSK3 = _BV(OCIE3C); number(compares[5]); compares[5] = 0;
  outputs();
}

ISR(INT0_vect) { edges[0]++; } ISR(INT1_vect) { edges[1]++; } ISR(INT2_vect) { edges[2]++; }
ISR(INT3_vect) { edges[3]++; } ISR(INT4_vect) { edges[4]++; } ISR(INT5_vect) { edges[5]++; }
ISR(PCINT0_vect) { edges[6]++; } ISR(PCINT1_vect) { edges[7]++; } ISR(PCINT2_vect) { edges[8]++; }

static volatile uint8_t vector;
#define HANDLE(name, disable) ISR(name##_vect) { vector = name##_vect_num; disable; }
#define HANDLE_TIMER8(n) HANDLE(TIMER##n##_COMPA, TIMSK##n = 0) HANDLE(TIMER##n##_COMPB, TIMSK##n = 0) HANDLE(TIMER##n##_OVF, TIMSK##n = 0)
#define HANDLE_TIMER16(n) HANDLE(TIMER##n##_OVF, TIMSK##n = 0)
#define HANDLE_USART(n) HANDLE(USART##n##_UDRE, UCSR##n##B &= ~_BV(UDRIE##n)) HANDLE(USART##n##_TX, UCSR##n##B &= ~_BV(TXCIE##n))
HANDLE_TIMER8(0) HANDLE_TIMER8(2) EACH_TIMER16(HANDLE_TIMER16) HANDLE(SPI_STC, SPCR = 0) HANDLE(TWI, TWCR = 0) HANDLE(ADC, ADCSRA = 0)
HANDLE(EE_READY, EECR = 0) HANDLE_USART(0) HANDLE_USART(1) HANDLE_USART(2) HANDLE_USART(3) HANDLE(USART0_RX, UCSR0B &= ~_BV(RXCIE0); UDR0)
static void handled(void) { for (uint8_t i = 0; !vector && i < 250; i++) _delay_us(10); number(vector); vector = 0; }
static void vectors(void) {
  outputs();
#define TRY_TIMER8(n) TCCR##n##B = _BV(CS##n##0); TIMSK##n = _BV(OCIE##n##A); handled(); TIMSK##n = _BV(OCIE##n##B); handled(); TIMSK##n = _BV(TOIE##n); handled();
#define TRY_TIMER16(n) TCNT##n = 0xFF00; TCCR##n##B = _BV(CS##n##0); TIMSK##n = _BV(TOIE##n); handled();
#define TRY_USART(n) UBRR##n = 0; UCSR##n##B |= _BV(TXEN##n) | _BV(UDRIE##n); handled(); UDR##n = 0; UCSR##n##B |= _BV(TXCIE##n); handled();
  TRY_TIMER8(0) TRY_TIMER8(2) EACH_TIMER16(TRY_TIMER16)
  outputs();
  SPCR = _BV(SPIE) | _BV(SPE) | _BV(MSTR); SPDR = 0; handled();
  TWCR = _BV(TWINT) | _BV(TWSTA) | _BV(TWEN) | _BV(TWIE); handled();
  ADMUX = _BV(REFS0); ADCSRA = _BV(ADEN) | _BV(ADSC) | _BV(ADIE); handled();
  EECR = _BV(EERIE); handled();
  UCSR0B |= _BV(UDRIE0); handled(); UCSR0B |= _BV(TXCIE0); handled();
  TRY_USART(1) TRY_USART(2) TRY_USART(3)
  UCSR0B |= _BV(RXCIE0); handled();
}

static uint16_t convert(uint8_t reference, uint8_t channel) {
  ADMUX = reference | (channel & 0x1F); ADCSRB = channel & 0x20 ? _BV(MUX5) : 0;
  ADCSRA = _BV(ADEN) | _BV(ADSC) | _BV(ADPS2);
  while (ADCSRA & _BV(ADSC)) {}
  return ADC;
}
static void analog(void) {
  for (uint8_t i = 0; i < 16; i++) number(convert(_BV(REFS0), i < 8 ? i : 0x18 + i));
  number(convert(_BV(REFS0), 0x20)); number(convert(_BV(REFS0), 0x1E)); number(convert(_BV(REFS0), 0x1F));
  number(convert(_BV(REFS1), 0x20)); number(convert(_BV(REFS1) | _BV(REFS0), 0x20));
}

#define SEND(n) UBRR##n = 0; UCSR##n##B = _BV(TXEN##n); UDR##n = '0' + n; while (!(UCSR##n##A & _BV(TXC##n))) {} put('0' + n);

static uint8_t eeprom(uint16_t address, uint8_t value) { eeprom_write_byte((uint8_t *)address, value); return eeprom_read_byte((uint8_t *)address); }

__attribute__((section(".last"), used)) const char last[] = "far";
/* The 4-byte call ends at 0x1FFFF, so the callee returns to 0x20000. */
__attribute__((section(".edge"), naked, used)) void edge(void) { __asm__ volatile("call returnHere\n\tret"); }
__attribute__((noinline, used)) void returnHere(void) { GPIOR1++; }
static void farMemory(void) {
  for (uint8_t i = 0; i < 3; i++) put(pgm_read_byte_far(0x3FFF8UL + i));
  put(' '); GPIOR1 = 0; edge(); number(GPIOR1);
}

int main(void) {
  UBRR0 = 0; UCSR0B = _BV(RXEN0) | _BV(TXEN0);
  DDRA = _BV(0); PORTB = _BV(0);
  EICRA = 0xFF; EICRB = 0x0F; EIMSK = 0x3F; EIFR = 0xFF; /* rising edges */
  PCMSK0 = PCMSK1 = PCMSK2 = 0xFF; PCICR = 7; PCIFR = 7;
  sei();
  for (;;) {
    while (!(UCSR0A & _BV(RXC0))) { if (PINB & _BV(0)) PORTA &= ~_BV(0); else PORTA |= _BV(0); }
    switch (UDR0) {
      case 'p': pins(); break;
      case 'c': phaseCorrect(); break;
      case 'f': fast(); break;
      case 't': compareInterrupts(); break;
      case 'i': for (uint8_t i = 0; i < 9; i++) { number(edges[i]); edges[i] = 0; } break;
      case 'k': PCMSK1 = _BV(PCINT9); break;
      case 'v': vectors(); break;
      case 'a': analog(); break;
      case 'u': SEND(1) SEND(2) SEND(3) break;
      case 'e': eeprom(1023, 0xC3); number(eeprom(4095, 0x5A)); number(eeprom_read_byte((uint8_t *)1023)); break;
      case 'm': farMemory(); break;
      case 'x': XMCRA = _BV(SRE); break;
      case 'd': convert(_BV(REFS0), 0x10); break;
    }
    put('\n');
  }
}
