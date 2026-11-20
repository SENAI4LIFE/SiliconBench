import type { PartDef } from "../catalog.ts";
import type { PartInst } from "../model.ts";

export function contactPairs(d: PartDef, p: PartInst): [string, string][] {
  const props = p.props ?? {};
  if (d.contacts === "dip") return Array.from({ length: d.pins.length / 2 }, (_, i): [string, string] | null => (props.switches ?? "")[i] === "1" ? [String(i + 1), String(d.pins.length - i)] : null).filter((v): v is [string, string] => v !== null);
  if (d.contacts === "shunt") { const shunt = props.shunt ?? "1-2"; return shunt === "1-2" ? [["1", "2"]] : shunt === "2-3" && d.pins.length === 3 ? [["2", "3"]] : []; }
  if (d.contacts === "keypad") { const key = Number(props.key) - 1; return Number.isInteger(key) && key >= 0 && key < 16 ? [[String(Math.floor(key / 4) + 1), String(key % 4 + 5)]] : []; }
  if (d.contacts === "encoder") { const phase = Number(props.phase ?? 0), pair: [string, string][] = []; if ([2, 3].includes(phase)) pair.push(["1", "2"]); if ([1, 2].includes(phase)) pair.push(["3", "2"]); if (props.push === "pressed" || p.pressed) pair.push(["4", "5"]); return pair; }
  return [];
}
