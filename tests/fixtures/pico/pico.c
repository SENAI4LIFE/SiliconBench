/* RP2040 test firmware for SiliconBench (Raspberry Pi Pico, 125 MHz).
 * It answers the characters that UART0 receives in the first 4 ms and waits for the USB serial port. Then each character runs one test:
 *   g  levels of GP2 (driven high), GP3 (pull-up), GP4 (pull-down) and GP5 (no pull)
 *   w  PWM of 1 kHz on GP15 (25 %) and GP14 (75 %)
 *   a  the five ADC channels, then a round robin over the channels 0 to 2 through the FIFO
 *   i  calls of a 5 ms repeating timer in 52 ms, and rising (1) and falling (100) edges on GP3 since the last i
 *   p  PIO: 25 kHz on GP16, high for 10 of 40 µs, and a word through both FIFOs of another machine
 *   2  scan of I2C0 on GP4 and GP5, and one row of an SSD1306 at 400 kHz; b  the same addresses with bit-banged I2C
 *   s  one row of an SPI SSD1306 on SPI0 (SCK GP18, TX GP19, CS GP17, D/C GP20, RES GP21), the second half through DMA
 *   f  reads a byte of the flash and writes the next value; d  DMA paced by the wraps of a 10 kHz PWM
 *   m  floating-point functions of the boot ROM; l  toggles the LED on GP25
 *   r  watchdog reset with a value in a scratch register; u  USB boot mode
 *   c  starts the second core; x  writes to an address without memory; e  returns from main
 * Build: PICO_SDK_PATH=<pico-sdk 2.3.1> cmake -B build -DCMAKE_BUILD_TYPE=MinSizeRel && cmake --build build, then build/pico.hex */
#include <math.h>
#include <stdio.h>
#include <string.h>
#include "hardware/adc.h"
#include "hardware/clocks.h"
#include "hardware/dma.h"
#include "hardware/flash.h"
#include "hardware/i2c.h"
#include "hardware/irq.h"
#include "hardware/pio.h"
#include "hardware/pwm.h"
#include "hardware/spi.h"
#include "hardware/sync.h"
#include "hardware/watchdog.h"
#include "pico/bootrom.h"
#include "pico/multicore.h"
#include "pico/stdlib.h"

#define STORE (1024 * 1024) // offset in the flash

static volatile int edges, ticks;
static void on_edge(uint gpio, uint32_t events) { edges += events & GPIO_IRQ_EDGE_RISE ? 1 : 100; }
static bool on_tick(repeating_timer_t *timer) { ticks++; return true; }

