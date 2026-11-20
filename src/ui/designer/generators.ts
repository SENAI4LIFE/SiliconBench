import type { PartDef, PinType } from "../../circuit/catalog.ts";
import { readCustomParts } from "../../circuit/parts/custom.ts";

export type Unit = "mm" | "mil" | "inch";
export const MM_PER_UNIT: Record<Unit, number> = { mm: 1, mil: 0.0254, inch: 25.4 };
export const toMM = (value: number, unit: Unit) => value * MM_PER_UNIT[unit];
export const fromMM = (value: number, unit: Unit) => value / MM_PER_UNIT[unit];
export type Generator = "DIP" | "SOIC" | "QFP" | "QFN" | "Header" | "Connector" | "Through-hole passive" | "SMD passive";
export interface DesignOptions {
  type: string; name: string; generator: Generator; pins: number; rows: 1 | 2; pitch: number; spacing: number;
  spacingY?: number; toe?: number; heel?: number; body: [number, number]; pad: [number, number]; color?: string; label?: string;
}
export const SMD_SIZES: Record<string, [number, number]> = { "0402": [1, 0.5], "0603": [1.6, 0.8], "0805": [2, 1.25], "1206": [3.2, 1.6] };
export function generatePart(o: DesignOptions): PartDef {
  const positions: { id: string; x: number; y: number; pad?: [number,number] }[] = [];
  const put = (x: number, y: number, pad?: [number,number]) => positions.push({ id: String(positions.length + 1), x, y, ...(pad?{pad}:{}) });
  if (![o.spacing,...o.body,...o.pad,o.spacingY??o.spacing].every(v=>Number.isFinite(v)&&v>0) || ![o.toe??0,o.heel??0].every(v=>Number.isFinite(v)&&v>=0))throw new Error("Invalid generator parameters");
  if (!Number.isInteger(o.pins) || o.pins < (o.generator === "Header" || o.generator === "Connector" ? 1 : 2) || o.pins > 128 || !Number.isFinite(o.pitch) || o.pitch <= 0) throw new Error("Invalid generator parameters");
  if (o.generator === "DIP" || o.generator === "SOIC") {
    if (o.pins % 2 || o.generator === "DIP" && ![7.62, 15.24].some(n => Math.abs(n - o.spacing) < 1e-9)) throw new Error("Invalid generator parameters");
    for (let i = 0; i < o.pins; i++) put((i < o.pins / 2 ? i : o.pins - i - 1) * o.pitch, i < o.pins / 2 ? o.spacing : 0);
  } else if (o.generator === "QFP" || o.generator === "QFN") {
    if (o.pins % 4) throw new Error("Invalid generator parameters");
    const n = o.pins / 4, toe=o.toe??0,heel=o.heel??0,width=o.spacing+toe-heel,height=(o.spacingY??o.spacing)+toe-heel,x0=(width-(n-1)*o.pitch)/2,y0=(height-(n-1)*o.pitch)/2,land=o.pad[1]+toe+heel;
    if(x0<=o.pad[0]/2||y0<=o.pad[0]/2)throw new Error("Invalid generator parameters");
    for (let i = 0; i < n; i++) put(0, y0 + i * o.pitch,[land,o.pad[0]]);
    for (let i = 0; i < n; i++) put(x0 + i * o.pitch, height,[o.pad[0],land]);
    for (let i = 0; i < n; i++) put(width, y0 + (n - i - 1) * o.pitch,[land,o.pad[0]]);
    for (let i = 0; i < n; i++) put(x0 + (n - i - 1) * o.pitch, 0,[o.pad[0],land]);
  } else if (o.generator === "Header" || o.generator === "Connector") {
    if (o.pins % o.rows) throw new Error("Invalid generator parameters");
    for (let i = 0; i < o.pins; i++) put(Math.floor(i / o.rows) * o.pitch, (i % o.rows) * o.pitch);
  } else { put(0, 0); put(o.spacing, 0); }
  for(let i=0;i<positions.length;i++)for(let j=i+1;j<positions.length;j++){
    const a=positions[i],b=positions[j],pa=a.pad??o.pad,pb=b.pad??o.pad;
    if(Math.abs(a.x-b.x)<(pa[0]+pb[0])/2-1e-9&&Math.abs(a.y-b.y)<(pa[1]+pb[1])/2-1e-9)throw new Error("Copper pads overlap");
  }
  const maxX = Math.max(...positions.map(p => p.x)), maxY = Math.max(...positions.map(p => p.y));
  const bodyX = (maxX - o.body[0]) / 2, bodyY = (maxY - o.body[1]) / 2;
  const shiftX = -Math.min(bodyX, ...positions.map(p=>p.x-(p.pad??o.pad)[0]/2)), shiftY = -Math.min(bodyY, ...positions.map(p=>p.y-(p.pad??o.pad)[1]/2));
  for (const p of positions) { p.x += shiftX; p.y += shiftY; }
  return readCustomParts([{ type: o.type, name: o.name, pins: positions.map(p => ({ id: p.id, number: p.id, label: p.id, kind: "passive" })), physical: { unit: "mm", body: o.body, origin: [bodyX + shiftX, bodyY + shiftY], pad: o.pad, pins: positions, ...(o.color ? { color: o.color } : {}), ...(o.label ? { label: o.label } : {}) } }])[0];
}

/** CSV with quoted fields (including escaped quotes) or TSV; optional header. */
export function parsePinTable(text: string): { number: string; name: string; kind: PinType }[] {
  const separator = text.includes("\t") ? "\t" : ",", rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') { if (quoted && text[i + 1] === '"') { field += '"'; i++; } else quoted = !quoted; }
    else if (!quoted && (ch === separator || ch === "\n")) { row.push(field.trim()); field = ""; if (ch === "\n") { if (row.some(Boolean)) rows.push(row); row = []; } }
    else if (ch !== "\r") field += ch;
  }
  if (quoted) throw new Error("Invalid pin table");
  row.push(field.trim()); if (row.some(Boolean)) rows.push(row);
  if (/^(number|número|numero)$/i.test(rows[0]?.[0] ?? "")) rows.shift();
  const types: Record<string, PinType> = { input: "input", entrada: "input", output: "output", saída: "output", saida: "output", bidirectional: "bidirectional", bidirecional: "bidirectional", power: "power", alimentação: "power", alimentacao: "power", ground: "ground", terra: "ground", passive: "passive", passivo: "passive" };
  return rows.map(r => { if (r.length < 2 || r.length > 3 || r[2] && !types[r[2].toLowerCase()]) throw new Error("Invalid pin table"); return { number: r[0], name: r[1], kind: types[(r[2] || "passive").toLowerCase()] }; });
}

export function dimensionBounds(unit:Unit):[number,number] { return [fromMM(.001,unit),fromMM(500,unit)]; }
