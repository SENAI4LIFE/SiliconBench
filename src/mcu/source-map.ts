import type { CodeRegion } from "../ml/avr-codegen.ts";

/** Code from a byte address up to the next row belongs to lines start..end of file. Start 0 ends a sequence. */
export interface LineRow { addr: number; file: string; start: number; end: number }
export interface SourceMap { file: string; rows: LineRow[] }
export interface Diagnostic { line: number; column: number; severity: "error" | "warning" | "note"; message: string }
export interface Heat { ranges: { start: number; end: number; share: number }[]; outside: { file: string; share: number }[]; unmapped: number; total: number }

const base = (path: string) => path.split(/[\\/]/).pop() ?? path;

function sorted(rows: LineRow[]): LineRow[] {
  const byAddr = new Map<number, LineRow>();
  for (const r of rows) byAddr.set(r.addr, r);
  return [...byAddr.values()].sort((a, b) => a.addr - b.addr);
}

/** Rows of `objdump --dwarf=decodedline`. Later rows at the same address win, as in the DWARF line program. */
export function parseDecodedLines(text: string, limit = 200_000): LineRow[] {
  const rows: LineRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^(.+?)\s+(\d+|-)\s+(0x[0-9a-fA-F]+)(?:\s+\d+)?(?:\s+x)?\s*$/.exec(line.trim());
    if (!m || /^File name/i.test(m[1])) continue;
    const n = m[2] === "-" ? 0 : Number(m[2]);
    rows.push({ addr: parseInt(m[3], 16), file: base(m[1]), start: n, end: n });
    if (rows.length >= limit) break;
  }
  return sorted(rows);
}

export function rowAt(map: SourceMap, byteAddr: number): LineRow | null {
  const rows = map.rows;
  let lo = 0, hi = rows.length - 1, found = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (rows[mid].addr <= byteAddr) { found = mid; lo = mid + 1; } else hi = mid - 1; }
  return found >= 0 && rows[found].start > 0 ? rows[found] : null;
}

/** GCC and linker messages that name the given file. */
export function parseDiagnostics(log: string, file: string): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const line of log.split(/\r?\n/)) {
    const m = /^(.*?):(\d+):(?:(\d+):)?\s*(fatal error|error|warning|note):\s*(.*)$/.exec(line) ?? /^(.*?):(\d+):()\s*()(undefined reference.*)$/.exec(line);
    if (!m || base(m[1]) !== file) continue;
    out.push({ line: Number(m[2]), column: Number(m[3]) || 1, severity: m[4] === "warning" ? "warning" : m[4] === "note" ? "note" : "error", message: m[5].trim() });
    if (out.length >= 100) break;
  }
  return out;
}

/** Line ranges of JSON values by path ("inputs", "layers.0"), down to the given depth. */
export function jsonRanges(text: string, depth = 2): Map<string, { start: number; end: number }> {
  const out = new Map<string, { start: number; end: number }>();
  let i = 0, line = 1;
  const ws = () => { while (i < text.length && /\s/.test(text[i])) { if (text[i] === "\n") line++; i++; } };
  const fail = (): never => { throw new Error(`JSON syntax error on line ${line}`); };
  const str = () => {
    const from = ++i;
    while (i < text.length && text[i] !== '"') { if (text[i] === "\\") i++; else if (text[i] === "\n") fail(); i++; }
    if (i >= text.length) fail();
    return JSON.parse(text.slice(from - 1, ++i)) as string;
  };
  const value = (path: string, level: number) => {
    ws();
    const start = line, c = text[i];
    if (c === "{" || c === "[") {
      i++; ws();
      const close = c === "{" ? "}" : "]";
      for (let n = 0; text[i] !== close; n++) {
        let key = String(n);
        if (c === "{") { if (text[i] !== '"') fail(); key = str(); ws(); if (text[i++] !== ":") fail(); }
        value(path ? `${path}.${key}` : key, level + 1);
        ws();
        if (text[i] === ",") { i++; ws(); } else if (text[i] !== close) fail();
      }
      i++;
    } else if (c === '"') str();
    else { const from = i; while (i < text.length && /[-+.\w]/.test(text[i])) i++; if (i === from) fail(); }
    if (level <= depth) out.set(path, { start, end: line });
  };
  value("", 0); ws();
  if (i < text.length) fail();
  return out;
}

/** Line of a JSON.parse error: the position some engines report, else where the scanner stops. */
export function jsonErrorLine(text: string, error: unknown): number | null {
  const m = /line (\d+)/.exec(String(error)) ?? null;
  if (m) return Number(m[1]);
  const p = /position (\d+)/.exec(String(error));
  if (p) return text.slice(0, Number(p[1])).split("\n").length;
  try { jsonRanges(text, 0); } catch (e) { const at = /line (\d+)/.exec(String(e)); if (at) return Number(at[1]); }
  return null;
}

/** Maps the generated firmware back to the model file: ADC reads to inputs, each layer to its entry, outputs to classes. */
export function modelSourceMap(text: string, regions: CodeRegion[], file = "model.json"): SourceMap {
  const ranges = jsonRanges(text), rows: LineRow[] = [];
  for (const r of regions) {
    const where = ranges.get(r.kind === "setup" ? "inputs" : r.kind === "layer" ? `layers.${r.index}` : r.kind) ?? ranges.get("")!;
    rows.push({ addr: r.start * 2, file, start: where.start, end: r.kind === "setup" ? where.start : where.end });
  }
  rows.push({ addr: Math.max(...regions.map(r => r.end)) * 2, file, start: 0, end: 0 });
  return { file, rows: sorted(rows) };
}

export function summarise(map: SourceMap, samples: Iterable<[number, number]>): Heat {
  const ranges = new Map<string, { start: number; end: number; share: number }>(), outside = new Map<string, number>();
  let total = 0, unmapped = 0;
  for (const [pc, count] of samples) {
    total += count;
    const row = rowAt(map, pc * 2);
    if (!row) unmapped += count;
    else if (row.file !== map.file) outside.set(row.file, (outside.get(row.file) ?? 0) + count);
    else { const k = `${row.start}:${row.end}`, r = ranges.get(k) ?? { start: row.start, end: row.end, share: 0 }; r.share += count; ranges.set(k, r); }
  }
  const share = (n: number) => total ? n / total : 0;
  return {
    ranges: [...ranges.values()].map(r => ({ ...r, share: share(r.share) })).sort((a, b) => b.share - a.share),
    outside: [...outside].map(([file, n]) => ({ file, share: share(n) })).sort((a, b) => b.share - a.share),
    unmapped: share(unmapped), total
  };
}
