import type { Level } from "../sim.ts";
import type { CircuitDoc } from "../model.ts";

export interface ChipState { bits?: Level[]; latch?: Level[]; previous?: Record<string, Level> }
export type LogicMemory = Map<string, ChipState>;
const memories = new WeakMap<CircuitDoc, LogicMemory>();
export function logicMemory(doc: CircuitDoc): LogicMemory { let m = memories.get(doc); if (!m) { m = new Map(); memories.set(doc, m); } return m; }
const inv = (v: Level): Level => v === null ? null : v ? 0 : 1;
const and = (...v: Level[]): Level => v.includes(0) ? 0 : v.includes(null) ? null : 1;
const or = (...v: Level[]): Level => v.includes(1) ? 1 : v.includes(null) ? null : 0;
const decode = (v: Level[]): number | null => v.includes(null) ? null : v.reduce<number>((n, b, i) => n + (b! << i), 0);
const bits = (v: number | null, n: number): Level[] => Array.from({ length: n }, (_, i) => v === null ? null : (v >> i & 1) as Level);

/** TI/Nexperia function tables. No propagation delays, metastability or analog input thresholds. */
export function chipTable(type: string, input: Record<string, Level>, before: ChipState = {}, sampleEdges = true): { outputs: Record<string, Level>; state: ChipState } {
  const get = (pin: string): Level => input[pin] ?? null;
  const rising = (pin: string) => sampleEdges && before.previous?.[pin] === 0 && get(pin) === 1;
  const q = [...(before.bits ?? Array<Level>(type === "74hc74" ? 4 : type === "cd4511" ? 4 : 8).fill(null))];
  let latch = [...(before.latch ?? Array<Level>(8).fill(null))];
  const outputs: Record<string, Level> = {};
  if (["74hc00", "74hc02", "74hc04", "74hc08", "74hc32", "74hc86"].includes(type)) {
    for (let i = 1; i <= (type === "74hc04" ? 6 : 4); i++) {
      const a = get(`${i}A`), b = get(`${i}B`);
      outputs[`${i}Y`] = type === "74hc04" ? inv(a) : type === "74hc00" ? inv(and(a, b)) : type === "74hc02" ? inv(or(a, b)) : type === "74hc08" ? and(a, b) : type === "74hc32" ? or(a, b) : a === null || b === null ? null : (a ^ b) as Level;
    }
  } else if (type === "74hc74") {
    for (let i = 1; i <= 2; i++) {
      const clear = get(`/${i}CLR`), preset = get(`/${i}PRE`), k = (i - 1) * 2;
      if (clear === 0 || preset === 0) { q[k] = preset === 0 ? 1 : preset === 1 ? 0 : null; q[k + 1] = clear === 0 ? 1 : clear === 1 ? 0 : null; }
      else if (clear === null || preset === null) q[k] = q[k + 1] = null;
      else if (rising(`${i}CLK`)) { q[k] = get(`${i}D`); q[k + 1] = inv(q[k]); }
      else if (q[k] === 1 && q[k + 1] === 1) q[k] = q[k + 1] = null;
      outputs[`${i}Q`] = q[k]; outputs[`/${i}Q`] = q[k + 1];
    }
  } else if (type === "74hc138") {
    const enabled = and(get("G1"), inv(get("/G2A")), inv(get("/G2B"))), address = decode([get("A"), get("B"), get("C")]);
    for (let i = 0; i < 8; i++) outputs[`/Y${i}`] = enabled === 0 ? 1 : enabled === null || address === null ? null : address === i ? 0 : 1;
  } else if (type === "74hc161") {
    if (get("/CLR") === 0) q.splice(0, 4, 0, 0, 0, 0);
    else if (get("/CLR") === null) q.fill(null);
    else if (rising("CLK")) {
      if (get("/LOAD") === 0) q.splice(0, 4, ...["A", "B", "C", "D"].map(get));
      else if (get("/LOAD") === null) q.fill(null);
      else { const enable = and(get("ENP"), get("ENT")); if (enable !== 0) { const n = decode(q.slice(0, 4)); q.splice(0, 4, ...bits(enable === null || n === null ? null : n + 1, 4)); } }
    }
    ["QA", "QB", "QC", "QD"].forEach((pin, i) => outputs[pin] = q[i]); outputs.RCO = and(get("ENT"), ...q.slice(0, 4));
  } else if (type === "74hc165") {
    if (get("/PL") === 0) q.splice(0, 8, ...Array.from({ length: 8 }, (_, i) => get(`D${i}`)));
    else if (get("/PL") === null) q.fill(null);
    else if ((rising("CP") && get("CE") === 0) || (rising("CE") && get("CP") === 0)) q.splice(0, 8, get("DS"), ...q.slice(0, 7));
    outputs.Q7 = q[7]; outputs["/Q7"] = inv(q[7]);
  } else if (type === "74hc595") {
    if (rising("RCLK")) latch = [...q];
    if (get("/SRCLR") === 0) q.fill(0);
    else if (get("/SRCLR") === null) q.fill(null);
    else if (rising("SRCLK")) q.splice(0, 8, get("SER"), ...q.slice(0, 7));
    outputs["QH'"] = q[7];
    "ABCDEFGH".split("").forEach((s, i) => outputs[`Q${s}`] = get("/OE") === 0 ? latch[i] : null);
  } else if (type === "cd4511") {
    if (get("LE") === 0) q.splice(0, 4, ...["A", "B", "C", "D"].map(get));
    else if (get("LE") === null) q.fill(null);
    const value = decode(q.slice(0, 4)), patterns = ["1111110", "0110000", "1101101", "1111001", "0110011", "1011011", "1011111", "1110000", "1111111", "1111011"];
    "abcdefg".split("").forEach((s, i) => outputs[s] = get("/LT") === 0 ? 1 : get("/LT") === null ? null : get("/BI") === 0 ? 0 : get("/BI") === null || value === null ? null : Number((patterns[value] ?? "0000000")[i]) as Level);
  }
  return { outputs, state: { bits: q, latch, previous: { ...input } } };
}
