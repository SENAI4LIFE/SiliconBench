import { appendTrace } from "../trace.ts";
import { MAX_TRACE_SAMPLES } from "../../engine/engine.ts";

export type Sample = [cycle: number, bits: string];
export interface Signal { name: string; width: number }
export interface Waveform { signals: Signal[]; history: Record<string, Sample[]>; start: number; end: number }
export interface Trigger { port: string; condition: "rising" | "falling" | "equals"; value: string; pre: number }
export interface TimeRange { start: number; end: number }

/** VCD vectors and equivalence comparisons use zero padding, including X/Z extension. */
export function bits(value: string, width: number): string {
  const v = value.toLowerCase();
  if (!/^[01xz]+$/.test(v) || v.length > width) throw new Error("Invalid signal value");
  return v.padStart(width, /^[xz]/.test(v) ? v[0] : "0");
}

export function triggerValue(value: string, width: number): string {
  if (!/^(?:\d+|0x[\da-f]+|0b[01]+)$/i.test(value.trim())) throw new Error("Invalid trigger value");
  const n = BigInt(value.trim());
  if (n < 0n || n >= (1n << BigInt(width))) throw new Error("Invalid trigger value");
  return n.toString(2).padStart(width, "0");
}

function after(samples: Sample[], cycle: number): number {
  let lo = 0, hi = samples.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (samples[mid][0] <= cycle) lo = mid + 1; else hi = mid; }
  return lo;
}

export function valueAt(samples: Sample[], cycle: number): string | undefined {
  return samples[after(samples, cycle) - 1]?.[1];
}

export function clip(samples: Sample[], start: number, end: number): Sample[] {
  if (end < start) return [];
  const index = after(samples, start), initial = samples[index - 1]?.[1];
  return [...(initial === undefined ? [] : [[start, initial] as Sample]), ...samples.slice(index, after(samples, end))];
}

export function cursorValues(wave: Waveform, cycle: number): Record<string, string | undefined> {
  return Object.fromEntries(wave.signals.map((p) => [p.name, cycle < wave.start || cycle > wave.end ? undefined : valueAt(wave.history[p.name] ?? [], cycle)]));
}

/** Compare every constant interval, rather than sampling only at UI refreshes. */
export function mismatches(actual: Sample[], reference: Sample[], range: TimeRange): TimeRange[] {
  const start = Math.max(range.start, actual[0]?.[0] ?? Infinity, reference[0]?.[0] ?? Infinity), end = range.end;
  if (end < start) return [];
  const a = clip(actual, start, end), b = clip(reference, start, end);
  const result: TimeRange[] = [];
  let ai = 0, bi = 0, c = start;
  while (c <= end) {
    while (a[ai + 1]?.[0] === c) ai++;
    while (b[bi + 1]?.[0] === c) bi++;
    const next = Math.min(a[ai + 1]?.[0] ?? Infinity, b[bi + 1]?.[0] ?? Infinity, end);
    if (a[ai]?.[1] !== b[bi]?.[1]) {
      const previous = result.at(-1);
      if (previous?.end === c) previous.end = next;
      else result.push({ start: c, end: next });
    }
    if (c === end) break;
    c = next;
  }
  return result;
}

/** Only unique, width-compatible names are mapped automatically; hierarchy can be chosen in the UI. */
export function matchSignal(port: Signal, signals: Signal[]): string | undefined {
  const compatible = signals.filter((s) => s.width === port.width);
  const exact = compatible.find((s) => s.name === port.name);
  if (exact) return exact.name;
  const matches = compatible.filter((s) => s.name.split(".").at(-1)!.toLowerCase() === port.name.toLowerCase());
  return matches.length === 1 ? matches[0].name : undefined;
}

export function zoomRange(range: TimeRange, factor: number, anchor: number, bounds: TimeRange): TimeRange {
  const available = Math.max(1, bounds.end - bounds.start);
  const span = Math.min(available, Math.max(Math.min(1, available), (range.end - range.start) * factor));
  const fraction = Math.max(0, Math.min(1, anchor));
  const start = Math.max(bounds.start, Math.min(bounds.end - span, range.start + (range.end - range.start - span) * fraction));
  return { start, end: start + span };
}

export function panRange(range: TimeRange, delta: number, bounds: TimeRange): TimeRange {
  const span = Math.min(range.end - range.start, bounds.end - bounds.start);
  const start = Math.max(bounds.start, Math.min(bounds.end - span, range.start + delta));
  return { start, end: start + span };
}

export function gestureRange(range: TimeRange, distanceRatio: number, anchor: number, deltaFraction: number, bounds: TimeRange): TimeRange {
  const zoomed = zoomRange(range, distanceRatio, anchor, bounds);
  return panRange(zoomed, -deltaFraction * (zoomed.end - zoomed.start), bounds);
}

