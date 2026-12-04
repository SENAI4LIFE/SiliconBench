import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { inputCount, validateArt, validateBoard, type BoardDef, type BoardIndexEntry, type BoardPackage, type InputDef, type OutputDef } from "../../src/core/board.ts";
import { parseConstraints } from "../../src/core/constraints.ts";
import { validateDocs, type ScenarioStep } from "../../src/core/docs.ts";
import { normalizeProject, type ProjectPackage } from "../../src/core/project.ts";
import { scaffoldBoard } from "../../src/core/scaffold.ts";
import { validateTests } from "../../src/core/tests.ts";
import { Engine } from "../../src/engine/engine.ts";
import { applyStep, runTests, snapshot } from "../../src/engine/headless.ts";

export interface Context {
  root: string;
  allow: string[];
}

type Schema = { type: string; description?: string; properties?: Record<string, Schema>; required?: string[]; items?: Schema; enum?: unknown[]; additionalProperties?: boolean };

export interface Tool {
  name: string;
  description: string;
  inputSchema: Schema;
  run(args: Record<string, unknown>, ctx: Context): unknown;
}

const MAX_FILE = 32 * 1024 * 1024;
const MAX_STEPS = 500;
const MAX_CYCLES = 200_000_000;
export function qsfSources(text: string): string[] {
  return text.split(/[\n\r\v\f\x1c-\x1e\u0085\u2028\u2029]/).flatMap((line) => {
    const m = /^\s*set_global_assignment\s+-name\s+VHDL_FILE\s+(?:"([^"]*)"|\{([^}]*)\}|(\S+))/i.exec(line);
    return m ? [(m[1] ?? m[2] ?? m[3]).trim().replace(/\\/g, "/")] : [];
  });
}
const ID = /^[a-z0-9][a-z0-9-]*$/;

const canonical = (p: string) => {
  let probe = resolve(p), tail = "";
  const present = (p: string) => { try { lstatSync(p); return true; } catch { return false; } };
  while (!present(probe)) { const up = dirname(probe); if (up === probe) break; tail = join(basename(probe), tail); probe = up; }
  const real = join(realpathSync(probe), tail).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? real.toLowerCase() : real;
};

export function allowed(ctx: Context, path: string): string {
  if (/^[\\/]{2}/.test(path) || /^[\\/]{2}/.test(resolve(path))) throw new Error(`${path}: network and device paths are not allowed`);
  const full = resolve(path), real = canonical(full);
  for (const base of [ctx.root, ...ctx.allow]) {
    const rel = relative(canonical(base), real);
    if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) return full;
  }
  throw new Error(`${path} is outside the folders this server may use; start it with --allow <folder>`);
}

function readText(ctx: Context, path: string): string {
  const full = allowed(ctx, path);
  const st = statSync(full);
  if (!st.isFile()) throw new Error(`${path} is not a file`);
  if (st.size > MAX_FILE) throw new Error(`${path} is larger than ${MAX_FILE / 1024 / 1024} MB`);
  return readFileSync(full, "utf8");
}

const readJson = (ctx: Context, path: string): unknown => {
  try { return JSON.parse(readText(ctx, path)); } catch (e) { throw new Error(`${path}: ${e instanceof Error ? e.message : String(e)}`); }
};

const boardsDir = (ctx: Context) => join(ctx.root, "public", "boards");
const boardIndex = (ctx: Context): BoardIndexEntry[] => {
  const list = readJson(ctx, join(boardsDir(ctx), "index.json"));
  if (!Array.isArray(list) || !list.every((b) => b && ID.test(String(b.id)) && ID.test(String(b.path)))) throw new Error("public/boards/index.json must list boards with an id and a folder name");
  return list as BoardIndexEntry[];
};

interface LoadedBoard extends BoardPackage { dir: string }

