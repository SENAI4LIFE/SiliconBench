import { ByteReader, HardwareFault, sleep, Timeout, type BytePort } from "./port.ts";
import type { Progress } from "./stk500.ts";

const VIEWER_BUILD = typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__;

const END = 0xc0, ESC = 0xdb, ESC_END = 0xdc, ESC_ESC = 0xdd;
const FLASH_BEGIN = 0x02, FLASH_DATA = 0x03, SYNC = 0x08, WRITE_REG = 0x09, READ_REG = 0x0a, SPI_SET_PARAMS = 0x0b, SPI_ATTACH = 0x0d, READ_FLASH_SLOW = 0x0e, SPI_FLASH_MD5 = 0x13, GET_SECURITY_INFO = 0x14;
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
    if (b === ESC) {
      const n = frame[++i];
      if (n !== ESC_END && n !== ESC_ESC) throw new Error("Invalid ESP32 SLIP escape");
      out.push(n === ESC_END ? END : ESC);
    }
    else out.push(b);
  }
  return Uint8Array.from(out);
}

export const checksum = (data: Uint8Array) => data.reduce((s, b) => s ^ b, 0xef);
const u32 = (...v: number[]) => { const b = new Uint8Array(v.length * 4), d = new DataView(b.buffer); v.forEach((x, i) => d.setUint32(i * 4, x >>> 0, true)); return b; };
const cat = (...parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

const CHIP_IDS: Record<number, string> = { 5: "ESP32-C3", 9: "ESP32-S3", 13: "ESP32-C6" };
const MAGIC_CHIPS: Record<number, string> = { 0x00f01d83: "ESP32", 0x000007c6: "ESP32-S2" };

class RomRefused extends HardwareFault {}
class RomLengthError extends Error {}

export interface EspInfo { chip: string; magic: number; mac: string; flashId?: number; flashSize?: number; flashMaker?: string }

export class EspRom {
  private readonly io: ByteReader;
  chip = "";
  private flashSize = 0;
  private protectedFlash = false;
  constructor(port: BytePort) { this.io = new ByteReader(port); }
  cancel() { this.io.cancelled = true; }

  async command(op: number, data: Uint8Array, check = 0, timeoutMs = 1000, expected = 0): Promise<{ value: number; data: Uint8Array }> {
    const head = new Uint8Array(8), d = new DataView(head.buffer);
    head[0] = 0; head[1] = op; d.setUint16(2, data.length, true); d.setUint32(4, check, true);
    await this.io.write(slipEncode(cat(head, data)));
    const end = Date.now() + timeoutMs;
    const delimiter = Uint8Array.of(END);
    const remaining = () => {
      const left = end - Date.now();
      if (left <= 0) throw new Timeout("The ESP32 boot ROM did not answer");
      return left;
    };
    await this.io.until(delimiter, remaining(), 512);
    for (;;) {
      const frame = slipDecode(await this.io.until(delimiter, remaining(), 512));
      if (frame.length < 8 || frame[0] !== 1) continue;
      const v = new DataView(frame.buffer, frame.byteOffset), size = v.getUint16(2, true);
      const body = frame.subarray(8);
      if (frame[1] !== op) {
        if (body[0] === 1 && body[1] === 5) throw new RomRefused("The boot ROM does not support this command", {});
        continue;
      }
      if (size !== body.length || body.length < 4) throw new RomLengthError("Invalid ESP32 ROM response length");
      const status = body.length >= expected + 4 ? expected : 0;
      if (body.length >= expected + 4 || body.length === 4) {
        if (body[status] !== 0) throw new RomRefused("The boot ROM refused command 0x{command} (error 0x{code})", { command: op.toString(16), code: body[status + 1].toString(16) });
      }
      if (body.length !== expected + 4) throw new RomLengthError("Invalid ESP32 ROM response length");
      return { value: v.getUint32(4, true), data: body.subarray(0, expected) };
    }
  }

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
    throw new Error("The ESP32 did not enter the boot ROM. Hold BOOT, press EN, then release BOOT and try without automatic reset.");
  }

  readReg(addr: number) { return this.command(READ_REG, u32(addr)).then((r) => r.value >>> 0); }
  writeReg(addr: number, value: number) { return this.command(WRITE_REG, u32(addr, value, 0xffffffff, 0)); }

  async identify(): Promise<EspInfo> {
    let magic = 0;
    this.flashSize = 0;
    try {
      const { data } = await this.command(GET_SECURITY_INFO, new Uint8Array(0), 0, 500, 20);
      this.chip = CHIP_IDS[new DataView(data.buffer, data.byteOffset).getUint32(12, true)] ?? "";
    } catch (e) {
      if (!(e instanceof Timeout || e instanceof RomRefused || e instanceof RomLengthError)) throw e;
      await this.io.drain(100);
      magic = await this.readReg(CHIP_MAGIC);
      this.chip = MAGIC_CHIPS[magic] ?? "";
    }
    const info: EspInfo = { chip: this.chip, magic, mac: "" };
    if (this.chip !== "ESP32") return info;
    const efuse = 0x3ff5a000;
    const w1 = await this.readReg(efuse + 4), w2 = await this.readReg(efuse + 8);
    if (!VIEWER_BUILD) {
      const cryptCount = ((await this.readReg(efuse)) >>> 20) & 0x7f;
      const secureBoot = (await this.readReg(efuse + 0x18)) & 0x30;
      const encrypted = cryptCount.toString(2).replaceAll("0", "").length % 2 !== 0;
      this.protectedFlash = encrypted || secureBoot !== 0;
    }
    const mac = [(w2 >> 8) & 0xff, w2 & 0xff, (w1 >> 24) & 0xff, (w1 >> 16) & 0xff, (w1 >> 8) & 0xff, w1 & 0xff];
    info.mac = mac.map((b) => b.toString(16).padStart(2, "0")).join(":");
    await this.command(SPI_ATTACH, new Uint8Array(8));
    const id = await this.flashId();
    if (id === 0 || id === 0xffffff) throw new Error("The SPI flash did not return a JEDEC ID");
    const maker = id & 0xff, cap = (id >> 16) & 0xff;
    info.flashId = id;
    info.flashMaker = ({ 0xef: "Winbond", 0xc8: "GigaDevice", 0x20: "XMC/Micron", 0x68: "Boya", 0x5e: "Zbit", 0x0b: "XTX", 0xc2: "Macronix", 0x1c: "EON" } as Record<number, string>)[maker] ?? `0x${maker.toString(16)}`;
    if (cap >= 0x12 && cap <= 0x18) {
      this.flashSize = info.flashSize = 2 ** cap;
      await this.command(SPI_SET_PARAMS, u32(0, this.flashSize, 64 << 10, 4 << 10, 256, 0xffff));
    }
    return info;
  }

  private async flashId(): Promise<number> {
    const cmd = 0x3ff42000, usr = cmd + 0x1c, usr2 = cmd + 0x24;
    const misoLength = cmd + 0x2c, w0 = cmd + 0x80, start = 1 << 18;
    const saved: [number, number][] = [];
    for (const reg of [usr, usr2, misoLength]) saved.push([reg, await this.readReg(reg)]);
    try {
      await this.writeReg(misoLength, 23);
      await this.writeReg(usr, (1 << 31) | (1 << 28));
      await this.writeReg(usr2, (7 << 28) | 0x9f);
      await this.writeReg(w0, 0);
      await this.writeReg(cmd, start);
      for (let i = 0; i < 10; i++) {
        if (((await this.readReg(cmd)) & start) === 0) return (await this.readReg(w0)) & 0xffffff;
        await sleep(5);
      }
      throw new Timeout("The SPI flash ID command did not finish");
    } finally {
      for (const [reg, value] of saved) await this.writeReg(reg, value);
    }
  }

  private checkRange(offset: number, length: number) {
    if (!this.flashSize) throw new Error("The ESP32 flash capacity is unknown");
    if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length <= 0 || offset + length > this.flashSize) {
      throw new Error("The range is outside the detected ESP32 flash");
    }
  }

  async readFlash(offset: number, length: number, progress?: Progress): Promise<Uint8Array> {
    this.checkRange(offset, length);
    const out = new Uint8Array(length);
    for (let a = 0; a < length; a += 64) {
      const n = Math.min(64, length - a), r = await this.command(READ_FLASH_SLOW, u32(offset + a, n), 0, 2000, 64);
      out.set(r.data.subarray(0, n), a);
      progress?.(a + n, length);
    }
    return out;
  }

  async md5(offset: number, length: number): Promise<string> {
    if (VIEWER_BUILD) throw new Error("This operation requires the editor");
    this.checkRange(offset, length);
    const r = await this.command(SPI_FLASH_MD5, u32(offset, length, 0, 0), 0, Math.max(3000, length * 0.008), 32);
    const hash = new TextDecoder().decode(r.data).toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(hash)) throw new Error("The ESP32 ROM returned an invalid MD5");
    return hash;
  }

  async writeFlash(offset: number, image: Uint8Array, progress?: Progress) {
    if (VIEWER_BUILD) throw new Error("This operation requires the editor");
    if (this.protectedFlash) throw new Error("ESP32 flash writes are disabled for encrypted or secure-boot devices");
    if (offset % 0x1000) throw new Error("The flash offset must be a multiple of 4 KB");
    this.checkRange(offset, Math.ceil(image.length / 4096) * 4096);
    const blocks = Math.ceil(image.length / FLASH_BLOCK);
    await this.command(FLASH_BEGIN, u32(image.length, blocks, FLASH_BLOCK, offset), 0, Math.max(3000, image.length * 0.03));
    for (let i = 0; i < blocks; i++) {
      const block = new Uint8Array(FLASH_BLOCK).fill(0xff);
      block.set(image.subarray(i * FLASH_BLOCK, (i + 1) * FLASH_BLOCK));
      await this.command(FLASH_DATA, cat(u32(FLASH_BLOCK, i, 0, 0), block), checksum(block), 5000);
      progress?.(i + 1, blocks);
    }
  }
}
