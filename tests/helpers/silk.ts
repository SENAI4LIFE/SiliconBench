export type Box = [x: number, y: number, w: number, h: number];

export interface Label { text: string; box: Box; own: Box | null; index: number }

const num = (s: string, k: string) => { const m = new RegExp(`\\s${k}="([-\\d.]+)"`).exec(s); return m ? Number(m[1]) : NaN; };

export function textBox(x: number, y: number, size: number, anchor: string, text: string): Box {
  const w = [...text].reduce((n, c) => n + (/[A-Z0-9_#&]/.test(c) ? 0.68 : c === " " ? 0.3 : /[il.,:;]/.test(c) ? 0.3 : 0.56), 0) * size, hgt = size * 0.82;
  const left = anchor === "middle" ? x - w / 2 : anchor === "end" ? x - w : x;
  return [left, y - hgt, w, hgt];
}

export const overlaps = (a: Box, b: Box, pad = 0) => a[0] < b[0] + b[2] - pad && b[0] < a[0] + a[2] - pad && a[1] < b[1] + b[3] - pad && b[1] < a[1] + a[3] - pad;

export function passiveBodies(svg: string): Box[] {
  return passiveGroups(svg).map((g) => g.own).filter(Boolean) as Box[];
}

function passiveGroups(svg: string): { own: Box | null; labels: Label[] }[] {
  const groups: { own: Box | null; labels: Label[] }[] = [];
  for (const l of passiveLabelsRaw(svg, groups)) void l;
  return groups;
}

export function passiveLabels(svg: string): Label[] {
  return passiveLabelsRaw(svg, []);
}

function passiveLabelsRaw(svg: string, groups: { own: Box | null; labels: Label[] }[]): Label[] {
  const out: Label[] = [];
  let index = 0;
  for (const g of svg.matchAll(/<g class="layer-passive"(?: transform="translate\(([-\d.]+) ([-\d.]+)\)")?>([\s\S]*?)<\/g>/g)) {
    const dx = Number(g[1] ?? 0), dy = Number(g[2] ?? 0), body = g[3];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of body.matchAll(/<rect\b[^>]*>/g)) {
      const x = num(r[0], "x"), y = num(r[0], "y"), w = num(r[0], "width"), hh = num(r[0], "height");
      if ([x, y, w, hh].every(Number.isFinite)) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + w); y1 = Math.max(y1, y + hh); }
    }
    for (const c of body.matchAll(/<circle\b[^>]*>/g)) {
      const cx = num(c[0], "cx"), cy = num(c[0], "cy"), r = num(c[0], "r");
      if ([cx, cy, r].every(Number.isFinite)) { x0 = Math.min(x0, cx - r); y0 = Math.min(y0, cy - r); x1 = Math.max(x1, cx + r); y1 = Math.max(y1, cy + r); }
    }
    const own: Box | null = Number.isFinite(x0) ? [x0 + dx, y0 + dy, x1 - x0, y1 - y0] : null;
    groups.push({ own, labels: [] });
    for (const t of body.matchAll(/<text\b([^>]*)>([^<]*)<\/text>/g)) {
      if (/transform=/.test(t[1])) continue;
      const anchor = /text-anchor="(\w+)"/.exec(t[1])?.[1] ?? "start";
      out.push({ text: t[2], box: textBox(num(t[0], "x") + dx, num(t[0], "y") + dy, num(t[0], "font-size"), anchor, t[2]), own, index: index++ });
    }
  }
  return out;
}

export function mainTexts(svg: string): { text: string; box: Box }[] {
  const outside = svg.replace(/<g class="layer-passive"[^>]*>[\s\S]*?<\/g>/g, "");
  const out: { text: string; box: Box }[] = [];
  for (const t of outside.matchAll(/<text([^>]*)>([^<]*)<\/text>/g)) {
    const fs = num(t[0], "font-size"), anchor = /text-anchor="(\w+)"/.exec(t[1])?.[1] ?? "middle";
    const rot = /rotate\(-90 /.test(t[1]);
    if (/transform=/.test(t[1]) && !rot) continue;
    const x = num(t[0], "x"), y = num(t[0], "y");
    const b = textBox(x, y, fs, anchor, t[2]);
    if (!rot) { out.push({ text: t[2], box: b }); continue; }
    const w = b[2], hh = b[3];
    out.push({ text: t[2], box: anchor === "middle" ? [x - hh, y - w / 2, hh, w] : anchor === "end" ? [x - hh, y, hh, w] : [x - hh, y - w, hh, w] });
  }
  return out;
}
