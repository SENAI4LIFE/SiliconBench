import type { PartDef, PinDef } from "./catalog.ts";
import { circuitConnections, holeLabel, type ConnectionNet, type Terminal } from "./connections.ts";
import type { CircuitDoc } from "./model.ts";

type Point = [number, number];
type Side = -1 | 1;
type SymbolKind = "resistor" | "led" | "diode" | "capacitor" | "switch" | "button" | "jumper" | "connector" | "block";
interface SchematicPin {
  terminal: Terminal;
  side: Side;
  point: Point;
  track: number;
}
interface Symbol {
  terminals: Terminal[];
  kind: SymbolKind;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  row: number;
  pins: SchematicPin[];
}
interface RoutedNet {
  name: string;
  supply: ConnectionNet["supply"];
  pins: SchematicPin[];
  wires: Point[][];
  junctions: Point[];
  labelled: boolean;
}
export interface Schematic { width: number; height: number; symbols: Symbol[]; nets: RoutedNet[] }

const spacing = 22;
function symbolKind(def: PartDef): SymbolKind {
  switch (def.role) {
    case "resistor": case "led": case "capacitor": case "switch": case "button": case "jumper": return def.role;
    default:
      if (def.diodes?.length === 1 && def.pins.length === 2) return "diode";
      return def.category === "boards" ? "connector" : "block";
  }
}

function pinName(pin: PinDef): string {
  const number = pin.number ?? pin.id;
  return pin.label && pin.label !== number ? `${number} ${pin.label}` : number;
}

