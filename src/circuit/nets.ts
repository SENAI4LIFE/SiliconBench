import { partDef, type PartDef } from "./catalog.ts";
import { contactPairs } from "./parts/electrical.ts";
import { pinKey, pinWorld, splitKey, type CircuitDoc, type Joint } from "./model.ts";

class UnionFind {
  private readonly up = new Map<string, string>();
  find(a: string): string {
    let r = a;
    for (let n = this.up.get(r); n !== undefined && n !== r; n = this.up.get(r)) r = n;
    for (let c = a; c !== r;) { const n = this.up.get(c)!; this.up.set(c, r); c = n; }
    if (!this.up.has(r)) this.up.set(r, r);
    return r;
  }
  join(a: string, b: string) { const x = this.find(a), y = this.find(b); if (x !== y) this.up.set(x, y); }
}

export interface Nets {
  /** Net id of each pin key. */
  net: (key: string) => string;
  /** Pin keys of each part that sit on a hole, with that hole's key. */
  seated: Map<string, string>;
  /** Holes with parts in them that still need soldering. */
  unsoldered: string[];
  joints: Map<string, Joint>;
  defs: Map<string, PartDef>;
}

/** Builds the electrical nets: board strips, wires, parts seated in holes and solder joints. */
export function buildNets(doc: CircuitDoc, extra: PartDef[] = []): Nets {
  const uf = new UnionFind();
  const defs = new Map<string, PartDef>();
  for (const p of doc.parts) { const d = partDef(p.type, [...(doc.customParts ?? []), ...extra]); if (d) defs.set(p.id, d); }
  const joints = new Map(doc.joints.map((j) => [j.at, j]));
  const lifted = (k: string) => doc.damage?.[k]?.kind === "pad";
  const holes = new Map<string, string>();
  for (const p of doc.parts) {
    const d = defs.get(p.id);
    if (!d || (d.role !== "breadboard" && d.role !== "perfboard")) continue;
    for (const pin of d.pins) { const [x, y] = pinWorld(d, p, pin); holes.set(`${x.toFixed(5)},${y.toFixed(5)}`, pinKey(p.id, pin.id)); }
  }
  for (const p of doc.parts) {
    const d = defs.get(p.id);
    if (!d) continue;
    for (const [a, b] of contactPairs(d, p)) uf.join(pinKey(p.id, a), pinKey(p.id, b));
    for (const group of d.groups ?? []) { const g = group.filter(pin => !lifted(pinKey(p.id, pin))); for (let i = 1; i < g.length; i++) uf.join(pinKey(p.id, g[0]), pinKey(p.id, g[i])); }
    if (d.role === "jumper" && (p.props?.state ?? "closed") === "closed") uf.join(pinKey(p.id, "1"), pinKey(p.id, "2"));
    if (d.role === "button" && p.pressed) uf.join(pinKey(p.id, "1"), pinKey(p.id, "3"));
    if (d.role === "switch") uf.join(pinKey(p.id, "C"), pinKey(p.id, p.pos === 1 ? "2" : "1"));
  }
  const seated = new Map<string, string>(), unsoldered: string[] = [];
  for (const p of doc.parts) {
    const d = defs.get(p.id);
    if (!d || d.role === "breadboard" || d.role === "perfboard") continue;
    for (const pin of d.pins) {
      const [x, y] = pinWorld(d, p, pin);
      const key = pinKey(p.id, pin.id);
      const hole = Object.hasOwn(doc.legacySeating ?? {}, key) ? doc.legacySeating![key] : holes.get(`${x.toFixed(5)},${y.toFixed(5)}`);
      if (!hole) continue;
      seated.set(key, hole);
      if (lifted(hole)) continue;
      const host = defs.get(splitKey(hole)[0]);
      if (!host?.solder) { uf.join(key, hole); continue; }
      const j = joints.get(hole);
      if (!j) unsoldered.push(hole);
      else if (j.quality !== "cold") uf.join(key, hole);
    }
  }
  for (const j of doc.joints) if (j.quality === "bridge" && j.bridge && !lifted(j.at) && !lifted(j.bridge)) uf.join(j.at, j.bridge);
  for (const w of doc.wires) {
    const [part] = splitKey(w.a);
    const at = (k: string) => { const host = defs.get(splitKey(k)[0]); if (host?.solder && !joints.has(k) && !unsoldered.includes(k)) unsoldered.push(k); return host?.solder && (joints.get(k)?.quality ?? "cold") === "cold" ? null : k; };
    const a = lifted(w.a) ? null : at(w.a), b = lifted(w.b) ? null : at(w.b);
    if (a && b && part) uf.join(a, b);
  }
  return { net: (k) => uf.find(k), seated, unsoldered, joints, defs };
}
