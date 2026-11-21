import { assertDataBudget, boundedBytes, compressionFeature, PACKAGE_BYTES } from "./budgets.ts";
import { validateBoard, type BoardDef, type BoardIndexEntry, type BoardPackage } from "./board.ts";

export interface Embedded {
  board?: BoardPackage;
  pcbFills?: unknown;
  project?: unknown;
  options?: { title?: string; subtitle?: string; viewer?: boolean; legacyApi?: boolean; mainThread?: boolean; views?: import("../ui/workbench.ts").ViewId[]; layout?: import("../ui/workbench.ts").ViewerLayout };
}

const join = (base: string, path: string) => base.replace(/\/?$/, "/") + path.replace(/^\//, "");

export async function fetchBoardIndex(base: string): Promise<BoardIndexEntry[]> {
  const r = await fetch(join(base, "index.json"));
  if (!r.ok) throw new Error(`Board index not found (${r.status})`);
  return r.json();
}

export async function fetchBoard(base: string, entry: BoardIndexEntry): Promise<BoardPackage> {
  const dir = join(base, entry.path);
  const get = async (p: string, limit = PACKAGE_BYTES) => { const r = await fetch(join(dir, p)); if (!r.ok) throw new Error(`${entry.id}/${p}: ${r.status}`); if (!r.body) throw new Error("Board resource is unavailable"); return new TextDecoder().decode(await boundedBytes(r.body, limit)); };
  const def = JSON.parse(await get("board.json")) as BoardDef;
  const errors = validateBoard(def);
  if (errors.length) throw new Error(`Board ${entry.id} is invalid:\n${errors.join("\n")}`);
  const [front, back] = await Promise.all([get(def.art.front, 16 * 1024 * 1024), def.art.back ? get(def.art.back, 16 * 1024 * 1024) : Promise.resolve(undefined)]);
  return { def, front, back };
}

async function gunzipBase64(text: string): Promise<string> {
  if (text.length > PACKAGE_BYTES * 4 / 3) throw new Error("Input exceeds the size limit");
  const bin = Uint8Array.from(atob(text.trim()), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(await boundedBytes(new Blob([bin]).stream().pipeThrough(compressionFeature("DecompressionStream", "gzip")), PACKAGE_BYTES));
}

export async function readEmbedded(doc: Document = document): Promise<Embedded | null> {
  const el = doc.getElementById("siliconbench-data");
  if (!el?.textContent?.trim()) return null;
  if (el.textContent.length > PACKAGE_BYTES * 4 / 3) throw new Error("Input exceeds the size limit");
  const text = el.getAttribute("type") === "application/gzip+base64" ? await gunzipBase64(el.textContent) : el.textContent;
  if (new TextEncoder().encode(text).length > PACKAGE_BYTES) throw new Error("Input exceeds the size limit");
  return validateEmbedded(JSON.parse(text));
}

export function validateEmbedded(raw: unknown): Embedded {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid embedded project");
  assertDataBudget(raw);
  const data = raw as Embedded;
  if (data.options !== undefined) {
    if (!data.options || typeof data.options !== "object" || Array.isArray(data.options)) throw new Error("Invalid embedded options");
    for (const key of ["viewer", "legacyApi", "mainThread"] as const) {
      if (data.options[key] !== undefined && typeof data.options[key] !== "boolean") throw new Error(`Invalid embedded option: ${key}`);
    }
    for (const key of ["title", "subtitle"] as const) {
      if (data.options[key] !== undefined && typeof data.options[key] !== "string") throw new Error(`Invalid embedded option: ${key}`);
    }
  }
  return data;
}