export function buildSchematic(doc: CircuitDoc, extra: PartDef[] = []): Schematic {
  const { ordered } = circuitConnections(doc, extra);
  const terminalsByPart = new Map<string, Terminal[]>();
  const neighbours = new Map<string, Set<string>>();
  for (const net of ordered) {
    const visible = net.pins.length >= 2 ? net.pins : [...net.pins, ...net.holes];
    for (const terminal of visible) {
      const part = terminal.part.id;
      if (!terminalsByPart.has(part)) {
        terminalsByPart.set(part, []);
        neighbours.set(part, new Set());
      }
      terminalsByPart.get(part)!.push(terminal);
    }
    if (net.supply || visible.length > 8) continue;
    for (const a of visible) for (const b of visible) if (a.part.id !== b.part.id) neighbours.get(a.part.id)!.add(b.part.id);
  }

  const order: string[] = [];
  const pending = new Set([...terminalsByPart.keys()].sort());
  for (const first of pending) {
    const start = order.length;
    pending.delete(first);
    order.push(first);
    for (let i = start; i < order.length; i++) {
      for (const next of [...neighbours.get(order[i])!].sort()) if (pending.delete(next)) order.push(next);
    }
  }

  const pinMap = new Map<string, SchematicPin>();
  const symbols: Symbol[] = [];
  const rows: Symbol[][] = [];
  const gutter = ordered.reduce((size, net) => Math.max(size, net.name.length * 7 + 34), 76);
  let row: Symbol[] = [], x = 16;
  for (const id of order) {
    const terminals = terminalsByPart.get(id)!;
    const { def, part } = terminals[0];
    const byPin = new Map(terminals.map(terminal => [terminal.pin.id, terminal]));
    const pins = def.pins.flatMap(pin => byPin.get(pin.id) ?? []);
    const host = def.role === "breadboard" || def.role === "perfboard";
    const kind = host ? "connector" : symbolKind(def);
    let left = pins.slice(0, Math.ceil(pins.length / 2)), right = pins.slice(left.length);
    if (kind === "switch") {
      left = [byPin.get("C")!];
      right = [byPin.get("1")!, byPin.get("2")!];
    } else if (kind === "diode") {
      left = [byPin.get(def.diodes![0].a)!];
      right = [byPin.get(def.diodes![0].k)!];
    }
    const title = host ? id : [id, part.props?.label || part.props?.value || def.props?.value?.default || def.name].join("  ");
    const block = kind === "connector" || kind === "block";
    const textWidth = (items: Terminal[]) => items.reduce((w, terminal) => Math.max(w, pinName(terminal.pin).length * 7), 0);
    const width = Math.max(100, title.length * 8 + 12, block ? textWidth(left) + textWidth(right) + 34 : 0);
    const height = 42 + spacing * Math.max(left.length, right.length, 1);
    if (row.length && (row.length === 4 || x + width + gutter * 2 > 1260)) {
      rows.push(row);
      row = [];
      x = 16;
    }
    const symbol: Symbol = { terminals, kind, title, x: x + gutter, y: 0, width, height, row: rows.length, pins: [] };
    for (const [items, side] of [[left, -1], [right, 1]] as const) items.forEach((terminal, i) => {
      const edge = symbol.x + (side === 1 ? width : 0);
      const point: Point = [edge + side * 14, 39 + i * spacing];
      const pin = { terminal, side, point, track: edge + side * (28 + Math.min(8, items.length - i - 1) * 5) };
      pinMap.set(terminal.key, pin);
      symbol.pins.push(pin);
    });
    symbols.push(symbol);
    row.push(symbol);
    x += width + gutter * 2 + 16;
  }
  if (row.length) rows.push(row);

  const symbolMap = new Map(symbols.map(symbol => [symbol.terminals[0].part.id, symbol]));
  const routed = ordered.map((net): RoutedNet & { localRow: number } => {
    const pins = [...net.pins, ...net.holes].flatMap(pin => pinMap.get(pin.key) ?? []);
    const owners = pins.map(pin => symbolMap.get(pin.terminal.part.id)!);
    const local = !net.supply && pins.length > 1 && pins.length <= 8 && owners.every(symbol => symbol.row === owners[0].row && symbol.pins.length <= 16)
      && Math.max(...pins.map(pin => pin.track)) - Math.min(...pins.map(pin => pin.track)) <= 900;
    return { name: net.name, supply: net.supply, pins, wires: [], junctions: [], labelled: !local && (pins.length > 1 || !!net.supply), localRow: local ? owners[0].row : -1 };
  });

  const routingByRow = new Map<number, (RoutedNet & { localRow: number })[]>();
  for (const net of routed) if (net.localRow >= 0) {
    if (!routingByRow.has(net.localRow)) routingByRow.set(net.localRow, []);
    routingByRow.get(net.localRow)!.push(net);
  }
  let y = 20, width = 400;
  rows.forEach((symbols, index) => {
    let base = y;
    for (const symbol of symbols) {
      symbol.y = y;
      base = Math.max(base, y + symbol.height);
      width = Math.max(width, symbol.x + symbol.width + gutter + 16);
      for (const pin of symbol.pins) pin.point[1] += y;
    }
    const local = routingByRow.get(index) ?? [];
    local.forEach((net, i) => {
      const trackY = base + 10 * (i + 1);
      const tracks = net.pins.map(pin => pin.track);
      const min = Math.min(...tracks), max = Math.max(...tracks);
      net.wires = [ [[min, trackY], [max, trackY]], ...net.pins.map(pin => [pin.point, [pin.track, pin.point[1]] as Point, [pin.track, trackY] as Point]) ];
      net.junctions = tracks.filter(x => x > min && x < max).map(x => [x, trackY]);
    });
    y = base + local.length * 10 + 30;
  });
  for (const net of routed) if (net.labelled) {
    net.wires = net.pins.map(pin => [pin.point, [pin.point[0] + 13 * pin.side, pin.point[1]]]);
  }
  return { width, height: Math.max(y, 96), symbols, nets: routed.map(({ localRow: _, ...net }) => net) };
}

const escapeXml = (text: string) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[ch]!);
const line = (points: Point[]) => `<polyline points="${points.map(point => point.join(",")).join(" ")}" fill="none"/>`;
const dot = ([x, y]: Point, r = 2.5, fill = "#234a42") => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;
const text = (x: number, y: number, value: string, anchor = "start", size = 11) => `<text x="${x}" y="${y}" font-size="${size}" text-anchor="${anchor}" fill="#182b33" stroke="none">${escapeXml(value)}</text>`;

