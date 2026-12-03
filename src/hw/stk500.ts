import { ByteReader, HardwareFault, sleep, type BytePort } from "./port.ts";

const OK = 0x10, INSYNC = 0x14, EOP = 0x20;
const GET_SYNC = 0x30, GET_PARAMETER = 0x41, SET_DEVICE = 0x42, ENTER = 0x50, LEAVE = 0x51, LOAD_ADDRESS = 0x55, PROG_PAGE = 0x64, READ_PAGE = 0x74, READ_SIGN = 0x75;
export const ATMEGA328P_SIGNATURE = "1e950f";
export const PAGE = 128;

export interface AvrBoardInfo { signature: string; chip: string; bootloader: string; appLimit: number }
export type Progress = (done: number, total: number) => void;

export class Stk500 {
  private readonly io: ByteReader;
  constructor(port: BytePort) { this.io = new ByteReader(port); }
  cancel() { this.io.cancelled = true; }

  private async command(bytes: number[], reply = 0, timeoutMs = 500): Promise<Uint8Array> {
    await this.io.write([...bytes, EOP]);
    const head = await this.io.exact(1, timeoutMs);
    if (head[0] !== INSYNC) throw new HardwareFault("The bootloader is out of sync (0x{byte})", { byte: head[0].toString(16) });
    const data = await this.io.exact(reply + 1, timeoutMs);
    if (data[reply] !== OK) throw new Error("The bootloader rejected the command");
    return data.subarray(0, reply);
  }

  async reset() {
    await this.io.port.signals({ dtr: false, rts: false });
    await sleep(250);
    await this.io.port.signals({ dtr: true, rts: true });
    await sleep(50);
    await this.io.drain(50);
  }

  async sync(attempts = 10) {
    for (let i = 0; i < attempts; i++) {
      try { await this.command([GET_SYNC], 0, 200); await this.io.drain(20); return; }
      catch { await this.io.drain(30); }
    }
    throw new Error("No reply from the bootloader. Check the port, the board type and the baud rate (UNO and new Nano 115200, old Nano 57600).");
  }

  async identify(): Promise<AvrBoardInfo> {
    const sig = [...await this.command([READ_SIGN], 3)].map((b) => b.toString(16).padStart(2, "0")).join("");
    if (sig !== ATMEGA328P_SIGNATURE) throw new HardwareFault("Expected an ATmega328P signature; received {signature}", { signature: sig });
    const major = (await this.command([GET_PARAMETER, 0x81], 1))[0];
    const minor = (await this.command([GET_PARAMETER, 0x82], 1))[0];
    return { signature: sig, chip: "ATmega328P", bootloader: major + "." + minor, appLimit: 0x7800 };
  }

  async leave() { await this.command([LEAVE]); }

  private async begin() {
    const params = [0x86, 0, 0, 1, 1, 1, 1, 3, 0xff, 0xff, 0xff, 0xff, 0, PAGE, 4, 0, 0, 0, 0x80, 0];
    await this.command([SET_DEVICE, ...params]);
    await this.command([ENTER]);
  }

  private load(byteAddress: number) { const w = byteAddress >> 1; return this.command([LOAD_ADDRESS, w & 0xff, (w >> 8) & 0xff]); }

  async read(start: number, length: number, progress?: Progress): Promise<Uint8Array> {
    if (!Number.isInteger(start) || start < 0 || start % 2 || !Number.isInteger(length) || length <= 0 || start + length > 0x8000) throw new Error("Invalid ATmega328P flash range");
    await this.begin();
    const out = new Uint8Array(length);
    for (let a = 0; a < length; a += PAGE) {
      const n = Math.min(PAGE, length - a);
      await this.load(start + a);
      out.set(await this.command([READ_PAGE, 0, n, 0x46], n, 1000), a);
      progress?.(a + n, length);
    }
    await this.command([LEAVE]);
    return out;
  }

