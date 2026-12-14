import { assertDataBudget } from "./budgets.ts";
export type DocBlock =
  | { type: "markdown"; text: string }
  | { type: "note"; tone?: "info" | "warning" | "success"; text: string }
  | { type: "image"; src: string; alt: string; caption?: string }
  | { type: "pdf"; src: string; title: string; height?: number }
  | { type: "signals"; title?: string; items: { label: string; port?: string; pin?: string; format?: "bin" | "hex" | "dec" | "level" }[] }
  | { type: "controls"; title?: string; items: { label: string; input: string; index: number; action: "toggle" | "press" }[] }
  | { type: "scenario"; title: string; description?: string; steps: ScenarioStep[] }
  | { type: "display"; title?: string; positions: string[]; cases: DisplayCase[] }
  | { type: "fsm"; title?: string; port: string; lsb?: number; width?: number; states: FsmState[]; transitions: FsmTransition[] }
  | { type: "measurements"; title?: string; rows: MeasurementRow[] };

/** ref names a PCB part; the docs centre it in the PCB view when it is clicked. */
export interface MeasurementRow { ref: string; pin?: string; net?: string; quantity: string; value: number | string; unit?: string; note?: string }

/** Active when port bits [lsb, lsb + width) equal the state code. */
export interface FsmState { code: number; name: string; x: number; y: number; detail?: string }
/** Clicking the arrow applies `set` before `press`. */
export interface FsmTransition { from: number; to: number; label: string; set?: [input: string, index: number, value: number][]; press?: [input: string, index: number]; bend?: number }

export interface DisplayCase { label: string; value: string; notes: string[]; summary?: string }

export const DISPLAY_CHARS = /^[0-9A-Fa-f -]+$/;

export interface ScenarioStep {
  label: string;
  set?: [input: string, index: number, value: number][];
  press?: [input: string, index: number];
  run?: number;
  expect?: { port?: string; pin?: string; value: number | string }[];
}

export interface DocPage {
  id: string;
  title: string;
  blocks: DocBlock[];
}

export const MAX_RUN = 50_000_000;

