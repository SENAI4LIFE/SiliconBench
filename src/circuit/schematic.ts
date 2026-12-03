import type { PartDef, PinDef } from "./catalog.ts";
import { circuitConnections, holeLabel, type ConnectionNet, type Terminal } from "./connections.ts";
import { CIRCUIT_GRID as grid, rotate, type CircuitDoc } from "./model.ts";

type Point = [number, number];
type Side = "left" | "right" | "top" | "bottom";
type SymbolKind = "resistor" | "led" | "diode" | "capacitor" | "inductor" | "crystal" | "switch" | "button" | "jumper" | "connector" | "block";
interface SchematicPin {
  terminal: Terminal;
  side: Side;
  point: Point;
  port: Point;
  stem?: Point[];
  outward?: boolean;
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
  outline?: Point[];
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

const spacing = 2 * grid;
const axisOf = (side: Side) => side === "left" || side === "right" ? 0 : 1;
const signOf = (side: Side) => side === "left" || side === "top" ? -1 : 1;
const physical = (def: PartDef) => !!def.style || def.category === "boards" || def.family === "Modules" || def.role === "custom";
const roundGrid = (n: number) => Math.ceil(n / grid) * grid;
const flipped: Record<Side, Side> = { left: "right", right: "left", top: "bottom", bottom: "top" };

function physicalGeometry(terminals: Terminal[]) {
  const { def, part } = terminals[0];
  const mm = def.physical;
  const [x, y] = mm?.origin?.map(value => value / 2.54) ?? (mm ? [0, 0] : [-.5, -.5]);
  const [w, h] = mm?.body.map(value => value / 2.54) ?? [def.w, def.h];
  const project = (x: number, y: number): Point => rotate(def, { x, y }, part.rot).map(value => value * grid) as Point;
  const outline = (def.style?.outline ?? [[x,y],[x+w,y],[x+w,y+h],[x,y+h]]).map(([x, y]) => project(x, y));
  const left = Math.min(...outline.map(point => point[0])), top = Math.min(...outline.map(point => point[1]));
  const polygon = outline.map(([x, y]): Point => [x-left, y-top]);
  const width = Math.max(...polygon.map(point => point[0])), height = Math.max(...polygon.map(point => point[1]));
  const contacts = terminals.map(({ pin }): Point => {
    const measured = mm?.pins.find(point => point.id === pin.id);
    const [x, y] = measured ? project(measured.x / 2.54, measured.y / 2.54) : project(pin.x, pin.y);
    return [x-left, y-top];
  });
  const pins = terminals.map((terminal, i): SchematicPin => {
    const point = contacts[i], [x, y] = point;
    const neighbours = (axis: number) => contacts.filter((peer, j) => j !== i && Math.abs(peer[axis] - point[axis]) < .3
      && Math.abs(peer[1-axis] - point[1-axis]) <= 2.1 * grid).length;
    const across = neighbours(0), along = neighbours(1);
    const horizontal = x < width / 2 ? "left" : "right";
    const vertical = y < height / 2 ? "top" : "bottom";
    let side: Side = across === along ? Math.min(x, width-x) < Math.min(y, height-y) ? horizontal : vertical
      : across > along ? horizontal : vertical;
    const axis = axisOf(side), tangent = 1 - axis;
    const edgeOf = (sign: number) => sign < 0 ? 0 : axis === 0 ? width : height;
    const obstructed = (sign: number) => contacts.some(peer => Math.abs(peer[tangent] - point[tangent]) < .35 * grid
      && (peer[axis] - point[axis]) * sign > 0 && (edgeOf(sign) + grid * sign - peer[axis]) * sign > 0);
    // A contact behind another one in a dual-row header leaves through the opposite edge when that edge is near and clear.
    if (obstructed(signOf(side)) && !obstructed(-signOf(side)) && Math.abs(edgeOf(-signOf(side)) - point[axis]) <= 8 * grid)
      side = flipped[side];
    const sign = signOf(side);
    const port: Point = [...point];
    const edge = edgeOf(sign);
    port[axis] = (sign < 0 ? Math.min(edge, point[axis]) : Math.max(edge, point[axis])) + grid * sign;
    const blocked = obstructed(sign);
    const stem = [point];
    if (blocked) {
      const elbow: Point = [...point];
      elbow[axis] += 0.28 * grid * sign;
      const jog: Point = [...elbow];
      jog[tangent] += 0.5 * grid;
      port[tangent] = jog[tangent];
      stem.push(elbow, jog);
    }
    return { terminal, side, point, port, stem: [...stem, port] };
  });
  // A name that would print over the opposite row of a header goes beside its own stem instead.
  for (const pin of pins) {
    const axis = axisOf(pin.side);
    pin.outward = pins.some(peer => peer.side === flipped[pin.side] && Math.abs(peer.point[1-axis] - pin.point[1-axis]) < 3.5
      && Math.abs(peer.point[axis] - pin.point[axis]) <= 4 * grid);
  }
  return { outline: polygon, height, width, pins };
}

/** Where a pin's net label starts; `text` extends it over the label's name so routing keeps clear of it. */
function labelEnd(pin: SchematicPin, text = 0): Point {
  const end: Point = [...pin.port];
  end[axisOf(pin.side)] += signOf(pin.side) * ((physical(pin.terminal.def) ? grid : 2 * grid) + text);
  return end;
}


function symbolKind(def: PartDef): SymbolKind {
  switch (def.role) {
    case "resistor": case "led": case "capacitor": case "switch": case "button": case "jumper": return def.role;
    default:
      if (def.diodes?.length === 1 && def.pins.length === 2) return "diode";
      if (def.type === "ceramic-capacitor") return "capacitor";
      if (def.type === "inductor") return "inductor";
      if (def.type === "crystal-hc49") return "crystal";
      return physical(def) ? "connector" : "block";
  }
}

function pinName(pin: PinDef): string {
  const number = pin.number ?? pin.id;
  return pin.label && pin.label !== number ? `${number} ${pin.label}` : number;
}

export function buildSchematic(doc: CircuitDoc, extra: PartDef[] = [], translate = (name: string) => name): Schematic {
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
  const gutter = 8 * grid;
  let row: Symbol[] = [], x = gutter + grid;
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
    const title = host ? id : [id, part.props?.label || part.props?.value || def.props?.value?.default || translate(def.name)].join("  ");
    const block = kind === "connector" || kind === "block";
    const textWidth = (items: Terminal[]) => items.reduce((w, { pin }) => Math.max(w, (host ? pin.id : pinName(pin)).length * 5), 0);
    const width = block ? Math.max(6 * grid, roundGrid(textWidth(left) + textWidth(right) + 2 * grid)) : 6 * grid;
    const height = block ? spacing * (1 + Math.max(left.length, right.length)) : 3 * spacing;
    const geometry = physical(def) ? physicalGeometry(pins) : { width, height, pins: [] as SchematicPin[] };
    const span = roundGrid(geometry.width);
    if (row.length && (row.length === 4 || x + span + gutter > 122 * grid)) {
      rows.push(row); row = []; x = gutter + grid;
    }
    const symbol: Symbol = { ...geometry, terminals, kind, title, x: x + grid * Math.floor((span - geometry.width) / (2 * grid)), y: 0, row: rows.length };
    if (!symbol.outline) for (const [items, side] of [[left, "left"], [right, "right"]] as const) items.forEach((terminal, i) => {
      const edge = side === "left" ? 0 : width;
      const y = (i + 1) * spacing;
      symbol.pins.push({ terminal, side, point: [edge + signOf(side) * grid, y], port: [edge, y] });
    });
    for (const pin of symbol.pins) {
      pin.point[0] += symbol.x; pin.port[0] += symbol.x;
      for (const point of pin.stem?.slice(1, -1) ?? []) point[0] += symbol.x;
      pinMap.set(pin.terminal.key, pin);
    }
    symbols.push(symbol); row.push(symbol);
    x += span + 2 * gutter;
  }
  if (row.length) rows.push(row);

