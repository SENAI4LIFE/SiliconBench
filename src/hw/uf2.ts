// UF2 format (github.com/microsoft/uf2) with the Raspberry Pi family IDs from the RP2040 and RP2350 datasheets.
const MAGIC0 = 0x0a324655, MAGIC1 = 0x9e5d5157, MAGIC_END = 0x0ab16f30, FLAG_FAMILY = 0x2000, PAYLOAD = 256, BLOCK = 512;
export const FAMILIES: Record<string, number> = { "RP2040": 0xe48bff56, "RP2350 Arm Secure": 0xe48bff59, "RP2350 RISC-V": 0xe48bff5a, "RP2xxx absolute": 0xe48bff57, "RP2xxx data": 0xe48bff58 };
export const FLASH_BASE = 0x10000000;

export function familyName(id: number): string { return Object.entries(FAMILIES).find(([, v]) => v === id)?.[0] ?? `0x${id.toString(16)}`; }

export function encodeUf2(bin: Uint8Array, family: number, base = FLASH_BASE): Uint8Array {
  const blocks = Math.max(1, Math.ceil(bin.length / PAYLOAD)), out = new Uint8Array(blocks * BLOCK), d = new DataView(out.buffer);
  for (let i = 0; i < blocks; i++) {
    const o = i * BLOCK;
    d.setUint32(o, MAGIC0, true); d.setUint32(o + 4, MAGIC1, true); d.setUint32(o + 8, FLAG_FAMILY, true);
    d.setUint32(o + 12, base + i * PAYLOAD, true); d.setUint32(o + 16, PAYLOAD, true); d.setUint32(o + 20, i, true);
    d.setUint32(o + 24, blocks, true); d.setUint32(o + 28, family, true);
    out.set(bin.subarray(i * PAYLOAD, (i + 1) * PAYLOAD), o + 32);
    d.setUint32(o + BLOCK - 4, MAGIC_END, true);
  }
  return out;
}

export interface Uf2Summary { blocks: number; bytes: number; families: string[]; start: number; end: number }

export function inspectUf2(data: Uint8Array): Uf2Summary {
  if (!data.length || data.length % BLOCK) throw new Error("A UF2 file is a whole number of 512-byte blocks");
  const d = new DataView(data.buffer, data.byteOffset, data.byteLength), families = new Set<string>();
  let start = Infinity, end = 0, bytes = 0;
  for (let o = 0; o < data.length; o += BLOCK) {
    if (d.getUint32(o, true) !== MAGIC0 || d.getUint32(o + 4, true) !== MAGIC1 || d.getUint32(o + BLOCK - 4, true) !== MAGIC_END) throw new Error(`Block ${o / BLOCK} is not a UF2 block`);
    const flags = d.getUint32(o + 8, true), addr = d.getUint32(o + 12, true), size = d.getUint32(o + 16, true);
    if (size > 476) throw new Error(`Block ${o / BLOCK} has a bad payload size`);
    if (flags & 1) continue;
    if (flags & FLAG_FAMILY) families.add(familyName(d.getUint32(o + 28, true)));
    start = Math.min(start, addr); end = Math.max(end, addr + size); bytes += size;
  }
  return { blocks: data.length / BLOCK, bytes, families: [...families], start: Number.isFinite(start) ? start : 0, end };
}

/** Parses INFO_UF2.TXT from the BOOTSEL drive. */
export function parseInfoUf2(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) { const m = /^([^:]+):\s*(.*)$/.exec(line.trim()); if (m) out[m[1].trim()] = m[2].trim(); else if (line.trim()) out[line.trim()] = ""; }
  return out;
}
