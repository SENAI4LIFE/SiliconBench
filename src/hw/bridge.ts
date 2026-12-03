export interface JtagCable { index: number; name: string; devices: { idcode: string; name: string }[] }
export interface BridgeTools { jtagconfig: string | null; quartus_pgm: string | null; iceprog: string | null; openFPGALoader: string | null }
export interface BridgeResult { code: number | null; command: string; output: string; cables?: JtagCable[] }

export function validBridgeUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "ws:" && ["127.0.0.1", "localhost"].includes(u.hostname) &&
      !u.username && !u.password && u.pathname === "/" && !u.hash && /^\?token=[A-Za-z0-9_-]{32}$/.test(u.search);
  } catch { return false; }
}

interface BridgeMessage extends Partial<BridgeResult> {
  type?: string;
  id: number;
  data?: string;
  message?: string;
  missing?: string;
  tools?: BridgeTools;
}

export class HwBridge {
  private ws: WebSocket | null = null;
  private next = 1;
  private current: number | null = null;
  tools: BridgeTools | null = null;
  onClose: (() => void) | null = null;

  async connect(url: string, timeoutMs = 5000) {
    if (!validBridgeUrl(url)) throw new Error("Paste the loopback address printed by the bridge.");
    this.close();
    const ws = new WebSocket(url);
    this.ws = ws;
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error("The hardware bridge did not answer")), timeoutMs);
        const finish = (error?: Error) => {
          clearTimeout(timer);
          ws.onopen = ws.onerror = ws.onclose = null;
          if (error) reject(error);
          else resolve();
        };
        ws.onopen = () => finish();
        ws.onerror = ws.onclose = () => finish(new Error("Could not reach the hardware bridge. Check its address and allowed origin."));
      });
      ws.addEventListener("close", () => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.tools = null;
        this.onClose?.();
      });
      const hello = await this.request(ws, this.next++, (send) => send({ type: "hello" }), timeoutMs);
      const keys = ["jtagconfig", "quartus_pgm", "iceprog", "openFPGALoader"] as const;
      if (hello.type !== "hello" || !hello.tools || keys.some((k) => hello.tools![k] !== null && typeof hello.tools![k] !== "string")) {
        throw new Error("Invalid reply from the hardware bridge");
      }
      this.tools = hello.tools;
    } catch (e) {
      if (this.ws === ws) this.close();
      throw e;
    }
  }

  get connected() { return !!this.tools && this.ws?.readyState === WebSocket.OPEN; }

  private request(ws: WebSocket, id: number, sendRequest: (send: (m: object) => void) => void | Promise<void>, ms: number, log?: (s: string) => void): Promise<BridgeMessage> {
    return new Promise((resolve, reject) => {
      const limit = setTimeout(() => {
        finish(new Error("The hardware bridge did not answer"));
        if (this.ws === ws) { this.close(); this.onClose?.(); }
      }, ms);
      let settled = false;
      const finish = (result: BridgeMessage | Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(limit);
        ws.removeEventListener("message", message);
        ws.removeEventListener("close", closed);
        if (result instanceof Error) reject(result);
        else resolve(result);
      };
      const closed = () => finish(new Error("The hardware bridge closed"));
      const message = (e: MessageEvent) => {
        let m: BridgeMessage;
        try { m = JSON.parse(String(e.data)); } catch { return; }
        if (!m || m.id !== id) return;
        if (m.type === "log") { if (typeof m.data === "string") log?.(m.data); return; }
        if (m.type === "error") finish(Object.assign(new Error(String(m.message ?? "Bridge error")), { missing: m.missing }));
        else finish(m);
      };
      const send = (m: object) => {
        if (settled || ws.readyState !== WebSocket.OPEN) throw new Error("The hardware bridge closed");
        ws.send(JSON.stringify({ ...m, id }));
      };
      ws.addEventListener("message", message);
      ws.addEventListener("close", closed);
      Promise.resolve().then(() => sendRequest(send)).catch(finish);
    });
  }

  async run(action: string, args: Record<string, unknown> = {}, file?: Uint8Array, log?: (s: string) => void): Promise<BridgeResult> {
    const ws = this.ws;
    if (!ws || !this.connected) throw new Error("The hardware bridge is not connected");
    if (this.current !== null) throw new Error("Another programmer command is still running");
    if (file && (!file.length || file.length > 24 * 1024 * 1024)) throw new Error("Programmer files must be between 1 byte and 24 MiB");
    const id = this.current = this.next++;
    try {
      const m = await this.request(ws, id, async (send) => {
        const step = 192 * 1024;
        for (let i = 0; file && i < file.length; i += step) {
          while (ws.bufferedAmount > 1024 * 1024 && this.current === id && ws.readyState === WebSocket.OPEN) {
            await new Promise((ok) => setTimeout(ok, 20));
          }
          if (this.current !== id) throw new Error("Cancelled");
          let raw = "";
          const end = Math.min(i + step, file.length);
          for (let offset = i; offset < end; offset += 0x8000) {
            raw += String.fromCharCode(...file.subarray(offset, Math.min(offset + 0x8000, end)));
          }
          send({ type: "chunk", data: btoa(raw) });
        }
        if (this.current !== id) throw new Error("Cancelled");
        send({ ...args, type: "run", action, bytes: file?.length ?? 0 });
      }, 5 * 60_000 + 40_000, log);
      if (m.type !== "done" || (m.code !== null && !Number.isInteger(m.code)) ||
          typeof m.command !== "string" || typeof m.output !== "string" ||
          (m.cables !== undefined && (!Array.isArray(m.cables) || m.cables.some((c) =>
            !c || !Number.isInteger(c.index) || typeof c.name !== "string" || !Array.isArray(c.devices) ||
            c.devices.some((d) => !d || typeof d.name !== "string" || !/^[0-9a-f]{8}$/i.test(d.idcode)))))) {
        throw new Error("Invalid reply from the hardware bridge");
      }
      return { code: m.code ?? null, command: m.command, output: m.output, cables: m.cables };
    } finally {
      if (this.current === id) this.current = null;
    }
  }

  cancel() {
    const ws = this.ws, id = this.current;
    this.current = null;
    if (ws?.readyState === WebSocket.OPEN && id !== null) ws.send(JSON.stringify({ type: "cancel", id }));
  }

  close() {
    const ws = this.ws;
    this.ws = null;
    this.tools = null;
    this.current = null;
    ws?.close();
  }
}

export function c5gDevices(cables: JtagCable[]): { cable: JtagCable; device: number }[] {
  return cables.filter((cable) => /^USB-Blaster\b|^USB-BlasterII\b/i.test(cable.name)).flatMap((cable) =>
    cable.devices.flatMap((device, index) => /^[0-9a-f]2b020dd$/i.test(device.idcode) ? [{ cable, device: index + 1 }] : []));
}

export function joinBridge(localWs: string, bridge: string): string {
  const own = /^import \{[^}]*\} from "\.\/local-ws\.mjs";\r?\n/m;
  return "#!/usr/bin/env node\n" + localWs + "\n" + bridge.replace(/^#!.*\r?\n/, "").replace(own, "");
}