static void pins(void) {
  gpio_init(2); gpio_set_dir(2, GPIO_OUT); gpio_put(2, 1);
  gpio_init(3); gpio_pull_up(3); gpio_init(4); gpio_pull_down(4); gpio_init(5); gpio_disable_pulls(5);
  sleep_us(10);
  printf("pins %d %d %d %d\n", gpio_get(2), gpio_get(3), gpio_get(4), gpio_get(5));
}
static void pwm(void) { // 1 kHz, GP15 high for a quarter and GP14 for three quarters of the time
  gpio_set_function(14, GPIO_FUNC_PWM); gpio_set_function(15, GPIO_FUNC_PWM);
  uint slice = pwm_gpio_to_slice_num(15);
  pwm_set_clkdiv(slice, 125); pwm_set_wrap(slice, 999);
  pwm_set_gpio_level(15, 250); pwm_set_gpio_level(14, 750); pwm_set_enabled(slice, true);
  printf("pwm %lu\n", pwm_hw->en);
}
static void adc(void) {
  adc_init(); for (int pin = 26; pin < 29; pin++) adc_gpio_init(pin);
  adc_set_temp_sensor_enabled(true);
  int value[5]; for (int i = 0; i < 5; i++) { adc_select_input(i); value[i] = adc_read(); }
  printf("adc %d %d %d %d %d\n", value[0], value[1], value[2], value[3], value[4]);
  adc_select_input(0); adc_set_round_robin(7); adc_fifo_setup(true, false, 1, false, false); adc_run(true);
  for (int i = 0; i < 5; i++) value[i] = adc_fifo_get_blocking();
  adc_run(false); adc_set_round_robin(0); adc_fifo_drain();
  printf("robin %d %d %d %d %d\n", value[0], value[1], value[2], value[3], value[4]);
}
static void interrupts(void) {
  gpio_init(3); gpio_pull_up(3);
  gpio_set_irq_enabled_with_callback(3, GPIO_IRQ_EDGE_RISE | GPIO_IRQ_EDGE_FALL, true, on_edge);
  static repeating_timer_t timer; ticks = 0; add_repeating_timer_ms(-5, on_tick, NULL, &timer);
  sleep_ms(52); cancel_repeating_timer(&timer);
  printf("irq %d edges %d\n", ticks, edges); edges = 0;
}
static void pio(void) { // 1 MHz instruction clock, 10 + 30 instructions
  static const uint16_t code[] = { 0xe001, 0xe027, 0x0042, 0xfd00 }; // set pins, 1; set x, 7; jmp x-- to itself; set pins, 0 [29]
  static const struct pio_program program = { .instructions = code, .length = 4, .origin = -1 };
  uint offset = pio_add_program(pio0, &program);
  pio_sm_config c = pio_get_default_sm_config();
  sm_config_set_wrap(&c, offset, offset + 3); sm_config_set_set_pins(&c, 16, 1); sm_config_set_clkdiv(&c, 125);
  pio_gpio_init(pio0, 16); pio_sm_set_consecutive_pindirs(pio0, 0, 16, 1, true);
  pio_sm_init(pio0, 0, offset, &c); pio_sm_set_enabled(pio0, 0, true);
  // Loopback through the FIFOs: pull, mov isr ~osr, push.
  static const uint16_t echo[] = { 0x80a0, 0xa0cf, 0x8020 };
  static const struct pio_program second = { .instructions = echo, .length = 3, .origin = -1 };
  offset = pio_add_program(pio1, &second); c = pio_get_default_sm_config(); sm_config_set_wrap(&c, offset, offset + 2);
  pio_sm_init(pio1, 2, offset, &c); pio_sm_set_enabled(pio1, 2, true);
  pio_sm_put_blocking(pio1, 2, 0x12345678);
  printf("pio %08lx\n", pio_sm_get_blocking(pio1, 2));
}
static void oled_i2c(const uint8_t *data, size_t n) { i2c_write_blocking(i2c0, 0x3c, data, n, false); }
static void i2c(void) {
  printf("i2c %u:", i2c_init(i2c0, 400 * 1000));
  for (int pin = 4; pin < 6; pin++) { gpio_set_function(pin, GPIO_FUNC_I2C); gpio_pull_up(pin); }
  for (int address = 8; address < 0x78; address++) { uint8_t byte = 0; if (i2c_write_blocking(i2c0, address, &byte, 1, false) > 0) printf(" %02x", address); }
  printf("\n");
  static const uint8_t setup[] = { 0x00, 0xa1, 0xc8, 0x8d, 0x14, 0x20, 0x00, 0x21, 0, 127, 0x22, 0, 7, 0xaf };
  oled_i2c(setup, sizeof setup);
  uint8_t row[129] = { 0x40 }; for (int i = 0; i < 128; i++) row[i + 1] = i;
  uint64_t start = time_us_64(); oled_i2c(row, sizeof row); printf("row %llu us\n", time_us_64() - start);
}
static bool clocked(bool bit) { // one open-drain clock, which returns the level of SDA
  gpio_set_dir(4, !bit); sleep_us(3); gpio_set_dir(5, GPIO_IN); sleep_us(3);
  bit = gpio_get(4); gpio_set_dir(5, GPIO_OUT); sleep_us(1); return bit;
}
static void soft_i2c(void) {
  printf("soft");
  for (int pin = 4; pin < 6; pin++) { gpio_init(pin); gpio_pull_up(pin); }
  for (int address = 0x3b; address < 0x3e; address++) {
    gpio_set_dir(4, GPIO_OUT); sleep_us(3); gpio_set_dir(5, GPIO_OUT);
    for (int i = 7; i >= 0; i--) clocked(address << 1 >> i & 1);
    printf(" %d", clocked(true));
    gpio_set_dir(4, GPIO_OUT); sleep_us(3); gpio_set_dir(5, GPIO_IN); sleep_us(3); gpio_set_dir(4, GPIO_IN); sleep_us(3);
  }
  printf("\n");
}
static void spi(void) { // SCK GP18, TX GP19, CS GP17, DC GP20, RES GP21
  printf("spi %u\n", spi_init(spi0, 8 * 1000 * 1000));
  gpio_set_function(18, GPIO_FUNC_SPI); gpio_set_function(19, GPIO_FUNC_SPI);
  for (int i = 0; i < 3; i++) { static const int pin[] = { 17, 20, 21 }; gpio_init(pin[i]); gpio_set_dir(pin[i], GPIO_OUT); gpio_put(pin[i], 1); }
  gpio_put(21, 0); sleep_us(10); gpio_put(21, 1);
  static const uint8_t setup[] = { 0xa1, 0xc8, 0x8d, 0x14, 0x20, 0x00, 0x21, 0, 127, 0x22, 0, 7, 0xaf };
  gpio_put(17, 0); gpio_put(20, 0); spi_write_blocking(spi0, setup, sizeof setup);
  uint8_t row[128]; for (int i = 0; i < 128; i++) row[i] = 255 - i;
  gpio_put(20, 1); spi_write_blocking(spi0, row, 64);
  // The second half goes through DMA.
  int channel = dma_claim_unused_channel(true); dma_channel_config c = dma_channel_get_default_config(channel);
  channel_config_set_transfer_data_size(&c, DMA_SIZE_8); channel_config_set_dreq(&c, spi_get_dreq(spi0, true));
  dma_channel_configure(channel, &c, &spi_get_hw(spi0)->dr, row + 64, 64, true);
  dma_channel_wait_for_finish_blocking(channel); while (spi_is_busy(spi0)) tight_loop_contents();
  dma_channel_unclaim(channel); gpio_put(17, 1);
}
static void flash(void) {
  const uint8_t *stored = (const uint8_t *)(XIP_BASE + STORE);
  printf("flash %d", stored[0]);
  uint8_t page[FLASH_PAGE_SIZE]; memset(page, stored[0] == 0xff ? 1 : stored[0] + 1, sizeof page);
  uint32_t irqs = save_and_disable_interrupts();
  flash_range_erase(STORE, FLASH_SECTOR_SIZE); flash_range_program(STORE, page, sizeof page);
  restore_interrupts(irqs);
  printf(" %d %d\n", stored[255], stored[256]);
}
static void dma(void) { // one transfer for each wrap of a 10 kHz PWM
  static uint32_t source[20], target[20]; for (int i = 0; i < 20; i++) source[i] = i * i;
  uint slice = 0; pwm_set_clkdiv(slice, 125); pwm_set_wrap(slice, 99); pwm_set_enabled(slice, true);
  int channel = dma_claim_unused_channel(true); dma_channel_config c = dma_channel_get_default_config(channel);
  channel_config_set_write_increment(&c, true); channel_config_set_dreq(&c, pwm_get_dreq(slice));
  uint64_t start = time_us_64(); dma_channel_configure(channel, &c, target, source, 20, true); dma_channel_wait_for_finish_blocking(channel);
  printf("dma %lu %llu us\n", target[19], (time_us_64() - start) / 100);
  dma_channel_unclaim(channel); pwm_set_enabled(slice, false);
}
static void maths(void) {
  volatile float x = 1.25f; volatile double y = -3.5;
  printf("maths %.6f %.6f %.6f %.9f %.9f %d\n", x / 3, sinf(x), sqrtf(x), exp(y), y / 7, (int)(y * 1e3));
}
static void second(void) { while (true) tight_loop_contents(); }

