<p align="center"><img src="public/icon.svg" width="96" height="96" alt="SiliconBench"></p>

# SiliconBench

SiliconBench runs synthesised FPGA designs on virtual boards, cycle by cycle, in the browser. It is a static web app that can be hosted on GitHub Pages, and it can also produce one self-contained HTML file with a board and a project already loaded.

## Setup

You need Node.js 22.18 or newer. To package VHDL projects you also need Python 3 and GHDL.

```bash
npm ci
npm run dev
```

| Command | Result |
| --- | --- |
| `npm run dev` | Development server with hot reload |
| `npm run typecheck` | TypeScript check |
| `npm test` | Unit tests (`node --test`, no extra test runner) |
| `npm run build` | Static site in `dist/`, ready for GitHub Pages |
| `npm run build:single` | `dist-single/siliconbench.html`, one file with no project loaded |

Package a Quartus project (it reads `VHDL_FILE`, `VHDL_INPUT_VERSION` and `TOP_LEVEL_ENTITY` from the `.qsf`, then synthesises with `ghdl --synth --out=verilog`):

```bash
python tools/package_project.py path/to/project.qsf -g CLK_HZ=1000 --clock-hz 1000 --board c5g
```

Build a single page with that project preloaded:

```bash
npm run build:single
node tools/build-single.mjs --project path/to/siliconbench_project.json --out project.html --title "SiliconBench · Project"
```

`--extension snippet.html` adds HTML and scripts that run once the app is ready. `--legacy-api` also exposes the `window.simulador` API that older extensions use, and runs the engine on the main thread so that those calls stay synchronous.

To check the compiled netlist against a GHDL waveform:

```bash
node tools/equivalence.ts netlist.v simulation.vcd map.json
```

## Architecture

```
src/core/       netlist compiler, constraint readers (.qsf, .xdc, .pcf), board and project formats, loaders
src/engine/     Engine (inputs, outputs, clock pacing, trace), runner, Web Worker and main-thread host
src/importers/  importer plugin interface and importers
src/ui/         workbench: board views, 3D view, view cube, magnifier, component cards, wiring, analyser, panes
public/boards/  board packages, one folder per board, listed in index.json
tools/          project packaging, single-file build, equivalence check
tests/          node --test suites
```

- **Netlist engine.** `core/netlist.ts` parses structural Verilog (GHDL or Yosys output), flattens the hierarchy, orders combinational logic by bit ranges, and generates JavaScript for settle and clock-edge steps. It uses BigInt for signals wider than 32 bits, and it rejects combinational loops, multiple clocks and falling-edge registers.
- **Engine.** `engine/engine.ts` maps board pins to top-level ports through the constraints. It applies active levels and enables, enforces a minimum press time on momentary inputs, paces cycles to the simulated clock rate, and records port transitions for the logic analyser. `engine/host.ts` runs it in a Web Worker and falls back to the main thread when no worker can be started.
- **UI.** `ui/workbench.ts` builds dockable panes (1, 2 side by side, 2 stacked, 3 or 4) with eight views: top, bottom, 3D, wiring, components, electronics, logic analyser and layers. Board art is plain SVG. The 3D view (three.js, loaded on demand) textures the PCB from that SVG and adds component blocks, standoffs and the cover.
- **Importers.** Each importer implements `Importer` from `importers/types.ts`. Working: KiCad PCB (`.kicad_pcb` to board geometry and a draft board package), glTF/GLB models, and Verilog netlists. Planned behind the same interface: KiCad schematic, STEP/VRML (through occt-import-js), Gerber and drill, STL/OBJ, and Yosys JSON.

## Board format

A board package is a folder in `public/boards/<id>/` with `board.json` and its SVG art. `public/boards/index.json` lists the folders. A package can also be passed around as one JSON object, `{ "def": …, "front": "<svg…>", "back": "<svg…>" }`, which is what the importer downloads and what the single-file build embeds.

`board.json` (`format: "siliconbench-board"`, `formatVersion: 1`, semver `version`):

| Field | Content |
| --- | --- |
| `id`, `name`, `vendor`, `device` | Identity; `id` is lowercase letters, digits and dashes |
| `units` | Drawing size (`width`, `height`) and `mmPerUnit` |
| `pcb` | PCB outline rectangle `[x, y, w, h]` in drawing units |
| `art` | `front` and optional `back` SVG file names |
| `clock` | Board clock `pin` and signal `name` |
| `inputs` | `id`, `mode` (`toggle` or `momentary`), `pins` with `active` level (or `count` for board-only switches), `label`, `labels`, `keys`, `side`, `initial` |
| `outputs` | `id`, `kind` (`led` or `segments`), `active` level, `pins` or `groups`, `label`, and `enable` (group index to `[inputId, index]`) |
| `categories` | Component categories with a label and an SVG icon path |
| `components`, `componentsBack` | `id`, `name`, `category`, `rect`, `description`, optional `shape` (3D card model), `heightMm`, `passive` |
| `docs` | Board manual, schematic source and per-component datasheet links; links only, nothing bundled |
| `model3d` | `blocks` (`rect`, `heightMm`, `finish`), `standoffs`, and `cover` (`outline` polygon, `heightMm`, `thicknessMm`, `standoffs`, `holeRadius`) |
| `wiring` | Pin `tables` per group (`[signal, pin, standard, shared]`), component `groups`, diagram `blocks` and `notes` |
| `pads` | Pin to pad position, used for nets with live logic levels |
| `licence` | Where the data and the art come from |

The art is static SVG. The workbench drives it through three kinds of attributes:

- `data-io="<id>:<i>:<j>"` together with `data-on` and `data-off`, which are JSON maps of the attributes to set in each state (`null` removes an attribute). The keys are `power:0:0`, `<led>:<k>:0`, `<segments>:<group>:<segment>` and `<input>:<k>:0`.
- `data-touch="<input>:<k>"` on the clickable area of each input.
- The classes `layer-main`, `layer-passive` and `layer-silk`, which the layers view toggles.

The art is sanitised on load: scripts, event handlers and external references are removed. `npm test` validates every board in the index. It checks the schema, unique pins, that components fit on the board, that every input and output state is in the art, that pads and cover standoffs are placed correctly, and that passive footprints do not overlap.

Project packages (`format: "siliconbench-project"`) carry `name`, `board`, `top`, `clockHz`, the netlist, the constraints file (`name` and `text`), and optional `details`, `roles` and `roleLabel`. Packages written by the earlier Simulador C5G tools are converted when they are loaded.