export function wheelAction(dx: number, dy: number, mode: number, shift: boolean, width: number): { pan: number } | { zoom: number } {
  const multiplier = mode === 1 ? 16 : mode === 2 ? width : 1;
  return shift || Math.abs(dx) > Math.abs(dy) ? { pan: (dx || dy) * multiplier / Math.max(1, width) } : { zoom: Math.exp(Math.max(-2, Math.min(2, dy * multiplier * 0.002))) };
}

export class Capture implements Waveform {
  readonly signals: Signal[];
  history: Record<string, Sample[]> = Object.create(null) as Record<string, Sample[]>;
  start = 0;
  end = 0;
  frozen = false;
  overrun = false;
  trigger: Trigger | null = null;
  fired: number | null = null;
  span = 1;

  constructor(signals: Signal[]) { this.signals = signals; }

  reset(cycle: number, values: Record<string, string>) {
    this.start = this.end = cycle; this.fired = null; this.overrun = false;
    for (const p of this.signals) this.history[p.name] = [[cycle, BigInt(values[p.name] ?? "0").toString(2).padStart(p.width, "0")]];
  }

  resumeAfterGap(cycle: number, values: Record<string, string>) {
    if (!this.signals.every(port => this.history[port.name]?.length)) { this.reset(cycle, values); return; }
    if (cycle <= this.end) return;
    for (const port of this.signals) {
      appendTrace(this.history[port.name], [
        ...(cycle > this.end + 1 ? [[this.end + 1, "x".repeat(port.width)] as Sample] : []),
        [cycle, BigInt(values[port.name] ?? "0").toString(2).padStart(port.width, "0")]
      ]);
    }
    this.end = cycle;
    this.start = Math.max(this.start, ...this.signals.map(port => this.history[port.name][0][0]));
  }

  arm(trigger: Trigger, span: number) {
    const port = this.signals.find((p) => p.name === trigger.port);
    if (!port || !["rising", "falling", "equals"].includes(trigger.condition) || !Number.isFinite(trigger.pre) || trigger.pre < 0 || trigger.pre > 1 || !(span > 0) || !Number.isFinite(span) || (trigger.condition !== "equals" && port.width !== 1)) throw new Error("Invalid trigger");
    triggerValue(trigger.value, port.width);
    this.trigger = { ...trigger }; this.span = span; this.fired = null; this.frozen = false;
  }

  ingest(cycle: number, incoming: Record<string, [number, string][]>, values: Record<string, string>) {
    if (this.frozen) return;
    if (cycle < this.end || !this.signals.every((p) => this.history[p.name]?.length)) this.reset(cycle, values);
    const converted = Object.fromEntries(this.signals.map((p) => [p.name, (incoming[p.name] ?? []).map(([c, v]): Sample => [c, BigInt(v).toString(2).padStart(p.width, "0")])]));
    const truncated = this.signals.filter((p) => converted[p.name].length >= MAX_TRACE_SAMPLES && converted[p.name][0][0] > this.end + 1);
    if (truncated.length) {
      // A saturated engine frame cannot establish values in the missing interval.
      this.start = Math.max(this.start, ...truncated.map((p) => converted[p.name][0][0]));
      this.end = this.start; this.overrun = true;
      for (const p of this.signals) {
        const preceding = valueAt(converted[p.name], this.start) ?? valueAt(this.history[p.name], this.start)!;
        this.history[p.name] = [[this.start, preceding]];
        converted[p.name] = converted[p.name].filter(([c]) => c > this.start);
      }
    }
    let hit: number | null = null;
    if (this.trigger && this.fired === null) {
      const tr = this.trigger, port = this.signals.find((p) => p.name === tr.port)!;
      let previous = valueAt(this.history[tr.port], this.end);
      const target = triggerValue(tr.value, port.width);
      // An equals trigger also fires on a stable value present when it is armed.
      if (tr.condition === "equals" && previous === target) hit = this.end;
      for (const [c, v] of converted[tr.port]) {
        if (c < this.end || c > cycle) continue;
        const fires = tr.condition === "equals" ? v === target : tr.condition === "rising" ? previous === "0" && v === "1" : previous === "1" && v === "0";
        if (fires) { hit = hit === null ? c : Math.min(hit, c); break; }
        previous = v;
      }
    }
    if (hit !== null) {
      this.fired = hit;
      this.start = Math.max(this.start, hit - this.trigger!.pre * this.span);
    }
    const stop = this.fired === null || !this.trigger ? Infinity : this.fired + (1 - this.trigger.pre) * this.span;
    this.end = Math.min(cycle, stop);
    for (const p of this.signals) {
      appendTrace(this.history[p.name], converted[p.name].filter(([c]) => c <= this.end));
    }
    if (this.fired !== null) {
      this.frozen = cycle >= stop;
      for (const p of this.signals) this.history[p.name] = clip(this.history[p.name], this.start, this.end);
    }
    // A bounded transition buffer may have lost its oldest value. Never compare or export invented data.
    this.start = Math.max(this.start, ...this.signals.map((p) => this.history[p.name][0]?.[0] ?? this.end));
  }
}