int main(void) {
  stdio_init_all();
  gpio_init(PICO_DEFAULT_LED_PIN); gpio_set_dir(PICO_DEFAULT_LED_PIN, GPIO_OUT); gpio_put(PICO_DEFAULT_LED_PIN, 1);
  for (absolute_time_t end = make_timeout_time_ms(4); !time_reached(end);) { int c = getchar_timeout_us(100); if (c >= 0) printf("uart %c\n", c); }
  while (!stdio_usb_connected()) sleep_ms(1);
  printf("ready %d %lu\n", watchdog_enable_caused_reboot(), watchdog_hw->scratch[0]);
  while (true) switch (getchar()) {
    case 'g': pins(); break;
    case 'w': pwm(); break;
    case 'a': adc(); break;
    case 'i': interrupts(); break;
    case 'p': pio(); break;
    case '2': i2c(); break;
    case 'b': soft_i2c(); break;
    case 's': spi(); break;
    case 'f': flash(); break;
    case 'd': dma(); break;
    case 'm': maths(); break;
    case 'l': gpio_xor_mask(1u << PICO_DEFAULT_LED_PIN); break;
    case 'r': watchdog_hw->scratch[0] = 7; watchdog_enable(10, false); break; // the main loop does not feed the watchdog
    case 'u': rom_reset_usb_boot(0, 0); break;
    case 'c': multicore_launch_core1(second); printf("core 1\n"); break;
    case 'x': *(volatile uint32_t *)0x30000000 = 1; break;
    case 'e': return 0;
  }
}
