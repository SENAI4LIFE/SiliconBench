import type { SynthBackend } from "../core/synth.ts";
import { storage } from "./dom.ts";
import { t } from "./i18n.ts";

const BASE = "https://cdn.jsdelivr.net/npm/@yowasp/yosys@0.70.1258/gen/";
export const YOSYS_URL = BASE + "bundle.js";
export const YOSYS_ASSETS = {
  "bundle.js": [479434, "d8876e45078dbeac02f5d69bc3546fecd0ad29f9ab3faa6c8bc12f16e02787e8"],
  "yosys-resources.0.tar": [10567680, "99173527c83b864f4c7918084b282294d360b4a543bea2c0f59224693360deb5"],
  "yosys.core.wasm": [68860682, "a35c25e046acdccbbebe315d93fff65fd64747141a540ecc7e602549d154eb4f"],
  "yosys.core2.wasm": [34681, "ace1cb4255004a19b981504ed09b89a3434ac6793b2eb63c1b9b94f832787663"],
  "yosys.core3.wasm": [1382, "7a150b14646a4399c6808550bc6d002159b866a5bdeec53d1fb862037513c497"],
  "yosys.core4.wasm": [630, "619c1d191cf4aa9a55e6650f35f6c3e6d976a2268cf702fa697370c4ad317990"]
} as const;
export const YOSYS_CONFIRM = "Compiling downloads about 80 MB of Yosys 0.70.1258 (ISC licence) from jsDelivr. HDL is processed locally on this device and is not uploaded. jsDelivr receives your IP address and request metadata (such as browser and requested files). Browser caching depends on settings and eviction; offline compilation is not guaranteed. Continue?";
export const YOSYS_UNAVAILABLE = "Yosys compiler assets are unavailable. Offline compilation requires all assets in the browser cache, which can be cleared or evicted. Connect to the internet and choose Compile and simulate to retry.";
export const YOSYS_INTEGRITY = "Yosys asset verification failed for {file} (size or SHA-256 mismatch). Compilation was stopped. Retry online; if it persists, check the asset source.";
export interface SynthProgress { phase: "loading" | "download" | "running"; done?: number; total?: number }

interface YosysModule {
  runYosys(args: string[], files: Record<string, string>, options: {
    stdout(bytes: Uint8Array | null): void; stderr(bytes: Uint8Array | null): void;
  }): Promise<Record<string, unknown>>;
}

// This function is serialised into a dedicated worker. It receives only verified
// blobs, never remote URLs, and permits fetches only for its private asset URLs.
function workerMain(importModule: (url: string) => Promise<YosysModule>) {
  const scope = globalThis as unknown as DedicatedWorkerGlobalScope;
  const post = scope.postMessage.bind(scope);
  const assets = new Map<string, Blob>();
  Object.defineProperty(scope, "fetch", { configurable: false, writable: false, value: async (input: RequestInfo | URL) => {
    const blob = assets.get(input instanceof Request ? input.url : String(input));
    if (!blob) throw new Error("Compiler network access denied");
    return new Response(blob, { headers: { "content-type": blob.type, "content-length": String(blob.size) } });
  } });
  for (const key of ["indexedDB", "caches", "WebSocket", "WebSocketStream", "WebTransport", "XMLHttpRequest", "Worker", "SharedWorker", "BroadcastChannel", "importScripts"]) {
    Object.defineProperty(scope, key, { value: undefined, configurable: false, writable: false });
  }
  if (scope.navigator) Object.defineProperty(scope.navigator, "storage", { value: undefined, configurable: false });
  scope.onmessage = async ({ data }: MessageEvent<unknown>) => {
    // One request per worker prevents a later message replacing verified assets.
    scope.onmessage = null;
    let stderr = "", stdout = "";
    const urls: string[] = [];
    try {
      if (!data || typeof data !== "object") throw new Error("Invalid compiler request");
      const { args, files, blobs } = data as { args: unknown; files: unknown; blobs: unknown };
      if (!Array.isArray(args) || !args.every(a => typeof a === "string") || args.length > 128 ||
          !files || typeof files !== "object" || Array.isArray(files) || Object.keys(files).length > 32 ||
          !Object.values(files).every(f => typeof f === "string") || !blobs || typeof blobs !== "object")
        throw new Error("Invalid compiler request");
      const entries = Object.entries(blobs);
      const expected = ["bundle.js", "yosys-resources.0.tar", "yosys.core.wasm", "yosys.core2.wasm", "yosys.core3.wasm", "yosys.core4.wasm"];
      if (entries.length !== expected.length || !expected.every(name => entries.some(([key, blob]) => key === name && blob instanceof Blob)))
        throw new Error("Invalid compiler assets");
      let source = await (blobs as Record<string, Blob>)["bundle.js"].text();
      for (const [name, blob] of entries) {
        if (name === "bundle.js") continue;
        const url = URL.createObjectURL(blob); urls.push(url); assets.set(url, blob);
        const reference = `new URL("./${name}", import.meta.url)`;
        if (!source.includes(reference)) throw new Error("Invalid compiler asset reference");
        source = source.replaceAll(reference, `new URL(${JSON.stringify(url)})`);
      }
      const moduleUrl = URL.createObjectURL(new Blob([source], { type: "text/javascript" })); urls.push(moduleUrl);
      const { runYosys } = await importModule(moduleUrl);
      post({ progress: { phase: "running" } });
      const outDecoder = new TextDecoder(), errDecoder = new TextDecoder();
      const output = await runYosys(args, files as Record<string, string>, {
        stdout: bytes => { stdout += bytes ? outDecoder.decode(bytes, { stream: true }) : outDecoder.decode(); },
        stderr: bytes => { stderr += bytes ? errDecoder.decode(bytes, { stream: true }) : errDecoder.decode(); }
      });
      const decoded = Object.fromEntries(Object.entries(output).flatMap(([name, value]) =>
        typeof value === "string" ? [[name, value]] : value instanceof Uint8Array ? [[name, new TextDecoder().decode(value)]] : []));
      post({ output: { ...decoded, "synth.log": decoded["synth.log"] ?? stdout + stderr } });
    } catch (error) {
      post({ error: error instanceof Error ? error.message : String(error), stderr });
    } finally {
      urls.forEach(url => URL.revokeObjectURL(url)); assets.clear();
    }
  };
}

