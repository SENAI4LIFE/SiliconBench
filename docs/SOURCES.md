# Sources and licences

Board, part and dependency inventory. Status: **official** (manufacturer or
the project's own repository), **distributor** (manufacturer datasheet
hosted by a distributor or module maker), **generic** (module sold by
many makers with no manufacturer source; the cited sheet describes the
common design).

## Boards

| Board | Source | Licence | Status |
|---|---|---|---|
| Cyclone V GX Starter Kit (C5G) | terasic.com.tw, C5G user manual | Pin data from the manual; art is original | official |
| Arduino UNO R3, Nano, Mega 2560 Rev3 | docs.arduino.cc, Arduino CAD files | CC BY-SA 4.0 | official |
| iCEBreaker v1.0e | github.com/icebreaker-fpga/icebreaker | CC BY-SA 4.0 | official |
| Raspberry Pi Pico | datasheets.raspberrypi.com | Permissive (LICENSE.txt in design archive) | official |
| Raspberry Pi Pico 2 W | pip-assets.raspberrypi.com | Open hardware; antenna licensed separately | official |
| ESP32-DevKitC V4, S3-DevKitC-1, C3-DevKitM-1, C6-DevKitC-1, DevKitM-1, S2-Saola-1 | docs.espressif.com user guides, dl.espressif.com schematics and board drawings | No licence stated; art is original | official |
| STM32F103C8T6 Blue Pill | st.com STM32F103C8 datasheet; board schematic from stm32-base.org | Community clone, no licence | generic |

The ATmega2560 tables in `src/mcu/avr-boards.ts` follow the ATmega640/1280/1281/2560/2561
datasheet (DS40002211A, ww1.microchip.com), the device header of avr-libc and the pin
table of the Arduino AVR core (`variants/mega`).

The corrections of rp2040js in `src/mcu/rp2040.ts` and the electrical values of the Pico follow
the RP2040 datasheet (datasheets.raspberrypi.com). `src/mcu/pico-rom.ts` is original: it offers
the functions that the datasheet describes in section 2.8. The boot ROM of Raspberry Pi is not
used, because its floating-point routines are licensed for use on an RP2040 only, or under the
GPL 2 (github.com/raspberrypi/pico-bootrom-rp2040).

## Parts with distributor or generic sources

| Part | Host | Status |
|---|---|---|
| 28BYJ-48, VS1838B | mouser.com | distributor |
| Adafruit DS3231 breakout | mouser.com (Adafruit document) | distributor |
| DHT22 (AM2302), SSD1306 SPI OLED, microSD module | cdn-shop.adafruit.com | distributor |
| HC-SR04, LDR, 4x4 keypad | cdn.sparkfun.com | distributor |
| L298N (Handson MDU-1049), relay module | handsontec.com | distributor |
| ULN2003 board (Hadex M513) | hadex.cz | distributor |
| LCD 1602 (Continental) | continental.sg | distributor |
| SSD1306 4-pin I2C OLED, SSD1331 OLED | cdn-shop.adafruit.com (Solomon Systech sheet) | distributor |
| SSD1351 OLED | download.mikroe.com (Solomon Systech sheet, rev. 1.3) | distributor |
| SG90 (Tower Pro) | static.rapidonline.com | distributor |
| HC-SR501 | static.rapidonline.com | generic |
| 8x8 LED matrix (1088AS) | makerslab.it | generic |

Solomon Systech supplies SSD13xx datasheets only on request, so those
links point to copies of its document.

All other parts in `src/circuit/parts/library.ts` and `src/circuit/catalog.ts`,
including the Songle SRD-05VDC-SL-C (songlerelay.com SRD series sheet),
link the manufacturer's datasheet. Breadboards, perfboards and the generic
LED, resistor, button, switch, jumper and 7-segment parts have no source.

## Software

| Component | Use | Licence |
|---|---|---|
| three 0.186.1, avr8js 0.21.1, rp2040js 1.4.4 | runtime (npm, exact versions, lockfile integrity) | MIT |
| vite, typescript, @tauri-apps/cli, @types/* | build only | MIT, Apache-2.0 |
| Tauri 2, tauri-plugin-opener (crates.io, Cargo.lock) | desktop shell | Apache-2.0 OR MIT |
| @yowasp/yosys 0.70.1258 | on demand from jsDelivr, size and SHA-256 pinned | ISC |
| GHDL, arduino-cli, Espressif QEMU, Quartus, iceprog, openFPGALoader | installed by the user, called by local bridges | own licences |

Test firmware in `tests/fixtures/**/*.hex` is built from the C and assembly
sources next to it and runs only inside avr8js and rp2040js. `tests/fixtures/pico/pico.hex`
also holds the Raspberry Pi Pico SDK 2.3.1 (BSD-3-Clause), its TinyUSB (MIT) and its printf
(MIT), with their notices in `NOTICES.txt` beside it.