export function loadBoard(ctx: Context, ref: string): LoadedBoard {
  let dir: string;
  if (ID.test(ref)) {
    const entry = boardIndex(ctx).find((b) => b.id === ref);
    if (!entry) throw new Error(`Unknown board ${ref}. Boards: ${boardIndex(ctx).map((b) => b.id).join(", ")}`);
    dir = join(boardsDir(ctx), entry.path);
  } else {
    const full = allowed(ctx, ref);
    dir = statSync(full).isDirectory() ? full : dirname(full);
  }
  const def = readJson(ctx, join(dir, "board.json")) as BoardDef;
  if (!def || typeof def !== "object" || typeof def.art?.front !== "string") throw new Error(`${ref}: board.json has no art.front`);
  const file = (name: string) => { if (basename(name) !== name) throw new Error(`${ref}: art file names must not contain folders`); return readText(ctx, join(dir, name)); };
  return { dir, def, front: file(def.art.front), back: def.art.back ? file(def.art.back) : undefined };
}

function loadProjectBoard(ctx: Context, args: Record<string, unknown>, project: ProjectPackage): LoadedBoard {
  if (!project.board) throw new Error("Not applicable without an FPGA board.");
  const board = loadBoard(ctx, typeof args.board === "string" ? args.board : project.board);
  const errors = validateBoard(board.def);
  if (errors.length) throw new Error(`Board ${board.def.id} is invalid:\n${errors.join("\n")}`);
  return board;
}

function loadProject(ctx: Context, args: Record<string, unknown>) {
  const project = normalizeProject(readJson(ctx, String(args.project)));
  return { project, board: loadProjectBoard(ctx, args, project) };
}

const str = { type: "string" } as const;
const boardRef = { type: "string", description: "Board id from public/boards, or the path of a board folder or board.json" };
const projectRef = { type: "string", description: "Path of a SiliconBench project package (.json)" };

const pinGroup = (def: BoardDef) => {
  const owner = new Map<string, string>([[def.clock.pin, `clock ${def.clock.name}`]]);
  for (const i of def.inputs) (i.pins ?? []).forEach((p, k) => owner.set(p, `input ${i.id}[${k}]`));
  for (const o of def.outputs) {
    if (o.kind === "segments") (o.groups ?? []).forEach((g, h) => g.forEach((p, k) => owner.set(p, `output ${o.id}[${h}][${k}]`)));
    else (o.pins ?? []).forEach((p, k) => owner.set(p, `output ${o.id}[${k}]`));
  }
  return owner;
};

const TOPICS: Record<string, string[]> = {
  board: ["Board format"],
  project: ["Project packages"],
  tests: ["Automated tests"],
  docs: ["Project documentation"],
  "single-file": ["Single-file build"],
  importers: ["Importers"],
  mcp: ["MCP server"]
};

function section(readme: string, title: string): string {
  const lines = readme.split(/\r?\n/), start = lines.findIndex((l) => l.trim() === `## ${title}`);
  if (start < 0) return "";
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) if (/^## /.test(lines[i])) { end = i; break; }
  return lines.slice(start, end).join("\n").trim();
}

const python = (): [string, string[]] => {
  const candidates: [string | undefined, string[]][] = [[process.env.PYTHON, []], ["python3", []], ["python", []], ["py", ["-3"]]];
  for (const [c, prefix] of candidates) {
    if (!c) continue;
    const r = spawnSync(c, [...prefix, "--version"], { encoding: "utf8", windowsHide: true });
    if (r.status === 0 && /Python 3/.test(r.stdout + r.stderr)) return [c, prefix];
  }
  throw new Error("Python 3 not found: install it or set the PYTHON environment variable");
};