function drawSymbol(symbol: Symbol): string {
  const { kind, width, height, title, terminals } = symbol;
  const { part } = terminals[0];
  const c = width / 2, y = 39;
  const at = (x: number, dy = 0): Point => [c + x, y + dy];
  const path = (...points: Point[]) => line(points);
  const pins = symbol.pins.map(({ point, side, terminal }) => {
    const py = point[1] - symbol.y, edge = side === -1 ? 0 : width;
    const name = terminal.def.role === "breadboard" || terminal.def.role === "perfboard" ? holeLabel(terminal.pin.id)
      : kind === "connector" || kind === "block" ? pinName(terminal.pin) : terminal.pin.number ?? terminal.pin.id;
    const inside = kind === "connector" || kind === "block";
    return path([point[0] - symbol.x, py], [edge, py]) + text(edge - side * 5, py + (inside ? 4 : -5), name, side === -1 ? "start" : "end", 10);
  }).join("");
  let drawing: string;
  switch (kind) {
    case "resistor":
      drawing = path([0,y], at(-24), at(-18,-7), at(-10,7), at(-2,-7), at(6,7), at(14,-7), at(22,7), at(28), [width,y]);
      break;
    case "led": case "diode":
      drawing = path([0,y], at(-11)) + path(at(-11,-10), at(8), at(-11,10), at(-11,-10)) + path(at(8,-10), at(8,10)) + path(at(8), [width,y]);
      if (kind === "led") drawing += path(at(0,-13), at(9,-22), at(3,-21)) + path(at(9,-22), at(8,-16)) + path(at(10,-12), at(19,-21), at(13,-20)) + path(at(19,-21), at(18,-15));
      break;
    case "capacitor":
      drawing = path([0,y], at(-5)) + path(at(-5,-12), at(-5,12)) + path(at(5,-12), at(5,12)) + path(at(5), [width,y]);
      break;
    case "switch":
      drawing = path([0,y], at(-20)) + path(at(20), [width,y]) + path(at(20,spacing), [width,y+spacing])
        + path(at(-20), at(20, part.pos === 1 ? spacing : 0)) + dot(at(-20)) + dot(at(20)) + dot(at(20,spacing));
      break;
    case "button": case "jumper": {
      const joined = kind === "button" ? part.pressed : (part.props?.state ?? "closed") === "closed";
      const lower = y + (kind === "button" ? spacing : 0), middle = (y + lower) / 2;
      drawing = path([0, y], [c-20,y], [c-20,lower], [0,lower])
        + path([width,y], [c+20,y], [c+20,lower], [width,lower])
        + path([c-20,middle], [c+(joined ? 20 : 14),middle-(joined ? 0 : 10)]) + dot([c-20,middle]) + dot([c+20,middle]);
      break;
    }
    default:
      drawing = `<rect x="0" y="21" width="${width}" height="${height - 21}" fill="${kind === "connector" ? "#eef4f7" : "#fff"}"/>`;
  }
  return `<g data-part="${escapeXml(part.id)}" transform="translate(${symbol.x} ${symbol.y})" stroke="#234a42" stroke-width="1.6">${drawing}${pins}${text(c, 9, title, "middle", 12)}</g>`;
}

export function schematicSvg(diagram: Schematic, title: string, empty: string): string {
  const { width, height, symbols, nets } = diagram;
  const wiring = nets.map(net => {
    const labels = net.labelled ? net.pins.map(({ point: [px, y], side }) => {
      const x = px + 13 * side;
      let supply = "";
      if (net.supply === "ground") supply = line([[x,y],[x,y+7]]) + line([[x-6,y+7],[x+6,y+7]]) + line([[x-4,y+10],[x+4,y+10]]) + line([[x-2,y+13],[x+2,y+13]]);
      if (net.supply === "power") supply = line([[x,y],[x,y-10]]) + line([[x-4,y-6],[x,y-10],[x+4,y-6]]);
      return supply + text(x + side * 6, y + 4, net.name, side === -1 ? "end" : "start");
    }).join("") : net.wires.length ? "" : net.pins.map(({ point: [x, y] }) => dot([x,y], 2, "#fff")).join("");
    return `<g data-net="${escapeXml(net.name)}">${net.wires.map(line).join("")}${net.junctions.map(p => dot(p)).join("")}${labels}</g>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(title)}" font-family="Arial, sans-serif"><title>${escapeXml(title)}</title><rect width="${width}" height="${height}" fill="#fff"/><g stroke="#234a42" stroke-width="1.5" stroke-linejoin="round">${wiring}</g>${symbols.map(drawSymbol).join("")}${symbols.length ? "" : text(width/2,height/2,empty,"middle",14)}</svg>`;
}
