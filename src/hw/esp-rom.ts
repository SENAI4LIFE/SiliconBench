import { ByteReader, sleep, Timeout, type BytePort } from "./port.ts";
import type { Progress } from "./stk500.ts";

// Espressif serial bootloader protocol, as documented in the esptool "Serial Protocol" reference.
const END = 0xc0, ESC = 0xdb, ESC_END = 0xdc, ESC_ESC = 0xdd;
const FLASH_BEGIN = 0x02, FLASH_DATA = 0x03, SYNC = 0x08, WRITE_REG = 0x09, READ_REG = 0x0a, SPI_SET_PARAMS = 0x0b, SPI_ATTACH = 0x0d, READ_FLASH_SLOW = 0x0e, SPI_FLASH_MD5 = 0x13;
export const FLASH_BLOCK = 0x400;
const CHIP_MAGIC = 0x40001000;

export function slipEncode(packet: Uint8Array): Uint8Array {
  const out = [END];
  for (const b of packet) { if (b === END) out.push(ESC, ESC_END); else if (b === ESC) out.push(ESC, ESC_ESC); else out.push(b); }
  out.push(END);
  return Uint8Array.from(out);
}

export function slipDecode(frame: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < frame.length; i++) {
    const b = frame[i];
    if (b === ESC) { const n = frame[++i]; out.push(n === ESC_END ? END : n === ESC_ESC ? ESC : n); }
    else out.push(b);
  }
  return Uint8Array.from(out);
}

