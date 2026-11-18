/** Client for tools/esp32-bridge.mjs, which runs the firmware in Espressif QEMU and relays its UART. */
export class Esp32Link {
  serial = "";
  state: "idle" | "connecting" | "running" | "stopped" | "error" = "idle";
  message = "";
  onChange: (() => void) | null = null;
  private ws: WebSocket | null = null;

  static validUrl(url: string): boolean {
    try { const u = new URL(url); return u.protocol === "ws:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost"); } catch { return false; }
  }

  start(url: string, image: ArrayBuffer) {
    this.stop();
    if (!Esp32Link.validUrl(url)) { this.fail("Use the ws://127.0.0.1 address that the bridge prints."); return; }
    this.state = "connecting"; this.message = ""; this.serial = ""; this.onChange?.();
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      const bytes = new Uint8Array(image), step = 3 * 256 * 1024;
      for (let i = 0; i < bytes.length; i += step) {
        let bin = "";
        const part = bytes.subarray(i, i + step);
        for (let k = 0; k < part.length; k += 0x8000) bin += String.fromCharCode(...part.subarray(k, k + 0x8000));
        ws.send(JSON.stringify({ type: "flash", chunk: btoa(bin), last: i + step >= bytes.length }));
      }
    };
    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      let m: { type?: string; data?: string; message?: string; code?: number };
      try { m = JSON.parse(String(e.data)); } catch { return; }
      if (m.type === "serial" && typeof m.data === "string") this.serial = (this.serial + m.data).slice(-20000);
      else if (m.type === "running") this.state = "running";
      else if (m.type === "stopped") { this.state = "stopped"; this.message = `QEMU exited (${m.code ?? "?"})`; }
      else if (m.type === "error") this.fail(String(m.message ?? "Bridge error"));
      else if (m.type === "log" && typeof m.data === "string") this.message = m.data.slice(0, 300);
      this.onChange?.();
    };
    ws.onerror = () => this.ws === ws && this.fail("Could not reach the bridge. Start it with: node tools/esp32-bridge.mjs");
    ws.onclose = () => { if (this.ws === ws && this.state !== "error") { this.state = this.state === "running" ? "stopped" : this.state; this.onChange?.(); } };
  }

  send(text: string) { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: "input", data: text })); }

  stop() {
    const ws = this.ws;
    this.ws = null;
    if (ws) { ws.onmessage = ws.onerror = ws.onclose = null; try { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "stop" })); ws.close(); } catch { /* closed */ } }
    if (this.state === "running" || this.state === "connecting") this.state = "stopped";
  }

  private fail(message: string) { this.state = "error"; this.message = message; this.onChange?.(); }
}
