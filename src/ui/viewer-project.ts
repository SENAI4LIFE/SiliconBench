import { parseConstraints } from "../core/constraints.ts";
import type { ProjectPackage } from "../core/project.ts";
import type { CircuitDoc } from "../circuit/model.ts";
import { readCustomParts } from "../circuit/parts/custom.ts";
import type { BoardPackage } from "../core/board.ts";
import { partDef } from "../circuit/catalog.ts";

export function isCircuitOnly(project: ProjectPackage): boolean {
  if (!project.board) return true;
  const parts = (project.circuit as { parts?: { type?: string }[] } | undefined)?.parts;
  return Array.isArray(parts) && parts.length > 0 && !parts.some(p => p?.type === "fpga-board");
}

const pick = <T extends object>(value: T, keys: readonly (keyof T)[]): T =>
  Object.fromEntries(keys.filter(key => value[key] !== undefined).map(key => [key, value[key]])) as T;
const localPath = /(?:(?:^|[\s"'(=])[A-Za-z]:[\\/]|\\\\[^\\\s]+\\|file:\/\/|(?:^|[\s"'(=])\/(?:[^/\s]+\/)+)/;

/** Strip machine-local references from exports. */
export function viewerBoard(board: BoardPackage): BoardPackage {
  const clean = (value: unknown): unknown => {
    if (typeof value === "string") return localPath.test(value) ? "" : value;
    if (Array.isArray(value)) return value.map(clean);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([key]) => !["sources", "recentProjects", "localPath", "filePath"].includes(key)).map(([key, value]) => [key, clean(value)]));
    return value;
  };
  const def = board.def && pick(board.def, ["format", "formatVersion", "id", "version", "name", "vendor", "device", "units", "pcb", "substrate", "art", "clock", "inputs", "outputs", "categories", "components", "componentsBack", "docs", "model3d", "wiring", "pads", "licence"]);
  const art = (svg: string) => svg?.replace(/<!--[\s\S]*?-->|<metadata\b[^>]*>[\s\S]*?<\/metadata\s*>/gi, "")
    .replace(/\s[\w:.-]+\s*=\s*("[^"]*"|'[^']*')/g, (attribute, quoted: string) => localPath.test(quoted.slice(1, -1)) ? "" : attribute);
  return { def: clean(def) as BoardPackage["def"], front: art(board.front), ...(board.back ? { back: art(board.back) } : {}), ...(board.pcbDocument ? { pcbDocument: clean(board.pcbDocument) as BoardPackage["pcbDocument"] } : {}) };
}

export function viewerProject(project: ProjectPackage): ProjectPackage {
  const p = structuredClone(pick(project, ["format", "formatVersion", "name", "board", "origin", "clockHz", "netlist", "top", "roles", "roleLabel"]));
  if (project.board && project.constraints) {
    const constraints = parseConstraints(project.constraints.name, project.constraints.text);
    p.top ||= constraints.top ?? undefined;
    p.constraints = { name: "project.pcf", text: Object.entries(constraints.pins).map(([pin, port]) => `set_io ${port.port}${port.bit === null ? "" : `[${port.bit}]`} ${pin}`).join("\n") };
  }
  // Match escaped identifiers first so embedded slashes survive.
  if (p.netlist) p.netlist = p.netlist.replace(/\\[^\s]+|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, text => text.startsWith("\\") ? text : " ");
  if (project.details) p.details = structuredClone(project.details.filter(row => !row.some(value => localPath.test(value))));
  if (project.docs) p.docs = project.docs.map(page => ({ id: page.id, title: page.title, blocks: page.blocks.map(block => {
    const b = structuredClone(pick(block, ["type", "text", "tone", "src", "alt", "caption", "title", "height", "items", "description", "steps", "rows", "positions", "cases", "port", "lsb", "width", "states", "transitions"] as (keyof typeof block)[]));
    if ("items" in b) b.items = b.items.map(item => pick(item, ["label", "port", "pin", "format", "input", "index", "action"] as (keyof typeof item)[]));
    if (b.type === "scenario") b.steps = b.steps.map(step => pick(step, ["label", "set", "press", "run", "expect"]));
    if (b.type === "measurements") b.rows = b.rows.map(row => pick(row, ["ref", "pin", "net", "quantity", "value", "unit", "note"]));
    return b;
  }) }));
  if (project.tests) p.tests = project.tests.map(suite => ({ ...structuredClone(pick(suite, ["name", "description", "stimulus"])), scenarios: suite.scenarios.map(scenario => ({
    ...structuredClone(pick(scenario, ["name", "description", "from", "to"])),
    ...(scenario.steps ? { steps: scenario.steps.map(step => structuredClone(pick(step, ["label", "set", "press", "run", "expect"]))) } : {}),
    ...(scenario.checks ? { checks: scenario.checks.map(check => structuredClone(pick(check, ["at", "label", "expect"]))) } : {})
  })) }));
  if (project.circuit && typeof project.circuit === "object") {
    const c = project.circuit as CircuitDoc;
    const parts = (c.parts ?? []).map(part => structuredClone(pick(part, ["id", "type", "x", "y", "rot", "props", "pressed", "pos", "leadSpan"])));
    for (const part of parts) if (part.leadSpan !== undefined && (!Number.isFinite(part.leadSpan) || part.leadSpan < 1 || part.leadSpan > 25)) throw new Error("Invalid lead span");
    const types = new Set(parts.map(part => part.type)), ids = new Set(parts.map(part => part.id));
    const customParts = readCustomParts(c.customParts?.filter(part => types.has(part.type)));
    for (const part of parts) if (part.props) {
      const fields = partDef(part.type, customParts)?.props ?? {};
      part.props = Object.fromEntries(Object.entries(part.props).filter(([key, value]) => Object.hasOwn(fields, key) && !localPath.test(value)));
    }
    const firmware = Object.fromEntries(Object.entries(c.firmware ?? {}).filter(([id]) => ids.has(id)));
    p.circuit = { ...structuredClone(pick(c, ["format", "version", "legacySeating", "damage"])), parts,
      wires: (c.wires ?? []).map(wire => structuredClone(pick(wire, ["id", "a", "b", "color", "route", "style", "z"]))),
      joints: (c.joints ?? []).map(joint => structuredClone(pick(joint, ["at", "quality", "bridge", "peak"]))),
      ...(customParts.length ? { customParts } : {}), ...(Object.keys(firmware).length ? { firmware } : {}) };
  }
  return p;
}