export const checksum = (data: Uint8Array) => data.reduce((s, b) => s ^ b, 0xef);
const u32 = (...v: number[]) => { const b = new Uint8Array(v.length * 4), d = new DataView(b.buffer); v.forEach((x, i) => d.setUint32(i * 4, x >>> 0, true)); return b; };
const cat = (...parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

export const CHIPS: Record<number, string> = { 0x00f01d83: "ESP32", 0x000007c6: "ESP32-S2", 0x00000009: "ESP32-S3", 0x6921506f: "ESP32-C3", 0x1b31506f: "ESP32-C3", 0x2ce0806f: "ESP32-C6", 0x0da1806f: "ESP32-C6" };

export interface EspInfo { chip: string; magic: number; mac: string; flashId?: number; flashSize?: number; flashMaker?: string }

export class EspRom {
  private readonly io: ByteReader;
  chip = "";
  constructor(port: BytePort) { this.io = new ByteReader(port); }
  cancel() { this.io.cancelled = true; }

  async command(op: number, data: Uint8Array, check = 0, timeoutMs = 1000): Promise<{ value: number; data: Uint8Array }> {
    const head = new Uint8Array(8), d = new DataView(head.buffer);
    head[0] = 0; head[1] = op; d.setUint16(2, data.length, true); d.setUint32(4, check, true);
    await this.io.write(slipEncode(cat(head, data)));
    const end = Date.now() + timeoutMs;
    for (;;) {
      const left = end - Date.now();
      if (left <= 0) throw new Timeout("The ESP32 boot ROM did not answer");
      await this.io.until(Uint8Array.of(END), left);
      const frame = slipDecode(await this.io.until(Uint8Array.of(END), Math.max(50, end - Date.now())));
      if (frame.length < 8 || frame[0] !== 1 || frame[1] !== op) continue;
      const v = new DataView(frame.buffer, frame.byteOffset), size = v.getUint16(2, true), body = frame.subarray(8, 8 + size);
      const status = body.length >= 4 ? body.subarray(body.length - 4) : body.subarray(body.length - 2);
      if (status[0] !== 0) throw new Error(`The boot ROM refused command 0x${op.toString(16)} (error 0x${status[1].toString(16)})`);
      return { value: v.getUint32(4, true), data: body.subarray(0, body.length - status.length) };
    }
  }

  /** esptool's classic reset: EN low with GPIO0 high, then EN high while DTR holds GPIO0 low. */
  async resetIntoBootloader() {
    const port = this.io.port;
    await port.signals({ dtr: false, rts: true });
    await sleep(100);
    await port.signals({ dtr: true, rts: false });
    await sleep(50);
    await port.signals({ dtr: false });
    await this.io.drain(200);
  }

  async hardReset() {
    await this.io.port.signals({ dtr: false, rts: true });
    await sleep(100);
    await this.io.port.signals({ rts: false });
  }

  async sync() {
    const payload = Uint8Array.from([0x07, 0x07, 0x12, 0x20, ...new Array(32).fill(0x55)]);
    for (let i = 0; i < 7; i++) {
      try { await this.command(SYNC, payload, 0, 300); await this.io.drain(100); return; }
      catch { await this.io.drain(50); }
    }
    throw new Error("The ESP32 did not enter the boot ROM. Hold BOOT, press EN, release BOOT, then try again.");
  }

  readReg(addr: number) { return this.command(READ_REG, u32(addr)).then((r) => r.value >>> 0); }
  writeReg(addr: number, value: number) { return this.command(WRITE_REG, u32(addr, value, 0xffffffff, 0)); }

  async identify(): Promise<EspInfo> {
    const magic = await this.readReg(CHIP_MAGIC);
    this.chip = CHIPS[magic] ?? "";
    const info: EspInfo = { chip: this.chip || `unknown (magic 0x${magic.toString(16)})`, magic, mac: "" };
    if (this.chip !== "ESP32") return info;
    const w1 = await this.readReg(0x3ff5a004), w2 = await this.readReg(0x3ff5a008);
    const mac = [(w2 >> 8) & 0xff, w2 & 0xff, (w1 >> 24) & 0xff, (w1 >> 16) & 0xff, (w1 >> 8) & 0xff, w1 & 0xff];
    info.mac = mac.map((b) => b.toString(16).padStart(2, "0")).join(":");
    await this.command(SPI_ATTACH, new Uint8Array(8));
    const id = await this.spiCommand(0x9f, 24);
    const maker = id & 0xff, cap = (id >> 16) & 0xff;
    info.flashId = id;
    info.flashMaker = ({ 0xef: "Winbond", 0xc8: "GigaDevice", 0x20: "XMC/Micron", 0x68: "Boya", 0x5e: "Zbit", 0x0b: "XTX", 0xc2: "Macronix", 0x1c: "EON" } as Record<number, string>)[maker] ?? `0x${maker.toString(16)}`;
    if (cap >= 0x12 && cap <= 0x1a) info.flashSize = 2 ** cap;
    await this.command(SPI_SET_PARAMS, u32(0, info.flashSize ?? 4 << 20, 64 << 10, 4 << 10, 256, 0xffff));
    return info;
  }

  /** Runs one SPI flash command through the ESP32 SPI0 user registers (esptool run_spiflash_command). */
  private async spiCommand(cmd: number, readBits: number): Promise<number> {
    const base = 0x3ff42000, USR = base + 0x1c, USR2 = base + 0x24, MISO_DLEN = base + 0x2c, W0 = base + 0x80, CMD = base;
    const usr = await this.readReg(USR), usr2 = await this.readReg(USR2);
    await this.writeReg(MISO_DLEN, readBits - 1);
    await this.writeReg(USR, (1 << 31) | (1 << 28));
    await this.writeReg(USR2, (7 << 28) | cmd);
    await this.writeReg(W0, 0);
    await this.writeReg(CMD, 1 << 18);
    for (let i = 0; i < 10 && (await this.readReg(CMD)) & (1 << 18); i++) await sleep(5);
    const value = await this.readReg(W0);
    await this.writeReg(USR, usr);
    await this.writeReg(USR2, usr2);
    return value & ((1 << readBits) - 1 || 0xffffffff);
  }

  async readFlash(offset: number, length: number, progress?: Progress): Promise<Uint8Array> {
    const out = new Uint8Array(length);
    for (let a = 0; a < length; a += 64) {
      const n = Math.min(64, length - a), r = await this.command(READ_FLASH_SLOW, u32(offset + a, n), 0, 2000);
      out.set(r.data.subarray(0, n), a);
      progress?.(a + n, length);
    }
    return out;
  }

  async md5(offset: number, length: number): Promise<string> {
    const r = await this.command(SPI_FLASH_MD5, u32(offset, length, 0, 0), 0, 8000 + length / 50);
    return r.data.length >= 32 ? new TextDecoder().decode(r.data.subarray(0, 32)) : [...r.data.subarray(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  async writeFlash(offset: number, image: Uint8Array, progress?: Progress) {
    if (offset % 0x1000) throw new Error("The flash offset must be a multiple of 4 KB");
    const blocks = Math.ceil(image.length / FLASH_BLOCK);
    await this.command(FLASH_BEGIN, u32(image.length, blocks, FLASH_BLOCK, offset), 0, 30_000 + image.length / 100);
    for (let i = 0; i < blocks; i++) {
      const block = new Uint8Array(FLASH_BLOCK).fill(0xff);
      block.set(image.subarray(i * FLASH_BLOCK, (i + 1) * FLASH_BLOCK));
      await this.command(FLASH_DATA, cat(u32(FLASH_BLOCK, i, 0, 0), block), checksum(block), 5000);
      progress?.(i + 1, blocks);
    }
  }
}