async function verifiedAssets(signal: AbortSignal, progress: (value: SynthProgress) => void): Promise<Record<string, Blob>> {
  const blobs: Record<string, Blob> = {};
  const total = Object.values(YOSYS_ASSETS).reduce((sum, [size]) => sum + size, 0);
  let done = 0;
  for (const [name, [size, sha256]] of Object.entries(YOSYS_ASSETS)) {
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      const response = await fetch(BASE + name, { signal, credentials: "omit", referrerPolicy: "no-referrer", redirect: "error" });
      if (!response.ok || !response.body) throw new Error("Asset unavailable");
      const reader = response.body.getReader(), chunks: Uint8Array[] = [];
      let length = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          length += chunk.value.byteLength;
          if (length > size) throw new Error("integrity");
          chunks.push(chunk.value);
          progress({ phase: "download", done: done + length, total });
        }
      } finally { await reader.cancel(); }
      if (length !== size) throw new Error("integrity");
      bytes = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      throw new Error(error instanceof Error && error.message === "integrity" ? t(YOSYS_INTEGRITY, { file: name }) : t(YOSYS_UNAVAILABLE));
    }
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const actual = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    if (actual !== sha256) throw new Error(t(YOSYS_INTEGRITY, { file: name }));
    signal.throwIfAborted();
    blobs[name] = new Blob([bytes], { type: name.endsWith(".wasm") ? "application/wasm" : name.endsWith(".js") ? "text/javascript" : "application/octet-stream" });
    done += size;
  }
  return blobs;
}

/** No requests occur until consent; every run owns its downloads and worker. */
export async function loadYosys(onProgress: (value: SynthProgress) => void, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<SynthBackend> {
  options.signal?.throwIfAborted();
  if (storage.get("yosys-download-consent:verified:0.70.1258") !== "yes") {
    if (!confirm(t(YOSYS_CONFIRM))) throw new Error(t("Yosys compilation cancelled"));
    storage.set("yosys-download-consent:verified:0.70.1258", "yes");
  }
  return {
    run(args, files) {
      return new Promise<Record<string, string>>((resolve, reject) => {
        const controller = new AbortController();
        let worker: Worker | undefined, workerUrl: string | undefined, settled = false;
        const finish = (error?: Error, output?: Record<string, string>) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          options.signal?.removeEventListener("abort", cancel);
          worker?.terminate();
          if (workerUrl) URL.revokeObjectURL(workerUrl);
          controller.abort(error);
          if (error) reject(error); else resolve(output!);
        };
        const cancel = () => finish(new Error(t("Yosys compilation cancelled")));
        const timer = setTimeout(() => finish(new Error(t("Yosys compilation timed out. Choose Compile and simulate to retry."))), options.timeoutMs ?? 120000);
        options.signal?.addEventListener("abort", cancel, { once: true });
        if (options.signal?.aborted) { cancel(); return; }
        void (async () => {
          onProgress({ phase: "loading" });
          const blobs = await verifiedAssets(controller.signal, onProgress);
          if (settled) return;
          // import() stays in the source string so bundlers cannot inject helpers.
          workerUrl = URL.createObjectURL(new Blob([`(${workerMain.toString()})(url => import(url));`], { type: "text/javascript" }));
          worker = new Worker(workerUrl, { type: "module" });
          worker.onmessage = ({ data }: MessageEvent<unknown>) => {
            if (!data || typeof data !== "object") { finish(new Error(t("Invalid Yosys worker response"))); return; }
            const packet = data as Record<string, unknown>;
            if (packet.progress && typeof packet.progress === "object" && (packet.progress as SynthProgress).phase === "running") {
              onProgress({ phase: "running" });
            } else if (typeof packet.error === "string" && typeof packet.stderr === "string") {
              finish(Object.assign(new Error(packet.error), { stderr: packet.stderr }));
            } else if (packet.output && typeof packet.output === "object" && !Array.isArray(packet.output) &&
                       Object.values(packet.output).every(value => typeof value === "string")) {
              finish(undefined, packet.output as Record<string, string>);
            } else finish(new Error(t("Invalid Yosys worker response")));
          };
          worker.onerror = event => { event.preventDefault(); finish(new Error(t("Could not run Yosys in a worker: {reason}", { reason: event.message || t("Worker unavailable") }))); };
          worker.onmessageerror = () => finish(new Error(t("Invalid Yosys worker response")));
          worker.postMessage({ args, files, blobs });
        })().catch(error => finish(error instanceof Error ? error : new Error(String(error))));
      });
    }
  };
}
