import { ByteReader, Timeout, type BytePort } from "./port.ts";
import type { Progress } from "./stk500.ts";

// STM32 USART bootloader protocol, ST application note AN3155 (8 data bits, even parity).
const ACK = 0x79, NACK = 0x1f;
const GET = 0x00, GET_ID = 0x02, READ = 0x11, GO = 0x21, WRITE = 0x31, ERASE = 0x43, EXT_ERASE = 0x44;
export const STM32_FLASH = 0x08000000;
export const PRODUCTS: Record<number, string> = { 0x410: "STM32F10xxx medium density (F103C8/CB)", 0x412: "STM32F10xxx low density", 0x414: "STM32F10xxx high density", 0x420: "STM32F100 medium density", 0x430: "STM32F10xxx XL density", 0x418: "STM32F105/107" };

export interface StmInfo { version: string; commands: number[]; pid: number; product: string }

export class Stm32Boot {
  private readonly io: ByteReader;
  private commands: number[] = [];
  constructor(port: BytePort) { this.io = new ByteReader(port); }
  cancel() { this.io.cancelled = true; }

  private async ack(timeoutMs = 1000) {
    const b = (await this.io.exact(1, timeoutMs))[0];
    if (b === NACK) throw new Error("The bootloader answered NACK");
    if (b !== ACK) throw new Error(`Unexpected bootloader reply 0x${b.toString(16)}`);
  }

  private async cmd(c: number) { await this.io.write([c, c ^ 0xff]); await this.ack(); }

  async init() {
    await this.io.drain(50);
    await this.io.write([0x7f]);
    try { await this.ack(1000); }
    catch (e) {
      if (e instanceof Timeout) throw new Error("No STM32 bootloader on this port. Set BOOT0 to 1, press RESET, and connect the adapter's TX to PA10 and RX to PA9.");
      if (String((e as Error).message).includes("NACK")) return;
      throw e;
    }
  }

  async identify(): Promise<StmInfo> {
    await this.cmd(GET);
    const n = (await this.io.exact(1, 500))[0], body = await this.io.exact(n + 1, 500);
    await this.ack();
    this.commands = [...body.subarray(1)];
    await this.cmd(GET_ID);
    const m = (await this.io.exact(1, 500))[0], id = await this.io.exact(m + 1, 500);
    await this.ack();
    const pid = (id[0] << 8) | id[1];
    return { version: `${body[0] >> 4}.${body[0] & 15}`, commands: this.commands, pid, product: PRODUCTS[pid] ?? `0x${pid.toString(16)}` };
  }

  private async address(a: number) {
    const b = [(a >>> 24) & 255, (a >>> 16) & 255, (a >>> 8) & 255, a & 255];
    await this.io.write([...b, b.reduce((x, y) => x ^ y, 0)]);
    await this.ack();
  }

  async read(start: number, length: number, progress?: Progress): Promise<Uint8Array> {
    const out = new Uint8Array(length);
    for (let a = 0; a < length; a += 256) {
      const n = Math.min(256, length - a);
      try { await this.cmd(READ); }
      catch (e) { if (String((e as Error).message).includes("NACK")) throw new Error("Read refused: the chip has readout protection enabled (RDP level 1)."); throw e; }
      await this.address(start + a);
      await this.io.write([n - 1, (n - 1) ^ 0xff]);
      await this.ack();
      out.set(await this.io.exact(n, 1000), a);
      progress?.(a + n, length);
    }
    return out;
  }

  async eraseAll() {
    if (this.commands.includes(EXT_ERASE)) { await this.cmd(EXT_ERASE); await this.io.write([0xff, 0xff, 0x00]); }
    else { await this.cmd(ERASE); await this.io.write([0xff, 0x00]); }
    await this.ack(40_000);
  }

  async write(start: number, data: Uint8Array, progress?: Progress) {
    for (let a = 0; a < data.length; a += 256) {
      const chunk = new Uint8Array(Math.ceil(Math.min(256, data.length - a) / 4) * 4).fill(0xff);
      chunk.set(data.subarray(a, a + 256));
      await this.cmd(WRITE);
      await this.address(start + a);
      const n = chunk.length - 1;
      await this.io.write([n, ...chunk, chunk.reduce((x, y) => x ^ y, n)]);
      await this.ack(2000);
      progress?.(a + chunk.length, data.length);
    }
  }

  async go(a = STM32_FLASH) { await this.cmd(GO); await this.address(a); }
}
