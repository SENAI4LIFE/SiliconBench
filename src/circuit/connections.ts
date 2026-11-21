import { assemblyIndex } from "./breadboard.ts";
import type { PartDef, PinDef } from "./catalog.ts";
import { pinKey, splitKey, type CircuitDoc, type PartInst } from "./model.ts";
import { buildNets } from "./nets.ts";
import { supplyVoltage } from "./sim.ts";

export interface Terminal { key: string; part: PartInst; def: PartDef; pin: PinDef }
export interface ConnectionNet { id: string; name: string; supply?: "power" | "ground"; pins: Terminal[]; holes: Terminal[] }

export const isPrototypingBoard = (def: PartDef) => def.role === "breadboard" || def.role === "perfboard";
export const holeLabel = (id: string) => id.toUpperCase();
const compare = (a: string, b: string) => a < b ? -1 : Number(a > b);

export function circuitConnections(doc: CircuitDoc, extra: PartDef[] = []) {
  const nets = buildNets(doc, extra);
  const parts = new Map(doc.parts.map(part => [part.id, part]));
  const groups = new Map<string, ConnectionNet>();
  const find = (key: string) => {
    const id = nets.net(key);
    let group = groups.get(id);
    if (!group) {
      group = { id, name: "", pins: [], holes: [] };
      groups.set(id, group);
    }
    return group;
  };
  for (const part of [...doc.parts].sort((a, b) => compare(a.id, b.id))) {
    const def = nets.defs.get(part.id);
    if (!def || isPrototypingBoard(def)) continue;
    for (const pin of def.pins) {
      const key = pinKey(part.id, pin.id);
      find(key).pins.push({ key, part, def, pin });
    }
  }
  const ends = [...new Set(doc.wires.flatMap(wire => [wire.a, wire.b]))].sort(compare);
  const hostPins = new Map<string, Map<string, PinDef>>();
  for (const key of ends) {
    const [partId, pinId] = splitKey(key), def = nets.defs.get(partId);
    if (!def || !isPrototypingBoard(def)) continue;
    if (!hostPins.has(partId)) hostPins.set(partId, new Map(def.pins.map(pin => [pin.id, pin])));
    const pin = hostPins.get(partId)!.get(pinId);
    if (pin) find(key).holes.push({ key, part: parts.get(partId)!, def, pin });
  }
  const ordered = [...groups.values()].sort((a, b) => compare((a.pins[0] ?? a.holes[0]).key, (b.pins[0] ?? b.holes[0]).key));
  const names = new Map<string, number>();
  for (const group of ordered) {
    const ground = group.pins.some(({ def, pin }) => pin.power === 0 || pin.kind === "ground" || def.supply?.[1] === pin.id);
    const supply = group.pins.filter(({ def, pin }) => pin.power === 1 || pin.kind === "power" || def.supply?.[0] === pin.id);
    const voltages = [...new Set(supply.flatMap(({ pin }) => {
      const value = supplyVoltage(pin);
      return value === null ? [] : [value];
    }))].sort((a, b) => a - b);
    if (ground && !supply.length) {
      group.name = "GND";
      group.supply = "ground";
    } else if (!ground && supply.length) {
      group.name = voltages.length ? voltages.map(v => `+${v}V`).join("/") : "VCC";
      group.supply = "power";
    } else if (ground) group.name = "GND/VCC";
    if (group.name) names.set(group.name, (names.get(group.name) ?? 0) + 1);
  }
  ordered.forEach((group, i) => {
    const id = `N${i + 1}`;
    if (!group.name) group.name = id;
    else if (names.get(group.name)! > 1) group.name += ` (${id})`;
  });
  return { nets, groups, ordered };
}

export const CONNECTION_HEADERS = ["Part", "Pin", "Breadboard hole", "Strip", "Net", "Other connected pins"];

export function connectionRows(doc: CircuitDoc, extra: PartDef[] = []): string[][] {
  const { nets, groups, ordered } = circuitConnections(doc, extra);
  const { holes } = assemblyIndex(doc, extra);
  const rows: string[][] = [];
  const label = (terminal: Terminal) => isPrototypingBoard(terminal.def)
    ? pinKey(terminal.part.id, holeLabel(terminal.pin.id)) : terminal.key;
  const members = new Map(ordered.map(group => [group.id, [...group.pins, ...group.holes].map(pin => ({ key: pin.key, label: label(pin) }))]));
  let characters = 0;
  function add(part: string, pin: string, endpoint: string) {
    const hole = holes.get(nets.seated.get(endpoint) ?? endpoint);
    const id = nets.net(endpoint);
    const connected = (members.get(id) ?? []).filter(pin => pin.key !== endpoint).map(pin => pin.label);
    characters += connected.reduce((size, name) => size + name.length + 2, 0);
    if (characters > 16 * 1024 * 1024) throw new Error("The connections table is too large to export.");
    const strip = hole?.strip.map(key => holeLabel(splitKey(key)[1])) ?? [];
    const range = strip.length > 1 ? `${strip[0]}–${strip.at(-1)}` : strip[0] ?? "";
    rows.push([part, pin, hole ? holeLabel(hole.id) : "", hole ? pinKey(hole.board, range) : "", groups.get(id)?.name ?? "", connected.join(", ")]);
  }
  for (const group of ordered) for (const { key, part, pin } of group.pins) add(part.id, [pin.number ?? pin.id, pin.label].filter((name, i, list) => name && list.indexOf(name) === i).join(" "), key);
  for (const wire of [...doc.wires].sort((a, b) => compare(a.id, b.id))) {
    add(wire.id, "1", wire.a);
    add(wire.id, "2", wire.b);
  }
  return rows;
}

const latexEscapes: Record<string, string> = {
  "\\": "\\textbackslash{}", "{": "\\{", "}": "\\}", "&": "\\&", "%": "\\%", "$": "\\$", "#": "\\#", "_": "\\_",
  "~": "\\textasciitilde{}", "^": "\\textasciicircum{}", "\r": " ", "\n": " ", "\t": " "
};
export function latexTable(rows: string[][]): string {
  const escaped = rows.map(row => row.map(cell => cell.replace(/[\\{}&%$#_~^\r\n\t]/g, ch => latexEscapes[ch])).join(" & ") + " \\\\");
  return ["\\begin{tabular}{lllllp{0.26\\linewidth}}", "\\hline", escaped[0] ?? "", "\\hline", ...escaped.slice(1), "\\hline", "\\end{tabular}", ""].join("\n");
}