  const owners = new Map(symbols.map(symbol => [symbol.terminals[0].part.id, symbol]));
  const routed = ordered.map((net): RoutedNet => {
    const pins = [...net.pins, ...net.holes].flatMap(pin => pinMap.get(pin.key) ?? []);
    return { name: net.name, supply: net.supply, pins, wires: [], junctions: [], labelled: pins.length > 1 || !!net.supply };
  });
  const byRow = new Map<number, RoutedNet[]>();
  for (const net of routed) {
    for (const row of new Set(net.pins.map(pin => owners.get(pin.terminal.part.id)!.row))) {
      if (!byRow.has(row)) byRow.set(row, []);
      byRow.get(row)!.push(net);
    }
  }
  let y = 10 * grid, width = 32 * grid;
  for (const [index, row] of rows.entries()) {
    let bottom = y;
    for (const symbol of row) {
      symbol.y = y;
      bottom = Math.max(bottom, y + symbol.height);
      width = Math.max(width, roundGrid(symbol.x + Math.max(symbol.width, (symbol.width + symbol.title.length * 6) / 2)) + gutter + grid);
      for (const pin of symbol.pins) {
        pin.point[1] += y; pin.port[1] += y;
        for (const point of pin.stem?.slice(1, -1) ?? []) point[1] += y;
      }
    }
    const height = routeRow(byRow.get(index) ?? [], owners, index, y, bottom);
    y = roundGrid(bottom) + height + 13 * grid;
  }
  for (const net of routed) if (net.labelled) net.wires = net.pins.map(pin => [...(pin.stem ?? [pin.point]), labelEnd(pin)]);
  return { width, height: rows.length ? y - 6 * grid : 10 * grid, symbols, nets: routed };
}

