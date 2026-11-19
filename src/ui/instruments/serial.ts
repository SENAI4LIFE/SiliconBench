export interface SerialValue { name: string; value: number }
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

export function parseSerialLine(line: string): SerialValue[] {
  const values = new Map<string, number>();
  line.trim().split(/[,\s]+/).forEach((token, i) => {
    const colon = token.indexOf(":"), name = colon < 0 ? String(i + 1) : token.slice(0, colon), raw = colon < 0 ? token : token.slice(colon + 1);
    if (name && NUMBER.test(raw) && Number.isFinite(Number(raw))) values.set(name, Number(raw));
  });
  return [...values].map(([name, value]) => ({ name, value }));
}

/** Bounded history; only complete lines become samples. Pause discards incoming data. */
export class SerialPlot {
  readonly names: string[] = [];
  readonly rows: Map<string, number>[] = [];
  private pausedValue = false;
  private skipLine = false;
  private previous = "";
  private pending = "";

  get paused() { return this.pausedValue; }
  set paused(value: boolean) {
    if (value !== this.pausedValue) { this.skipLine ||= this.pending.length > 0; this.pending = ""; }
    this.pausedValue = value;
  }

  update(text: string) {
    if (text === this.previous) return false;
    let added: string;
    if (text.startsWith(this.previous)) added = text.slice(this.previous.length);
    else {
      // The monitor retains its last 8000 characters. Recover the overlapping suffix.
      let overlap = Math.min(this.previous.length, text.length);
      while (overlap && !text.startsWith(this.previous.slice(-overlap))) overlap--;
      if (overlap) added = text.slice(overlap);
      else {
        if (!this.paused) this.clear();
        else { this.pending = ""; this.skipLine = false; }
        added = text;
      }
    }
    this.previous = text;
    const lines = (this.pending + added).split(/\r\n|[\r\n]/);
    this.pending = lines.pop()!.slice(-8000);
    if (this.paused) return false;
    if (this.skipLine && lines.length) { lines.shift(); this.skipLine = false; }
    let changed = false;
    for (const line of lines) {
      const row = new Map<string, number>();
      for (const { name, value } of parseSerialLine(line)) {
        if (!this.names.includes(name) && this.names.length < 8) this.names.push(name);
        if (this.names.includes(name)) row.set(name, value);
      }
      if (row.size) { this.rows.push(row); changed = true; }
    }
    if (this.rows.length > 300) this.rows.splice(0, this.rows.length - 300);
    return changed;
  }

  clear() { this.names.length = 0; this.rows.length = 0; this.previous = ""; this.pending = ""; this.skipLine = false; }
}

export function plotRange(rows: Map<string, number>[]): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const row of rows) for (const value of row.values()) { lo = Math.min(lo, value); hi = Math.max(hi, value); }
  if (!Number.isFinite(lo)) return [0, 1];
  const pad = hi === lo ? Math.max(1, Math.abs(lo) * 0.05) : (hi - lo) * 0.05;
  // Avoid overflowing when valid serial numbers approach Number.MAX_VALUE.
  return [Math.max(-Number.MAX_VALUE, lo - pad), Math.min(Number.MAX_VALUE, hi + pad)];
}
