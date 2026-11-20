import type { PartDef, PinType } from "../catalog.ts";

export const CUSTOM_LIMITS = { parts: 64, pins: 128, rows: 256, partBytes: 65536, bytes: 524288 };
export const CUSTOM_ERROR = "Invalid custom part library: check dimensions, unique pin numbers, pin types, truth table and size limits.";
const kinds: PinType[] = ["input", "output", "bidirectional", "power", "ground", "passive"];
const finite = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max && !/[\u0000-\u001f<>]/.test(v);
const pair = (v: unknown, lo: number, hi: number): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every(n => finite(n, lo, hi));
const fail = (): never => { throw new Error(CUSTOM_ERROR); };
const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;

/** Reconstruct trusted definitions; never retain executable or arbitrary imported fields. */
export function readCustomParts(raw: unknown): PartDef[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > CUSTOM_LIMITS.parts || bytes(raw) > CUSTOM_LIMITS.bytes) return fail();
  const types = new Set<string>();
  return raw.map(value => {
    if (!value || typeof value !== "object" || bytes(value) > CUSTOM_LIMITS.partBytes) return fail();
    const d = value as PartDef, physical = d.physical;
    if (typeof d.type !== "string" || !/^custom-[a-z0-9-]{1,48}$/.test(d.type) || types.has(d.type) || !text(d.name, 80) || !d.name.trim()) return fail();
    types.add(d.type);
    if (!physical || physical.unit !== "mm" || !pair(physical.body, 0.1, 500) || !pair(physical.pad, 0.05, 25) || physical.origin !== undefined && !pair(physical.origin, 0, 500) || physical.color !== undefined && !/^#[0-9a-f]{6}$/i.test(physical.color) || physical.label !== undefined && !text(physical.label, 80)) return fail();
    if (!Array.isArray(d.pins) || !d.pins.length || d.pins.length > CUSTOM_LIMITS.pins || !Array.isArray(physical.pins) || physical.pins.length !== d.pins.length) return fail();
    const ids = new Set<string>(), numbers = new Set<string>();
    const pins = d.pins.map(pin => {
      if (!pin || typeof pin.id !== "string" || !/^[A-Za-z0-9_-]{1,16}$/.test(pin.id) || ids.has(pin.id) || !text(pin.number, 16) || !pin.number || numbers.has(pin.number) || !text(pin.label, 40) || !kinds.includes(pin.kind!)) return fail();
      const p = physical.pins.find(p => p?.id === pin.id);
      if (!p || !finite(p.x, 0, 500) || !finite(p.y, 0, 500) || p.pad !== undefined && !pair(p.pad, .05, 25)) return fail();
      ids.add(pin.id); numbers.add(pin.number);
      return { id: pin.id, number: pin.number, label: pin.label, kind: pin.kind, x: p.x / 2.54, y: p.y / 2.54 };
    });
    let truthTable: PartDef["truthTable"];
    if (d.truthTable !== undefined) {
      const table = d.truthTable;
      if (!table || !Array.isArray(table.inputs) || !Array.isArray(table.outputs) || !Array.isArray(table.rows) || !table.inputs.length || table.inputs.length > 8 || !table.outputs.length || table.outputs.length > 32 || table.rows.length !== 2 ** table.inputs.length || table.rows.length > CUSTOM_LIMITS.rows) return fail();
      const used = new Set<string>();
      for (const [list, kind] of [[table.inputs, "input"], [table.outputs, "output"]] as const) for (const id of list) { if (!ids.has(id) || used.has(id) || pins.find(p => p.id === id)?.kind !== kind) return fail(); used.add(id); }
      const seen = new Set<string>();
      const rows = table.rows.map(row => { if (!row || typeof row.in !== "string" || row.in.length !== table.inputs.length || !/^[01]+$/.test(row.in) || seen.has(row.in) || typeof row.out !== "string" || row.out.length !== table.outputs.length || !/^[01]+$/.test(row.out)) return fail(); seen.add(row.in); return { in: row.in, out: row.out }; });
      truthTable = { inputs: [...table.inputs], outputs: [...table.outputs], rows };
    }
    const power = pins.find(p => p.kind === "power"), ground = pins.find(p => p.kind === "ground");
    return { type: d.type, name: d.name, category: "components", family: "Custom parts", role: "custom", simulation: truthTable ? "simulated" : "placement only", pins,
      w: Math.max(((physical.origin?.[0] ?? 0) + physical.body[0]) / 2.54, ...pins.map(p => p.x + Math.max(.5, (physical.pins.find(q=>q.id===p.id)?.pad??physical.pad)[0] / 5.08))), h: Math.max(((physical.origin?.[1] ?? 0) + physical.body[1]) / 2.54, ...pins.map(p => p.y + Math.max(.5, (physical.pins.find(q=>q.id===p.id)?.pad??physical.pad)[1] / 5.08))),
      physical: { unit: "mm", body: [...physical.body], ...(physical.origin ? { origin: [...physical.origin] } : {}), pad: [...physical.pad], pins: pins.map(p => ({ id: p.id, x: physical.pins.find(q => q.id === p.id)!.x, y: physical.pins.find(q => q.id === p.id)!.y, ...(physical.pins.find(q => q.id === p.id)!.pad ? { pad: [...physical.pins.find(q => q.id === p.id)!.pad!] as [number,number] } : {}) })), ...(physical.color ? { color: physical.color } : {}), ...(physical.label ? { label: physical.label } : {}) },
      ...(truthTable ? { truthTable } : {}), ...(power && ground ? { supply: [power.id, ground.id] as [string, string] } : {}) };
  });
}

export function exportPartLibrary(parts: PartDef[]): string { return JSON.stringify({ format: "siliconbench-part-library", version: 1, parts: readCustomParts(parts) }); }
export function importPartLibrary(json: string): PartDef[] {
  if (new TextEncoder().encode(json).length > CUSTOM_LIMITS.bytes + 1024) return fail();
  const raw = JSON.parse(json);
  if (raw?.format !== "siliconbench-part-library" || raw.version !== 1 || !Array.isArray(raw.parts)) return fail();
  return readCustomParts(raw.parts);
}