  async write(image: Uint8Array, limit: number, progress?: Progress) {
    const used = usedLength(image);
    if (!used) throw new Error("The AVR image has no program bytes");
    if (used > limit) throw new HardwareFault("The sketch uses {size} bytes; this bootloader accepts at most {limit}.", { size: used, limit });
    const end = Math.ceil(used / PAGE) * PAGE;
    const padded = new Uint8Array(end).fill(0xff);
    padded.set(image.subarray(0, end));
    await this.begin();
    for (let a = 0; a < end; a += PAGE) {
      const page = padded.subarray(a, a + PAGE);
      await this.load(a);
      await this.command([PROG_PAGE, 0, PAGE, 0x46, ...page], 0, 2000);
      progress?.(a + PAGE, end * 2);
    }
    for (let a = 0; a < end; a += PAGE) {
      await this.load(a);
      const back = await this.command([READ_PAGE, 0, PAGE, 0x46], PAGE, 1000);
      for (let i = 0; i < PAGE; i++) if (back[i] !== padded[a + i]) throw new HardwareFault("Verification failed at 0x{address}", { address: (a + i).toString(16) });
      progress?.(end + a + PAGE, end * 2);
    }
    await this.command([LEAVE]);
    return used;
  }
}

export function usedLength(image: Uint8Array): number {
  let n = image.length;
  while (n > 0 && image[n - 1] === 0xff) n--;
  return n;
}

const VECTORS = ["RESET", "INT0", "INT1", "PCINT0", "PCINT1", "PCINT2", "WDT", "TIMER2_COMPA", "TIMER2_COMPB", "TIMER2_OVF", "TIMER1_CAPT", "TIMER1_COMPA", "TIMER1_COMPB", "TIMER1_OVF", "TIMER0_COMPA", "TIMER0_COMPB", "TIMER0_OVF", "SPI_STC", "USART_RX", "USART_UDRE", "USART_TX", "ADC", "EE_READY", "ANALOG_COMP", "TWI", "SPM_READY"];

/** The ATmega328P interrupt vector table (datasheet table 12-6), decoded from JMP and RJMP words. */
export function vectorTable(flash: Uint8Array): { name: string; address: number; text: string }[] {
  const word = (a: number) => flash[a] | (flash[a + 1] << 8);
  return VECTORS.map((name, i) => {
    const a = i * 4, w = word(a);
    let text = `.word 0x${w.toString(16).padStart(4, "0")}`;
    if ((w & 0xfe0e) === 0x940c) { const k = (((w & 0x01f0) >> 3) | (w & 1)) * 65536 + word(a + 2); text = `jmp 0x${(k * 2).toString(16).padStart(4, "0")}`; }
    else if ((w & 0xf000) === 0xc000) { let k = w & 0x0fff; if (k & 0x800) k -= 0x1000; text = `rjmp 0x${((a + 2 + k * 2) & 0xffff).toString(16).padStart(4, "0")}`; }
    else if (w === 0xffff) text = "erased";
    return { name, address: a, text };
  });
}

export function toIntelHex(data: Uint8Array, length = usedLength(data)): string {
  const lines: string[] = [];
  for (let a = 0; a < length; a += 16) {
    const chunk = data.subarray(a, Math.min(a + 16, length)), rec = [chunk.length, (a >> 8) & 0xff, a & 0xff, 0, ...chunk];
    const sum = (0x100 - (rec.reduce((s, b) => s + b, 0) & 0xff)) & 0xff;
    lines.push(":" + [...rec, sum].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase());
  }
  lines.push(":00000001FF");
  return lines.join("\n") + "\n";
}

export function hexDump(data: Uint8Array, base = 0, max = 4096): string {
  const rows: string[] = [];
  for (let a = 0; a < Math.min(data.length, max); a += 16) {
    const row = data.subarray(a, a + 16);
    rows.push(`${(base + a).toString(16).padStart(6, "0")}  ${[...row].map((b) => b.toString(16).padStart(2, "0")).join(" ").padEnd(47)}  ${[...row].map((b) => b >= 32 && b < 127 ? String.fromCharCode(b) : ".").join("")}`);
  }
  if (data.length > max) rows.push("…");
  return rows.join("\n");
}