export function validateDocs(raw: unknown): DocPage[] {
  if (!Array.isArray(raw)) throw new Error("Documentation must be an array of pages");
  assertDataBudget(raw, { bytes: 48 * 1024 * 1024, nodes: 100_000, depth: 16, text: 48 * 1024 * 1024 });
  if (raw.length > 128 || raw.reduce((n, p) => n + (Array.isArray(p?.blocks) ? p.blocks.length : 0), 0) > 2048) throw new Error("Documentation exceeds the collection limit");
  const ids = new Set<string>();
  return raw.map((p, i) => {
    if (!p || typeof p !== "object") throw new Error(`Page ${i + 1} is not an object`);
    const page = p as DocPage;
    if (typeof page.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(page.id)) throw new Error(`Page ${i + 1}: id must be lowercase letters, digits and dashes`);
    if (ids.has(page.id)) throw new Error(`Duplicate page id ${page.id}`);
    ids.add(page.id);
    if (typeof page.title !== "string" || !page.title.trim()) throw new Error(`Page ${page.id}: title is required`);
    if (page.title.length > 4096 || page.id.length > 128) throw new Error("Documentation exceeds the text limit");
    if (!Array.isArray(page.blocks)) throw new Error(`Page ${page.id}: blocks must be an array`);
    page.blocks.forEach((b, k) => {
      const where = `Page ${page.id}, block ${k + 1}`;
      switch (b?.type) {
        case "markdown": if (typeof b.text !== "string") throw new Error(`${where}: text is required`); break;
        case "note": if (typeof b.text !== "string" || (b.tone !== undefined && !["info", "warning", "success"].includes(b.tone))) throw new Error(`${where}: note needs text and a tone of info, warning or success`); break;
        case "image": if (typeof b.src !== "string" || !/^(data:image\/(png|jpeg|gif|webp|svg\+xml);base64,|https:\/\/|\.\/|[\w-]+\/)/.test(b.src)) throw new Error(`${where}: src must be a data:image URL, an https URL or a relative path`); break;
        case "pdf": if (typeof b.src !== "string" || !/^(data:application\/pdf;base64,[A-Za-z0-9+/]+={0,2}$|https:\/\/|\.\/|[\w-]+\/)/.test(b.src) || typeof b.title !== "string") throw new Error(`${where}: pdf needs a title and a data:application/pdf URL, an https URL or a relative path`); break;
        case "signals": if (!Array.isArray(b.items) || b.items.some((x) => !x.port && !x.pin)) throw new Error(`${where}: every item needs a port or a pin`); break;
        case "controls": if (!Array.isArray(b.items) || b.items.some((x) => typeof x.input !== "string" || !Number.isInteger(x.index))) throw new Error(`${where}: every item needs input and index`); break;
        case "scenario": {
          if (typeof b.title !== "string" || !Array.isArray(b.steps)) throw new Error(`${where}: scenario needs a title and steps`);
          const bit = (v: unknown) => v === 0 || v === 1;
          const idx = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) < 1024;
          b.steps.forEach((s, n) => {
            const at = `${where}, step ${n + 1}`;
            if (!s || typeof s.label !== "string") throw new Error(`${at}: label is required`);
            if (s.run !== undefined && !(Number.isInteger(s.run) && s.run >= 0 && s.run <= MAX_RUN)) throw new Error(`${at}: run must be a whole number of cycles up to ${MAX_RUN}`);
            if (s.set !== undefined && !(Array.isArray(s.set) && s.set.every((x) => Array.isArray(x) && typeof x[0] === "string" && idx(x[1]) && bit(x[2])))) throw new Error(`${at}: set must be [input, index, 0 or 1] entries`);
            if (s.press !== undefined && !(Array.isArray(s.press) && typeof s.press[0] === "string" && idx(s.press[1]))) throw new Error(`${at}: press must be [input, index]`);
            if (s.expect !== undefined && !(Array.isArray(s.expect) && s.expect.every((x) => x && (typeof x.port === "string" || typeof x.pin === "string")))) throw new Error(`${at}: every expect needs a port or a pin`);
            for (const x of s.expect ?? []) expectedValue(x.value);
          });
          break;
        }
        case "display": {
          const short = (v: unknown, n: number) => typeof v === "string" && v.length <= n;
          if (!Array.isArray(b.positions) || b.positions.length < 1 || b.positions.length > 8 || !b.positions.every((x) => short(x, 24))) throw new Error(`${where}: display needs 1 to 8 position names`);
          if (!Array.isArray(b.cases) || b.cases.length < 1 || b.cases.length > 32) throw new Error(`${where}: display needs 1 to 32 cases`);
          b.cases.forEach((c, n) => {
            const at = `${where}, case ${n + 1}`;
            if (!c || !short(c.label, 80) || !(c.label as string).trim()) throw new Error(`${at}: label is required`);
            if (typeof c.value !== "string" || c.value.length !== b.positions.length || !DISPLAY_CHARS.test(c.value)) throw new Error(`${at}: value needs one character 0-9, A-F, - or space per position`);
            if (!Array.isArray(c.notes) || c.notes.length !== b.positions.length || !c.notes.every((x) => short(x, 600))) throw new Error(`${at}: notes need one text per position`);
            if (c.summary !== undefined && !short(c.summary, 600)) throw new Error(`${at}: summary must be text`);
          });
          break;
        }
        case "fsm": {
          const num = (v: unknown, lo: number, hi: number) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
          const text = (v: unknown, n: number) => typeof v === "string" && v.length <= n;
          if (!text(b.port, 64) || !b.port || (b.lsb !== undefined && !(Number.isInteger(b.lsb) && num(b.lsb, 0, 63))) || (b.width !== undefined && !(Number.isInteger(b.width) && num(b.width, 1, 16)))) throw new Error(`${where}: fsm needs a port, lsb 0 to 63 and width 1 to 16`);
          if (!Array.isArray(b.states) || b.states.length < 1 || b.states.length > 64) throw new Error(`${where}: fsm needs 1 to 64 states`);
          const codes = new Set<number>();
          b.states.forEach((x, n) => {
            if (!x || !Number.isInteger(x.code) || !num(x.code, 0, 65535) || codes.has(x.code) || !text(x.name, 40) || !x.name.trim() || !num(x.x, 0, 4000) || !num(x.y, 0, 4000) || (x.detail !== undefined && !text(x.detail, 2000))) throw new Error(`${where}, state ${n + 1}: needs a unique code, a name up to 40 characters and x, y from 0 to 4000`);
            codes.add(x.code);
          });
          if (!Array.isArray(b.transitions) || b.transitions.length > 256) throw new Error(`${where}: fsm allows up to 256 transitions`);
          b.transitions.forEach((x, n) => {
            const at = `${where}, transition ${n + 1}`;
            if (!x || !codes.has(x.from) || !codes.has(x.to) || x.from === x.to || !text(x.label, 80) || (x.bend !== undefined && !num(x.bend, -400, 400))) throw new Error(`${at}: needs two different known state codes and a label up to 80 characters`);
            if (x.set !== undefined && !(Array.isArray(x.set) && x.set.length <= 32 && x.set.every((v) => Array.isArray(v) && typeof v[0] === "string" && Number.isInteger(v[1]) && num(v[1], 0, 1023) && (v[2] === 0 || v[2] === 1)))) throw new Error(`${at}: set must be [input, index, 0 or 1] entries`);
            if (x.press !== undefined && !(Array.isArray(x.press) && typeof x.press[0] === "string" && Number.isInteger(x.press[1]) && num(x.press[1], 0, 1023))) throw new Error(`${at}: press must be [input, index]`);
          });
          break;
        }
        case "measurements": {
          const text = (v: unknown, n: number) => typeof v === "string" && v.length <= n;
          if ((b.title !== undefined && !text(b.title, 200)) || !Array.isArray(b.rows) || b.rows.length > 2000) throw new Error(`${where}: measurements need up to 2000 rows`);
          b.rows.forEach((r, n) => {
            if (!r || typeof r !== "object" || !text(r.ref, 80) || !text(r.quantity, 120) || !(typeof r.value === "number" ? Number.isFinite(r.value) : text(r.value, 80)) ||
              [r.pin, r.net, r.unit].some((v) => v !== undefined && !text(v, 80)) || (r.note !== undefined && !text(r.note, 600))) throw new Error(`${where}, row ${n + 1}: needs ref, quantity and a finite value, with optional pin, net, unit and note text`);
          });
          break;
        }
        default: throw new Error(`${where}: unknown type ${(b as { type?: string })?.type}`);
      }
    });
    return page;
  });
}

