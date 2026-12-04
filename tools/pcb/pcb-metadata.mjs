// Usage: node tools/pcb/pcb-metadata.mjs
// Rebuilds src/circuit/pcb-metadata.ts from the generated board modules in src/circuit/pcb/.
// The metadata keeps outlines, parts, holes and header pads so boards list and place without
// loading copper; the full module replaces it when a board is drawn.
import { readdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '../../src/circuit/pcb');
const out = {};
for (const file of readdirSync(dir).filter(f => f.endsWith('.ts') && f !== 'types.ts').sort()) {
  const { pcb } = await import(pathToFileURL(join(dir, file)).href);
  const ids = Object.keys(pcb.pinPads), pads = ids.map(id => pcb.pads[pcb.pinPads[id]]);
  out[file.slice(0, -3)] = {
    ...pcb,
    tracks: { top: [], bottom: [], inner: {} }, fills: { top: [], bottom: [], inner: {} },
    vias: [], viaDrills: [], padShapes: {}, silk: { top: '', bottom: '' }, texts: [],
    pads, pinPads: Object.fromEntries(ids.map((id, i) => [id, i]))
  };
}
const text = `import type { BoardPcb } from "./pcb/types.ts";\n\n/** Header and component metadata; copper geometry is loaded only for placed boards. */\nexport const PCB_METADATA: Record<string, BoardPcb> = ${JSON.stringify(out)};\n`;
writeFileSync(join(dir, '../pcb-metadata.ts'), text);
console.log(`pcb-metadata.ts: ${Object.keys(out).join(', ')}; ${Buffer.byteLength(text)} bytes`);
