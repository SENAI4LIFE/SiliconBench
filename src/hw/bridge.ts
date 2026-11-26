export interface JtagCable { index: number; name: string; devices: { idcode: string; name: string }[] }
export interface BridgeTools { jtagconfig: string | null; quartus_pgm: string | null; iceprog: string | null; openFPGALoader: string | null }
export interface BridgeResult { code: number | null; command: string; output: string; cables?: JtagCable[] }

export const validBridgeUrl = (url: string) => { try { const u = new URL(url); return u.protocol === "ws:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost") && !!u.searchParams.get("token"); } catch { return false; } };

/** Client for tools/hw-bridge.mjs. */
export class HwBridge {
  private ws: WebSocket | null = null;
  private next = 1;
  private readonly waiting = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void; log?: (s: string) => void }>();
  tools: BridgeTools | null = null;
  onClose: (() => void) | null = null;

  async connect(url: string, timeoutMs = 5000) {
    if (!validBridgeUrl(url)) throw new Error("Use the ws://127.0.0.1 address with the token that the bridge prints.");
    this.close();
    const ws = new WebSocket(url);
    this.ws = ws;
    await new Promise<void>((ok, fail) => {
      const t = setTimeout(() => fail(new Error("The hardware bridge did not answer")), timeoutMs);
      ws.onopen = () => { clearTimeout(t); ok(); };
      ws.onerror = () => { clearTimeout(t); fail(new Error("Could not reach the hardware bridge. Start it with: node tools/hw-bridge.mjs")); };
    });
    ws.onmessage = (e) => {
      let m: { id?: number; type?: string; data?: string; message?: string; missing?: string; tools?: BridgeTools } & Partial<BridgeResult>;
      try { m = JSON.parse(String(e.data)); } catch { return; }
      const w = m.id === undefined ? undefined : this.waiting.get(m.id);
      if (!w) return;
      if (m.type === "log") { w.log?.(String(m.data ?? "")); return; }
      this.waiting.delete(m.id!);
      if (m.type === "error") w.fail(Object.assign(new Error(String(m.message ?? "Bridge error")), typeof m.missing === "string" ? { missing: m.missing } : {}));
      else if (m.type === "hello") w.ok(m.tools);
      else w.ok({ code: m.code ?? null, command: String(m.command ?? ""), output: String(m.output ?? ""), cables: m.cables });
    };
    ws.onclose = () => { if (this.ws !== ws) return; this.ws = null; this.waiting.forEach((w) => w.fail(new Error("The hardware bridge closed"))); this.waiting.clear(); this.onClose?.(); };
    this.tools = await this.request<BridgeTools>({ type: "hello" });
    return this.tools;
  }

  get connected() { return this.ws?.readyState === WebSocket.OPEN; }

  private request<T>(m: Record<string, unknown>, log?: (s: string) => void): Promise<T> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error("The hardware bridge is not connected"));
    const id = this.next++;
    return new Promise<T>((ok, fail) => { this.waiting.set(id, { ok: ok as (v: unknown) => void, fail, log }); ws.send(JSON.stringify({ ...m, id })); });
  }

  run(action: string, args: Record<string, unknown> = {}, file?: Uint8Array, log?: (s: string) => void): Promise<BridgeResult> {
    if (file) {
      const step = 3 * 256 * 1024;
      for (let i = 0; i < file.length; i += step) {
        let bin = "";
        const part = file.subarray(i, i + step);
        for (let k = 0; k < part.length; k += 0x8000) bin += String.fromCharCode(...part.subarray(k, k + 0x8000));
        this.ws?.send(JSON.stringify({ type: "chunk", data: btoa(bin) }));
      }
    }
    return this.request<BridgeResult>({ type: "run", action, ...args }, log);
  }

  cancel() { this.ws?.send(JSON.stringify({ type: "cancel" })); }

  close() { const ws = this.ws; this.ws = null; if (ws) { ws.onclose = ws.onmessage = ws.onerror = null; ws.close(); } this.waiting.forEach((w) => w.fail(new Error("The hardware bridge closed"))); this.waiting.clear(); }
}

/** The JTAG device of a Cyclone V GX C5 such as the C5G's 5CGXFC5C6F27C7N, by the name jtagconfig prints. */
export function findDevice(cables: JtagCable[], pattern: RegExp): { cable: JtagCable; device: number } | null {
  for (const cable of cables) { const i = cable.devices.findIndex((d) => pattern.test(d.name)); if (i >= 0) return { cable, device: i + 1 }; }
  return null;
}

/** One self-contained file, so the bridge runs from an exported page without the SiliconBench sources. */
export function joinBridge(localWs: string, bridge: string): string {
  const own = /^import \{[^}]*\} from "\.\/local-ws\.mjs";\r?\n/m;
  return "#!/usr/bin/env node\n" + localWs + "\n" + bridge.replace(/^#!.*\r?\n/, "").replace(own, "");
}
