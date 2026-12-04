/** Client for tools/bridges/esp32-bridge.mjs, which runs the firmware in Espressif QEMU and relays its UART. */
export class Esp32Link {
  serial = "";
  state: "idle" | "connecting" | "running" | "stopped" | "error" = "idle";
  message = "";
  onChange: (() => void) | null = null;
  private ws: WebSocket | null = null;
  private startup: ReturnType<typeof setTimeout> | null = null;

  static validUrl(url: string): boolean {
    try { const u = new URL(url); return u.protocol === "ws:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost"); } catch { return false; }
  }

  start(url: string, image: ArrayBuffer, timeoutMs = 30_000) {
    this.stop();
    if (!Esp32Link.validUrl(url)) { this.fail("Use the ws://127.0.0.1 address that the bridge prints."); return; }
    this.state = "connecting"; this.message = ""; this.serial = ""; this.onChange?.();
    let ws: WebSocket;
    try { ws = new WebSocket(url); } catch { this.fail("Could not reach the bridge. Start it with: node tools/bridges/esp32-bridge.mjs"); return; }
    this.ws = ws;
    this.startup = setTimeout(() => { if (this.ws === ws && this.state === "connecting") this.fail("ESP32 startup timed out. Check the local bridge and QEMU."); }, timeoutMs);
    ws.onopen = () => {
      if (this.ws !== ws) return;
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
      else if (m.type === "running") { this.clearStartup(); this.state = "running"; }
      else if (m.type === "stopped") { this.clearStartup(); this.state = "stopped"; this.message = `QEMU exited (${m.code ?? "?"})`; }
      else if (m.type === "error") this.fail(String(m.message ?? "Bridge error"));
      else if (m.type === "log" && typeof m.data === "string") this.message = m.data.slice(0, 300);
      this.onChange?.();
    };
    ws.onerror = () => this.ws === ws && this.fail("Could not reach the bridge. Start it with: node tools/bridges/esp32-bridge.mjs");
    ws.onclose = () => { if (this.ws !== ws) return; if (this.state === "connecting") this.fail("The bridge closed before firmware startup completed."); else { this.clearStartup(); if (this.state === "running") this.state = "stopped"; this.onChange?.(); } };
  }

  send(text: string) { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: "input", data: text })); }

  private clearStartup() { if (this.startup !== null) clearTimeout(this.startup); this.startup = null; }

  stop() {
    this.clearStartup();
    const ws = this.ws;
    this.ws = null;
    if (ws) { ws.onmessage = ws.onerror = ws.onclose = null; try { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "stop" })); ws.close(); } catch { /* closed */ } }
    if (this.state === "running" || this.state === "connecting") this.state = "stopped";
  }

  private fail(message: string) { this.stop(); this.state = "error"; this.message = message; this.onChange?.(); }
}
