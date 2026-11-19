# SiliconBench

Simulator of synthesised FPGA designs on virtual boards, run cycle by cycle in the browser. It has interactive 2D and 3D board views, a logic analyser, component cards with datasheet links, and the board wiring. Board definitions are versioned JSON packages, and the simulation engine runs in a Web Worker. It ships as a static site for GitHub Pages or as one self-contained HTML file with a board and a project preloaded.

![Node.js 22.18+](https://img.shields.io/badge/Node.js-22.18%2B-339933?logo=node.js)
![TypeScript](https://img.shields.io/badge/TypeScript-7-3178C6?logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white)
![three.js](https://img.shields.io/badge/3D-three.js-000000?logo=threedotjs)
![Web Worker](https://img.shields.io/badge/Engine-Web%20Worker-0A66C2)
![GHDL](https://img.shields.io/badge/Synthesis-GHDL%20%C2%B7%20Yosys-6E4C9E)
![KiCad](https://img.shields.io/badge/Import-KiCad%20%C2%B7%20glTF-314CB0?logo=kicad&logoColor=white)
![PWA](https://img.shields.io/badge/PWA-Installable-5A0FC8?logo=pwa)
![Mobile](https://img.shields.io/badge/Desktop%20%C2%B7%20Tablet%20%C2%B7%20Phone-Responsive-2EA44F)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme-assets/screenshots/workbench-dark.png">
    <img src="docs/readme-assets/screenshots/workbench-light.png" width="800" alt="SiliconBench workbench with the counter example on the Cyclone V GX Starter Kit: the top of the board on the left with switches SW0, SW2, SW4, SW6 and SW7 up, red LEDs mirroring them, green LEDs and the four 7-segment displays showing 01AC; on the right, the project card and the top-level ports with their live binary values.">
  </picture>
</p>
<p align="center">
  <img src="docs/readme-assets/screenshots/3d-analyser.png" width="800" alt="3D view of the same board under its acrylic cover, with the USB and power cables plugged in, next to the logic analyser showing the transitions of sw, key, ledr, ledg and hex0 to hex3 over five seconds.">
</p>

## Quick start

**Node.js 22.18+** has to be installed (`node --version` answers when it is):

Windows PowerShell:

```powershell
winget install --id OpenJS.NodeJS.LTS -e
```

Linux (Debian, Ubuntu, Raspberry Pi OS):

```bash
sudo apt update && sudo apt install -y nodejs npm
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

It opens at **`http://localhost:5173`**. Click **Open the counter example** to load a design right away, or drop a project package, or drop a netlist (`.v`) together with its constraints (`.qsf`, `.xdc` or `.pcf`).

Build the static site (`dist/`, ready for GitHub Pages) and the single-file page (`dist-single/siliconbench.html`):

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
| package my VHDL project | [Project packages](#project-packages) |
| ship one HTML file with my project inside | [Single-file build](#single-file-build) |
| run automated tests on a design | [Automated tests](#automated-tests) |
| write documentation for a project | [Project documentation](#project-documentation) |
| add a new board | [Board format](#board-format) |
| import a KiCad PCB or a 3D model | [Importers](#importers) |
| understand how the simulation works | [Architecture](#architecture) |
| check a netlist against a GHDL waveform | [Tests and CI](#tests-and-ci) |

## Contents

- [Quick start](#quick-start)
- [Overview](#overview)
- [Architecture](#architecture)
- [Board format](#board-format)
- [Project packages](#project-packages)
- [Circuit builder](#circuit-builder)
- [Automated tests](#automated-tests)
- [Project documentation](#project-documentation)
- [Desktop app](#desktop-app)
- [Single-file build](#single-file-build)
- [Importers](#importers)
- [MCP server](#mcp-server)
- [Tests and CI](#tests-and-ci)
- [Folder structure](#folder-structure)

## Overview

- **Simulation.** The synthesised Verilog netlist of the design runs cycle by cycle. Each top-level port is tied to a switch, button, LED or 7-segment display of the board through the pin constraints, exactly as the vendor tools tie them.
- **Workbench.** Panes dock side by side or stacked (1, 2, 3 or 4) and open at equal sizes. A double-click on a divider makes the split equal again. There are eleven views: top, bottom, 3D, wiring, circuit, components, electronics, logic analyser, layers, tests and docs. On phones it switches to one pane with a view bar and a bottom toolbar.
- **Inspection.** The magnifier identifies each part. Its card shows a small 3D model, the connections to the FPGA, the pins used by the project and the official datasheet link. Nets can show their live logic level on the board.
- **Logic analyser.** Open **Logic analyser** in the view bar. Export the retained ports as IEEE 1364 VCD for GTKWave; the timescale follows the project clock (non-integral periods round to the nearest femtosecond). Import a local VCD, including GHDL output, to overlay dashed reference waves. Signals match by unique name and width, ignoring hierarchy and case when necessary; use each row's reference selector to resolve other names. Red regions and per-signal mismatch markers compare every transition in the visible overlap, with X/Z treated as distinct values. Files stay on the device (20 MB maximum).
- **Analyser capture and navigation.** Expand **Cursors**, select cursor A or B and click a waveform, or enter its time in seconds; the table shows every port and reference value at both cursors, with signed Δt above. Expand **Trigger**, choose a port and rising/falling edge (one-bit ports) or an equals value (decimal, `0x` or `0b`), select the pre-trigger fraction and arm it. Capture freezes at the first detected cycle; the fraction positions the trigger in the selected window and retains the available preceding history. Time after the trigger is uncaptured and left blank. Resume starts a fresh capture. Wheel zooms around the pointer, Shift+wheel and dragging pan, and two-finger pinch zooms and pans; vertical drags scroll the signal list. Compact **VCD files**, **Navigation** and **Cursors** groups expand when needed; controls share one bounded scroll region that reserves waveform space. Navigation buttons provide the same controls on phones; focus the waveform for arrows to pan, +/− to zoom, Shift+arrows to move the selected cursor and Home to fit. Capture retains up to 8192 transitions per port; saturated engine frames discard uncertain earlier history and show a notice. Missing history and out-of-range cursor values stay blank. VCD and references use absolute simulated time from cycle zero.
- **3D.** The board is textured from its own artwork, with component blocks, standoffs, an optional acrylic cover with screws over the LEDs and displays, and cables that are plugged in only while the board is powered.
- **Interface.** It is English-first, with Portuguese available. It has light and dark themes, keyboard and touch input, and export to PNG, SVG, CSV and JSON. Capture mode records video of a view.

## Architecture

```
src/core/       netlist compiler, constraint readers (.qsf, .xdc, .pcf), board and project formats, board scaffolder, loaders
src/engine/     Engine (inputs, outputs, clock pacing, trace), runner, Web Worker host with main-thread fallback, headless test runner
src/importers/  importer plugin interface and importers
src/ui/         workbench, board views, 3D view, view cube, magnifier, cards, wiring, analyser, panes, i18n
public/boards/  board packages, one folder per board, listed in index.json
public/examples counter example (Verilog netlist, .qsf and project package)
tools/          project packaging, single-file build, equivalence check, MCP server
tests/          node --test suites
```

- **Netlist engine.** `core/netlist.ts` parses structural Verilog (GHDL or Yosys output, ANSI or not) and flattens the hierarchy. It orders combinational logic by bit ranges and generates JavaScript for the settle and clock-edge steps. Signals wider than 32 bits use BigInt. It rejects combinational loops between assignments, multiple clocks and falling-edge registers.
- **Engine.** `engine/engine.ts` maps board pins to ports through the constraints, applies active levels and display enables, and enforces a minimum press time on momentary inputs. It paces cycles to the simulated clock rate and records port transitions for the logic analyser. `engine/host.ts` runs it in a Web Worker and falls back to the main thread when no worker can start.
- **UI.** Board art is plain SVG, sanitised on load. The 3D view loads three.js on demand and lowers its resolution, shadow and texture sizes on low-end devices.

## Board format

A board package is a folder in `public/boards/<id>/` with `board.json` and its SVG art. `public/boards/index.json` lists the folders. A package can also travel as one JSON object, `{ "def": …, "front": "<svg…>", "back": "<svg…>" }`. That is what the importer downloads and what the single-file build embeds.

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
| `model3d` | `blocks` (`rect`, `heightMm`, `finish`), `standoffs`, `cover` (`outline`, `heightMm`, `thicknessMm`, `standoffs`, `holeRadius`), `cables` (`kind`, `at`, `dir`, `heightMm`, `color`) |
| `wiring` | Pin `tables` per group (`[signal, pin, standard, shared]`), component `groups`, diagram `blocks` and `notes` |
| `pads` | Pin to pad position, used for nets with live logic levels |
| `licence` | Where the data and the art come from |

The workbench drives the static SVG art through attributes:

- `data-io="<id>:<i>:<j>"`, together with `data-on` and `data-off`, which are JSON maps of the attributes to set in each state (`null` removes an attribute). The keys are `power:0:0`, `<led>:<k>:0`, `<segments>:<group>:<segment>` and `<input>:<k>:0`.
- `data-touch="<input>:<k>"` marks the clickable area of each input.
- The classes `layer-main`, `layer-passive` and `layer-silk` are toggled from the layers view.

`npm test` validates every board in the index. It checks the schema, unique pins, that components fit on the board, that every input and output state exists in the art, that pads and cover standoffs are inside the board, and that passive footprints do not overlap.

## Project packages

`tools/package_project.py` reads `VHDL_FILE`, `VHDL_INPUT_VERSION` and `TOP_LEVEL_ENTITY` from a Quartus `.qsf`, synthesises with `ghdl --synth --out=verilog` and writes a package. It needs Python 3 and GHDL (`--ghdl` or the `GHDL` variable):

```bash
python tools/package_project.py path/to/project.qsf -g CLK_HZ=1000 --clock-hz 1000 --board c5g
```

Projects for boards with other toolchains use the pin file itself, a Vivado `.xdc` or an icestorm `.pcf`, with the top entity and the sources given on the command line:

```bash
python tools/package_project.py path/to/pins.xdc --top top --source pkg.vhd --source top.vhd --board my-board
```

A browser runs a few million cycles per second, well below a 50 MHz board clock. Synthesise with reduced timing generics and pass the same rate to `--clock-hz`, so that times on screen match the real board.

A package (`format: "siliconbench-project"`) carries `name`, `board`, `top`, `clockHz`, the netlist, the constraints file (`name` and `text`), and optional `details`, `roles`, `roleLabel`, `docs`, `tests` and `circuit`. **Save project** in the toolbar writes all of it, with your edits, to a `.sbproj` file that opens again from the start page. Packages from the earlier Simulador C5G tools are converted when they load.

## Circuit builder

The **Circuit** view is a breadboard bench around the simulated design. Pick a part in the library and click the canvas, or drag it in. Drag to move, `R` rotates, `Delete` removes and `Ctrl+Z` undoes. The wheel or a pinch zooms, and dragging the background pans.

| Part | Details |
| --- | --- |
| FPGA board | The board's GPIO 2×20 header, mapped to FPGA pins from the board's pin tables. Output ports drive the header and input ports read it, through the project constraints. |
| Arduino UNO R3 | Header order from the [Arduino documentation](https://docs.arduino.cc/hardware/uno-rev3/), with approximate positions. Load a compiled `.hex` and the ATmega328P runs in [avr8js](https://github.com/wokwi/avr8js) (MIT), with pull-ups and a serial monitor. |
| ESP32-DevKitC V4 | J2 and J3 pin order from the [Espressif user guide](https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32/esp32-devkitc/user_guide.html). Firmware runs through the local QEMU bridge below. |
| Arduino Nano | Pin numbers from the Arduino documentation. Runs `.hex` sketches like the UNO. |
| Arduino Mega 2560, Raspberry Pi Pico, STM32 Blue Pill, iCEBreaker | Pinouts from the official documents (iCEBreaker PMOD pins from `icebreaker.pcf`) for wiring. Their processors and FPGA are not emulated. |
| Breadboards | 830 and 400 points. Columns a–e and f–j are joined and the rails run along each edge. |
| Perfboard, stripboard | Pads, or copper strips per row. A part connects only once its hole is soldered. |
| Components | LED, resistor, push button, slide switch, 7-segment display (common anode or cathode). |

Wires join any two pins. Hovering a pin shows its net and live level. The status line warns about shorts between supply and ground, LEDs with no current-limiting resistor and holes still to solder.

**Circuit instruments.** Choose **Probe** in the circuit toolbar (`P` while the canvas is focused). Click a pin or wire to read its logic level, nominal voltage from the simulator's supply domains, and modelled drivers. The panel's **Probe pin** selector provides keyboard access to every pin. Unknown voltages, floating or conflicting logic, and unavailable driver information show **not modelled**. Worker snapshots do not expose Arduino GPIO direction, so those driver lists are marked incomplete. This is a digital connectivity instrument; it does not calculate current or solve analog circuits.

The **Serial plotter** toolbar button opens or collapses the same instruments panel independently of the editing tool. Switching tools keeps it open. The panel forms a sheet limited by the circuit pane height, keeping the circuit visible on phones and in short panes. Select an Arduino board and load its sketch through the part's existing properties and serial monitor. Complete serial lines such as `temperature:23.5, target:25` or three tab-separated values supply up to eight series; commas, spaces and tabs separate values, and names are optional. The canvas automatically scales the last 300 numeric samples, with a legend and latest values available as text. **Pause plot** freezes acquisition and discards samples until **Resume plot**. UNO and Nano provide emulated serial output; the Mega remains a pinout-only board. The plot reads the monitor's bounded text snapshots, so output lost between snapshots cannot be recovered. Buffer offsets and line boundaries discard truncated leading records; pausing also discards interrupted lines without losing the next fresh sample.

**Library.** Circuit library buttons reuse a small cached PNG of each board's complete drawing, keyed by board type and artwork/data revision; if rasterization fails, the full SVG stays visible. The Library tab shows each board with its full pinout, processor, licence and links to the schematic, datasheet and design files, and lists example code from the official Arduino, Raspberry Pi, Espressif, STMicroelectronics and YosysHQ repositories with their licences.

**Soldering.** With the solder tool, hold on a perfboard hole. Choose the alloy (Sn63/Pb37, Sn60/Pb40, SAC305) and the iron temperature. While the iron is on, a first-order thermal model heats the pad toward the tip temperature, and the board shows a thermal-camera heat map, the solder melting and wetting, and a live temperature readout. Releasing before the solder wets leaves a cold joint that does not conduct, and staying molten too long bridges to a neighbouring joint. The thresholds are a teaching heuristic, which the Model note in the toolbar states. The delete tool removes a joint.

**ESP32 bridge.** Espressif QEMU (GPL-2.0) runs on your computer as a separate program. Install it with ESP-IDF (`python $IDF_PATH/tools/idf_tools.py install qemu-xtensa`), then start the bridge:

```bash
node tools/esp32-bridge.mjs
```

Paste the printed `ws://127.0.0.1:8765/?token=…` address into the ESP32 part, and choose a merged flash image (`esptool.py --chip esp32 merge_bin --fill-flash-size 4MB -o flash_image.bin @flash_args`). The serial output appears in the part's monitor. Espressif QEMU emulates the UART but has no external GPIO interface, so the ESP32 pins do not drive the circuit.

## Automated tests

A project can carry test suites in `tests`. They run from the **Tests** view, which can sit in a pane next to the board, in real time (at the toolbar speed) or fast. Every scenario powers the board off and on first. Any interaction with the board stops a run.

- **Step scenarios** list `steps`, each of which can `set` inputs, `press` a button, `run` a number of cycles and `expect` values.
- **Replay scenarios** take the suite `stimulus`, a timeline of `[ms, input, bit string]` pin levels such as a testbench drives, and replay it between `from` and `to`. They then compare `checks` at given times. Levels go through the board's active level, so a `0` on an active-low button presses it.
- **Expectations** compare a `port` or `pin` value (number, `0b…` or `0x…`), a 7-segment `display` as text (`"012A"`, most significant digit first), or `leds` as a bit string for the listed indices.

The suites can be exported and imported as `tests.json`, and `package_project.py --tests` and `build-single.mjs --tests` add them to a package. The counter example ships with one step suite and one replay suite.

In a replay scenario a check at time *t* reads the outputs after every clock cycle before *t* and before the stimulus entries at *t* are applied, as a testbench that samples and then drives would. The stimulus up to and including `from` sets the inputs the scenario starts with. Every scenario starts from power-on with the inputs at their board defaults, in the app and in the headless runner alike.

### Project tests in CI

Run a project package locally or in CI with Node.js 22.18+:

```bash
npm run test:project -- path/to/project.sbproj --board-dir public/boards --junit out.xml --json out.json
```

Both `.json` and `.sbproj` contain project JSON and go through the same project normalizer and headless test engine as the application. The board loads from `<board-dir>/<project.board>/board.json`; the default board directory is `public/boards`. JUnit XML is always written (default `junit.xml`); `--json` adds a report containing scenario checks, cycles and statuses. Parent output directories are created automatically. Existing report files are replaced. Canonical paths and file identities protect project and board inputs, including case variants on Windows, hard links and symlink aliases, and keep the two report destinations distinct. Reports follow the local [JUnit reporter XSD](tools/siliconbench-junit.xsd), using `testsuites`/`testsuite` with `tests`, `failures`, `errors`, `skipped`, elapsed `time` in seconds, UTC `timestamp` and neutral `hostname="localhost"`; each `testcase` includes `classname`, `name` and `time`. The profile targets GitHub/GitLab JUnit reporters. Regression tests compare complete passing, failing, incomplete and error reports against fixtures. On Windows, `powershell -NoProfile -File tests/validate-junit.ps1` validates those fixtures against the XSD with the system XML Schema validator.

The exit code is zero only when every scenario completes with passing assertions. Failed assertions, execution errors, missing suites, scenarios without assertions, and empty replay checks fail the command. A scenario error is recorded and the remaining scenarios continue. Setup steps without expectations are allowed when the scenario also has assertions. Like the application's Tests view, this command tests FPGA designs rather than connected MCU circuits.

GitHub Actions example, using the bundled counter package (replace its path with your project):

```yaml
name: Project tests
on: [push, pull_request]
jobs:
  simulate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '22.18'
          cache: npm
      - run: npm ci
      - run: npm run test:project -- public/examples/counter/counter.json --junit reports/junit.xml --json reports/results.json
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: project-test-reports
          path: reports/
```

## Project documentation

A project can carry its own documentation pages in `docs`. They appear in the **Docs** tab and in the **Docs** pane view, so a page can sit next to the board while you test. Each page is a list of blocks:

| Block | Content |
|---|---|
| `markdown` | Text with headings, lists, tables, code, bold, italics and `https` links; raw HTML is escaped |
| `note` | Highlighted text, `tone` `info`, `warning` or `success` |
| `image` | `src` as a `data:image` URL, an `https` URL or a relative path, with `alt` and `caption` |
| `pdf` | A PDF document shown inline, from a `data:application/pdf` URL, an `https` URL or a relative path |
| `signals` | Live readouts of ports (`bin`, `hex`, `dec`) or pins (`level`) |
| `controls` | Buttons that toggle or press board inputs |
| `scenario` | Test steps that `set` inputs, `press` buttons, `run` cycles and `expect` port or pin values, with a pass or fail mark on each step |

Pages can also be created and edited inside the app. **Edit** opens the blocks as JSON with a live preview, and **Add block** inserts a template, and **Add PDF** turns a PDF on the device into a new page. Edits are saved in the browser, and **Restore original** goes back to the project's pages. The export and import buttons move the pages as `docs.json`, which `package_project.py --docs` and `build-single.mjs --docs` add to a package. The counter example ships with an overview page and a test scenario.

## Desktop app

The desktop app wraps the same build in [Tauri](https://tauri.app) and runs offline. It needs Rust (rustup.rs) and, on Windows, the Microsoft C++ build tools:

```bash
npm run desktop:build
```

On Windows it puts `SiliconBench.exe` and the installer `SiliconBench_<version>_x64-setup.exe` in the repository root (also in `src-tauri/target/release/`). On Ubuntu it also builds a `.deb` and an AppImage, after installing `libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf`. The `Desktop builds` workflow (`.github/workflows/desktop.yml`) builds the Windows installer, the `.deb` and the AppImage on a version tag or by hand. `npm run desktop:dev` opens the app on the Vite dev server.

The window grants only the narrowly scoped `opener:allow-open-url` native permission, used to open validated HTTPS links in the system browser. **Save project** and the exports go to the Downloads folder.

## HTML viewer export

**Export → HTML viewer of the project** writes one self-contained HTML file with the open project, its board, docs, tests and circuit, including any edits made in the app. It opens offline in any modern browser and can itself export again, so a project can be updated and re-shared from the page without rebuilding it with the tools. The desktop app and the web build ship the viewer template (`viewer.html`); a page made by the single-file build carries it within itself.

## Single-file build

```bash
npm run build:single
```

```bash
node tools/build-single.mjs --project path/to/siliconbench_project.json --out project.html --title "SiliconBench · Project"
```

The page embeds the board, the project and the app, all compressed, and opens from disk with no server. `--docs docs.json` adds documentation pages to the project. `--extension snippet.html` adds HTML and scripts that run once the app is ready; they can use `window.siliconbench` and `window.SiliconBenchI18n.add(lang, strings)`. `--legacy-api` exposes the `window.simulador` API of older extensions and runs the engine on the main thread, so that those calls stay synchronous. `package_project.py --html out.html` runs the same build in one step.

## Importers

Each importer implements `Importer` from `src/importers/types.ts` and appears in the **Import** tab.

| Format | Status |
|---|---|
| KiCad PCB (`.kicad_pcb`): outline, footprints, pads, nets, tracks and text, turned into a draft board package | ready |
| glTF / GLB models, with the bounding box and a 3D preview | ready |
| Verilog netlists (GHDL or Yosys) | ready |
| KiCad schematic, STEP / VRML (occt-import-js), Gerber and drill, STL / OBJ, Yosys JSON | planned |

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

The server reads and writes files only inside the SiliconBench folder and the folders given with `--allow <folder>`. It never uses the network, and a call is limited to 200 million clock cycles (`simulate` also to 500 steps). `.mcp.json` registers it for clients that read that file; for others, the command is `node tools/mcp/server.ts --allow <project folder>` with the SiliconBench folder as working directory or an absolute path to `server.ts`.

`src/engine/headless.ts` holds the runner behind `simulate` and `run_tests`: `runTests(board, project)` returns one report per scenario and can be called from any Node script or CI job.

## Tests and CI

```bash
npm run typecheck
```

```bash
npm test
```

The tests cover the netlist compiler, the constraint readers, the engine and runner, every board package, the importers, the documentation format, the counter example with its scenario, the headless runner, the board scaffolder, the MCP server, the circuit nets, solder joints and logic levels, and the AVR runner. To compare the compiled netlist with a GHDL waveform, cycle by cycle:

```bash
node tools/equivalence.ts netlist.v simulation.vcd map.json
```

GitHub Actions (`.github/workflows/ci.yml`) runs the type check, the tests and both builds on every push and pull request. On a push to `main` it deploys `dist/` to GitHub Pages.

## Folder structure

```
SiliconBench/
├── index.html              app entry
├── public/
│   ├── boards/             board packages (c5g) and index.json
│   ├── examples/counter/   example netlist, constraints and package
│   ├── icons/              PWA and desktop icons
│   ├── icon.svg            app icon
│   └── manifest.webmanifest
├── src/
│   ├── core/               netlist, constraints, board and project formats, scaffolder, loader
│   ├── circuit/            parts catalog, circuit format, nets and logic evaluation
│   ├── engine/             engine, runner, worker host, headless test runner
│   ├── importers/          KiCad PCB, glTF, Verilog and planned importers
│   ├── mcu/                Arduino UNO (avr8js) and the ESP32 bridge client
│   ├── ui/                 workbench and views
│   └── main.ts             app shell
├── tools/                  package_project.py, build-single.mjs, equivalence.ts, esp32-bridge.mjs
│   └── mcp/                MCP server (server.ts) and its tools (tools.ts)
├── src-tauri/              desktop app (Tauri config, icons, Rust entry point)
├── tests/                  node --test suites
└── docs/readme-assets/     README screenshots
```


## Circuit and timing limits

Circuit evaluation is a digital connectivity model. Nominal 3.3 V and 5 V supply domains are tracked and incompatible joined rails warn; this is not an electrical safety check. Resistance values, currents, power dissipation, loading, component ratings and diode drops are ignored. Dividers, series LEDs and unknown analog supply levels are reported as **not modelled**; displayed states in those circuits are not definitive. MCU pull-ups are weak sources. ADC channels receive known net voltages, using AVCC or the internal AVR reference. External AREF conversions stop with a not-emulated diagnostic.

ATmega328P boards use 2 KiB SRAM and 1 KiB EEPROM. EEPROM persists across MCU resets during the session. RESET is active low with a pull-up and holds GPIOs as inputs. MCU execution retains timing debt and displays slowdown when it falls behind 16 MHz. Local AVR connections resolve on GPIO changes before dependent instructions execute. FPGA and MCU clocks still run independently: cross-device pulses, feedback timing and ordering between multiple MCUs are not modelled. The speed control scales FPGA execution only. These connections are unsuitable for timing assertions.

Automated Tests and documentation scenarios isolate the FPGA from circuit-driven inputs and suspend circuit MCU execution while running; they do not test a combined circuit/MCU system. Replay checks use exact timestamp boundaries and sample before stimulus at the same time. Both replay and step runs respect Real time mode. Incomplete or failed scenarios make aggregate runs unsuccessful.

Circuit editing supports keyboard placement (select a library part, focus the canvas and press Enter), tool shortcuts, rotation, deletion and undo. Full keyboard selection of parts/terminals and wiring are not supported. In Select mode, moving a single touch on a part drags it after the movement threshold; background movement pans. Placement, deletion and wiring wait until a single-finger tap completes; two fingers pinch to zoom.

The ESP32 client bounds startup to 30 seconds and reports premature bridge closure. The bridge starts the QEMU UART with `wait=on`, so no startup output is lost, and it reports an error and stops QEMU if the serial port cannot be attached.

## NOTICE

The PCB geometry in `src/circuit/pcb/` was converted from upstream CAD layouts to compact simulator grid coordinates and SVG paths. These adapted datasets are distributed under [Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)](https://creativecommons.org/licenses/by-sa/4.0/). Each module's `source` and its Library board card retain the creator, copyright notices, source URL, revision, licence link and conversion notice.

- **Arduino Nano V3.3** — Arduino LLC. Copyright (c) 2016-2017 Arduino LLC.  All right reserved. Source: `NanoV3.3.brd` in the [official Nano CAD archive](https://docs.arduino.cc/static/e3c4fe1f9bee7ec63df398422b3257f4/A000005-cad-files.zip).
- **Arduino UNO TH Rev3e** — Arduino LLC. Copyright (c) 2016-2017 Arduino LLC.  All right reserved. Source: `UNO-TH_Rev3e.brd` in the [official UNO CAD archive](https://docs.arduino.cc/static/6bb7a3ca51ebee82a252f60c0b418787/A000066-cad-files.zip).
- **Arduino Mega 2560 Rev3e** — Arduino LLC. Copyright (c) 2016-2017 Arduino LLC.  All right reserved. Source: `MEGA2560_Rev3e.brd` in the [official Mega CAD archive](https://docs.arduino.cc/static/00ab83283ad8f7aae17832d0fe1b1d51/A000067-cad-files.zip).
- **iCEBreaker v1.0e release (PCB title block V1.0d)** — Piotr Esden-Tempski; 1BitSquared. (C) 2019 Piotr Esden-Tempski <piotr@1bitsquared.com>; (C) 2019 1BitSquared <info@1bitsquared.com>. Source: [upstream iCEBreaker PCB](https://github.com/icebreaker-fpga/icebreaker/blob/master/hardware/v1.0e/icebreaker.kicad_pcb).


AVR execution supports the ATmega328P GPIO, timers, ADC with AVCC or internal
reference, EEPROM and UART subset. Enabled AVR SLEEP, SPI/TWI register accesses
and ADC conversions selecting external AREF are **not emulated**: execution
stops with a translated diagnostic. An undriven AREF remains unknown. External
RESET retains SRAM and records EXTRF; a power cycle initializes SRAM and PORF.

AVR instructions and electrical input resolution run together in a circuit
worker. GPIO changes resolve dependent electrical partitions before the next
instruction. If a browser cannot start that worker, MCU execution stays stopped
and the UI reports the failure. FPGA and MCU clocks remain independent.

Version 1 footprint migration retains each previous seated contact, including
unsoldered perfboard contacts, in `legacySeating`. Moving or rotating that board
releases these retained contacts and seats its current footprint physically.
PCB copper geometry loads on demand; library previews use simplified drawings.

HTML viewer export embeds documentation image and PDF resources as data URLs.
If a resource cannot be fetched or validated, export reports its URL and stops.
Local schematic previews require PDF content and use a sandboxed PDF frame.
Imported glTF previews have decoded geometry and texture allocation limits;
compressed geometry and textures outside the supported PNG/JPEG subset are
rejected before loading.