type Segment = [Point, Point];
const samePoint = (a: Point, b: Point) => a[0] === b[0] && a[1] === b[1];
const segments = (paths: Point[][]): Segment[] => paths.flatMap(path =>
  path.slice(1).flatMap((p, i) => samePoint(path[i], p) ? [] : [[path[i], p] as Segment]));

function meets([a, b]: Segment, [c, d]: Segment) {
  const axis = a[0] === b[0] ? 1 : 0, other = 1 - axis;
  const within = (a: number, b: number, x: number) => x >= Math.min(a, b) && x <= Math.max(a, b);
  if (c[other] === d[other]) return a[other] === c[other] && (within(a[axis], b[axis], c[axis]) || within(a[axis], b[axis], d[axis]) || within(c[axis], d[axis], a[axis]));
  return within(a[axis], b[axis], c[axis]) && within(c[other], d[other], a[other])
    && (a[axis] === c[axis] || b[axis] === c[axis] || c[other] === a[other] || d[other] === a[other]);
}

function routeRow(nets: RoutedNet[], owners: Map<string, Symbol>, row: number, top: number, bottom: number) {
  const local = nets.filter(net => !net.supply && net.pins.length >= 2 && net.pins.length <= 8
    && net.pins.every(pin => owners.get(pin.terminal.part.id)!.row === row)
    && new Set(net.pins.map(pin => pin.terminal.part.id)).size > 1);
  const starts = new Map(nets.map(net => [net, segments(net.pins.filter(pin => owners.get(pin.terminal.part.id)!.row === row)
    .map(pin => [...(pin.stem ?? [pin.point]), net.labelled ? labelEnd(pin, 6 + 5.5 * net.name.length) : pin.port]))]));
  // Channels run below the net labels that stay on the row, and no route may cross the text of another net's label.
  const low = roundGrid(Math.max(bottom, ...nets.filter(net => !local.includes(net)).flatMap(net => starts.get(net)!.flat().map(point => point[1]))));
  const names = new Map(nets.map(net => [net, net.labelled ? net.pins.map(pin => [labelEnd(pin), labelEnd(pin, 6 + 5.5 * net.name.length)] as Segment) : []]));
  let tracks = 0;
  for (const net of local) {
    if (tracks >= 6) break;
    const channel = low + (tracks + 3) * grid, above = top - (tracks + 3) * grid;
    const wires = net.pins.map(pin => {
      const symbol = owners.get(pin.terminal.part.id)!;
      const [px, py] = pin.stem ? pin.port : pin.point, offset = (tracks + 2) * grid;
      const start = pin.stem ?? [pin.point];
      const lane = pin.side === "left" ? symbol.x - offset : roundGrid(symbol.x + symbol.width) + offset;
      if (pin.side === "top") return [...start, [px, above], [lane, above], [lane, channel]] as Point[];
      if (pin.side === "bottom") return [...start, [px, channel]] as Point[];
      return [...start, [lane, py], [lane, channel]] as Point[];
    });
    const xs = [...new Set(wires.map(wire => wire.at(-1)![0]))].sort((a, b) => a - b);
    const crossbar: Point[] = [[xs[0], channel], [xs.at(-1)!, channel]];
    const proposed = segments([crossbar, ...wires]);
    if ([...starts].some(([other, reserved]) => other !== net && proposed.some(s => reserved.some(t => meets(s, t))
      || names.get(other)!.some(([a, b]) => s.every((_, i) => Math.min(s[0][i], s[1][i]) <= Math.max(a[i], b[i]) && Math.min(a[i], b[i]) <= Math.max(s[0][i], s[1][i])))))) continue;
    net.wires = [crossbar, ...wires];
    net.junctions = xs.slice(1, -1).map(x => [x, channel]);
    net.labelled = false;
    starts.set(net, proposed);
    tracks++;
  }
  return tracks && low - roundGrid(bottom) + tracks * grid;
}

