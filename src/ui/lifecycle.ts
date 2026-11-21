export class Generations {
  private value = 0;
  next() { return ++this.value; }
  current(value: number) { return value === this.value; }
}

export const RECORDING_LIMITS = { bytes: 64 * 1024 * 1024, milliseconds: 5 * 60_000 };

export function csv(rows: (string | number)[][]) {
  return rows.map(row => row.map(value => {
    const text = String(value);
    const literal = typeof value === "string" && /^[\s\x00-\x1f]*[=+@-]|^[\x00-\x1f]/.test(text) ? "'" + text : text;
    return `"${literal.replace(/"/g, '""')}"`;
  }).join(",")).join("\r\n") + "\r\n";
}

export function paneRatio(key: string, ratio: number): number | null {
  if (key === "Home") return 0.1;
  if (key === "End") return 0.9;
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(key)) return null;
  return Math.max(0.1, Math.min(0.9, ratio + (["ArrowLeft", "ArrowUp"].includes(key) ? -0.05 : 0.05)));
}
