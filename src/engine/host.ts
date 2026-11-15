import SimWorker from "./sim.worker.ts?worker&inline";
import { createRunner, type Runner } from "./runner.ts";
import type { Command, Reply } from "./protocol.ts";
import type { Engine } from "./engine.ts";

export interface EngineHost {
  readonly mode: "worker" | "main-thread";
  send(cmd: Command): void;
  onReply(f: (r: Reply) => void): void;
  close(): void;
  engine(): Engine | null;
}

export function createHost(preferWorker = true): EngineHost {
  const listeners: ((r: Reply) => void)[] = [];
  const emit = (r: Reply) => listeners.forEach((f) => f(r));
  let mode: EngineHost["mode"] = "main-thread";
  let worker: Worker | null = null;
  let local: Runner | null = null;
  let ready = false;
  const history: Command[] = [];
  const toLocal = () => {
    worker?.terminate();
    worker = null;
    mode = "main-thread";
    local = createRunner((r) => queueMicrotask(() => emit(r)), 33);
    for (const c of history) local.send(c);
  };
  if (preferWorker && typeof Worker !== "undefined") {
    try {
      worker = new SimWorker();
      mode = "worker";
      worker.onmessage = (e: MessageEvent<Reply>) => { if (e.data.type === "ready") { ready = true; history.length = 0; } emit(e.data); };
      worker.onerror = (e) => { e.preventDefault(); if (!ready) toLocal(); else emit({ type: "error", message: e.message || "Simulation worker failed" }); };
    } catch {
      toLocal();
    }
  } else toLocal();
  return {
    get mode() { return mode; },
    send(cmd) {
      if (worker) { if (!ready) history.push(cmd); worker.postMessage(cmd); }
      else local?.send(cmd);
    },
    onReply(f) { listeners.push(f); },
    close() { worker?.terminate(); worker = null; local?.stop(); local = null; },
    engine: () => local?.engine() ?? null
  };
}
