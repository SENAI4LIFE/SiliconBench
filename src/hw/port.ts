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
export class HardwareFault extends Error {
  readonly key: string;
  readonly values: Record<string, string | number>;
  constructor(key: string, values: Record<string, string | number>) {
    super(key.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name])));
    this.key = key;
    this.values = values;
  }
}

export const sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

export class ByteReader {
  private bytes = new Uint8Array(0);
  private start = 0;
  private end = 0;
  cancelled = false;
  readonly port: BytePort;
  constructor(port: BytePort) { this.port = port; }

  private get length() { return this.end - this.start; }

  private push(chunk: Uint8Array) {
    if (!chunk.length) return;
    if (this.end + chunk.length > this.bytes.length) {
      const needed = this.length + chunk.length;
      const next = needed <= this.bytes.length ? this.bytes : new Uint8Array(Math.max(needed, 256, this.bytes.length * 2));
      next.set(this.bytes.subarray(this.start, this.end));
      this.end = this.length;
      this.start = 0;
      this.bytes = next;
    }
    this.bytes.set(chunk, this.end);
    this.end += chunk.length;
  }

  private take(n: number, skip = 0) {
    const out = this.bytes.slice(this.start, this.start + n);
    this.start += n + skip;
    if (this.start === this.end) this.start = this.end = 0;
    return out;
  }

  private check() { if (this.cancelled) throw new Cancelled(); }

  async exact(n: number, timeoutMs: number): Promise<Uint8Array> {
    this.check();
    const end = Date.now() + timeoutMs;
    while (this.length < n) {
      this.check();
      const left = end - Date.now();
      if (left <= 0) throw new Timeout("No reply from the board");
      this.push(await this.port.read(Math.min(left, 100)));
    }
    this.check();
    return this.take(n);
  }

  /** Reads until the byte sequence ends the buffer; returns the bytes before it. */
  async until(marker: Uint8Array, timeoutMs: number, limit = 1 << 20): Promise<Uint8Array> {
    const end = Date.now() + timeoutMs;
    let from = 0;
    for (;;) {
      this.check();
      const at = indexOf(this.bytes.subarray(this.start, this.end), marker, from);
      if (at >= 0 && at <= limit) return this.take(at, marker.length);
      if (this.length > limit + marker.length - 1) throw new Error("Reply is larger than expected");
      const left = end - Date.now();
      if (left <= 0) throw new Timeout("No reply from the board");
      from = Math.max(0, this.length - marker.length + 1);
      this.push(await this.port.read(Math.min(left, 100)));
    }
  }

  async drain(ms: number) {
    const end = Date.now() + ms;
    this.start = this.end = 0;
    for (;;) {
      this.check();
      const left = end - Date.now();
      if (left <= 0) return;
      await this.port.read(Math.min(left, 50));
    }
  }

  write(data: Uint8Array | number[]) { this.check(); return this.port.write(data instanceof Uint8Array ? data : Uint8Array.from(data)); }
}

function indexOf(hay: Uint8Array, needle: Uint8Array, from = 0): number {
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

export class WebSerialBytePort implements BytePort {
  private queue: Uint8Array[] = [];
  private queuedBytes = 0;
  private waiter: (() => void) | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private loop: Promise<void> | null = null;
  private opened = false;
  private failure: Error | null = null;
  onFailure: ((error: Error) => void) | null = null;
  get error() { return this.failure; }
  private closing: Promise<void> | null = null;

  private readonly raw: WebSerialPort;
  readonly info: { usbVendorId?: number; usbProductId?: number };
  private constructor(raw: WebSerialPort, info: { usbVendorId?: number; usbProductId?: number }) { this.raw = raw; this.info = info; }

  static async request(opt: SerialOptions, filters?: { usbVendorId: number }[]): Promise<WebSerialBytePort> {
    const serial = webSerial();
    if (!serial) throw new Error("Web Serial is not available in this browser. Use a current Chrome or Edge.");
    const raw = await serial.requestPort(filters?.length ? { filters } : {});
    const port = new WebSerialBytePort(raw, raw.getInfo());
    await port.open(opt);
    return port;
  }

  private async open(opt: SerialOptions) {
    await this.raw.open({ baudRate: opt.baudRate, parity: opt.parity ?? "none", bufferSize: 65536 });
    this.opened = true;
    this.failure = null;
    try {
      const reader = this.raw.readable?.getReader();
      if (!reader) throw new Error("The serial port has no readable stream");
      this.reader = reader;
      this.loop = this.receive(reader);
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  private async receive(reader: ReadableStreamDefaultReader<Uint8Array>) {
    try {
      while (this.opened) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value?.length) continue;
        this.queuedBytes += value.length;
        if (this.queuedBytes > 256 * 1024 || this.queue.length >= 4096) {
          throw new Error("The serial receive buffer overflowed");
        }
        this.queue.push(value);
        this.waiter?.();
      }
      if (this.opened) this.failure = new Error("The serial port disconnected");
    } catch (e) {
      if (this.opened) this.failure = e instanceof Error ? e : new Error(String(e));
    } finally {
      reader.releaseLock();
      this.reader = null;
      this.waiter?.();
      if (this.failure) this.onFailure?.(this.failure);
    }
  }

  async reopen(opt: SerialOptions) {
    await this.close();
    await this.open(opt);
  }

  async write(data: Uint8Array) {
    if (this.failure) throw this.failure;
    const writer = this.opened && this.raw.writable?.getWriter();
    if (!writer) throw new Error("The serial port is closed");
    try { await writer.write(data); } finally { writer.releaseLock(); }
  }

  async read(timeoutMs: number): Promise<Uint8Array> {
    if (this.waiter) throw new Error("Another serial read is pending");
    if (!this.queuedBytes && this.reader) {
      await new Promise<void>((resolve) => {
        const wake = () => { clearTimeout(timer); this.waiter = null; resolve(); };
        const timer = setTimeout(wake, timeoutMs);
        this.waiter = wake;
      });
    }
    if (this.failure) throw this.failure;
    if (!this.opened) throw new Error("The serial port is closed");
    const out = new Uint8Array(this.queuedBytes);
    let offset = 0;
    for (const chunk of this.queue) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    this.clearInput();
    return out;
  }

  clearInput() {
    this.queue = [];
    this.queuedBytes = 0;
  }

  signals(s: Signals) {
    if (this.failure) return Promise.reject(this.failure);
    if (!this.opened) return Promise.reject(new Error("The serial port is closed"));
    return this.raw.setSignals({ ...(s.dtr !== undefined ? { dataTerminalReady: s.dtr } : {}), ...(s.rts !== undefined ? { requestToSend: s.rts } : {}) });
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    if (!this.opened) return Promise.resolve();
    this.opened = false;
    this.closing = (async () => {
      await this.reader?.cancel().catch(() => {});
      await this.loop;
      this.loop = null;
      this.clearInput();
      try { await this.raw.close(); }
      finally { this.closing = null; }
    })();
    return this.closing;
  }
}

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
