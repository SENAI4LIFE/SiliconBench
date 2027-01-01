# SiliconBench

Simulator of synthesised FPGA designs on virtual development boards, run cycle by cycle in the browser or as a desktop app. A circuit bench around the board adds breadboards, perfboards with soldering, components and microcontroller boards. The workbench includes a logic analyser with VCD, instruments, automated tests and project documentation, and exports one self-contained HTML viewer of any project.

![Node.js 22.18+](https://img.shields.io/badge/Node.js-22.18%2B-339933?logo=node.js)
![TypeScript](https://img.shields.io/badge/TypeScript-7-3178C6?logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white)
![three.js](https://img.shields.io/badge/3D-three.js-000000?logo=threedotjs)
![Web Worker](https://img.shields.io/badge/Engine-Web%20Worker-0A66C2)
![GHDL](https://img.shields.io/badge/Synthesis-GHDL%20%C2%B7%20Yosys-6E4C9E)
![avr8js](https://img.shields.io/badge/AVR-avr8js-00979D?logo=arduino&logoColor=white)
![rp2040js](https://img.shields.io/badge/RP2040-rp2040js-C51A4A?logo=raspberrypi&logoColor=white)
![Tauri](https://img.shields.io/badge/Desktop-Tauri%202-24C8DB?logo=tauri&logoColor=white)
![KiCad](https://img.shields.io/badge/Import-KiCad%20%C2%B7%20glTF-314CB0?logo=kicad&logoColor=white)
![Mobile](https://img.shields.io/badge/Desktop%20%C2%B7%20Tablet%20%C2%B7%20Phone-Responsive-2EA44F)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme-assets/recordings/build-circuit-still.webp">
    <img src="docs/readme-assets/recordings/build-circuit.webp" width="800" alt="Recording: an LED, a resistor and an Arduino Nano go on a breadboard and are wired, an Arduino sketch is compiled in the Code view beside the circuit, and the LED blinks.">
  </picture>
</p>
<p align="center">
  <a href="docs/readme-assets/recordings/siliconbench-tour.mp4?raw=true">Download the full tour</a> (MP4, 8 MB, 1 min 35 s, captions, no sound). Compile times are cut from the recordings.
</p>
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme-assets/screenshots/workbench-dark.png">
    <img src="docs/readme-assets/screenshots/workbench-light.png" width="396" alt="SiliconBench workbench with the counter example on the Cyclone V GX Starter Kit: the top of the board with its switches, LEDs and 7-segment displays, next to the project card and the live top-level ports.">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme-assets/screenshots/circuit-dark.png">
    <img src="docs/readme-assets/screenshots/circuit.png" width="396" alt="Circuit view: an Arduino UNO writes hello, world! on a 16×2 LCD; the selected contrast potentiometer has a wiper slider in the inspector on the right, and the parts library is on the left.">
  </picture>
</p>
<p align="center">
  <img src="docs/readme-assets/screenshots/3d-analyser.png" width="396" alt="3D view of the board under its acrylic cover with the USB and power cables plugged in, next to the logic analyser.">
  <img src="docs/readme-assets/screenshots/library.png" width="396" alt="Library tab with eight board cards: picture, size, processor, what is simulated and a pinout button.">
</p>

## Quick start

SiliconBench runs in the browser at **[senai4life.github.io/SiliconBench](https://senai4life.github.io/SiliconBench/)**, with nothing to install. The [latest release](https://github.com/SENAI4LIFE/SiliconBench/releases/latest) has the installer of the desktop app for Windows. The steps below run it from the source code.

The app and exported HTML viewers run in Chrome or Edge 98+, Firefox 102+ and Safari 15.4+; the desktop app needs Windows 10+, macOS 12.3+ or a Linux with WebKitGTK 4.1.

**Node.js 22.18+** has to be installed (`node --version` answers when it is):

Windows PowerShell:

```powershell
winget install --id OpenJS.NodeJS.LTS -e
```

Linux (Debian, Ubuntu, 64-bit Raspberry Pi OS): if `node --version` is missing or older than 22.18, as the `nodejs` package of current Debian and Ubuntu releases is, install Node.js 24 from the NodeSource repository:

```bash
sudo apt update && sudo apt install -y curl git
```

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
```

```bash
sudo apt install -y nodejs
```

Get the code and install the dependencies:

```bash
git clone https://github.com/SENAI4LIFE/SiliconBench.git
```

```bash
cd SiliconBench
```

```bash
npm ci
```

Start the development server:

```bash
npm run dev
```

It opens at **`http://127.0.0.1:5173`**. Click **Open the counter example** to load a design, drop a project (`.sbproj` or `.json`), or drop a netlist (`.v`) together with its constraints (`.qsf`, `.xdc` or `.pcf`).

Build the static site (`dist/`, ready for GitHub Pages, with the HTML viewer template) and the single-file page (`dist-single/siliconbench.html`):

```bash
npm run build
```

```bash
npm run build:single
```

## Quick access

| I need to… | Go to |
|---|---|
| run it locally | [Quick start](#quick-start) |
| install the desktop app | [Desktop app](#desktop-app) |
| package my VHDL project | [Project packages](#project-packages) |
| wire my design to LEDs, buttons, an Arduino or a breadboard | [Circuit builder](#circuit-builder) |
| see which boards exist and what each one simulates | [Boards and parts](#boards-and-parts) |
| record, compare or export waveforms | [Logic analyser](#logic-analyser) |
| test a design automatically, also in CI | [Automated tests](#automated-tests) |
| write documentation for a project | [Project documentation](#project-documentation) |
| share a project as one HTML file | [HTML viewer and single file](#html-viewer-and-single-file) and [Single-file build](#single-file-build) |
| add a new board | [Board format](#board-format) |
| inspect and trace any PCB, save a board package, or import a 3D model | [Importers](#importers) |
| drive SiliconBench from an MCP client | [MCP server](#mcp-server) |
| know what the simulation does not model | [Model limits](#model-limits) |
| fix a problem | [Troubleshooting](#troubleshooting) |

## Contents

- [Quick start](#quick-start)
- [Overview](#overview)
- [Boards and parts](#boards-and-parts)
- [Circuit builder](#circuit-builder)
- [Code beside the circuit](#code-beside-the-circuit)
- [Embedded models](#embedded-models)
- [Logic analyser](#logic-analyser)
- [Automated tests](#automated-tests)
- [Project documentation](#project-documentation)
- [Project packages](#project-packages)
- [HTML viewer and single file](#html-viewer-and-single-file)
- [Single-file build](#single-file-build)
- [Desktop app](#desktop-app)
- [Linux](#linux)
- [Board format](#board-format)
- [Importers](#importers)
- [MCP server](#mcp-server)
- [Architecture](#architecture)
- [Model limits](#model-limits)
- [Tests and CI](#tests-and-ci)
- [Licences and attribution](#licences-and-attribution)
- [Folder structure](#folder-structure)
- [Troubleshooting](#troubleshooting)

## Overview

| Area | What it does |
|---|---|
| **Simulation** | The synthesised Verilog netlist runs cycle by cycle. Each top-level port is tied to a switch, button, LED or 7-segment display of the board through the pin constraints, as the vendor tools tie them. |
| **Workbench** | Panes dock side by side or stacked (1 to 4) at equal sizes. Fifteen views: PCB, top, bottom, 3D, wiring, circuit, code, schematic, components, electronics, logic analyser, layers, tests, docs and physical board. Phones get one pane with a view bar. |
| **Inspection** | The magnifier identifies each part; its card shows a 3D model, the connections to the FPGA, the pins used by the project and the datasheet link. Nets can show their live logic level on the board. |
| **3D** | The board is textured from its own artwork, with component blocks, standoffs, an optional acrylic cover with screws, and cables plugged in only while the board is powered. |
| **Library** | A card per board with its full pinout, processor, licence and links to the schematic, datasheet and design files, plus example code from the official vendor repositories. |
| **Interface** | English first, Portuguese available, light and dark themes, keyboard and touch input. Export to PNG, SVG, PDF, CSV, LaTeX, JSON and the HTML viewer; capture mode records video of a view. |
| **Physical board** | Programs and reads a real board: Arduino (STK500), ESP32 (ROM loader), Raspberry Pi Pico (UF2 and MicroPython raw REPL) and STM32 (AN3155) through Web Serial, and FPGAs through `tools/bridges/hw-bridge.mjs` (Quartus Programmer, iceprog or openFPGALoader). |

| Top-bar tab | Content |
|---|---|
| **Simulator** | The workbench with the open project |
| **Library** | Boards and open-source templates |
| **Import** | PCB (KiCad, Eagle, PADS, Gerber and Excellon), boardview and glTF importers |
| **Help** | Keyboard shortcuts and how to package a project |

The same workbench on a phone:

<p align="center">
  <img src="docs/readme-assets/screenshots/phones.png" width="800" alt="Three phone screens: the 16×2 LCD circuit, the logic analyser with the waveforms of the counter example, and the 3D view of the Cyclone V GX Starter Kit.">
</p>

## Boards and parts

| Board | What is simulated |
|---|---|
| Cyclone V GX Starter Kit (C5G) | The FPGA design, with every switch, button, LED and display, and its GPIO 2×20 header in the circuit |
| Arduino UNO R3, Nano, Mega 2560 Rev3 | Compiled `.hex` sketches in avr8js: ATmega328P on the UNO and Nano, ATmega2560 on the Mega |
| Raspberry Pi Pico | Compiled `.uf2` or `.hex` programs in rp2040js, on the first core of the RP2040 |
| Raspberry Pi Pico 2 W | Pinout and wiring |
| STM32F103C8T6 Blue Pill | Pinout and wiring |
| iCEBreaker v1.0e | Pinout and wiring; the iCE40 is not simulated in the circuit |
| ESP32-DevKitC V4 | Serial output through the local Espressif QEMU bridge; GPIO is not emulated |
| ESP32-S3-DevKitC-1, ESP32-C3-DevKitM-1, ESP32-C6-DevKitC-1, ESP32-DevKitM-1, ESP32-S2-Saola-1 | Pinout and wiring |

| Prototyping and parts | Behaviour |
|---|---|
| Breadboards (830 and 400 points) | Columns a–e and f–j joined, rails along each edge |
| Perfboard and stripboard | Pads or copper strips; a part connects only once its hole is soldered |
| LED, resistor, potentiometer, push button, slide switch, jumper, 7-segment display | Digital levels plus DC voltage/current/power, open/closed contacts and persistent component damage |
| RGB LEDs (common cathode/anode), 10-segment bar graph, multiplexed 4-digit displays, 1088AS 8×8 matrix | Individual LED branches in digital and DC models; each segment needs current limiting |
| DIP switches (4/8), removable 2/3-pin shunts, headers/sockets (1×1–20, 2×1–20), tactile/toggle switches, 4×4 keypad, encoder with push button, bussed SIP resistor networks | Electrical contacts, quadrature and resistive branches |
| 74HC00/02/04/08/32/86, 74HC74/138/161/165/595, CD4511 | Datasheet logic tables and input-net clock edges; VCC/GND required, unpowered outputs float |
| LDR, capacitors, inductor, HC-49 crystal, 1N4148/1N4007/Zener, BC547/2N2222/BC557/IRLZ44N, NE555/LM358, LM7805/AMS1117 | Placement and wiring; behaviour **not modelled**, DC open circuits (electrolytic reverse-voltage failure retained) |
| LCD 1602 (16×2, HD44780) | Text from the firmware of a microcontroller board or other digital signals over the 4-bit or 8-bit parallel bus, contrast from VO, backlight on or off |
| Relays, buzzer, SG90, DC motor/L298N, 28BYJ-48/ULN2003, DHT22, HC-SR04/501, VS1838B, DS3231, microSD | Placement and wiring; behaviour **not modelled** |
| JST-XH 2–6, 5 mm screw terminals 2/3, USB-B/C breakouts, barrel jack, IDC 2×5 | Placement and wiring |

## Circuit builder

The **Circuit** view is a bench around the simulated design. Pick a part in its library and click the canvas, or drag it in.

The library has collapsible categories, accent-insensitive English/Portuguese search and cached raster thumbnails. Each part shows **simulated** or **placement only** in the library and properties. Properties link the part family's datasheet. Click DIP segments, keypad keys or shunts to change contacts; click encoder arrows or drag its dial for quadrature, and click its centre for the push button.

**Design part** opens a dimensioned live preview with mm, mil or inch units (1 inch = 25.4 mm; 1 mil = 0.0254 mm). Generate DIP (300/600 mil), SOIC, QFP/QFN, single/dual-row headers/connectors, leaded passives or 0402–1206 SMD passives. Edit body/pad dimensions, pitch, pin numbers, names and electrical types; paste CSV/TSV pin tables. Optional truth tables implement combinational logic and must cover every binary input combination. Custom parts retain millimetre geometry, including off-grid pads, and place and wire normally. **Import/Export part library** exchanges JSON. Validated `circuit.customParts` travels in `.sbproj` and HTML viewers: at most 64 parts, 128 pins/part, 8 truth-table inputs, 32 outputs, 256 rows, 64 KiB/part and 512 KiB total.

| Action | How |
|---|---|
| Move, rotate, delete, undo | Drag; `R`; `Delete`; `Ctrl+Z` |
| Select several parts | `Shift`+click; dragging, arrow keys and `Delete` then act on the group |
| Copy, paste, duplicate | `Ctrl+C`; `Ctrl+V`; `Ctrl+D`. Wires between the copied parts and loaded sketches are included; the copy goes to the nearest place that joins no existing connection |
| Wire | Wire tool (`W`), click two pins |
| Solder | Solder tool (`S`), hold on a perfboard hole |
| Probe | Probe tool (`P`), click a pin or wire |
| Serial plotter | **Serial plotter** button in the circuit toolbar |
| Zoom and pan | Wheel or pinch; drag the background |

On a perfboard every lead needs a joint. Here the first one wets, the second is released too early and stays cold, and heating it again repairs it:

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme-assets/recordings/solder-joints-still.webp">
    <img src="docs/readme-assets/recordings/solder-joints.webp" width="800" alt="Recording: the soldering iron heats the two leads of an LED on a perfboard while a readout shows the joint temperature; after the cold joint is repaired, the green LED lights.">
  </picture>
</p>

An LED across 5 V without a resistor exceeds its 30 mA limit and fails. The inspector states the cause, and **Replace** puts in a new one:

<p align="center">
  <img src="docs/readme-assets/screenshots/limits.png" width="800" alt="Circuit view with a cracked LED on a breadboard: the inspector reports 193.5 mA above the 30 mA absolute maximum of the LED and offers the Replace button.">
</p>

- **Live logic.** FPGA output ports drive the GPIO header, input ports read it through the constraints, and the pins of an Arduino or a Raspberry Pi Pico drive and read the same nets. Hovering a pin shows its net and level. The status line warns about shorts, joined 3.3 V and 5 V rails, LEDs or segments without a current-limiting resistor and holes still to solder.
- **Probe.** Shows the digital logic level separately from the DC operating-point voltage, signed component-branch current and total part power. Current follows resistor pin 1 to 2 or LED anode to cathode; supply/output branch current follows the pin toward board ground (negative when delivering current). Board power is the sum of absolute terminal powers, not internal dissipation. Unknown measurements show **not modelled**.
- **DC solver.** Modified nodal analysis uses the existing electrical nets, property resistance values (`220 Ω`, `4.7k`, `1M`, including zero ohms), and iterated piecewise-linear LEDs, including series chains and dividers. Switches, buttons and jumpers join or separate nets. Electrolytic capacitors are open circuits at DC. Disconnected islands remain floating; singular matrices, failed diode convergence, invalid resistances and islands over the numerical budget report **not modelled** without fabricated voltages. Digital logic levels retain the digital connectivity rules; DC voltages also feed the ADC of the AVR boards and of the Pico.
- **Ratings and replacement.** LEDs target 20 mA (the WP7113ID forward-voltage test current) and use its 30 mA continuous absolute maximum; carbon-film resistors use the CFR-25 0.25 W rating; MCU outputs use the ATmega328P and ATmega2560 absolute maxima of 40 mA per pin and 200 mA through VCC or GND; the outputs of a Raspberry Pi Pico share the 50 mA that the RP2040 datasheet allows for all pins together; the UNO USB path uses schematic F1's 500 mA hold current. These are device-specific reference ratings, not universal component specifications. Warm glow from 80% to 100% of a rating is a visual heuristic. Failures show measured values and limits, a brief smoke animation (disabled with reduced motion), resistor scorch, cracked LED lens or bulged capacitor. The status line lists failures. **Replace** in part properties clears that part's damage, including damaged pins or lifted board pads. An unsafe circuit can damage a replacement again.
- **Serial plotter.** Reads complete serial lines such as `temperature:23.5, target:25` or tab-separated values, and plots up to eight series with autoscale and pause.
- **Arduino.** Select an UNO, Nano or Mega 2560 and load a compiled `.hex` (Arduino IDE: *Sketch → Export Compiled Binary*, or `arduino-cli compile -e`). The ATmega328P, or the ATmega2560 of the Mega, runs in [avr8js](https://github.com/wokwi/avr8js) (MIT) in a worker, with timers, ADC, EEPROM, UART, TWI (Wire) and RESET; the serial monitor shows the output of `Serial` and slowdown is displayed when it falls behind 16 MHz. The 54 digital and 16 analog pins of the Mega are in the circuit; `Serial1` to `Serial3` run at their baud rate without reaching D14 to D19.
- **Raspberry Pi Pico.** Select a Pico and load a `.uf2` or `.hex` file built with the Pico SDK, MicroPython or the Arduino core for the RP2040. The first core runs in [rp2040js](https://github.com/wokwi/rp2040js) (MIT), which SiliconBench completes where programs need more: cycle times of the PIO, UART, I2C and SPI with their DMA requests, PWM inputs, ADC round robin and restarts.
  - *Serial monitor.* It shows the USB serial port of the program. Before the program opens that port, and in programs without USB, it shows UART0 on GP0 and GP1. A typed line is sent with CR LF, as terminals do for MicroPython.
  - *Pins.* Inputs take the level of the circuit, or compare the voltage of a divider with the datasheet limits of 0.8 V and 2.0 V. GP26 to GP28 are measured against ADC_VREF. The LED follows GP25, RUN to GND stops the chip, and a pin above 3.6 V gives a warning.
  - *Speed.* The computer runs every instruction, so a program that never sleeps can fall behind the 125 MHz or 200 MHz of the chip. The status line then shows the percentage of real time.
  - *Boot ROM.* Parts of the boot ROM of the chip are licensed for use on the chip only, or under the GPL, so SiliconBench has its own ROM with the same functions. Its floating-point results can differ from those of the chip in the last digits.
- **SSD1306 OLED.** Two modules run a model of the SSD1306 controller (Solomon Systech datasheet rev 1.1): the command set, page/horizontal/vertical addressing, segment remap, COM scan direction, display offset, start line, multiplex ratio, inversion and display on/off. The panel lights only with VCC above 3 V and the charge pump enabled (`8Dh 14h`), as on the real module. Scrolling motion, contrast levels and reads are not modelled.
  - *4-pin I2C (address 0x3C).* Wire SCL/SDA to A5/A4 (D21/D20 on the Mega, or an I2C pair such as GP5/GP4 on the Pico) for the Wire library (TWI), or to any GPIO for bit-banged I2C; the module's 4.7 kΩ pull-ups are modelled. TWI transfers take the bus time set by TWBR and the prescaler, SCL = F_CPU / (16 + 2·TWBR·prescaler): 9 SCL periods per byte, so a full 1024-byte frame at 400 kHz takes about 23 ms (about 40 frames/s, the SSD1306 maximum of 400 kHz).
  - *7-pin SPI (GND, VCC, D0, D1, RES, DC, CS).* 4-wire SPI, MSB first, sampled on the rising D0 (SCLK) edge, D/C# taken with the eighth bit, CS# low selects, RES# low resets the registers (GDDRAM kept). Use D13 (SCK) → D0 and D11 (MOSI) → D1 for the SPI peripheral (D52 and D51 on the Mega, or an SPI pair such as GP18 and GP19 on the Pico); CS, DC and RES go on any pin. Modes 0 and 3 latch correctly; modes 1 and 2 shift the byte by one bit, as the panel samples on the other edge. Software SPI (shiftOut) works on any pins. The SSD1306 limit is 10 MHz (tcycle ≥ 100 ns); the Uno's fastest SPI clock, F_CPU/2 = 8 MHz, is within it.
  - *Software buses in real time.* When a bus's nets touch only GPIO pins of emulated boards, display pins and breadboard or perfboard contacts, or are tied to a supply, each GPIO change is resolved directly instead of through a full circuit evaluation. Bit-banged I2C then runs faster than real time; with resistors, other parts or FPGA nets on the bus the full evaluation is used and edges faster than the circuit update rate are not resolved.
  - *Libraries.* U8g2 and Adafruit_SSD1306 use the same initialisation (charge pump `8Dh 14h`, `AFh`), Wire at 100 or 400 kHz, and SPI mode 0, MSB first, up to 8 MHz on the Uno; the I2C and SPI paths above are what they drive. As on the real modules, their A1h/C8h setting (segment remap, COM scan decrement) shows an upright image; A0h/C0h show it rotated by 180°.
  - *Drawing.* Each module shows its outline, four mounting holes, header, glass, FPC tail and the active area at the panel's pixel pitch with the dark gap between pixels (0.96 in: 21.74 × 10.86 mm, 0.17 mm pitch, 0.15 mm pixels). *Side: Back* shows the parts on the back (regulator, pull-ups, boost converter, FPC pads). *Panel colour* selects white, blue or yellow/blue (rows 0–15 yellow) for the SSD1306.
- **Colour OLEDs.** Two RGB modules, 7-pin header VCC, GND, DIN, CLK, CS, DC, RST, both 4-wire SPI:
  - *SSD1351, 1.5 in, 128 × 128, 65k or 262k colours* (recommended for colour and image quality). Column/row window (15h, 75h), RAM write (5Ch), A0h remap and colour depth, start line, offset, display modes and the FDh command lock are modelled; argument bytes are accepted as data (as the Adafruit and ESPHome drivers send them) or as commands. Hardware SPI on the Uno runs at 8 MHz.
  - *SSD1331, 0.95 in, 96 × 64, 65k or 256 colours.* All command arguments go with D/C# low. The drawing commands line (21h), rectangle with fill (22h, 26h), copy (23h), dim (24h) and clear (25h) are modelled.
  - Colours follow the reference drivers' initialisation (SSD1351 A0h = 74h, SSD1331 A0h = 72h give RGB order, upright); toggling the colour-order, column-remap or COM-scan bit swaps red/blue or mirrors the image. Scrolling, grey-scale tables and contrast as brightness are not modelled.
  - Video throughput on an Uno is set by the serial port, not the panel: at 2 Mbaud a 128 × 72 RGB565 window (18 432 bytes) refreshes 10.8 times per second; a full 128 × 128 frame needs 32 768 bytes (6.1 frames/s). The Uno's 2 KB of RAM cannot hold a colour frame.
- **16×2 LCD.** The LCD 1602 runs a model of the HD44780U controller with character ROM A00: every instruction, 4-bit and 8-bit transfers, display RAM, eight custom characters, display shift, underline and blinking cursor, and reads of the busy flag and data.
  - *Wiring.* VSS to GND, VDD to 5 V, R/W to GND, and RS, E and D4 to D7 on any GPIO pins, as `LiquidCrystal lcd(rs, e, d4, d5, d6, d7)` expects. RS, R/W and the data pins have internal pull-ups, so an open R/W reads high and nothing is written.
  - *Contrast.* The text follows VDD − VO: invisible at 3 V or less and full at 4.5 V. With a 10 kΩ potentiometer between 5 V and GND, the text shows with VO below 2 V, so the default 50% wiper position leaves it blank. The linear scale is a heuristic.
  - *Backlight.* Lit with 3 V or more from A to K. Its current is not modelled, so choose the series resistor from the module's datasheet.
  - *Timing.* Measured on the clock of the board that drives E: 10 ms after power-on, 1.52 ms for clear and home, 37 µs for other instructions. As on the real controller, writes sent while it is busy are ignored. Without an emulated board on E, the controller is always ready.
- **Serial input to the Arduino.** In *Firmware and serial*, type a line and press Enter (sent with LF), or send a file as raw bytes. Bytes reach the USART one character time apart at the baud rate and frame format the sketch set (for example 86.8 µs per byte at 115200 8N1), like a host serial port; bytes sent while the receiver is disabled are lost. The emulated USART has a one-byte receive buffer (the chips have two) and sets UDRE one character time after a write, so a sketch that polls and echoes at full line rate can lose bytes that hardware would keep; the Arduino core's interrupt-driven `Serial` is not affected at normal rates. Up to 16 MiB can be queued.
- **Soldering.** Choose the alloy (Sn63/Pb37, Sn60/Pb40, SAC305) and the iron temperature. A first-order thermal model heats the pad toward the tip; the board shows a thermal-camera heat map, the solder melting and wetting, and a live readout. Releasing before wetting leaves a cold joint that does not conduct; staying molten too long bridges to a neighbouring joint. The **Model** note states that these thresholds are a teaching heuristic.
- **ESP32 bridge.** Espressif QEMU (GPL-2.0) runs on your computer as a separate program. Install it with ESP-IDF (`python $IDF_PATH/tools/idf_tools.py install qemu-xtensa`), start `node tools/bridges/esp32-bridge.mjs`, paste the printed `ws://127.0.0.1:8765/?token=…` address into the ESP32 part and choose a merged flash image (`esptool.py --chip esp32 merge_bin --fill-flash-size 4MB -o flash_image.bin @flash_args`). The serial output appears in the part's monitor.

Circuits are saved with the project and in the browser. Older circuit documents migrate and keep their breadboard and perfboard contacts.

The optional, validated `damage` map is saved with the circuit document. Older documents without it load undamaged. LED and overheated resistor failures become open circuits; damaged MCU pins stop driving; a vented capacitor remains a DC open circuit. A tripped UNO USB polyfuse removes the board's 5 V rail and MCU output drives. It resets only after the prospective load current is safe continuously for the reset delay; a short left in place prevents reset. The separate idealised 3.3 V rail is not fed through this fuse model.

**Electrical sources and explicit heuristics.** [Kingbright WP7113ID](https://www.kingbrightusa.com/images/catalog/SPEC/WP7113ID.pdf) supplies the reference LED continuous rating and test current. [Yageo CFR carbon-film resistors](https://www.yageo.com/upload/media/product/productsearch/datasheet/lr/Leaded-R_CFR_1.pdf) supplies the CFR-25 power rating. [ATmega328P datasheet](https://ww1.microchip.com/downloads/en/DeviceDoc/Atmel-7810-Automotive-Microcontrollers-ATmega328P_Datasheet.pdf), absolute maxima §28.1 and typical output-voltage/current curves, supplies the MCU limits and the basis for the output approximation. The [ATmega640/1280/1281/2560/2561 datasheet](https://ww1.microchip.com/downloads/aemDocuments/documents/OTH/ProductDocuments/DataSheets/ATmega640-1280-1281-2560-2561-Datasheet-DS40002211A.pdf) gives the same absolute maxima. The [RP2040 datasheet](https://datasheets.raspberrypi.com/rp2040/rp2040-datasheet.pdf), section 5.5.3, supplies the input levels, the pull resistances and the total current of the Pico. [UNO R3 schematic](https://docs.arduino.cc/resources/schematics/A000066-schematics.pdf) identifies F1, MF-MSMF050-2. A PTC hold-current designation is not a guaranteed trip current or trip time.

All of these implementation choices are **heuristics**, also labelled in code and **Circuit model sources** in the UI:

- Nominal 5 V / 3.3 V rails have 0.5 Ω source resistance; board ground pins share the reference. MCU output resistance is a linear 25 Ω fit to typical ATmega328P curves at 5 V, used on both source and sink sides and also for the ATmega2560; it does not reproduce a full output curve or its temperature/supply dependence. FPGA 3.3 V LVTTL and the outputs of the Pico use 50 Ω, without claiming a specific device drive configuration. Weak pull-ups use 30 kΩ (within the ATmega328P datasheet's 20–50 kΩ range), and the pull-ups and pull-downs of the Pico 65 kΩ (the middle of the RP2040 datasheet's 50–80 kΩ). Supply paths and output paths are independent approximations; no board core/quiescent consumption is included. MCU VCC/GND stress uses the larger of summed sourced and summed sunk external output currents. UNO fuse stress includes delivered 5 V and sourced output current.
- LED colour knees are 2.0 V red, 2.1 V yellow, 2.2 V green, 3.2 V blue/white, with 15 Ω series slope. These are typical colour defaults, not guaranteed bins from one WP7113 variant. A red LED with 220 Ω at 5 V gives `(5 − 2)/(220 + 15 + 0.5) = 12.74 mA`; omitting source/diode slope gives 13.64 mA. Segment LEDs use the same approximation and limits individually. The visual on threshold is 1 µA, not a brightness specification.
- Damage occurs continuously above a rating for 2 s, or immediately strictly above twice the rating. The UNO fuse uses that same simplified trip rule and resets after 5 s of safe prospective load. Neither timing rule predicts real damage or PTC behaviour. Capacitor reverse voltage above 1 V uses the same damage timing; this is a heuristic, not a universal reverse-voltage rating. Electrical exposure follows observed operating points and elapsed circuit runtime, independent of the FPGA speed control; no junction temperature or cumulative fatigue is calculated.
- A pad continuously above 400 °C for more than 5 s lifts and no longer joins a strip, seated lead, wire or solder bridge, even if solder is subsequently reapplied. This is a heuristic; use Replace on the board to restore it. The 450 °C iron setting allows exercising this model. Existing solder heating uses heuristic ambient 25 °C, time constant 1 s, neighbouring-tip fraction 0.45 and neighbouring time-constant multiplier 2.2; wetting margin 40 °C and molten bridge dwell 2.5 s are teaching heuristics.
- Numerical heuristics: off-diode conductance 1 pS regularises dangling terminals (reported off current is zero); a zero-ohm resistor uses 1 µΩ. The solver allows 100 diode iterations, a 10 nV state tolerance and 512 MNA unknowns per connected island. These are numerical limits, not device specifications.

## Code beside the circuit

The **Code** view holds the source of an Arduino UNO, Nano or Mega 2560 in the circuit. *Edit code beside the circuit* in the board's *Firmware and serial* section opens it in a second pane next to the circuit; on a phone it opens as its own tab. The source is saved with the circuit.

- **Sketch (.ino).** `arduino-cli` compiles it on your computer through a local bridge: install the AVR core (`arduino-cli core install arduino:avr`), start `node tools/bridges/avr-bridge.mjs` and paste the printed `ws://127.0.0.1:8768/?token=…` address. The bridge builds for `arduino:avr:uno`, `arduino:avr:nano:cpu=atmega328` or `arduino:avr:mega:cpu=atmega2560` and returns the Intel HEX, the build log and the DWARF line table read by `avr-objdump --dwarf=decodedline` (found through the build properties, or `--objdump`).
- **Model (.json).** On an UNO or Nano, a siliconbench-model is quantised and compiled in the browser, as in *Load model*.
- **Compile and upload** replaces the board's firmware. Compiler errors and warnings for the sketch are listed with their line; selecting one selects that line. JSON syntax errors and layer errors point at their line in the model file.
- **Run/Pause, Reset and the serial monitor** act on the same simulation as the circuit.
- **Show execution** samples the program counter of the emulated AVR after instruction batches of random length (500 to 1500 instructions) and marks the source lines where it was found, with the share of samples; the strongest mark is the most frequent location over the last few tenths of a second. Samples outside the sketch, such as `delay()` in `wiring.c`, are reported by file. Firmware without a line table (a loaded `.hex`, or a build without `avr-objdump`) and source edited after the build show no marks and say why. With *Show execution* off, the emulator takes no samples.

<p align="center">
  <img src="docs/readme-assets/screenshots/code.png" width="800" alt="Circuit and Code views side by side: a sketch fades an LED with a software PWM, and Show execution marks the loop lines where the processor spends its time.">
</p>

## Embedded models

A dense neural network runs as real firmware on the emulated ATmega328P. Load a `siliconbench-model` file with **Load model (.json)** in the *Firmware and serial* section of an UNO or Nano, or use `compile_model` on the MCP server. The model is quantised to int8, compiled to AVR machine code and executed on the emulated CPU, where its cycles, flash and SRAM are measured.

```json
{
  "format": "siliconbench-model", "version": 1, "name": "Joystick direction",
  "inputs": [{ "pin": "A0" }, { "pin": "A1" }],
  "layers": [
    { "weights": [[0.8, -0.2], ...], "bias": [0.1, ...], "activation": "relu" },
    { "weights": [[...], ...], "bias": [...], "activation": "linear" }
  ],
  "classes": [{ "label": "center", "pin": "D2" }, { "label": "up", "pin": "D3" }, ...],
  "busyPin": "D13",
  "calibration": [[2.5, 2.5], [0.1, 4.9], ...]
}
```

| Item | Implementation |
|---|---|
| Inputs | 1 to 6 analog pins (A0–A5) in volts, sampled by the ADC on AVcc = 5 V with ADLAR, one 8-bit reading per input (ATmega328P §24). Prescaler 128 gives a 125 kHz ADC clock: 13 ADC clocks per conversion, 25 for the first after enable |
| Network | Up to 6 dense layers of up to 128 units; hidden layers use ReLU, the output layer is linear and the class is its argmax (first index on ties) |
| Quantisation | TensorFlow Lite int8 conventions: symmetric per-tensor weights (±127), int32 bias at input × weight scale, activations with zero point −128 and scale from the calibration peak. Requantisation uses a 16-bit multiplier and a rounding right shift, so the multiplier error is below 2⁻¹⁵. Without `calibration`, 2048 uniform samples over 0–5 V are used |
| Outputs | The class pin goes high and the others low; the label is printed at 115 200 Bd (U2X, UBRR0 = 16, 2.1 % error). `busyPin` is high during sampling and inference |
| Memory | Weights and labels in flash, read with LPM; activations in SRAM. Firmware must fit the 30 720 B below the UNO boot section |
| Verification | Every compile runs sample inputs on the emulated CPU and requires the scores, class, pins and serial label to match a bit-exact integer reference |

The report lists flash, SRAM, inference cycles, ADC time, the loop period and the top-1 agreement between the int8 and float models on the calibration set. Inference cycles come from the emulator and count every AVR instruction at its datasheet cycle count.

`public/examples/tinyml/joystick.sbproj` is a ready project: two potentiometers on A0 and A1 act as joystick axes and a 2-12-5 network lights one of five LEDs. Drag a wiper slider in the inspector to move the stick:

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme-assets/recordings/joystick-model-still.webp">
    <img src="docs/readme-assets/recordings/joystick-model.webp" width="800" alt="Recording: dragging the wiper sliders of two potentiometers makes the network light the right, left, up and down LEDs in turn.">
  </picture>
</p>

### Agents on the bench

The MCP server (stdio, `npm run mcp`) lets an agent in any MCP client operate a circuit headlessly: `bench_open` loads a `.sbproj` or circuit (optionally with a `.hex`, `.uf2` or model as firmware), `bench_set` presses buttons, moves switches and sets part properties such as a potentiometer wiper, `bench_serial` writes to the serial port of an Arduino or a Raspberry Pi Pico, `bench_run` advances simulated time and `bench_read` returns pin levels, voltages, LEDs, damage and the serial output since the last read (at most the last 4000 characters per board). Microcontrollers execute every cycle of each interval, up to 200 million MCU cycles per call. SiliconBench itself does not call a language model or any network service.

## Logic analyser

Open **Logic analyser** in the view bar. Ports are sampled every clock cycle while the view is open.

| Group | Functions |
|---|---|
| **VCD files** | Export the recorded ports as IEEE 1364 VCD for GTKWave (timescale from the clock rate); import a reference VCD, for example from `ghdl --vcd`, to overlay it with per-signal mismatch markers |
| **Trigger** | Rising or falling edge of a one-bit port, or a port equal to a value (decimal, `0x` or `0b`), with a pre-trigger fraction; capture freezes when it fires |
| **Navigation** | Zoom, pan, fit and follow; wheel zooms, Shift+wheel or drag pans, two fingers pinch |
| **Cursors** | Cursors A and B with Δt and every port and reference value at each cursor |

The dashed rows below are an imported reference VCD; the shaded second does not match it:

<p align="center">
  <img src="docs/readme-assets/screenshots/analyser.png" width="800" alt="Logic analyser with the counter example: the waveforms of sw, key, ledr, ledg and hex0 to hex3, each over its dashed reference, cursors A and B one second apart, and a shaded mismatch in ledg, hex0 and hex1.">
</p>

Each port keeps up to 8192 transitions. Imported files stay on the device (20 MB maximum).

## Automated tests

A project can carry test suites in `tests`. They run from the **Tests** view, which can sit in a pane next to the board, in real time (at the toolbar speed) or fast. Every scenario powers the board off and on first, and any interaction with the board stops a run.

<p align="center">
  <img src="docs/readme-assets/screenshots/tests.png" width="800" alt="Tests view beside the board: 7 of 7 checks passed in 2 scenarios, with the expected values of every step.">
</p>

- **Step scenarios** list `steps`, each of which can `set` inputs, `press` a button, `run` a number of cycles and `expect` values.
- **Replay scenarios** take the suite `stimulus`, a timeline of `[ms, input, bit string]` pin levels such as a testbench drives, and replay it between `from` and `to`. They then compare `checks` at given times. Levels go through the board's active level, so a `0` on an active-low button presses it.
- **Expectations** compare a `port` or `pin` value (number, `0b…` or `0x…`), a 7-segment `display` as text (`"012A"`, most significant digit first), or `leds` as a bit string for the listed indices.

Except for checks at `from`, a check at time *t* reads the outputs after every clock cycle before *t* and before the stimulus at *t* is applied, as a testbench that samples and then drives would. Every scenario starts from power-on with the inputs at their board defaults. Replay first preloads all stimulus through `from` (inclusive), so checks at `from` already see that stimulus. In both the browser Tests view and the CLI, failed or incomplete scenarios make the whole run unsuccessful; success requires complete, non-empty assertions. Suites can be exported and imported as `tests.json`; `package_project.py --tests` and `build-single.mjs --tests` add them to a package.

**In CI**, the same engine runs from the command line and exits non-zero on any failed or incomplete scenario:

```bash
npm run test:project -- path/to/project.sbproj --junit reports/junit.xml --json reports/results.json
```

The JUnit XML follows the schema used by GitHub and GitLab test reporters ([tools/cli/siliconbench-junit.xsd](tools/cli/siliconbench-junit.xsd)). A GitHub Actions job:

```yaml
name: Project tests
on: [push, pull_request]
jobs:
  simulate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0
      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0
        with:
          node-version: '22.18'
          cache: npm
      - run: npm ci --ignore-scripts
      - run: npm run test:project -- public/examples/counter/counter.json --junit reports/junit.xml
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: project-test-reports
          path: reports/
```

**Circuit tests.** Circuits with firmware for an Arduino or a Raspberry Pi Pico are tested with `--circuit-tests`, a `siliconbench-circuit-test` file whose cases run in order on a fresh copy of the stored circuit. Steps set a part property (`{"set": "px", "prop": "position", "value": "95"}`), press a button, move a slide switch, send serial text, `run` a number of milliseconds, wait for a serial line (`{"waitSerial": "u", "line": "right", "timeout": 50}`, or `contains`), and expect a pin level or voltage (`{"expect": "u:D6", "level": 1}`, `{"expect": "u:A0", "volts": 2.5, "tolerance": 0.05}`) or an LED state. Times are simulated; a case is limited to 60 s and a file to 600 s. A wrong value is a failure, a missing part or pin is an error, and both name the step and the simulated time in the JUnit report.

```bash
npm run test:project -- public/examples/tinyml/joystick.sbproj --circuit-tests public/examples/tinyml/joystick.tests.json --junit reports/junit.xml
```

## Project documentation

A project can carry its own documentation pages in `docs`. They appear in the **Docs** view, so a page can sit next to the board while you test. Each page is a list of blocks:

| Block | Content |
|---|---|
| `markdown` | Text with headings, lists, tables, code, bold, italics and `https` links; raw HTML is escaped |
| `note` | Highlighted text, `tone` `info`, `warning` or `success` |
| `image` | `src` as a `data:image` URL, an `https` URL or a relative path, with `alt` and `caption` |
| `pdf` | A PDF document shown inline, from a `data:application/pdf` URL, an `https` URL or a relative path |
| `signals` | Live readouts of ports (`bin`, `hex`, `dec`) or pins (`level`) |
| `controls` | Buttons that toggle or press board inputs |
| `scenario` | Steps that `set` inputs, `press` buttons, `run` cycles and `expect` values, each with a pass or fail mark |
| `fsm` | A state diagram tied to the running design. The state whose `code` equals bits `lsb`…`lsb + width - 1` of `port` is highlighted live. Each transition (`from`, `to`, `label`, optional `bend` in pixels) is clickable: it applies its `set` entries to the board inputs, then holds its `press` button for 200 ms |
| `measurements` | A table of readings: each row has `ref`, `quantity` and `value`, with optional `pin`, `net`, `unit` and `note`. Clicking a ref centres that part in the PCB view, turning the board to its side. **Export CSV** writes the rows as RFC 4180 CSV; text a spreadsheet would run as a formula is quoted |

<p align="center">
  <img src="docs/readme-assets/screenshots/docs.png" width="800" alt="Docs view beside the board: the page of the counter example with a table of the controls, live signals and buttons that act on the board.">
</p>

Pages are edited in the app: **Edit** opens the blocks as JSON with a live preview, **Add block** inserts a template and **Add PDF** turns a PDF on the device into a page. Edits are saved in the browser, and **Restore original** goes back to the project's pages. The pages move as `docs.json`, which `package_project.py --docs` and `build-single.mjs --docs` add to a package.

## Project packages

`tools/cli/package_project.py` reads `VHDL_FILE`, `VHDL_INPUT_VERSION` and `TOP_LEVEL_ENTITY` from a Quartus `.qsf`, synthesises with `ghdl --synth --out=verilog` and writes a package. It needs Python 3.8+ and GHDL (`--ghdl` or the `GHDL` variable):

```bash
python tools/cli/package_project.py path/to/project.qsf -g CLK_HZ=1000 --clock-hz 1000 --board c5g
```

Projects for boards with other toolchains use the pin file itself, a Vivado `.xdc` or an icestorm `.pcf`, with the top entity and the sources given on the command line:

```bash
python tools/cli/package_project.py path/to/pins.xdc --top top --source pkg.vhd --source top.vhd --board my-board
```

A browser runs a few million cycles per second, well below a 50 MHz board clock. Synthesise with reduced timing generics and pass the same rate to `--clock-hz`, so that times on screen match the real board.

A package (`format: "siliconbench-project"`) carries `name`, `board`, `top`, `clockHz`, the netlist, the constraints file (`name` and `text`), and optional `details`, `roles`, `roleLabel`, `docs`, `tests` and `circuit`. **Save project** in the toolbar writes all of it, with your edits, to a `.sbproj` file that opens again from the start page. Older package formats are converted when they load.

### Compile Verilog in the app

Choose **Write Verilog** beside the drop area on the start page. Add, rename, remove or upload `.v` / `.sv` sources, paste or upload `.qsf`, `.xdc` or `.pcf` constraints, select the board, top entity and clock, then choose **Compile and simulate**. Sources are limited to 32 files, 1 MiB each and 4 MiB total; their order is the compilation order.

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme-assets/recordings/compile-verilog-still.webp">
    <img src="docs/readme-assets/recordings/compile-verilog.webp" width="800" alt="Recording: a Verilog module and its pin constraints are entered in the app and compiled, and a light sweeps across the ten red LEDs of the Cyclone V GX Starter Kit.">
  </picture>
</p>

The first compile asks before downloading about 80 MB of YoWASP Yosys 0.70.1258 (ISC licence) from jsDelivr. HDL is processed locally on your device and is not uploaded. jsDelivr receives your IP address and request metadata, such as browser and requested files; compiler downloads omit credentials and referrer information. Every JavaScript, WASM and resource file is checked against its pinned byte size and SHA-256 before execution. Synthesis runs in a dedicated Web Worker with verified blobs, a fetch allowlist and several network and storage APIs disabled. Messages are validated, and the worker is terminated after each compile. Download progress is shown; **Cancel** or Escape aborts downloads, terminates synthesis and restores the editor. Downloads and synthesis have a two-minute timeout.

Later compiles may reuse the browser's HTTP cache, subject to settings and eviction. Offline compilation requires every compiler asset to remain cached and is not guaranteed, including in the desktop app and exported HTML viewers. If assets are unavailable, reconnect and choose **Compile and simulate** to retry. Projects with sources show **Edit HDL** in the simulator toolbar; recompiling keeps the current docs, tests and circuit. The optional `sources` array (`{name,text}[]`) travels in saved `.sbproj` packages and HTML viewers.

**Português:** a primeira compilação pede autorização para baixar cerca de 80 MB do YoWASP Yosys 0.70.1258 (licença ISC) do jsDelivr. O HDL é processado localmente no dispositivo e não é enviado. O jsDelivr recebe seu endereço IP e metadados das requisições, como navegador e arquivos solicitados; os downloads omitem credenciais e informações de referência. O tamanho e o SHA-256 de todos os arquivos são verificados antes da execução em um Web Worker dedicado. O cache depende das configurações e pode ser removido; a compilação offline exige todos os arquivos em cache e não é garantida, inclusive no aplicativo desktop e nos visualizadores HTML. Se os arquivos estiverem indisponíveis, conecte-se à internet e escolha **Compilar e simular** para tentar novamente. **Cancelar** ou Escape interrompe o download e a síntese e restaura o editor; há um tempo limite de dois minutos.

### Compile VHDL in the app

VHDL is synthesised by GHDL (GPL-2.0, installed separately) on your computer, the same `ghdl -a` and `ghdl --synth --out=verilog` flow as `tools/cli/package_project.py`. Start the local bridge and paste the address it prints into the HDL editor:

```bash
node tools/bridges/ghdl-bridge.mjs            # or: --ghdl path/to/ghdl, --port 8767
```

Upload or add `.vhd` / `.vhdl` sources in compilation order (packages first), then set the top entity, the VHDL standard (2008, 1993 or 1987) and any top-level generics as `NAME=VALUE`, comma separated. Sources must be all Verilog or all VHDL. The bridge listens on 127.0.0.1 only, requires the printed token, runs GHDL without a shell in a temporary folder that it deletes afterwards and stops each step after two minutes. The project keeps the sources and the GHDL settings; exported HTML viewers contain only the netlist, so they still open without GHDL.

**Português:** o VHDL é sintetizado pelo GHDL no próprio computador. Inicie `node tools/bridges/ghdl-bridge.mjs`, cole no editor HDL o endereço exibido (com o token), adicione os arquivos `.vhd`/`.vhdl` na ordem de compilação e informe a entidade de topo, o padrão VHDL e os generics. O visualizador HTML continua usando apenas a netlist.

## HTML viewer and single file

**Export → HTML viewer of the project (single file)** writes one self-contained HTML file with the open project, its board, docs (images and PDFs embedded), tests and circuit, including the edits made in the app. Simulation opens offline in a modern browser; in-app HDL compilation needs the separately downloaded compiler assets described above. The viewer can itself export again, so a project page is updated by opening it, editing and exporting, with no rebuild. The web build and the desktop app ship the viewer template (`viewer.html`); a single-file page carries it within itself.

## Single-file build

```bash
npm run build:single
```

```bash
node tools/build/build-single.mjs --project path/to/siliconbench_project.json --out project.html --title "SiliconBench · Project"
```

The page embeds the board, the project and the app, all compressed, and opens from disk with no server. `--docs docs.json` and `--tests tests.json` add documentation and tests. `--extension snippet.html` adds HTML and scripts that run once the app is ready; they can use `window.siliconbench` and `window.SiliconBenchI18n.add(lang, strings)`. `--legacy-api` exposes the `window.simulador` API of older extensions and runs the engine on the main thread. `--boardview board.brd` builds the page from a boardview (`.brd`, `.bvr`, `.cad`, `.bdv`); without `--project` it is a PCB inspection project with no netlist (`"origin": "boardview"`), which opens the PCB, Top, Bottom, 3D and Docs views. `--pcb board.kicad_pcb` does the same from a KiCad board (`"origin": "inspection"`). `--pcb-view` opens the project directly in the PCB view, beside its docs when it has any. `--template` writes the empty viewer template. `package_project.py --html out.html` runs the same build in one step.

## Desktop app

The desktop app wraps the same build in [Tauri](https://tauri.app) and runs simulations offline. In-app HDL compilation needs the separately downloaded compiler assets described above.

The [latest release](https://github.com/SENAI4LIFE/SiliconBench/releases/latest) has the installer for 64-bit Windows 10 or later. It is not digitally signed, so Windows may ask for confirmation; the release notes give the SHA-256 to check the file first. The app for the other systems is built from the source code.

Building it needs Rust ([rustup.rs](https://rustup.rs)) and, on Windows, the Microsoft C++ build tools:

```bash
npm run desktop:build
```

| Platform | Output |
|---|---|
| Windows | `SiliconBench.exe` and the installer `SiliconBench_<version>_x64-setup.exe` in `release/` (also in `src-tauri/target/release/`) |
| Ubuntu / Debian | `SiliconBench` in `release/`, plus the `.deb` and AppImage in `src-tauri/target/release/bundle/` (see [Linux](#linux) for the libraries) |
| CI | The `Desktop builds` workflow (`.github/workflows/desktop.yml`) builds all three on a version tag or by hand |

`npm run desktop:dev` opens the app on the Vite dev server. The window has a single native permission, opening validated `https` links in the system browser. **Save project** and the exports go to the Downloads folder.

## Linux

The web app, the single-file page, the tests, the MCP server and the bridges run on Linux as on Windows. CI runs the type check, the tests and both builds on Ubuntu and Windows; the bridges' own programs are not installed there, so the tests that need them are skipped. Paths are built with `node:path` and every bridge looks for its program under its Linux name.

**Desktop app.** Tauri on Linux uses WebKitGTK. Install the build libraries and Rust, then build:

```bash
sudo apt install -y build-essential curl wget file libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf
```

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

```bash
. "$HOME/.cargo/env"
```

```bash
npm ci && npm run desktop:build
```

```bash
./SiliconBench
```

**Physical boards.** Serial boards (Arduino, ESP32, Raspberry Pi Pico, STM32) are reached through Web Serial, which Chrome, Chromium and Edge provide and WebKitGTK does not: on Linux, open the **Physical board** view from `npm run dev` or the built site in one of those browsers. Your user needs access to the serial devices; log out and back in after:

```bash
sudo usermod -aG dialout $USER
```

**Local bridges.** The bridges started with `node tools/...` look for these programs on the `PATH`, or take a path option:

| Bridge | Program on Linux | Install |
|---|---|---|
| `tools/bridges/ghdl-bridge.mjs` | `ghdl` built with synthesis (`ghdl --synth`; `--ghdl`) | `sudo apt install -y ghdl`, or a release from the GHDL project |
| `tools/bridges/avr-bridge.mjs` | `arduino-cli` (`--arduino-cli`) with the `arduino:avr` core; `avr-objdump` from that core (`--objdump`) | The Arduino CLI release archive, then `arduino-cli core install arduino:avr` |
| `tools/bridges/esp32-bridge.mjs` | `qemu-system-xtensa` (`--qemu`) | ESP-IDF: `python3 $IDF_PATH/tools/idf_tools.py install qemu-xtensa`, then `. $IDF_PATH/export.sh` in the bridge's shell to put it on the `PATH`, or pass its full path with `--qemu` |
| `tools/bridges/hw-bridge.mjs` | `jtagconfig`, `quartus_pgm` (`--quartus`), `iceprog` or `openFPGALoader` | Quartus Programmer in `/opt/intelFPGA_lite`, `/opt/intelFPGA`, `/opt/altera` or `~/intelFPGA_lite`, or `QUARTUS_ROOTDIR`; `sudo apt install -y fpga-icestorm openfpgaloader` |

All bridges listen on 127.0.0.1 only and require the token they print. Each one closes its port after 10 minutes without a connected page (`--idle-minutes N`; `0` keeps it open until Ctrl+C) and stops the programs it started. The ESP32 bridge talks to QEMU through its standard input and output, so QEMU opens no port. They accept pages served from localhost, the desktop app and local files; a page served from any other address needs `--origin https://host` with its exact origin.

USB-Blaster and iCE40 programmers also need the udev rules that come with Quartus and with icestorm or openFPGALoader, so that they open without `sudo`.

## Board format

A board package is a folder in `public/boards/<id>/` with `board.json` and its SVG art. `public/boards/index.json` lists the folders. A package can also travel as one JSON object, `{ "def": …, "front": "<svg…>", "back": "<svg…>" }`, which is what the importer downloads and what the single-file build embeds.

`board.json` (`format: "siliconbench-board"`, `formatVersion: 1`, semver `version`):

| Field | Content |
|---|---|
| `id`, `name`, `vendor`, `device` | Identity; `id` is lowercase letters, digits and dashes |
| `units` | Drawing size (`width`, `height`) and `mmPerUnit` |
| `pcb` | PCB rectangle `[x, y, w, h]` in drawing units |
| `art` | `front` and optional `back` SVG file names |
| `clock` | Board clock `pin` and signal `name` |
| `inputs` | `id`, `mode` (`toggle` or `momentary`), `pins` with `active` level (or `count` for board-only switches), `label`, `labels`, `keys`, `side`, `initial` |
| `outputs` | `id`, `kind` (`led` or `segments`), `active` level, `pins` or `groups`, `label`, `enable` (group index to `[inputId, index]`) |
| `categories` | Component categories with a label and an SVG icon path |
| `components`, `componentsBack` | `id`, `name`, `category`, `rect`, `description`, optional `shape` (card 3D model), `heightMm`, `passive` |
| `docs` | Manual, schematic source and per-component datasheet links; links only, nothing bundled |
| `model3d` | `blocks` (`rect`, `heightMm`, `finish`, optional `rotation` in degrees about the centre, `side` `top` or `bottom`, `zMm` above the board face for stacked blocks, `shape` `box`, `cylinder`, `slot-dimm`, `slot-pcie`, `socket-lga` or `connector-stacked`, `confidence` `measured`, `region` or `decorative`, and `part`), `standoffs`, `cover` (`rect: [x, y, w, h]` required, `outline` optional, `heightMm`, `thicknessMm`, `standoffs`, `holeRadius`), `cables` (`kind`, `at`, `dir`, `heightMm`, `color`) |
| `wiring` | Pin `tables` per group (`[signal, pin, standard, shared]`), component `groups`, diagram `blocks` and `notes` |
| `pads` | Pin to pad position, used for nets with live logic levels |
| `licence` | Data and art licence |

The workbench drives the static SVG art through attributes:

- `data-io="<id>:<i>:<j>"`, together with `data-on` and `data-off`, which are JSON maps of the attributes to set in each state (`null` removes an attribute). The keys are `power:0:0`, `<led>:<k>:0`, `<segments>:<group>:<segment>` and `<input>:<k>:0`.
- `data-touch="<input>:<k>"` marks the clickable area of each input.
- The classes `layer-main`, `layer-passive` and `layer-silk` are toggled from the layers view.

`npm test` validates every board in the index: schema, unique pins, components on the board, every input and output state present in the art, pads and cover standoffs inside the board, and labels clear of parts.

## Importers

The **Import** tab accepts arbitrary PCB designs, including motherboards and appliance or power-tool controllers:

| Format | Contents |
|---|---|
| KiCad `.kicad_pcb` | All copper layers, pads and nets, vias, zone outlines, footprints, silkscreen and Edge.Cuts with cutouts. User layers keep their names and KiCad's default colours. Part bodies come from the Fab outline (courtyard or pads when there is none); heights from the footprint name, then the JEDEC or EIA package outline, then a typical height for the kind of part. DIMM and PCIe slots, LGA sockets, stacked connectors and radial capacitors get matching 3D shapes. Footprints with no pads marked board-only or excluded from the BOM become decorative elements |
| Eagle / Fusion XML `.brd` | Shared parser with `tools/pcb/pcb-convert.mjs`; copper, components, pad nets, drills and outline |
| Boardview `.brd` `.bvr` `.cad` `.bdv` | BRD (plain and encoded), BRD2, BVR, BVR3, BDV (plain and encoded) and CAD, read as in OpenBoardView: every pin with position, side and net, plus test points. Pad sizes and part outlines follow the pin spacing; the files carry no traces, vias or drills. A `.brd` that is not a boardview opens as Eagle. Encrypted `.fz` files are refused |
| PADS PowerPCB / Layout ASCII `.asc` | Parts placed from their decals (including mirrored bottom parts), pads, vias, routes, board outline, silkscreen and printed designator positions; pours, teardrops and route arcs are reported as model limits |
| Gerber RS-274X / X2 + Excellon | Select layers and drills together, or a fabrication ZIP (stored/deflate via browser `DecompressionStream`). X2 FileFunction and object/aperture attributes and common KiCad, Eagle/Fusion and Altium layer names are detected. Flashes, draws, arcs, regions and step-and-repeat become vectors. |
| glTF / GLB; structural Verilog | 3D preview with allocation checks; netlists from GHDL or Yosys |

The canvas **PCB** view and Import preview provide pan/zoom, top/bottom flip, layer visibility/colour/opacity, mask and silkscreen toggles, whole-net highlighting, part search, grouped BOM, mm/mil/inch measurements and layer stack information. Parts are drawn with their body and coloured by confidence: **measured** (CAD geometry), **region** (an area known from the pins, as in boardviews) and **decorative** (no reference, value or net). A legend counts each level and filters it; the 3D view uses the same colours, can switch back to part finishes, and shows bottom-side parts, rotated bodies and stacked blocks. The Import page's **Inspect PCB** opens an imported board as a project with no netlist. A worker infers copper connectivity when nets are missing. Zone outlines are retained without computing fills.

**Save as board package** stores the PCB in this browser's IndexedDB; JSON download is also available. Saved boards appear under **Imported PCBs** in Library and Circuit, with connector pads exposed as pins and power/ground identified from net names. Imported boards are for inspection and tracing: only digital logic would be simulated after parts are mapped; analog and power circuits are not simulated.

Input limits: 32 MiB per file, 64 MiB total, 128 files, 250,000 primitives and 2,000,000 points. ZIP expansion, coordinate magnitude, parser nesting and connectivity work are bounded. Unsupported fabrication constructs produce an import error rather than incomplete geometry. KiCad schematics, STEP/VRML, STL/OBJ and Yosys JSON remain planned.

## MCP server

`tools/mcp/server.ts` is a [Model Context Protocol](https://modelcontextprotocol.io) server over stdio, with no dependencies beyond Node. It gives an MCP client the same building blocks the app uses, to add a board or develop a project without a browser:

```bash
npm run mcp
```

| Tool | Use |
|---|---|
| `list_boards`, `describe_board` | Boards in `public/boards`, with their inputs, outputs, clock and pins |
| `scaffold_board` | Create a valid board package (`board.json` and a generated `front.svg`) from its switches, buttons, LEDs and 7-segment displays |
| `validate_board` | Schema, pin and art checks for a board folder |
| `check_constraints` | Compare a `.qsf`, `.xdc` or `.pcf` with a board: ports per peripheral, pins outside the board, peripherals left unused |
| `package_project` | Run `package_project.py` (GHDL synthesis, optional single-file page) |
| `inspect_project` | Top entity, ports, registers, pin connections, warnings, docs and tests of a package |
| `simulate` | Apply switch, button and clock steps and read the displays, LEDs and ports after each one |
| `run_tests` | Run the test suites of a package, or a separate `tests.json`, on the engine |
| `validate_files` | Check a `docs.json` or `tests.json` before packaging |
| `format_reference` | The sections of this README that describe each format |
| `compile_model` | Quantise and compile a `siliconbench-model` to ATmega328P firmware with a measured report |
| `bench_open`, `bench_run`, `bench_read`, `bench_set`, `bench_serial`, `bench_close` | Headless circuit sessions that an agent observes and operates; at most 8, closed after 30 minutes idle |

The server reads and writes files only inside the SiliconBench folder and the folders given with `--allow <folder>`. It never uses the network, and a call is limited to 200 million clock cycles (`simulate` also to 500 steps). `.mcp.json` registers it for clients that read that file; for others, the command is `node tools/mcp/server.ts --allow <project folder>`.

`src/engine/headless.ts` holds the runner behind `simulate`, `run_tests` and `test:project`: `runTests(board, project)` returns one report per scenario and can be called from any Node script.

## Architecture

```
src/core/       netlist compiler, constraint readers (.qsf, .xdc, .pcf), board and project formats, loaders
src/engine/     engine (inputs, outputs, clock pacing, trace), runner, Web Worker host, headless test runner
src/circuit/    parts and boards, circuit format, nets, logic and soldering models, circuit/MCU worker, PCB data
src/mcu/        ATmega328P and ATmega2560 (avr8js), RP2040 (rp2040js) with its boot ROM, program-counter line maps and the ESP32 bridge client
src/hw/         physical-board protocols: STK500, ESP ROM loader, UF2, MicroPython, STM32 AN3155, bridge client
src/ml/         model format, int8 quantisation, integer reference, AVR assembler and firmware generator
src/importers/  importer plugin interface and importers
src/ui/         workbench, board views, 3D, circuit view, analyser, instruments, library, docs, tests, export
```

- **Netlist engine.** `core/netlist.ts` parses structural Verilog (GHDL or Yosys output) and flattens the hierarchy. It orders combinational logic by bit ranges and generates JavaScript for the settle and clock-edge steps; signals wider than 32 bits use BigInt. It rejects what it cannot simulate faithfully, such as combinational loops, multiple clocks, overlapping drivers, high-impedance values and signed extension.
- **Engine.** `engine/engine.ts` maps board pins to ports through the constraints, applies active levels and display enables, and paces cycles to the simulated clock. It runs in a Web Worker with a main-thread fallback.
- **Circuit.** Nets come from strips, wires and solder joints; a digital evaluation with supply domains and weak pull-ups gives each net a level. Microcontrollers and the evaluation share a second worker, so GPIO changes resolve before the next instruction.

## Model limits

SiliconBench states what it does not model rather than show a wrong result:

In-app synthesis accepts Verilog and SystemVerilog supported by Yosys; VHDL needs GHDL, through `tools/bridges/ghdl-bridge.mjs` in the editor or `tools/cli/package_project.py`. The first compile downloads Yosys from jsDelivr after confirmation. Synthesis does not remove the simulator's model limits; any remaining Yosys `$` cell instance is rejected with its cell name.

| Area | Not modelled |
|---|---|
| Imported PCB | Inspection and tracing; only mapped digital logic would be simulated. Analog and power circuits are not simulated. Zone fills are not computed; geometric connectivity cannot recover missing fabrication data. |
| HDL | X and Z states (X literals from synthesis are taken as 0; Z is rejected), signed extension and comparison, multiple clocks |
| Circuit | No transient or AC behaviour, capacitance/inductance dynamics, diode reverse breakdown, transistor circuits, full nonlinear semiconductor curves, parasitics or regulator behaviour. Placement-only parts have accessible terminals but no behaviour model. Floating/singular/non-convergent or oversized DC islands show **not modelled**. Logic ICs use ideal function tables and a heuristic output resistance; no propagation/setup/hold times, metastability or supply-current model. Sequential power-up state is unknown until reset or loaded. Unstable combinational feedback is not modelled. Custom behaviour is combinational only. No temperature model except the documented soldering and failure heuristics; no resistor derating, LED photometry, MCU core consumption or cumulative damage. |
| 16×2 LCD | Parallel bus only, no I2C backpack. The 5×10 font is drawn as 5×8, the row of blocks before initialisation is not shown, and backlight brightness (PWM) and current are not modelled |
| Timing | FPGA and MCU clocks run independently; cross-device pulses and feedback timing are not modelled, and the speed control scales the FPGA only |
| AVR | SLEEP, an external AREF and, on the Mega, the external memory interface and differential ADC inputs stop with a not-emulated message; timer input capture, the watchdog and the output compare modulator on D13 of the Mega have no effect; the serial ports do not drive or read their pins, so `Serial1` to `Serial3` of the Mega reach no part; TWI reaches only modelled I2C devices (SSD1306), and reads return NACK; SPI reaches only the SSD1306 SPI module and the SSD1331/SSD1351 colour modules, other SPI parts (microSD) read 0xFF; SS-pin master demotion is not modelled |
| RP2040 | The second core, the RTC alarm, dormant mode, UART flow control, and SPI as slave or in the TI and Microwire formats stop with a not-emulated message. The RP2040 cannot be switched off with 3V3_EN, and BOOTSEL cannot be pressed. The UART, I2C and SPI pins do not show the waveforms of these peripherals: the bytes reach only the modelled displays, I2C reads return FFh, and the UARTs reach no part. The clock outputs, the time of flash cache misses and a reset of the PIO, PWM, DMA or timer alone have no effect. The damage of a pin above 3.6 V is not modelled. Programs are limited to 2 million characters of Intel HEX, about 700 KB |
| Other boards | RP2350, STM32, iCE40 and ESP32 GPIO are pinout and wiring only |
| Soldering | The joint thresholds are a teaching heuristic, not a process specification |
| Embedded models | ATmega328P only: the compiler has no ATmega2560 or RP2040 target, the ESP32 runs in QEMU without GPIO or ADC, and the other boards have no emulated CPU. Dense layers only (no convolution, pooling or softmax output); the ADC is ideal (no INL/DNL, noise or source impedance) |
| Potentiometer | Ideal linear track; wiper contact resistance, end resistance and tolerance are not modelled |

Automated tests isolate the FPGA from circuit-driven inputs; they do not test a combined circuit and MCU system.

## Tests and CI

```bash
npm run typecheck
```

```bash
npm test
```

The tests cover the netlist compiler, the constraint readers, the engine and runner, every board package and its layout, the importers, documentation and test formats, the circuit model, the AVR runner, the analyser and VCD, the instruments, the CI command, the HTML export and the MCP server. The browser layout test is skipped unless `SILICONBENCH_HEADLESS_BROWSER` holds the path of a Chrome or Edge executable. To compare the compiled netlist with a GHDL waveform, cycle by cycle:

```bash
node tools/cli/equivalence.ts netlist.v simulation.vcd map.json
```

[CONTRIBUTING.md](CONTRIBUTING.md) holds the rules for a change. GitHub Actions (`.github/workflows/ci.yml`) runs the type check, the tests (including the browser layout test, in Chrome) and both builds on Ubuntu and Windows with Node.js 22.18 and 26, on pushes to `main` and pull requests, and deploys `dist/` to GitHub Pages on a push to `main` while the repository is public.

## Licences and attribution

SiliconBench is released under the [MIT License](LICENSE), except the board geometry in `src/circuit/pcb/` and `src/circuit/pcb-metadata.ts`, which adapts the CAD layouts below and is distributed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Each module's `source` and its Library card carry the attribution.

| Dataset | Creator and notice | Source |
|---|---|---|
| Arduino Nano V3.3 | Arduino LLC. Copyright (c) 2016-2017 Arduino LLC. All right reserved. | `NanoV3.3.brd` in the [official Nano CAD archive](https://docs.arduino.cc/static/e3c4fe1f9bee7ec63df398422b3257f4/A000005-cad-files.zip) |
| Arduino UNO TH Rev3e | Arduino LLC. Copyright (c) 2016-2017 Arduino LLC. All right reserved. | `UNO-TH_Rev3e.brd` in the [official UNO CAD archive](https://docs.arduino.cc/static/6bb7a3ca51ebee82a252f60c0b418787/A000066-cad-files.zip) |
| Arduino Mega 2560 Rev3e | Arduino LLC. Copyright (c) 2016-2017 Arduino LLC. All right reserved. | `MEGA2560_Rev3e.brd` in the [official Mega CAD archive](https://docs.arduino.cc/static/00ab83283ad8f7aae17832d0fe1b1d51/A000067-cad-files.zip) |
| iCEBreaker v1.0e (PCB title block V1.0d) | Piotr Esden-Tempski; 1BitSquared. (C) 2019 Piotr Esden-Tempski; (C) 2019 1BitSquared. | [upstream iCEBreaker PCB](https://github.com/icebreaker-fpga/icebreaker/blob/master/hardware/v1.0e/icebreaker.kicad_pcb) |

The drawings of the other boards are original.

| Dependency | Licence |
|---|---|
| three.js | MIT |
| avr8js | MIT |
| rp2040js | MIT |
| wokwi-elements (LCD character ROM data, copied) | MIT |
| Tauri | MIT or Apache-2.0 |
| Espressif QEMU (separate program, not bundled) | GPL-2.0 |

[THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt) holds the copyright notices of the layouts and libraries. The Help page shows them, with those of the Rust libraries in the desktop app, and every single-file and exported page carries them.

Product names and trademarks belong to their owners and only identify the hardware. SiliconBench is not affiliated with these companies or endorsed by them.

## Folder structure

```
SiliconBench/
├── index.html              app entry
├── public/
│   ├── boards/             board packages (c5g) and index.json
│   ├── examples/counter/   example netlist, constraints and package
│   ├── examples/tinyml/    joystick classifier model and project
│   ├── icons/              PWA and desktop icons
│   ├── icon.svg            app icon
│   └── manifest.webmanifest
├── src/
│   ├── core/               netlist, constraints, board and project formats, loader
│   ├── circuit/            parts, boards, circuit model, worker and PCB data (pcb/)
│   ├── engine/             engine, runner, worker host, headless test runner
│   ├── hw/                 physical-board protocols and bridge client
│   ├── importers/          KiCad, Eagle, PADS, Gerber, boardview, glTF and Verilog importers
│   ├── mcu/                ATmega328P and ATmega2560 (avr8js), RP2040 (rp2040js), line maps and the ESP32 bridge client
│   ├── ml/                 embedded model compiler (int8, AVR firmware)
│   ├── ui/                 workbench, views, analyser/, instruments/, library, export
│   └── main.ts             app shell
├── tools/
│   ├── bridges/            GHDL, Arduino CLI, FPGA programmer and ESP32 bridges
│   ├── build/              single-file build, viewer template, Rust notices and desktop copy
│   ├── ci/                 toolchain integration runs
│   ├── cli/                project packaging, test command, JUnit schema, equivalence check
│   ├── mcp/                MCP server and its tools
│   └── pcb/                PCB converter and metadata
├── src-tauri/              desktop app (Tauri config, icons, Rust entry point)
├── tests/
│   ├── analyser/           logic analyser and VCD
│   ├── boards/             board packages, copper, holes and rendering
│   ├── circuit/            parts, breadboard, wiring, MCUs and displays
│   ├── core/               netlist, synthesis, engine, docs and scenarios
│   ├── pcb/                PCB import and view
│   ├── tools/              CLI, MCP, bridges and packaging
│   ├── ui/                 layout, viewer and app lifecycle
│   ├── helpers/            shared test surfaces
│   ├── mcu/                program-counter line maps
│   ├── ml/                 model quantisation, firmware and potentiometer
│   ├── fixtures/           firmware and HDL inputs
│   └── junit/              expected JUnit reports
├── release/                desktop app copied by npm run desktop:build (not tracked)
└── docs/readme-assets/     README screenshots and recordings
```

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| "Could not load the project" with a *Model limit* message | The netlist uses something the simulator rejects instead of simulating wrongly (Z, signed extension, multiple clocks). Synthesise without it, or check [Model limits](#model-limits). |
| Times on screen run slower than the real board | Browsers run a few million cycles per second. Synthesise with reduced timing generics and set `--clock-hz` to the same rate. |
| An Arduino sketch stops with "not emulated" | It uses SLEEP, an external AREF or, on the Mega, the external memory interface or a differential ADC input, which are not emulated. |
| A Raspberry Pi Pico program stops with a message | A hard fault or a breakpoint comes from the program: a wrong address, `panic`, a failed assertion or the end of `main`. "Not emulated" names a feature of the [model limits](#model-limits), such as the second core (`multicore_launch_core1`, `_thread`, `setup1`). |
| The SSD1306 stays dark | Check VCC (3.3 V or 5 V) and GND, SDA on A4 and SCL on A5 (D20 and D21 on the Mega, an I2C pair such as GP4 and GP5 on the Pico, or the pins of a software I2C), address 0x3C; for the SPI module, D0 on D13, D1 on D11 (D52 and D51 on the Mega, an SPI pair such as GP18 and GP19 on the Pico), CS driven low and RES high. The sketch must enable the charge pump (`8Dh 14h`) and send `AFh`. |
| The 16×2 LCD stays blank | Check VDD and GND, and R/W on GND. Bring VO close to 0 V: turn the contrast potentiometer towards GND. The sketch must wait 50 ms after power-on, as `LiquidCrystal` does. |
| An Arduino or a Raspberry Pi Pico shows a slowdown percentage | The computer cannot keep 16 MHz, or the clock of the Pico; close other heavy tabs or run fewer microcontrollers at once. |
| The HDL editor cannot reach the GHDL bridge | Start `node tools/bridges/ghdl-bridge.mjs` (with `--ghdl` if GHDL is not on the PATH) and paste the full address it prints, token included. The token changes on every start. |
| The Code view cannot reach the AVR bridge | Start `node tools/bridges/avr-bridge.mjs` (with `--arduino-cli` if it is not on the PATH) and paste the full address it prints, token included. |
| The ESP32 part says it cannot reach the bridge | Start `node tools/bridges/esp32-bridge.mjs` and paste the full address it prints, token included. |
| A perfboard part does nothing | Its holes are not soldered, or a joint is cold; the status line lists holes still to solder. |
| `npm run desktop:build` fails | Install Rust from rustup.rs and, on Windows, the Microsoft C++ build tools; on Ubuntu, the packages listed in [Linux](#linux). |
| Export of the HTML viewer fails in `npm run dev` | The viewer template is built by `npm run build`; export from the built app, the desktop app or a single-file page. |
| `test:project` exits with code 1 | A scenario failed, errored or had no assertions; the JUnit and JSON reports name it. |
