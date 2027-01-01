const E10_TAG = 0x9957e304;
const MAGIC0 = 0x0a324655, MAGIC1 = 0x9e5d5157, MAGIC_END = 0x0ab16f30, FLAG_FAMILY = 0x2000, PAYLOAD = 256, BLOCK = 512;
export const FAMILIES: Record<string, number> = { "RP2040": 0xe48bff56, "RP2350 Arm Secure": 0xe48bff59, "RP2350 RISC-V": 0xe48bff5a, "RP2350 Arm Non-secure": 0xe48bff5b, "RP2xxx absolute": 0xe48bff57, "RP2xxx data": 0xe48bff58 };
export const FLASH_BASE = 0x10000000;

export function familyName(id: number): string { return Object.entries(FAMILIES).find(([, v]) => v === id)?.[0] ?? `0x${id.toString(16)}`; }

export function encodeUf2(bin: Uint8Array, family: number, base = FLASH_BASE): Uint8Array {
  const end = FLASH_BASE + ((family === FAMILIES.RP2040 ? 2 : 16) << 20);
  if (!bin.length || !Number.isInteger(base) || base % PAYLOAD || base < FLASH_BASE || base + bin.length > end) throw new Error("Invalid UF2 flash image range");
  const blocks = Math.ceil(bin.length / PAYLOAD), out = new Uint8Array(blocks * BLOCK), d = new DataView(out.buffer);
  for (let i = 0; i < blocks; i++) {
    const o = i * BLOCK;
    d.setUint32(o, MAGIC0, true); d.setUint32(o + 4, MAGIC1, true); d.setUint32(o + 8, FLAG_FAMILY, true);
    d.setUint32(o + 12, base + i * PAYLOAD, true); d.setUint32(o + 16, PAYLOAD, true); d.setUint32(o + 20, i, true);
    d.setUint32(o + 24, blocks, true); d.setUint32(o + 28, family, true);
    out.fill(0xff, o + 32, o + 32 + PAYLOAD);
    out.set(bin.subarray(i * PAYLOAD, (i + 1) * PAYLOAD), o + 32);
    d.setUint32(o + BLOCK - 4, MAGIC_END, true);
  }
  return out;
}

export interface Uf2Summary {
  blocks: number;
  bytes: number;
  families: string[];
  start: number;
  end: number;
  workaround: boolean;
}

export function inspectUf2(data: Uint8Array, target?: number): Uf2Summary {
  if (!data.length || data.length % BLOCK) throw new Error("A UF2 file is a whole number of 512-byte blocks");
  const d = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const groups = new Map<number, { count: number; blocks: Set<number>; addresses: Set<number> }>();
  let start = Infinity, end = 0, bytes = 0, workaround = false;
  for (let o = 0; o < data.length; o += BLOCK) {
    const word = (offset: number) => d.getUint32(o + offset, true);
    if (word(0) !== MAGIC0 || word(4) !== MAGIC1 || word(BLOCK - 4) !== MAGIC_END) throw new Error("Invalid UF2 block magic");
    const flags = word(8), addr = word(12), size = word(16), index = word(20), count = word(24), family = word(28);
    if (size > 476 || count === 0 || index >= count) throw new Error("Invalid UF2 block length or numbering");
    if (flags & 1) continue;
    if (!(flags & FLAG_FAMILY) || (flags & ~0xe000) || size !== PAYLOAD || addr % PAYLOAD) {
      throw new Error("Raspberry Pi UF2 blocks need a family ID and an aligned 256-byte payload");
    }
    const absolute = family === FAMILIES["RP2xxx absolute"];
    if (o === 0 && absolute && addr >= FLASH_BASE && addr < FLASH_BASE + (16 << 20) &&
        index === 0 && count === 2 && (!(flags & 0x8000) || word(32 + PAYLOAD) === E10_TAG) &&
        data.subarray(o + 32, o + 32 + PAYLOAD).every((b) => b === 0xef)) {
      workaround = true;
      continue;
    }
    const rp2040 = family === FAMILIES.RP2040;
    const rp2350 = [FAMILIES["RP2350 Arm Secure"], FAMILIES["RP2350 Arm Non-secure"], FAMILIES["RP2350 RISC-V"]].includes(family);
    const neutral = absolute || family === FAMILIES["RP2xxx data"];
    if ((!rp2040 && !rp2350 && !neutral) || (target === FAMILIES.RP2040 && !rp2040) ||
        (target !== undefined && target !== FAMILIES.RP2040 && rp2040)) throw new Error("UF2 family does not match the selected Raspberry Pi target");
    const flashEnd = FLASH_BASE + ((target === undefined ? 16 : rp2040 ? 2 : 4) << 20);
    const ramEnd = rp2040 ? 0x20042000 : 0x20082000;
    if (!(addr >= FLASH_BASE && addr < flashEnd) && !(addr >= 0x20000000 && addr < ramEnd) &&
        !(!rp2040 && addr >= 0x15000000 && addr < 0x15004000)) throw new Error("UF2 address is outside Raspberry Pi flash or RAM");
    const group = groups.get(family) ?? { count, blocks: new Set<number>(), addresses: new Set<number>() };
    if (group.count !== count || group.blocks.has(index) || group.addresses.has(addr)) throw new Error("UF2 has duplicate or inconsistent blocks");
    group.blocks.add(index);
    group.addresses.add(addr);
    groups.set(family, group);
    start = Math.min(start, addr);
    end = Math.max(end, addr + size);
    bytes += size;
  }
  if (!groups.size || [...groups.values()].some((g) => g.blocks.size !== g.count)) throw new Error("UF2 is missing programming blocks");
  if (workaround && (target === FAMILIES.RP2040 || groups.has(FAMILIES.RP2040))) throw new Error("The RP2350 E10 block cannot be used with RP2040");
  return { blocks: data.length / BLOCK, bytes, families: [...groups.keys()].map(familyName), start, end, workaround };
}

/** Intel HEX with the flash blocks of an RP2040 UF2 file. Erased blocks are left out. */
export function uf2ToHex(data: Uint8Array): string {
  if (inspectUf2(data, FAMILIES.RP2040).end > 0x20000000) throw new Error("This UF2 file runs from RAM; the circuit runs programs from flash");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength), lines: string[] = [];
  const record = (address: number, type: number, bytes: Uint8Array) => {
    const head = Uint8Array.of(bytes.length, address >> 8 & 0xff, address & 0xff, type), body = [...head, ...bytes];
    lines.push(":" + [...body, -body.reduce((sum, byte) => sum + byte, 0) & 0xff].map(byte => byte.toString(16).padStart(2, "0")).join("").toUpperCase());
  };
  let upper = -1;
  for (let block = 0; block < data.length; block += BLOCK) {
    const address = view.getUint32(block + 12, true), payload = data.subarray(block + 32, block + 32 + PAYLOAD);
    if (view.getUint32(block + 8, true) & 1 || payload.every(byte => byte === 0xff)) continue;
    if (address >>> 16 !== upper) { upper = address >>> 16; record(0, 4, Uint8Array.of(upper >> 8, upper & 0xff)); }
    for (let i = 0; i < PAYLOAD; i += 32) record(address + i & 0xffff, 0, payload.subarray(i, i + 32));
  }
  record(0, 1, new Uint8Array());
  return lines.join("\n") + "\n";
}

export function parseInfoUf2(text: string): Record<string, string> {
  const entries: [string, string][] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const kv = /^([^:]+):\s*(.*)$/.exec(line.trim());
    entries.push(kv ? [kv[1].trim(), kv[2].trim()] : [line.trim(), ""]);
  }
  return Object.fromEntries(entries);
}
