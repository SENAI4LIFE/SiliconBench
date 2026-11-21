import { PCB_METADATA } from "./pcb-metadata.ts";
import { boundedBytes, compressionFeature } from "../core/budgets.ts";
import type { BoardCopperFills, BoardFillPath } from "./pcb/types.ts";
type OuterFills = Pick<BoardCopperFills, "top" | "bottom" | "transform">;
const loaders = {
  "arduino-nano": () => import("./pcb/arduino-nano.ts"),
  "arduino-uno-r3": () => import("./pcb/arduino-uno-r3.ts"),
  "arduino-mega-2560": () => import("./pcb/arduino-mega-2560.ts"),
  "icebreaker": () => import("./pcb/icebreaker.ts"),
  "esp32-s3-devkitc-1": () => import("./pcb/esp32-s3-devkitc-1.ts"),
  "esp32-devkitc-v4": () => import("./pcb/esp32-devkitc-v4.ts")
};
const pending = new Map<string, Promise<boolean>>();
export function loadBoardGeometry(type: string): Promise<boolean> {
  if (!Object.hasOwn(loaders, type)) return Promise.resolve(false);
  if (!pending.has(type)) pending.set(type, loaders[type as keyof typeof loaders]().then(async ({ pcb }) => {
    let fills = pcb.fills.gzip || pcb.fills.top.length || pcb.fills.bottom.length || Object.keys(pcb.fills.inner).length
      ? pcb.fills : PCB_METADATA[type].fills;
    if (fills.gzip) {
      const bytes = Uint8Array.from(atob(fills.gzip), c => c.charCodeAt(0));
      const stream = new Blob([bytes]).stream().pipeThrough(compressionFeature("DecompressionStream", "gzip"));
      fills = JSON.parse(new TextDecoder().decode(await boundedBytes(stream, 4 * 1024 * 1024))) as BoardCopperFills;
    }
    Object.assign(PCB_METADATA[type], pcb, { fills });
    return true;
  }).catch(error => { pending.delete(type); throw error; }));
  return pending.get(type)!;
}

export async function exportBoardFills(types: Iterable<string>): Promise<Record<string, OuterFills>> {
  const entries = await Promise.all([...new Set(types)].filter(type => Object.hasOwn(loaders, type)).map(async type => {
    await loadBoardGeometry(type);
    const { top, bottom, transform } = PCB_METADATA[type].fills;
    return [type, { top, bottom, transform }] as const;
  }));
  return Object.fromEntries(entries);
}

export function restoreBoardFills(raw: unknown) {
  if (raw === undefined) return;
  const validPath = (value: unknown): value is BoardFillPath => Array.isArray(value) && value.length >= 2 && value.length <= 3
    && typeof value[0] === "number" && Number.isFinite(value[0]) && value[0] >= 0
    && typeof value[1] === "string" && /^M[MLAHVZlhv0-9eE.,+\s-]+$/.test(value[1])
    && (value[2] === undefined || value[2] === true);
  const invalid = () => new Error("Invalid embedded PCB fills");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid();
  const ready: [string, BoardCopperFills][] = [];
  for (const [type, value] of Object.entries(raw)) {
    if (!Object.hasOwn(loaders, type) || !value || typeof value !== "object") throw invalid();
    const { top, bottom, transform } = value as Partial<OuterFills>;
    if (!Array.isArray(top) || !Array.isArray(bottom) || !top.every(validPath) || !bottom.every(validPath)) throw invalid();
    if (transform !== undefined && (!Array.isArray(transform) || transform.length !== 3 ||
      !transform.every(Number.isFinite) || transform[0] <= 0)) throw invalid();
    if ([...top, ...bottom].reduce((sum, [,path]) => sum + path.length, 0) > 1_000_000) throw invalid();
    ready.push([type, { top, bottom, ...(transform ? { transform } : {}), inner: PCB_METADATA[type].fills.inner }]);
  }
  for (const [type, fills] of ready) PCB_METADATA[type].fills = fills;
}
