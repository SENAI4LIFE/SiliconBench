#include <avr/io.h>
int main(void) {
  DDRB |= _BV(DDB5);
  PORTB |= _BV(PORTB5);
  for (;;) {}
}