export function expectedValue(v: number | string): bigint {
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) throw new Error("Expected numbers must be safe integers; use a string for larger exact values");
    return BigInt(v);
  }
  const s = v.trim().toLowerCase().replace(/_/g, "");
  if (/^0b[01]+$/.test(s)) return BigInt(s);
  if (/^0x[0-9a-f]+$/.test(s)) return BigInt(s);
  if (/^[01]+$/.test(s) && s.length > 1) return BigInt("0b" + s);
  if (/^\d+$/.test(s)) return BigInt(s);
  throw new Error(`Invalid expected value ${v}`);
}

const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function inline(text: string): string {
  let s = esc(text);
  const codes: string[] = [];
  s = s.replace(/`([^`]+)`/g, (_, c) => { codes.push(`<code>${c}</code>`); return `\u0000${codes.length - 1}\u0000`; });
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>");
  s = s.replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+|#[\w-]+)\)/g, (_, label, href) => `<a href="${href}"${href.startsWith("#") ? "" : ' target="_blank" rel="noopener noreferrer"'}>${label}</a>`);
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)]);
}

export function renderMarkdown(md: string): string {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push(`<pre class="sb-cmd"><code>${esc(body.join("\n"))}</code></pre>`);
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) { const n = Math.min(4, h[1].length + 1); out.push(`<h${n}>${inline(h[2])}</h${n}>`); i++; continue; }
    if (/^\s*[-*]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line), items: string[] = [];
      while (i < lines.length && (ordered ? /^\s*\d+\.\s+/ : /^\s*[-*]\s+/).test(lines[i])) items.push(`<li>${inline(lines[i++].replace(/^\s*(?:[-*]|\d+\.)\s+/, ""))}</li>`);
      out.push(ordered ? `<ol>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`);
      continue;
    }
    if (/^\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => inline(c.trim()));
      const head = cells(line);
      i += 2;
      const rows: string[] = [];
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) rows.push(`<tr>${cells(lines[i++]).map((c) => `<td>${c}</td>`).join("")}</tr>`);
      out.push(`<div class="sb-markdown-table" tabindex="0"><table class="sb-table"><thead><tr>${head.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|\s*[-*]\s+|\s*\d+\.\s+|\|)/.test(lines[i])) para.push(lines[i++]);
    if (!para.length) para.push(lines[i++]);
    out.push(`<p>${inline(para.join(" "))}</p>`);
  }
  return out.join("\n");
}

const NUMBER = /^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/;
function csvCell(v: string | number | undefined): string {
  if (v === undefined) return "";
  let s = typeof v === "number" ? String(v) : v;
  if (typeof v === "string" && /^[\s\x00-\x1f]*[=+@-]|^[\x00-\x1f]/.test(s) && !NUMBER.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** RFC 4180 CSV with a byte order mark; text that a spreadsheet would run as a formula is quoted. */
export function measurementsCsv(rows: MeasurementRow[]): string {
  const lines = [["Ref", "Pin", "Net", "Quantity", "Value", "Unit", "Note"].join(",")];
  for (const r of rows) lines.push([r.ref, r.pin, r.net, r.quantity, r.value, r.unit, r.note].map(csvCell).join(","));
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}