const escapeXml = (text: string) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[ch]!);
const line = (points: Point[]) => `<polyline points="${points.map(point => point.join(",")).join(" ")}" fill="none"/>`;
const dot = ([x, y]: Point, r = 2.5, fill = "#234a42") => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;
const text = (x: number, y: number, value: string, anchor = "start", size = 11) => `<text x="${x}" y="${y}" font-size="${size}" text-anchor="${anchor}" fill="#182b33" stroke="none">${escapeXml(value)}</text>`;

function drawSymbol(symbol: Symbol, labelled: Map<string, string>): string {
  const { kind, width, height, title, terminals } = symbol;
  const { part } = terminals[0];
  const c = width / 2, y = spacing;
  if (symbol.outline) return drawPhysical(symbol, labelled);
  const at = (x: number, dy = 0): Point => [c + x, y + dy];
  const path = (...points: Point[]) => line(points);
  const pins = symbol.pins.map(({ point, side, terminal }) => {
    const py = point[1] - symbol.y, edge = side === "left" ? 0 : width;
    const name = terminal.def.role === "breadboard" || terminal.def.role === "perfboard" ? holeLabel(terminal.pin.id)
      : kind === "connector" || kind === "block" ? pinName(terminal.pin) : terminal.pin.number ?? terminal.pin.id;
    const inside = kind === "connector" || kind === "block";
    return path([point[0] - symbol.x, py], [edge, py]) + text(edge - signOf(side) * 4, py + (inside ? 3 : -5), name, side === "left" ? "start" : "end", 8);
  }).join("");
  let drawing: string;
  switch (kind) {
    case "resistor":
      drawing = path([0,y], at(-20), at(-15,-5), at(-9,5), at(-3,-5), at(3,5), at(9,-5), at(15,5), at(20), [width,y]);
      break;
    case "led": case "diode":
      drawing = path([0,y], at(-11)) + path(at(-11,-10), at(8), at(-11,10), at(-11,-10)) + path(at(8,-10), at(8,10)) + path(at(8), [width,y]);
      if (kind === "led") drawing += path(at(0,-13), at(9,-22), at(3,-21)) + path(at(9,-22), at(8,-16)) + path(at(10,-12), at(19,-21), at(13,-20)) + path(at(19,-21), at(18,-15));
      break;
    case "capacitor":
      drawing = path([0,y], at(-5)) + path(at(-5,-12), at(-5,12)) + path(at(5,-12), at(5,12)) + path(at(5), [width,y]);
      break;
    case "inductor":
      drawing = `<path d="M0 ${y}H${c - 20}${"a5 5 0 0 1 10 0".repeat(4)}H${width}" fill="none"/>`;
      break;
    case "crystal":
      drawing = path([0,y], at(-9)) + path(at(-9,-8), at(-9,8)) + `<rect x="${c-5}" y="${y-6}" width="10" height="12" fill="#fff"/>`
        + path(at(9,-8), at(9,8)) + path(at(9), [width,y]);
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
      drawing = `<rect x="0" y="0" width="${width}" height="${height}" fill="${kind === "connector" ? "#eef4f7" : "#fff"}"/>`;
  }
  return `<g data-part="${escapeXml(part.id)}" transform="translate(${symbol.x} ${symbol.y})" stroke="#234a42" stroke-width="1.25">${drawing}${pins}${symbolTitle(c, -10, title, width + 110)}</g>`;
}

