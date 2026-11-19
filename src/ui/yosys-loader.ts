import type { SynthBackend } from "../core/synth.ts";
import { storage } from "./dom.ts";
import { t } from "./i18n.ts";

export const YOSYS_URL = "https://cdn.jsdelivr.net/npm/@yowasp/yosys@0.70.1258/gen/bundle.js";
export const YOSYS_CONFIRM = "The first compile downloads about 80 MB of Yosys 0.70.1258 (ISC licence) from jsDelivr once. The browser then caches it, subject to its cache settings. Continue?";
export interface SynthProgress { phase: "loading" | "download" | "running"; done?: number; total?: number }

// A blob module also works in exported single-file HTML viewers. The remote module
// resolves its WASM and resource URLs relative to its own pinned CDN URL.
interface YosysModule {
  runYosys(args: string[], files: Record<string, string>, options: {
    stdout(bytes: Uint8Array | null): void; stderr(bytes: Uint8Array | null): void;
    fetchProgress(event: { doneLength: number; totalLength: number }): void;
  }): Promise<Record<string, unknown>>;
}

function workerMain(importModule: (url: string) => Promise<YosysModule>) {
  const scope = globalThis as unknown as DedicatedWorkerGlobalScope;
  const modules = new Map<string, Promise<YosysModule>>();
  scope.onmessage = async ({ data }: MessageEvent<{ id: number; url: string; args: string[]; files: Record<string, string> }>) => {
    const { id, url, args, files } = data;
    let stderr = "", stdout = "";
    const errDecoder = new TextDecoder(), outDecoder = new TextDecoder();
    const progress = (value: SynthProgress) => scope.postMessage({ id, progress: value });
    try {
      progress({ phase: "loading" });
      if (!modules.has(url)) modules.set(url, importModule(url));
      const { runYosys } = await modules.get(url)!;
      progress({ phase: "running" });
      const output = await runYosys(args, files, {
        stdout: bytes => { stdout += bytes ? outDecoder.decode(bytes, { stream: true }) : outDecoder.decode(); },
        stderr: bytes => { stderr += bytes ? errDecoder.decode(bytes, { stream: true }) : errDecoder.decode(); },
        fetchProgress: e => progress({ phase: e.doneLength < e.totalLength ? "download" : "running", done: e.doneLength, total: e.totalLength })
      });
      const decoded = Object.fromEntries(Object.entries(output).flatMap(([name, value]) =>
        typeof value === "string" ? [[name, value]] : value instanceof Uint8Array ? [[name, new TextDecoder().decode(value)]] : []));
      scope.postMessage({ id, output: { ...decoded, "synth.log": decoded["synth.log"] ?? stdout + stderr } });
    } catch (error) {
      modules.delete(url);
      scope.postMessage({ id, error: error instanceof Error ? error.message : String(error), stderr });
    }
  };
}

let worker: Worker | undefined;
let nextId = 0;
let queue: Promise<unknown> = Promise.resolve();
const pending = new Map<number, { resolve(output: Record<string, string>): void; reject(error: Error): void; progress(value: SynthProgress): void }>();

/** No requests, including the module import, occur until the user accepts. */
export async function loadYosys(onProgress: (value: SynthProgress) => void): Promise<SynthBackend> {
  if (storage.get("yosys-download-consent:0.70.1258") !== "yes") {
    if (!confirm(t(YOSYS_CONFIRM))) throw new Error("Yosys download cancelled");
    storage.set("yosys-download-consent:0.70.1258", "yes");
  }
  return {
    run(args, files) {
      const run = () => new Promise<Record<string, string>>((resolve, reject) => {
        if (!worker) {
          // Keep import() inside the worker source string so Vite cannot inject
          // helpers from the main bundle into this isolated function.
          const url = URL.createObjectURL(new Blob([`(${workerMain.toString()})(url => import(url));`], { type: "text/javascript" }));
          try { worker = new Worker(url, { type: "module" }); }
          catch (error) { throw new Error(`Could not run Yosys in a worker: ${error instanceof Error ? error.message : String(error)}`); }
          finally { URL.revokeObjectURL(url); }
          worker.onmessage = ({ data }) => {
            const request = pending.get(data.id);
            if (!request) return;
            if (data.progress) { request.progress(data.progress); return; }
            pending.delete(data.id);
            if (data.error !== undefined) request.reject(Object.assign(new Error(data.error), { stderr: data.stderr }));
            else request.resolve(data.output);
          };
          worker.onerror = event => {
            event.preventDefault();
            const error = new Error(`Could not run Yosys in a worker: ${event.message || "Worker unavailable"}`);
            for (const request of pending.values()) request.reject(error);
            pending.clear();
            worker?.terminate(); worker = undefined;
          };
        }
        const id = nextId++;
        pending.set(id, { resolve, reject, progress: onProgress });
        try { worker.postMessage({ id, url: YOSYS_URL, args, files }); }
        catch (error) { pending.delete(id); reject(error instanceof Error ? error : new Error(String(error))); }
      });
      const result = queue.then(run);
      queue = result.catch(() => {});
      return result;
    }
  };
}
