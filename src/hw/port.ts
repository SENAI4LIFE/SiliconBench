export interface SerialOptions { baudRate: number; parity?: "none" | "even" | "odd" }
export interface Signals { dtr?: boolean; rts?: boolean }

export interface BytePort {
  write(data: Uint8Array): Promise<void>;
  /** Next chunk of received bytes, or an empty array when nothing arrives within the timeout. */
  read(timeoutMs: number): Promise<Uint8Array>;
  signals(s: Signals): Promise<void>;
  close(): Promise<void>;
}

export class Cancelled extends Error { constructor() { super("Cancelled"); } }
export class Timeout extends Error {}

export const sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

/** Buffers a BytePort so protocols can ask for exact byte counts. */
export class ByteReader {
  private buf = new Uint8Array(0);
  cancelled = false;
  readonly port: BytePort;
  constructor(port: BytePort) { this.port = port; }

  private push(chunk: Uint8Array) {
    if (!chunk.length) return;
    const next = new Uint8Array(this.buf.length + chunk.length);
    next.set(this.buf); next.set(chunk, this.buf.length);
    this.buf = next;
  }

  private check() { if (this.cancelled) throw new Cancelled(); }

  async exact(n: number, timeoutMs: number): Promise<Uint8Array> {
    const end = Date.now() + timeoutMs;
    while (this.buf.length < n) {
      this.check();
      const left = end - Date.now();
      if (left <= 0) throw new Timeout(`Expected ${n} bytes, got ${this.buf.length}`);
      this.push(await this.port.read(Math.min(left, 100)));
    }
    const out = this.buf.slice(0, n);
    this.buf = this.buf.slice(n);
    return out;
  }

  /** Reads until the byte sequence ends the buffer; returns the bytes before it. */
  async until(marker: Uint8Array, timeoutMs: number, limit = 1 << 20): Promise<Uint8Array> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      this.check();
      const at = indexOf(this.buf, marker);
      if (at >= 0) { const out = this.buf.slice(0, at); this.buf = this.buf.slice(at + marker.length); return out; }
      if (this.buf.length > limit) throw new Error("Reply is larger than expected");
      const left = end - Date.now();
      if (left <= 0) throw new Timeout("No reply from the board");
      this.push(await this.port.read(Math.min(left, 100)));
    }
  }

  async drain(ms: number): Promise<Uint8Array> {
    const end = Date.now() + ms;
    while (Date.now() < end) { this.check(); this.push(await this.port.read(Math.min(50, end - Date.now()))); }
    const out = this.buf; this.buf = new Uint8Array(0);
    return out;
  }

  take(): Uint8Array { const out = this.buf; this.buf = new Uint8Array(0); return out; }
  write(data: Uint8Array | number[]) { this.check(); return this.port.write(data instanceof Uint8Array ? data : Uint8Array.from(data)); }
}

export function indexOf(hay: Uint8Array, needle: Uint8Array, from = 0): number {
  outer: for (let i = from; i <= hay.length - needle.length; i++) {
    for (let k = 0; k < needle.length; k++) if (hay[i + k] !== needle[k]) continue outer;
    return i;
  }
  return -1;
}

interface WebSerialPort {
  open(o: { baudRate: number; parity?: string; bufferSize?: number }): Promise<void>;
  close(): Promise<void>;
  setSignals(s: { dataTerminalReady?: boolean; requestToSend?: boolean }): Promise<void>;
  getInfo(): { usbVendorId?: number; usbProductId?: number };
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}
interface WebSerial { requestPort(o?: { filters?: { usbVendorId: number; usbProductId?: number }[] }): Promise<WebSerialPort> }

export const webSerial = (): WebSerial | null => (globalThis.navigator as { serial?: WebSerial } | undefined)?.serial ?? null;

/** A Web Serial port opened after a user gesture. */
export class WebSerialBytePort implements BytePort {
  private queue: Uint8Array[] = [];
  private waiter: (() => void) | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private loop: Promise<void> | null = null;
  private closed = false;
  error = "";

  private readonly raw: WebSerialPort;
  readonly info: { usbVendorId?: number; usbProductId?: number };
  private constructor(raw: WebSerialPort, info: { usbVendorId?: number; usbProductId?: number }) { this.raw = raw; this.info = info; }

