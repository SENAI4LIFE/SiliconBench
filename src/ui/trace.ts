export const MAX_HISTORY_SAMPLES = 8192;
export function appendTrace(history: [number, string][], incoming: [number, string][]) {
  for (const entry of incoming) {
    if (history.at(-1)?.[1] !== entry[1]) history.push(entry);
    if (history.length >= MAX_HISTORY_SAMPLES * 2) history.splice(0, history.length - MAX_HISTORY_SAMPLES);
  }
  if (history.length > MAX_HISTORY_SAMPLES) history.splice(0, history.length - MAX_HISTORY_SAMPLES);
}
/** Preserve the first and last transition per pixel, keeping narrow pulses visible. */
export function pixelTrace(history: [number, string][], start: number, end: number, pixels: number): [number, string][] {
  const result: [number, string][] = [];
  let previous = -Infinity, first: [number, string] | undefined, last: [number, string] | undefined;
  const flush = () => { if (first) result.push(first); if (last && last !== first) result.push(last); };
  for (const entry of history) {
    const pixel = Math.floor((entry[0] - start) / Math.max(1, end - start) * pixels);
    if (pixel < 0) { result[0] = entry; continue; }
    if (entry[0] > end) break;
    if (pixel !== previous) { flush(); previous = pixel; first = entry; }
    last = entry;
  }
  flush(); return result;
}
