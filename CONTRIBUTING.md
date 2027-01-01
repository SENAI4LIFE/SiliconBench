# Contributing to SiliconBench

SiliconBench simulates synthesised FPGA designs and breadboard circuits in the browser and as a
desktop app. The [README](README.md) says what the app does, how to install it and what each
folder holds. This page has the commands and the rules that the code does not show by itself.

## Commands

| Task                      | Command                                     |
| ------------------------- | ------------------------------------------- |
| Install                   | `npm ci`                                    |
| Run with live reload      | `npm run dev`                               |
| Check the types           | `npm run typecheck`                         |
| Test                      | `npm test`                                  |
| Test one file             | `node --test tests/circuit/circuit.test.ts` |
| Build the web app         | `npm run build`                             |
| Build the single page     | `npm run build:single`                      |
| Build the desktop app     | `npm run desktop:build`                     |
| Renew the board metadata  | `node tools/pcb/pcb-metadata.mjs`           |

Run the type check, the tests and both builds before opening a pull request. CI repeats them on
Ubuntu and Windows with Node.js 22.18 and 26. The browser layout test runs only when
`SILICONBENCH_HEADLESS_BROWSER` holds the path of Chrome or Edge.

## Simulation

- What cannot be simulated faithfully is rejected or marked as not modelled, never approximated in
  silence. A new limit goes into [Model limits](README.md#model-limits).
- The pins and values of a board or part come from a datasheet, a schematic or a manual. The part
  links that document, and [docs/SOURCES.md](docs/SOURCES.md) lists it.

## Files and formats

- Everything a user opens is untrusted: projects, netlists, boards, circuits, CAD files and
  waveforms. Its types, sizes and counts are checked where it is read, before it is used.
- A saved circuit holds the position of each part and finds its breadboard contacts from there. A
  change in the size or the pins of a part needs a migration in `readCircuit` and a test that opens
  a circuit saved before it.
- The bridges listen on the loopback address only, ask for a token, and start the installed tools
  with fixed arguments, never through a shell.

## Code

- Node.js runs the tests and tools directly from the TypeScript source. Imports name the `.ts` file,
  and syntax that produces code, such as enums and parameter properties, is not available.
- The app uses three.js, avr8js and rp2040js; the tools use only the standard libraries of Node.js and Python.
  A new dependency has to do what these cannot, has an exact version, and its commit says why.
- Every text of the interface is written in English inside `t()`, with its Portuguese translation in
  `src/ui/i18n.ts` or in the `addTranslations` call of its module.
- The HTML viewer (`src/viewer-main.ts`) is a smaller build without the editors.
  `tests/ui/viewer-mode.test.ts` names the modules it leaves out and limits its size.

## Third-party work

- A CAD layout, model, image or font enters the repository only when its licence allows
  redistribution. Its notice goes into [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt), which
  every distributed page carries; a test compares it with the dependencies and the layouts.
- `tools/pcb/pcb-convert.mjs` writes `src/circuit/pcb/` from CAD files kept outside the repository,
  and `src/circuit/pcb-metadata.ts` is generated from that folder. Neither is edited by hand.
- A board whose layout cannot be redistributed gets a drawing of its own, such as the ESP32 boards
  in `src/circuit/boards.ts`.

## Changes

- A commit has one purpose and passes every check, and a correction brings a test that fails
  without it.
- The subject of a commit is an English sentence in the imperative, such as "Validate boards kept on
  another Windows drive", of about 60 characters. The body says why, in lines of up to 72 characters.
- Look at a change of the interface in both languages, in the light and dark themes and on a narrow
  screen.
- Open an issue before working on a new dependency or on a change in a saved format.
