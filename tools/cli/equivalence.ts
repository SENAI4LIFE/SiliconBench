import { readFileSync } from "node:fs";
import { compile } from "../../src/core/netlist.ts";

const [netlistFile, vcdFile, mapFile] = process.argv.slice(2);
if (!mapFile) {
  console.log("usage: node tools/cli/equivalence.ts netlist.v simulation.vcd map.json");
  console.log('map.json: {"period_fs": 20000000, "inputs": {"sw": "SW"}, "outputs": {"ledr": "LEDR"}, "top": "optional"}');
  process.exit(2);
}
const map = JSON.parse(readFileSync(mapFile, "utf8")) as { period_fs: number; inputs: Record<string, string>; outputs: Record<string, string>; top?: string };
const sim = compile(readFileSync(netlistFile, "utf8"), map.top ? { top: map.top } : {});
const ids: Record<string, string> = {}, events: [number, string, string][] = [];
const UNITS: Record<string, number> = { s: 1e15, ms: 1e12, us: 1e9, ns: 1e6, ps: 1e3, fs: 1 };
const text = readFileSync(vcdFile, "utf8");
const scale = /\$timescale\s+(1|10|100)\s*(s|ms|us|ns|ps|fs)\s+\$end/.exec(text);
const fsPerTick = scale ? Number(scale[1]) * UNITS[scale[2]] : 1;
let time = 0;
for (const line of text.split(/\r?\n/)) {
  const p = line.trim().split(/\s+/);
  if (p[0] === "$var") ids[p[3]] = p[4].split("[")[0];
  else if (p[0]?.[0] === "#") time = Number(p[0].slice(1)) * fsPerTick;
  else if (p[0]?.[0] === "b" && ids[p[1]]) events.push([time / map.period_fs, ids[p[1]], p[0].slice(1)]);
  else if (/^[01]\S+$/.test(p[0] ?? "") && ids[p[0].slice(1)]) events.push([time / map.period_fs, ids[p[0].slice(1)], p[0][0]]);
}
const width: Record<string, number> = {};
sim.ports.forEach((p) => { width[p.name] = p.width; });
const expected: Record<string, string> = {};
let k = 0, comparisons = 0, errors = 0;
let first: object | null = null;
const end = events.length ? events[events.length - 1][0] : 0;
for (let t = 0; t <= Math.floor(end); t++) {
  while (k < events.length && events[k][0] <= t + 0.5) {
    const [, s, v] = events[k++];
    if (map.inputs[s]) sim.write(map.inputs[s], BigInt("0b" + v.replace(/[xz]/gi, "0")));
    if (map.outputs[s]) expected[s] = v.padStart(width[map.outputs[s]], "0");
  }
  sim.step(1);
  for (const s in expected) {
    comparisons++;
    const got = sim.read(map.outputs[s]).toString(2).padStart(width[map.outputs[s]], "0");
    if (got !== expected[s]) { errors++; first ??= { cycle: t, signal: s, got, expected: expected[s] }; }
  }
}
console.log(`${comparisons} comparisons, ${errors} differences`);
if (first) console.log("first difference:", JSON.stringify(first));
process.exit(errors || !comparisons ? 1 : 0);
