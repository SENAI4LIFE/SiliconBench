import type { VhdlBackend } from "../core/synth.ts";

export const GHDL_BRIDGE_START = "Start the GHDL bridge with: node tools/bridges/ghdl-bridge.mjs";

/** Only the loopback address that tools/bridges/ghdl-bridge.mjs prints, with its session token, is accepted. */
export function validGhdlUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "ws:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost") && /^\?token=[A-Za-z0-9_-]{32}$/.test(u.search) && u.pathname === "/";
  } catch { return false; }
}

/** Client for tools/bridges/ghdl-bridge.mjs: one WebSocket per synthesis, closed when it ends or is aborted. */
export function ghdlBridge(url: string, options: { signal?: AbortSignal; timeoutMs?: number; WebSocketImpl?: typeof WebSocket } = {}): VhdlBackend {
  return {
    run: (request) => new Promise((resolve, reject) => {
      if (!validGhdlUrl(url)) { reject(new Error("Use the ws://127.0.0.1 address with the token that the GHDL bridge prints")); return; }
      const payload = JSON.stringify({ type: "synth", id: 1, ...request });
      if (new TextEncoder().encode(payload).length > 4 * 1024 * 1024) { reject(new Error("Sources exceed the 4 MiB bridge message limit")); return; }
      const Impl = options.WebSocketImpl ?? WebSocket;
      let ws: WebSocket, done = false;
      const finish = (error: Error | null, value?: { netlist: string; log: string }) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", abort);
        try { ws.close(); } catch { /* closed */ }
        if (error) reject(error); else resolve(value!);
      };
      const abort = () => finish(new Error("GHDL synthesis cancelled"));
      const timer = setTimeout(() => finish(new Error("GHDL synthesis timed out")), options.timeoutMs ?? 300_000);
      try { ws = new Impl(url); } catch { clearTimeout(timer); reject(new Error(GHDL_BRIDGE_START)); return; }
      if (options.signal?.aborted) { abort(); return; }
      options.signal?.addEventListener("abort", abort, { once: true });
      ws.onopen = () => ws.send(payload);
      ws.onmessage = (event) => {
        let m: { type?: string; netlist?: unknown; log?: unknown; message?: unknown };
        try { m = JSON.parse(String(event.data)); } catch { return; }
        const log = typeof m.log === "string" ? m.log : "";
        if (m.type === "result" && typeof m.netlist === "string") finish(null, { netlist: m.netlist, log });
        else if (m.type === "error") finish(new Error(`${String(m.message ?? "Bridge error")}${log ? "\n" + log.trim() : ""}`));
      };
      ws.onerror = () => finish(new Error(GHDL_BRIDGE_START));
      ws.onclose = () => finish(new Error("The GHDL bridge closed the connection"));
    })
  };
}
