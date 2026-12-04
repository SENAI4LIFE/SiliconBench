import type { JointQuality } from "./model.ts";

/** Solder alloys with their melting ranges (°C). */
export const ALLOYS = {
  "Sn63Pb37": { name: "Sn63/Pb37 (leaded, eutectic)", solidus: 183, liquidus: 183 },
  "Sn60Pb40": { name: "Sn60/Pb40 (leaded)", solidus: 183, liquidus: 190 },
  "SAC305": { name: "SAC305 (lead-free)", solidus: 217, liquidus: 220 }
} as const;
export type Alloy = keyof typeof ALLOYS;

export const AMBIENT = 25; // Heuristic ambient temperature (°C).
/** Heuristic pad-and-lead thermal time constant (s). */
export const TAU = 1.0;
/** Wetting uses a liquidus margin heuristic. Actual wetting depends on flux and dwell. */
export const WETTING_MARGIN = 40;
/** Heuristic molten dwell before flux depletion and solder bridging. */
export const MAX_MOLTEN = 2.5;

// Pad lift uses a time-above-temperature heuristic.
export const PAD_LIFT_C = 400, PAD_LIFT_SECONDS = 5;
export interface SolderState { t: number; temp: number; neighbour: number; molten: boolean; wetted: boolean; moltenFor: number; quality: JointQuality; above400For: number; lifted: boolean }

const heat = (tip: number, t: number, tau: number) => AMBIENT + (tip - AMBIENT) * (1 - Math.exp(-t / tau));

/** Returns Infinity if the pad cannot reach the target temperature. */
export function timeTo(target: number, tip: number, tau = TAU): number {
  if (target <= AMBIENT) return 0;
  if (target >= tip) return Infinity;
  return -tau * Math.log(1 - (target - AMBIENT) / (tip - AMBIENT));
}

export function solderAt(t: number, tip: number, alloy: Alloy): SolderState {
  const a = ALLOYS[alloy];
  const temp = heat(tip, t, TAU), neighbour = heat(AMBIENT + (tip - AMBIENT) * 0.45, t, TAU * 2.2); // Heuristic neighbouring thermal coupling and time-constant ratio.
  const molten = temp >= a.liquidus, wetted = temp >= a.liquidus + WETTING_MARGIN;
  const moltenFor = Math.max(0, t - timeTo(a.liquidus, tip));
  const quality: JointQuality = !wetted ? "cold" : moltenFor > MAX_MOLTEN ? "bridge" : "good";
  const above400For = Math.max(0, t - timeTo(PAD_LIFT_C, tip));
  return { t, temp, neighbour, molten, wetted, moltenFor, quality, above400For, lifted: above400For > PAD_LIFT_SECONDS };
}

export function heatColor(temp: number): string {
  // Thermal-camera ("ironbow") palette.
  const stops: [number, [number, number, number]][] = [[25, [20, 24, 82]], [90, [110, 30, 140]], [183, [200, 40, 70]], [250, [240, 110, 20]], [330, [250, 200, 40]], [420, [255, 250, 220]]];
  if (temp <= stops[0][0]) return `rgb(${stops[0][1].join(",")})`;
  for (let i = 1; i < stops.length; i++) {
    const [t1, c1] = stops[i], [t0, c0] = stops[i - 1];
    if (temp <= t1) { const k = (temp - t0) / (t1 - t0); return `rgb(${c0.map((v, j) => Math.round(v + (c1[j] - v) * k)).join(",")})`; }
  }
  return `rgb(${stops[stops.length - 1][1].join(",")})`;
}