export const tools: Tool[] = [
  {
    name: "list_boards",
    description: "List the board packages shipped in public/boards.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: (_a, ctx) => ({ boards: boardIndex(ctx) })
  },
  {
    name: "describe_board",
    description: "Summarise a board: device, clock, inputs, outputs with their FPGA pins, component count and the constraint formats it can be used with.",
    inputSchema: { type: "object", properties: { board: boardRef }, required: ["board"], additionalProperties: false },
    run: (a, ctx) => {
      const { def } = loadBoard(ctx, String(a.board));
      return {
        id: def.id, name: def.name, vendor: def.vendor, version: def.version, device: def.device ?? null, clock: def.clock,
        sizeMm: [Math.round(def.units.width * def.units.mmPerUnit * 10) / 10, Math.round(def.units.height * def.units.mmPerUnit * 10) / 10],
        inputs: def.inputs.map((i) => ({ id: i.id, label: i.label, mode: i.mode, count: inputCount(i), active: i.active ?? 1, pins: i.pins ?? [], boardOnly: !i.pins })),
        outputs: def.outputs.map((o) => ({ id: o.id, label: o.label, kind: o.kind, active: o.active, ...(o.kind === "segments" ? { digits: (o.groups ?? []).length, groups: o.groups ?? [] } : { pins: o.pins ?? [] }) })),
        components: def.components.length + (def.componentsBack?.length ?? 0),
        wiringTables: Object.keys(def.wiring?.tables ?? {}),
        has3d: !!def.model3d, hasBack: !!def.art.back
      };
    }
  },
  {
    name: "validate_board",
    description: "Validate a board package: schema, unique pins, components inside the board, and that the SVG art exposes every input and output state. Returns the list of problems (empty when valid).",
    inputSchema: { type: "object", properties: { board: boardRef }, required: ["board"], additionalProperties: false },
    run: (a, ctx) => {
      const b = loadBoard(ctx, String(a.board));
      const errors = validateBoard(b.def);
      if (!errors.some((e) => e.startsWith("missing "))) errors.push(...validateArt(b.def, b.front, b.back));
      const dir = boardsDir(ctx), inRepo = !relative(dir, b.dir).startsWith("..");
      if (inRepo && !boardIndex(ctx).some((e) => e.id === b.def.id)) errors.push(`public/boards/index.json has no entry for ${b.def.id}`);
      return { board: b.def.id, valid: !errors.length, errors };
    }
  },
  {
    name: "scaffold_board",
    description: "Create a new board package (board.json and a generated front.svg) from its switches, buttons, LEDs and 7-segment displays. The result is valid and usable at once; refine the art and add components, wiring tables and a 3D model afterwards. For segments, each group lists the pins of one digit in the order a, b, c, d, e, f, g and optionally dp; group 0 is the rightmost digit.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Lowercase letters, digits and dashes" },
        name: str, vendor: str,
        widthMm: { type: "number" }, heightMm: { type: "number" },
        clockPin: { type: "string", description: "FPGA pin of the board clock, written as in the constraints file (for example PIN_R20, W5 or 35)" },
        clockName: { type: "string", description: "Clock signal name, for example CLOCK_50" },
        deviceFamily: str, devicePart: str,
        inputs: { type: "array", items: { type: "object", properties: { id: str, label: str, mode: { type: "string", enum: ["toggle", "momentary"] }, active: { type: "number", enum: [0, 1] }, pins: { type: "array", items: str }, keys: { type: "string", description: "Keyboard shortcuts, one character per position" } }, required: ["id", "label", "mode", "pins"], additionalProperties: false } },
        outputs: { type: "array", items: { type: "object", properties: { id: str, label: str, kind: { type: "string", enum: ["led", "segments"] }, active: { type: "number", enum: [0, 1] }, pins: { type: "array", items: str }, groups: { type: "array", items: { type: "array", items: str } } }, required: ["id", "label", "kind", "active"], additionalProperties: false } },
        dir: { type: "string", description: "Target folder; default public/boards/<id>, which also registers the board in index.json" },
        overwrite: { type: "boolean" }
      },
      required: ["id", "name", "vendor", "widthMm", "heightMm", "clockPin", "clockName", "inputs", "outputs"],
      additionalProperties: false
    },
    run: (a, ctx) => {
      const id = String(a.id);
      if (!ID.test(id)) throw new Error("id must be lowercase letters, digits and dashes");
      const pkg = scaffoldBoard({
        id, name: String(a.name), vendor: String(a.vendor), widthMm: Number(a.widthMm), heightMm: Number(a.heightMm),
        clock: { pin: String(a.clockPin), name: String(a.clockName) },
        ...(a.devicePart ? { device: { family: String(a.deviceFamily ?? ""), part: String(a.devicePart) } } : {}),
        inputs: a.inputs as InputDef[], outputs: a.outputs as OutputDef[]
      });
      const errors = [...validateBoard(pkg.def), ...validateArt(pkg.def, pkg.front)];
      if (errors.length) throw new Error(`The description is not a valid board:\n${errors.join("\n")}`);
      const home = join(boardsDir(ctx), id), dir = allowed(ctx, typeof a.dir === "string" ? a.dir : home);
      if (existsSync(join(dir, "board.json")) && a.overwrite !== true) throw new Error(`${dir} already has a board.json; pass overwrite to replace it`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(allowed(ctx, join(dir, "board.json")), JSON.stringify(pkg.def, null, 2) + "\n");
      writeFileSync(allowed(ctx, join(dir, "front.svg")), pkg.front);
      let registered = false;
      if (canonical(dir) === canonical(home)) {
        const index = boardIndex(ctx).filter((b) => b.id !== id).concat({ id, name: pkg.def.name, path: id });
        writeFileSync(allowed(ctx, join(boardsDir(ctx), "index.json")), JSON.stringify(index, null, 2) + "\n");
        registered = true;
      }
      return { dir, files: ["board.json", "front.svg"], registered, next: ["Run validate_board after every edit.", "Replace front.svg with real art; keep the data-io and data-touch attributes.", "Add components, docs, wiring tables and model3d to board.json (see format_reference topic board).", registered ? "npm test checks the new board." : "Use build-single.mjs --board-file with a {def, front} JSON to embed a board kept outside public/boards."] };
    }
  },
  {
    name: "check_constraints",
    description: "Read a constraints file (.qsf, .xdc or .pcf) against a board: which board inputs, outputs and clock each port is tied to, pins that are not peripherals of the board and peripherals left without a port.",
    inputSchema: { type: "object", properties: { board: boardRef, file: { type: "string", description: "Path of the constraints file" }, name: { type: "string", description: "File name, when text is given instead of file" }, text: str }, required: ["board"], additionalProperties: false },
    run: (a, ctx) => {
      const { def } = loadBoard(ctx, String(a.board));
      const name = typeof a.file === "string" ? basename(a.file) : String(a.name ?? "project.qsf");
      const text = typeof a.file === "string" ? readText(ctx, a.file) : typeof a.text === "string" ? a.text : null;
      if (text === null) throw new Error("Give file, or name and text");
      const c = parseConstraints(name, text), owner = pinGroup(def);
      const known = new Set(Object.values(def.wiring?.tables ?? {}).flat().map((r) => r[1]));
      const assigned: { pin: string; port: string; board: string }[] = [], other: { pin: string; port: string; onBoard: boolean }[] = [];
      for (const pin in c.pins) {
        const port = c.pins[pin].port + (c.pins[pin].bit === null ? "" : `[${c.pins[pin].bit}]`);
        if (owner.has(pin)) assigned.push({ pin, port, board: owner.get(pin)! }); else other.push({ pin, port, onBoard: known.has(pin) });
      }
      return { format: /\.xdc$/i.test(name) ? "xdc" : /\.pcf$/i.test(name) ? "pcf" : "qsf", top: c.top, pins: Object.keys(c.pins).length, clockConnected: def.clock.pin in c.pins, assigned, other, unusedPeripherals: [...owner].filter(([p]) => !(p in c.pins)).map(([pin, board]) => ({ pin, board })) };
    }
  },
  {
    name: "inspect_project",
    description: "Compile a project package and report its top entity, ports, registers, pin connections, engine warnings, documentation pages and test suites.",
    inputSchema: { type: "object", properties: { project: projectRef, board: boardRef }, required: ["project"], additionalProperties: false },
    run: (a, ctx) => {
      const { project, board } = loadProject(ctx, a);
      const info = new Engine(board.def, project).info, owner = pinGroup(board.def);
      return {
        name: project.name, board: board.def.id, top: info.top, clockHz: project.clockHz, clock: info.clock, registers: info.registers, signals: info.signals,
        ports: info.ports.map((p) => ({ name: p.name, dir: p.dir, width: p.width })),
        connections: Object.entries(info.pins).map(([pin, l]) => ({ pin, port: l.port + (l.bit === null ? "" : `[${l.bit}]`), board: owner.get(pin) ?? null })),
        warnings: info.warnings,
        docs: (project.docs ?? []).map((p) => ({ id: p.id, title: p.title, blocks: p.blocks.length })),
        tests: (project.tests ?? []).map((s) => ({ suite: s.name, scenarios: s.scenarios.map((sc) => ({ name: sc.name, kind: sc.checks ? "replay" : "steps", checks: sc.checks ? sc.checks.length : (sc.steps ?? []).filter((st) => st.expect?.length).length })) }))
      };
    }
  },
  {
    name: "simulate",
    description: "Run a project on its board without a browser. Each step may set inputs ([input, index, 0 or 1]; 1 means operated, whatever the electrical level), press a push button and run clock cycles; the reply holds the displays, LEDs and port values after every step. Each call starts from power-on.",
    inputSchema: {
      type: "object",
      properties: {
        project: projectRef, board: boardRef,
        steps: { type: "array", items: { type: "object", properties: { label: str, set: { type: "array", items: { type: "array" } }, press: { type: "array" }, run: { type: "number", description: "Clock cycles" } }, additionalProperties: false } }
      },
      required: ["project", "steps"], additionalProperties: false
    },
    run: (a, ctx) => {
      const { project, board } = loadProject(ctx, a);
      const steps = a.steps as (Omit<ScenarioStep, "label"> & { label?: string })[];
      if (steps.length > MAX_STEPS) throw new Error(`At most ${MAX_STEPS} steps per call`);
      validateTests([{ name: "simulate", scenarios: [{ name: "steps", steps: steps.length ? steps.map((s, i) => ({ ...s, label: s.label ?? `step ${i + 1}` })) : [{ label: "start" }] }] }], board.def);
      const inputs = new Map(board.def.inputs.map((i) => [i.id, inputCount(i)]));
      const target = (id: unknown, index: unknown) => { if (typeof id !== "string" || !inputs.has(id) || !Number.isInteger(index) || (index as number) < 0 || (index as number) >= inputs.get(id)!) throw new Error(`Unknown input ${String(id)}[${String(index)}]. Inputs: ${[...inputs].map(([k, n]) => `${k}[0..${n - 1}]`).join(", ")}`); };
      let cycles = 0;
      for (const s of steps) {
        if (s.set !== undefined && !Array.isArray(s.set)) throw new Error("set must be an array");
        for (const x of s.set ?? []) { if (!Array.isArray(x) || (x[2] !== 0 && x[2] !== 1)) throw new Error("set entries are [input, index, 0 or 1]"); target(x[0], x[1]); }
        if (s.press !== undefined) { if (!Array.isArray(s.press)) throw new Error("press is [input, index]"); target(s.press[0], s.press[1]); }
        cycles += s.run ?? 0;
      }
      if (cycles > MAX_CYCLES) throw new Error(`At most ${MAX_CYCLES} clock cycles per call`);
      const engine = new Engine(board.def, project);
      engine.cycleLimit = MAX_CYCLES;
      return { clockHz: engine.hz, warnings: engine.info.warnings, start: snapshot(engine, board.def), steps: steps.map((s, i) => { applyStep(engine, { ...s, label: s.label ?? "" }); return { label: s.label ?? `step ${i + 1}`, ...snapshot(engine, board.def) }; }) };
    }
  },
  {
    name: "run_tests",
    description: "Run the test suites of a project package (or of a separate tests.json) on the engine, without a browser, and report every check.",
    inputSchema: { type: "object", properties: { project: projectRef, board: boardRef, tests: { type: "string", description: "Optional tests.json to run instead of the suites inside the package" }, failuresOnly: { type: "boolean" } }, required: ["project"], additionalProperties: false },
    run: (a, ctx) => {
      const project = normalizeProject(readJson(ctx, String(a.project)));
      const board = project.board ? loadProjectBoard(ctx, a, project).def : undefined;
      const suites = validateTests(typeof a.tests === "string" ? readJson(ctx, a.tests) : project.tests ?? [], board);
      if (!board) return { status: "not-applicable", passed: 0, total: 0, ok: true, scenarios: runTests(undefined, project, suites) };
      let cycles = 0;
      for (const s of suites) for (const sc of s.scenarios) cycles += sc.checks ? ((sc.to! - sc.from!) / 1000) * project.clockHz : (sc.steps ?? []).reduce((n, st) => n + (st.run ?? 0), 0);
      if (cycles > MAX_CYCLES) throw new Error(`The suites need ${Math.round(cycles)} clock cycles; the limit per call is ${MAX_CYCLES}`);
      if (suites.reduce((n, s) => n + s.scenarios.reduce((k, sc) => k + (sc.steps?.length ?? 0), 0), 0) > MAX_STEPS * 20) throw new Error(`The suites have more than ${MAX_STEPS * 20} steps`);
      const reports = runTests(board, project, suites, MAX_CYCLES);
      const passed = reports.reduce((n, r) => n + r.passed, 0), total = reports.reduce((n, r) => n + r.total, 0);
      return { passed, total, ok: passed === total && total > 0, scenarios: reports.map((r) => ({ suite: r.suite, scenario: r.scenario, passed: r.passed, total: r.total, checks: r.checks.filter((c) => !a.failuresOnly || !c.pass).map((c) => ({ label: c.label, pass: c.pass, got: c.results.map((x) => x.text).join("  ") })) })) };
    }
  },
  {
    name: "validate_files",
    description: "Validate a docs.json and/or a tests.json before packaging. With a board, input and output names in the tests are checked too.",
    inputSchema: { type: "object", properties: { docs: str, tests: str, board: boardRef }, additionalProperties: false },
    run: (a, ctx) => {
      const out: Record<string, unknown> = {};
      const attempt = (f: () => unknown) => { try { return { valid: true, ...(f() as object) }; } catch (e) { return { valid: false, error: e instanceof Error ? e.message : String(e) }; } };
      if (typeof a.docs === "string") out.docs = attempt(() => ({ pages: validateDocs(readJson(ctx, a.docs as string)).length }));
      if (typeof a.tests === "string") out.tests = attempt(() => ({ suites: validateTests(readJson(ctx, a.tests as string), typeof a.board === "string" ? loadBoard(ctx, a.board).def : undefined).length }));
      if (!Object.keys(out).length) throw new Error("Give docs, tests or both");
      return out;
    }
  },
  {
    name: "package_project",
    description: "Synthesise a VHDL project with GHDL and write a SiliconBench project package, optionally with a single-file HTML page. A Quartus .qsf carries its own sources and top entity; with a .xdc or .pcf pin file give top and sources. Needs Python 3 and GHDL on this machine; the page also needs npm run build:single.",
    inputSchema: {
      type: "object",
      properties: {
        constraints: { type: "string", description: "Quartus .qsf project file, or a .xdc or .pcf pin file" }, top: { type: "string", description: "Top entity; required with .xdc and .pcf" },
        sources: { type: "array", items: str, description: "VHDL sources in analysis order; required with .xdc and .pcf" }, std: { type: "string", enum: ["87", "93", "08"] }, board: { type: "string", description: "Board id from public/boards" },
        generics: { type: "array", items: str, description: "Top-level generics, NAME=VALUE" }, clockHz: { type: "number" }, name: str, ghdl: { type: "string", description: "Path of the GHDL executable" },
        roles: str, docs: str, tests: str, out: { type: "string", description: "Output package (.json)" }, html: { type: "string", description: "Output single-file page (.html)" }, title: str, subtitle: str
      },
      required: ["constraints", "out"], additionalProperties: false
    },
    run: (a, ctx) => {
      const path = (k: string) => allowed(ctx, String(a[k]));
      const cmd = [join(ctx.root, "tools", "cli", "package_project.py"), path("constraints"), "--out", path("out")];
      let given = (a.sources as string[] | undefined) ?? [];
      if (!/\.(qsf|xdc|pcf)$/i.test(String(a.constraints))) throw new Error("constraints must be a .qsf, .xdc or .pcf file");
      if (!/\.json$/i.test(String(a.out))) throw new Error("out must be a .json file");
      if (typeof a.html === "string" && !/\.html?$/i.test(a.html)) throw new Error("html must be an .html file");
      if (/\.qsf$/i.test(String(a.constraints)) && !given.length) {
        const folder = dirname(path("constraints"));
        given = qsfSources(readText(ctx, String(a.constraints))).map((s) => resolve(folder, s));
      }
      if (typeof a.top === "string") { if (!/^\w+$/.test(a.top)) throw new Error("top must be an entity name"); cmd.push("--top", a.top); }
      cmd.push("--source-manifest", JSON.stringify(given.map((s) => allowed(ctx, s))));
      if (typeof a.std === "string") cmd.push("--std", a.std);
      if (typeof a.board === "string") { if (!ID.test(a.board)) throw new Error("board must be a board id"); cmd.push("--board", a.board); }
      for (const g of (a.generics as string[] | undefined) ?? []) { if (!/^\w+=[\w.+-]+$/.test(g)) throw new Error(`Generic ${g} must be NAME=VALUE`); cmd.push("-g", g); }
      if (a.clockHz !== undefined) cmd.push("--clock-hz", String(Number(a.clockHz)));
      if (typeof a.ghdl === "string") { const ghdl = allowed(ctx, a.ghdl); if (!/^ghdl(\.exe)?$/i.test(basename(ghdl)) || !existsSync(ghdl)) throw new Error("ghdl must be the path of a GHDL executable inside an allowed folder"); cmd.push("--ghdl", ghdl); }
      for (const k of ["roles", "docs", "tests", "html"]) if (typeof a[k] === "string") cmd.push(`--${k}`, path(k));
      for (const k of ["name", "title", "subtitle"]) if (typeof a[k] === "string") cmd.push(`--${k}=${a[k] as string}`);
      const [py, prefix] = python();
      const r = spawnSync(py, [...prefix, "-I", "-X", "utf8", ...cmd], { encoding: "utf8", windowsHide: true, timeout: 600_000, maxBuffer: 16 * 1024 * 1024 });
      if (r.error) throw r.error;
      if (r.status !== 0) throw new Error((r.stderr || r.stdout || `package_project.py exited with ${r.status}`).trim());
      return { out: path("out"), ...(typeof a.html === "string" ? { html: path("html") } : {}), log: r.stdout.trim().split(/\r?\n/).slice(-6) };
    }
  },
  {
    name: "format_reference",
    description: "Return the reference text for a file format or tool: board, project, tests, docs, single-file, importers or mcp.",
    inputSchema: { type: "object", properties: { topic: { type: "string", enum: Object.keys(TOPICS) } }, required: ["topic"], additionalProperties: false },
    run: (a, ctx) => {
      const readme = readFileSync(join(ctx.root, "README.md"), "utf8");
      const text = TOPICS[String(a.topic)].map((t) => section(readme, t)).filter(Boolean).join("\n\n");
      if (!text) throw new Error(`No reference for ${String(a.topic)}`);
      return { topic: a.topic, text };
    }
  }
];

export function checkArgs(schema: Schema, value: unknown, at = "arguments"): void {
  const kind = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
  if (schema.type !== kind) throw new Error(`${at} must be ${schema.type === "object" || schema.type === "array" ? "an" : "a"} ${schema.type}`);
  if (schema.enum && !schema.enum.includes(value)) throw new Error(`${at} must be one of ${schema.enum.join(", ")}`);
  if (kind === "number" && !Number.isFinite(value)) throw new Error(`${at} must be a finite number`);
  if (kind === "array" && schema.items) (value as unknown[]).forEach((v, i) => checkArgs(schema.items!, v, `${at}[${i}]`));
  if (kind === "object" && schema.properties) {
    const o = value as Record<string, unknown>;
    for (const k of schema.required ?? []) if (!Object.hasOwn(o, k)) throw new Error(`${at}.${k} is required`);
    for (const k of Object.keys(o)) {
      if (!Object.hasOwn(schema.properties, k)) { if (schema.additionalProperties === false) throw new Error(`${at}.${k} is not a known field`); continue; }
      checkArgs(schema.properties[k], o[k], `${at}.${k}`);
    }
  }
}
