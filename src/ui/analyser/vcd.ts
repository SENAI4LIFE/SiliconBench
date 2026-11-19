import { bits, clip, type Sample, type Signal, type Waveform } from "./model.ts";

const UNITS: Record<string, number> = { s: 1, ms: 1e-3, us: 1e-6, ns: 1e-9, ps: 1e-12, fs: 1e-15 };
const UNIT_FS: Record<string, bigint> = { s: 1_000_000_000_000_000n, ms: 1_000_000_000_000n, us: 1_000_000_000n, ns: 1_000_000n, ps: 1_000n, fs: 1n };
export const MAX_VCD_BYTES = 20 * 1024 * 1024;
const MAX_EVENTS = 500_000;

/** Pick a legal IEEE 1364 scale fine enough to represent a clock cycle. */
export function vcdTimescale(hz: number): { text: string; seconds: number } {
  if (!(hz > 0) || !Number.isFinite(hz) || hz > 1e15) throw new Error("Invalid clock rate");
  for (const [unit, seconds] of Object.entries(UNITS)) for (const multiplier of [100, 10, 1]) {
    const scale = seconds * multiplier, ticks = 1 / hz / scale;
    if (ticks >= 1 - 1e-12 && Math.abs(ticks - Math.round(ticks)) < 1e-8) return { text: `${multiplier} ${unit}`, seconds: scale };
  }
  return { text: "1 fs", seconds: 1e-15 };
}

function identifier(index: number): string {
  let result = "";
  do { result += String.fromCharCode(33 + index % 94); index = Math.floor(index / 94) - 1; } while (index >= 0);
  return result;
}

function ratio(value: number): [bigint, bigint] {
  const [mantissa, power = "0"] = value.toString().split("e"), [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(power) - decimal.length;
  return [BigInt(whole + decimal) * 10n ** BigInt(Math.max(0, exponent)), 10n ** BigInt(Math.max(0, -exponent))];
}

export function exportVcd(wave: Waveform, hz: number): string {
  const scale = vcdTimescale(hz), [multiplier, unit] = scale.text.split(" "), fs = BigInt(multiplier) * UNIT_FS[unit], [hn, hd] = ratio(hz);
  const ticks = (cycle: number) => {
    const [cn, cd] = ratio(cycle), numerator = cn * hd * UNIT_FS.s, denominator = cd * hn * fs;
    return (numerator + denominator / 2n) / denominator;
  };
  if (!Number.isFinite(wave.start) || !Number.isFinite(wave.end) || wave.end > Number.MAX_SAFE_INTEGER || wave.start < 0 || wave.end < wave.start) throw new Error("VCD time is out of range");
  const lines = [`$timescale ${scale.text} $end`, "$scope module SiliconBench $end"];
  const events = new Map<bigint, string[]>();
  wave.signals.forEach((p, i) => {
    if (!p.name || /\s/.test(p.name)) throw new Error("Invalid VCD name");
    const id = identifier(i), name = /^[a-zA-Z_][\w$]*$/.test(p.name) ? p.name : `\\${p.name}`;
    lines.push(`$var wire ${p.width} ${id} ${name} $end`);
    for (const [c, v] of clip(wave.history[p.name] ?? [], wave.start, wave.end)) {
      const time = ticks(c), changes = events.get(time) ?? [];
      const value = bits(v, p.width);
      changes.push(p.width === 1 ? `${value}${id}` : `b${value} ${id}`); events.set(time, changes);
    }
  });
  lines.push("$upscope $end", "$enddefinitions $end");
  // Unknown before the retained capture, rather than extending its initial value back to zero.
  lines.push("#0", "$dumpvars", ...wave.signals.map((p, i) => p.width === 1 ? `x${identifier(i)}` : `bx ${identifier(i)}`), "$end");
  for (const [time, changes] of [...events].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)) lines.push(`#${time}`, ...changes);
  lines.push(`#${ticks(wave.end)}`);
  return lines.join("\n") + "\n";
}