  static async request(opt: SerialOptions, filters?: { usbVendorId: number }[]): Promise<WebSerialBytePort> {
    const serial = webSerial();
    if (!serial) throw new Error("Web Serial is not available in this browser. Use a current Chrome or Edge.");
    const raw = await serial.requestPort(filters?.length ? { filters } : {});
    await raw.open({ baudRate: opt.baudRate, parity: opt.parity ?? "none", bufferSize: 65536 });
    const port = new WebSerialBytePort(raw, raw.getInfo());
    port.start();
    return port;
  }

  private start() {
    const stream = this.raw.readable;
    if (!stream) return;
    this.reader = stream.getReader();
    this.loop = (async () => {
      try {
        for (;;) {
          const { value, done } = await this.reader!.read();
          if (done) break;
          if (value?.length) { this.queue.push(value); if (this.queue.length > 4096) this.queue.splice(0, this.queue.length - 4096); this.waiter?.(); }
        }
      } catch (e) { this.error = String((e as Error)?.message ?? e); }
      finally { this.reader?.releaseLock(); this.reader = null; this.waiter?.(); }
    })();
  }

  async reopen(opt: SerialOptions) {
    await this.stopReading();
    await this.raw.close();
    await this.raw.open({ baudRate: opt.baudRate, parity: opt.parity ?? "none", bufferSize: 65536 });
    this.start();
  }

  async write(data: Uint8Array) {
    const w = this.raw.writable?.getWriter();
    if (!w) throw new Error("The serial port is closed");
    try { await w.write(data); } finally { w.releaseLock(); }
  }

  async read(timeoutMs: number): Promise<Uint8Array> {
    if (!this.queue.length && !this.closed && this.reader) {
      await new Promise<void>((ok) => { const t = setTimeout(() => { this.waiter = null; ok(); }, timeoutMs); this.waiter = () => { clearTimeout(t); this.waiter = null; ok(); }; });
    }
    if (!this.queue.length) return new Uint8Array(0);
    const total = this.queue.reduce((s, c) => s + c.length, 0), out = new Uint8Array(total);
    let o = 0;
    for (const c of this.queue) { out.set(c, o); o += c.length; }
    this.queue = [];
    return out;
  }

  signals(s: Signals) { return this.raw.setSignals({ ...(s.dtr !== undefined ? { dataTerminalReady: s.dtr } : {}), ...(s.rts !== undefined ? { requestToSend: s.rts } : {}) }); }

  private async stopReading() {
    try { await this.reader?.cancel(); } catch { /* already closed */ }
    await this.loop;
    this.loop = null;
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    await this.stopReading();
    try { await this.raw.close(); } catch { /* unplugged */ }
  }
}

/** Known USB-serial bridges, from the vendors' USB IDs. */
export function usbBridgeName(vid?: number, pid?: number): string {
  if (vid === undefined) return "";
  const id = `${vid.toString(16).padStart(4, "0")}:${(pid ?? 0).toString(16).padStart(4, "0")}`;
  const exact: Record<string, string> = {
    "2341:0043": "Arduino UNO R3 (ATmega16U2)", "2341:0001": "Arduino UNO (ATmega8U2)", "2341:0042": "Arduino Mega 2560 R3 (ATmega16U2)", "2341:0010": "Arduino Mega 2560",
    "0403:6001": "FTDI FT232R", "0403:6010": "FTDI FT2232H", "0403:6014": "FTDI FT232H", "1a86:7523": "WCH CH340", "1a86:55d4": "WCH CH9102", "10c4:ea60": "Silicon Labs CP210x",
    "2e8a:0005": "Raspberry Pi RP2040 (MicroPython)", "2e8a:0003": "Raspberry Pi RP2040 boot ROM", "2e8a:000f": "Raspberry Pi RP2350 boot ROM", "2e8a:000a": "Raspberry Pi Pico SDK USB serial",
    "303a:1001": "Espressif USB Serial/JTAG", "303a:0002": "Espressif ESP32-S2 USB", "0483:5740": "STMicroelectronics virtual COM port", "09fb:6010": "Intel/Altera USB-Blaster II"
  };
  const vendor: Record<number, string> = { 0x2341: "Arduino", 0x0403: "FTDI", 0x1a86: "WCH", 0x10c4: "Silicon Labs", 0x2e8a: "Raspberry Pi", 0x303a: "Espressif", 0x0483: "STMicroelectronics", 0x09fb: "Intel/Altera" };
  return exact[id] ?? (vendor[vid] ? `${vendor[vid]} (${id})` : id);
}
