import { safeFilter, type BoardDef, type ComponentDef, type WiringRow } from "../core/board.ts";
import type { PinAssignment } from "../core/constraints.ts";
import { esc } from "./dom.ts";
import { t } from "./i18n.ts";

type Pins = Record<string, PinAssignment>;
const portLabel = (u: PinAssignment) => `${u.port}${u.bit === null ? "" : `[${u.bit}]`}`;

export function connectionsOf(def: BoardDef, id: string): WiringRow[] | null {
  const W = def.wiring, rules = W?.groups[id];
  if (!W || !rules) return null;
  const out: WiringRow[] = [];
  for (const [g, filter] of rules) { const re = filter && safeFilter(filter) ? new RegExp(filter) : null; for (const row of W.tables[g] ?? []) if (!re || re.test(String(row[0]).slice(0, 128))) out.push(row); }
  return out;
}

export function componentDiagram(def: BoardDef, c: ComponentDef, pins: Pins): string {
  const rows = connectionsOf(def, c.id);
  if (!rows?.length) return "";
  const shown = rows.slice(0, 14);
  const hgt = 34 + shown.length * 17 + (rows.length > shown.length ? 16 : 0);
  let s = `<svg class="sb-diagram" viewBox="0 0 330 ${hgt}" role="img" aria-label="${esc(t("Connections to the FPGA"))}">`;
  s += `<rect x="4" y="18" width="92" height="${hgt - 24}" rx="6" class="d-comp"/><text x="50" y="12" class="d-title">${esc(c.name.split(" ")[0])}</text>`;
  s += `<rect x="234" y="18" width="92" height="${hgt - 24}" rx="6" class="d-fpga"/><text x="280" y="12" class="d-title">FPGA</text>`;
  shown.forEach((row, i) => {
    const y = 34 + i * 17, used = pins[row[1]];
    s += `<line x1="96" y1="${y}" x2="234" y2="${y}" class="${used ? "d-wire used" : "d-wire"}"/><circle cx="96" cy="${y}" r="2.4" class="d-node"/><circle cx="234" cy="${y}" r="2.4" class="d-node"/>`;
    s += `<text x="10" y="${y + 3.5}" class="d-sig">${esc(row[0])}</text><text x="240" y="${y + 3.5}" class="d-pin">${esc(row[1].replace(/^PIN_/, ""))}</text>`;
    if (row[2] || used) s += `<text x="165" y="${y - 3}" class="d-std">${esc(row[2] ?? "")}${used ? ` · ${esc(portLabel(used))}` : ""}</text>`;
  });
  if (rows.length > shown.length) s += `<text x="165" y="${hgt - 10}" class="d-std">${esc(t("and {n} more", { n: rows.length - shown.length }))}</text>`;
  return s + "</svg>";
}

export function boardDiagram(def: BoardDef, pins: Pins): string {
  const W = def.wiring;
  if (!W) return "";
  const dev = def.device ?? { family: "FPGA", part: "" };
  let s = `<svg class="sb-diagram" viewBox="0 0 980 540" role="img" aria-label="${esc(t("Wiring"))}">`;
  s += `<rect x="370" y="60" width="240" height="360" rx="10" class="d-fpga"/><text x="490" y="230" class="d-big">${esc(dev.family)}</text><text x="490" y="252" class="d-std">${esc(dev.part)}</text>`;
  const usedIn = (g: string) => (W.tables[g] ?? []).filter((r) => pins[r[1]]).length;
  for (const [g, rx, ry, summary] of W.blocks) {
    const x = Number(rx) || 0, y = Number(ry) || 0;
    const n = (W.tables[g] ?? []).length, u = usedIn(g);
    const right = x > 500, mid = x === 360;
    const cx = mid ? x + 130 : right ? x : x + 260, cy = mid ? y : y + 22;
    const fx = mid ? 490 : right ? 610 : 370, fy = mid ? 420 : Math.min(400, Math.max(80, y + 22));
    s += `<path d="M${cx} ${cy} C ${(cx + fx) / 2} ${cy}, ${(cx + fx) / 2} ${fy}, ${fx} ${fy}" class="${u ? "d-wire used" : "d-wire"}"/>`;
    s += `<g class="d-block" data-group="${esc(g)}" tabindex="0" role="button"><rect x="${x}" y="${y}" width="260" height="44" rx="8" class="${u ? "d-comp used" : "d-comp"}"/>`;
    s += `<text x="${x + 12}" y="${y + 19}" class="d-name">${esc(g)}</text><text x="${x + 12}" y="${y + 35}" class="d-sub">${esc(summary)} · ${n} ${esc(t("pins"))}${u ? ` · ${u} ${esc(t("used"))}` : ""}</text></g>`;
  }
  for (const [y, text] of W.notes ?? []) s += `<text x="490" y="${Number(y) || 0}" class="d-std">${esc(text)}</text>`;
  return s + "</svg>";
}

export function groupTable(def: BoardDef, group: string, pins: Pins): string {
  const rows = (def.wiring?.tables[group] ?? []).map((r) => {
    const u = pins[r[1]];
    return `<tr${u ? ' class="sb-used"' : ""}><td><code>${esc(r[0])}</code></td><td><code>${esc(r[1])}</code></td><td>${esc(r[2] ?? "")}</td><td>${esc(r[3] ?? "")}</td><td>${u ? `<code>${esc(portLabel(u))}</code>` : ""}</td></tr>`;
  }).join("");
  return `<table class="sb-table"><thead><tr><th>${t("Signal")}</th><th>${t("Pin")}</th><th>${t("Standard")}</th><th>${t("Shared with")}</th><th>${t("Project port")}</th></tr></thead><tbody>${rows}</tbody></table>`;
}