function drawPhysical({ x, y, width, outline, pins, terminals, title }: Symbol, labelled: Map<string, string>): string {
  // The title clears the net labels printed on top-side pins.
  const raised = pins.flatMap(pin => pin.side === "top" ? labelled.get(pin.terminal.key)?.length ?? [] : []);
  const leads = pins.map(({ terminal, point, stem, side, outward }) => {
    const p: Point = [point[0]-x, point[1]-y];
    const sign = signOf(side) * (outward ? -1 : 1), shift = outward ? grid / 2 : 0;
    const name = terminal.pin.label ?? terminal.pin.number ?? terminal.pin.id;
    const label = axisOf(side)
      ? `<g transform="translate(${p[0]+2.5+shift} ${p[1]-sign*4}) rotate(-90)">${text(0, 0, name, sign < 0 ? "end" : "start", 7)}</g>`
      : text(p[0]-sign*4, p[1]+2.5-shift, name, sign < 0 ? "start" : "end", 7);
    return `<g data-pin="${escapeXml(terminal.pin.id)}"><title>${escapeXml(pinName(terminal.pin))}</title>${line(stem!.map(([px, py]) => [px-x, py-y]))}${dot(p, 2, "#fff")}${label}</g>`;
  }).join("");
  return `<g data-part="${escapeXml(terminals[0].part.id)}" transform="translate(${x} ${y})" stroke="#234a42" stroke-width="1.1"><polygon points="${outline!.map(point => point.join(",")).join(" ")}" fill="#eef4f7"/>${leads}${symbolTitle(width / 2, raised.length ? -roundGrid(38 + 5.5 * Math.max(...raised)) : -15, title, width + 110)}</g>`;
}

function symbolTitle(x: number, y: number, title: string, available: number): string {
  const length = Math.max(4, Math.floor(available / 6.5));
  const visible = title.length > length ? title.slice(0, length - 1) + "…" : title;
  return `<g><title>${escapeXml(title)}</title>${text(x, y, visible, "middle", 11)}</g>`;
}

export function schematicSvg(diagram: Schematic, title: string, empty: string): string {
  const { width, height, symbols, nets } = diagram;
  const labelled = new Map(nets.filter(net => net.labelled).flatMap(net => net.pins.map(pin => [pin.terminal.key, net.name] as const)));
  const wiring = nets.map(net => {
    const labels = net.labelled ? net.pins.map(pin => {
      const [x, y] = labelEnd(pin), sign = signOf(pin.side), vertical = axisOf(pin.side) === 1;
      let supply = "";
      if (net.supply === "ground") supply = line([[0,0],[0,4]]) + line([[-4,4],[4,4]]) + line([[-2.5,6],[2.5,6]]) + line([[-1,8],[1,8]]);
      if (net.supply === "power") supply = line([[0,0],[0,-7]]) + line([[-3,-4],[0,-7],[3,-4]]);
      const name = vertical
        ? `<g transform="rotate(-90)">${text(-sign * 6, 2.5, net.name, sign < 0 ? "start" : "end", 8)}</g>`
        : text(sign * 6, 3, net.name, sign < 0 ? "end" : "start", 9);
      return `<g transform="translate(${x} ${y})">${vertical && supply ? `<g transform="rotate(90)">${supply}</g>` : supply}${name}</g>`;
    }).join("") : net.wires.length ? "" : net.pins.filter(pin => !physical(pin.terminal.def)).map(({ point }) => dot(point, 2, "#fff")).join("");
    return `<g data-net="${escapeXml(net.name)}">${net.wires.map(line).join("")}${net.junctions.map(p => dot(p)).join("")}${labels}</g>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(title)}" font-family="Arial, sans-serif"><title>${escapeXml(title)}</title><rect class="sb-schematic-paper" width="${width}" height="${height}" fill="#fff"/><g stroke="#234a42" stroke-width="1.15" stroke-linejoin="round">${wiring}</g>${symbols.map(symbol => drawSymbol(symbol, labelled)).join("")}${symbols.length ? "" : text(width/2,height/2,empty,"middle",14)}</svg>`;
}