/** Token based parsing accepts GHDL scopes, aliases, dump directives and multiline headers. */
export function importVcd(source: string, hz: number): Waveform {
  vcdTimescale(hz);
  if (source.length > MAX_VCD_BYTES) throw new Error("VCD file is too large");
  const tokens = source.match(/\S+/g) ?? [];
  const signals: Signal[] = [], history: Record<string, Sample[]> = Object.create(null) as Record<string, Sample[]>;
  const ids = new Map<string, Signal[]>(), scopes: string[] = [];
  let index = 0, time = 0n, scale: bigint | undefined, definitions = false, events = 0, expanded = 0;
  const [hn, hd] = ratio(hz);
  const cycles = (timestamp: bigint) => {
    const numerator = timestamp * (scale ?? 0n) * hn, denominator = UNIT_FS.s * hd;
    const whole = numerator / denominator;
    if (whole > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("VCD time is out of range");
    const cycle = Number(whole) + Number(numerator % denominator) / Number(denominator), integer = Math.round(cycle);
    return integer !== 0 && Math.abs(cycle - integer) <= Math.abs(cycle) * Number.EPSILON * 4 ? integer : cycle;
  };
  const directive = (): string[] => {
    const result: string[] = [];
    while (index < tokens.length && tokens[index] !== "$end") result.push(tokens[index++]);
    if (tokens[index++] !== "$end") throw new Error("Invalid VCD");
    return result;
  };
  const change = (id: string, value: string) => {
    const aliases = ids.get(id);
    if (!definitions || !scale || !aliases) throw new Error("Invalid VCD");
    events += Math.max(1, aliases.length);
    if (events > MAX_EVENTS) throw new Error("VCD file is too large");
    const cycle = cycles(time);
    if (!Number.isFinite(cycle) || cycle > Number.MAX_SAFE_INTEGER) throw new Error("VCD time is out of range");
    for (const p of aliases) {
      expanded += p.width;
      if (expanded > 32 * 1024 * 1024) throw new Error("VCD file is too large");
      const v = bits(value, p.width), samples = history[p.name];
      if (samples.at(-1)?.[0] === cycle) samples[samples.length - 1] = [cycle, v];
      else if (samples.at(-1)?.[1] !== v) samples.push([cycle, v]);
    }
  };
  while (index < tokens.length) {
    const token = tokens[index++];
    if (token === "$timescale") {
      if (definitions || scale) throw new Error("Invalid VCD");
      const match = /^(1|10|100)(s|ms|us|ns|ps|fs)$/.exec(directive().join(""));
      if (!match) throw new Error("Invalid VCD timescale");
      scale = BigInt(match[1]) * UNIT_FS[match[2]];
    } else if (token === "$scope") {
      const parts = directive(); if (definitions || parts.length !== 2) throw new Error("Invalid VCD"); scopes.push(parts[1]);
    } else if (token === "$upscope") {
      if (directive().length || definitions || !scopes.length) throw new Error("Invalid VCD"); scopes.pop();
    } else if (token === "$var") {
      const [type, widthText, id, rawName] = directive(), width = Number(widthText);
      if (definitions || !id || !rawName || !Number.isSafeInteger(width) || width < 1 || width > 65536 || signals.length >= 4096) throw new Error("Invalid VCD");
      if (type === "real" || type === "realtime" || type === "string") { ids.set(id, []); continue; }
      const name = [...scopes, rawName.replace(/^\\/, "").replace(/\[[-\d]+:[-\d]+\]$/, "")].join(".");
      if (Object.hasOwn(history, name)) throw new Error("Ambiguous VCD signal");
      const p = { name, width }; signals.push(p); history[name] = []; ids.set(id, [...(ids.get(id) ?? []), p]);
    } else if (token === "$enddefinitions") {
      if (directive().length || definitions || scopes.length || !scale) throw new Error("Invalid VCD"); definitions = true;
    } else if (token === "$dumpvars" || token === "$dumpall" || token === "$dumpon" || token === "$dumpoff" || token === "$end") {
      if (!definitions) throw new Error("Invalid VCD");
    } else if (token[0] === "$") {
      if (!["$comment", "$date", "$version"].includes(token)) throw new Error("Invalid VCD"); directive();
    } else if (token[0] === "#") {
      if (!definitions || !/^#\d+$/.test(token) || token.length > 128) throw new Error("Invalid VCD");
      const next = BigInt(token.slice(1));
      if (next < time) throw new Error("Invalid VCD"); time = next;
    } else if (/^[bB]/.test(token)) {
      change(tokens[index++], token.slice(1));
    } else if (/^[01xXzZ]/.test(token)) {
      change(token.slice(1), token[0]);
    } else if (/^[rRsS]/.test(token) && ids.get(tokens[index])?.length === 0) index++;
    else throw new Error("Invalid VCD");
  }
  const end = cycles(time);
  if (!definitions || !signals.length || !Number.isFinite(end) || end > Number.MAX_SAFE_INTEGER) throw new Error("Invalid VCD");
  const starts = signals.flatMap((p) => history[p.name][0]?.[0] ?? []);
  if (!starts.length) throw new Error("Invalid VCD");
  return { signals, history, start: Math.min(...starts), end };
}
