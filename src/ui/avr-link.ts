import { validGhdlUrl } from "./ghdl-link.ts";

export const AVR_BRIDGE_START = "Start the AVR bridge with: node tools/bridges/avr-bridge.mjs";
export interface SketchBuild { hex: string; lines: string | null; log: string; note?: string }
export class SketchError extends Error { readonly log: string; constructor(message: string, log: string) { super(message); this.log = log; } }

export type SketchBoard = "uno" | "nano" | "mega";

/** Compiles a sketch with arduino-cli through the local bridge. */
export function compileSketch(url: string, sketch: string, board: SketchBoard, options: { timeoutMs?: number; WebSocketImpl?: typeof WebSocket } = {}): Promise<SketchBuild> {
  return new Promise((resolve, reject) => {
    if (!validGhdlUrl(url)) { reject(new Error("Use the ws://127.0.0.1 address with the token that the AVR bridge prints")); return; }
    const Impl = options.WebSocketImpl ?? WebSocket;
    let ws: WebSocket, done = false;
    const finish = (error: Error | null, value?: SketchBuild) => {
      if (done) return;
      done = true; clearTimeout(timer);
      try { ws.close(); } catch { }
      if (error) reject(error); else resolve(value!);
    };
    const timer = setTimeout(() => finish(new Error("The build timed out")), options.timeoutMs ?? 300_000);
    try { ws = new Impl(url); } catch { clearTimeout(timer); reject(new Error(AVR_BRIDGE_START)); return; }
    ws.onopen = () => ws.send(JSON.stringify({ type: "compile", id: 1, sketch, board }));
    ws.onmessage = (event) => {
      let m: { type?: string; hex?: unknown; lines?: unknown; log?: unknown; note?: unknown; message?: unknown };
      try { m = JSON.parse(String(event.data)); } catch { return; }
      const log = typeof m.log === "string" ? m.log : "";
      if (m.type === "result" && typeof m.hex === "string") finish(null, { hex: m.hex, lines: typeof m.lines === "string" ? m.lines : null, log, ...(typeof m.note === "string" ? { note: m.note } : {}) });
      else if (m.type === "error") finish(new SketchError(String(m.message ?? "Bridge error"), log));
    };
    ws.onerror = () => finish(new Error(AVR_BRIDGE_START));
    ws.onclose = () => finish(new Error("The AVR bridge closed the connection"));
  });
}
