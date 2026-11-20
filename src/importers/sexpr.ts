import { checkPcbText, PCB_LIMITS } from "../core/pcb.ts";
export type SExpr = string | SExpr[];

export function parseSExpr(text: string): SExpr[] {
  checkPcbText(text);
  let tokens = 0;
  const root: SExpr[] = [];
  const stack: SExpr[][] = [root];
  let i = 0;
  const n = text.length;
  while (i < n) {
    if (++tokens > PCB_LIMITS.points * 4 || stack.length > PCB_LIMITS.depth) throw Error("PCB parsing limit exceeded");
    const c = text[i];
    if (c === "(") { const list: SExpr[] = []; stack[stack.length - 1].push(list); stack.push(list); i++; continue; }
    if (c === ")") { if (stack.length === 1) throw new Error(`Unbalanced ")" at ${i}`); stack.pop(); i++; continue; }
    if (c === " " || c === "\t" || c === "\n" || c === "\r") { i++; continue; }
    if (c === '"') {
      let j = i + 1, s = "";
      while (j < n && text[j] !== '"') { if (text[j] === "\\" && j + 1 < n) { const e = text[j + 1]; s += e === "n" ? "\n" : e; j += 2; } else s += text[j++]; }
      if (j >= n) throw new Error(`Unterminated string at ${i}`);
      stack[stack.length - 1].push(s);
      i = j + 1;
      continue;
    }
    let j = i;
    while (j < n && !"() \t\n\r\"".includes(text[j])) j++;
    stack[stack.length - 1].push(text.slice(i, j));
    i = j;
  }
  if (stack.length !== 1) throw new Error("Unbalanced S-expression: missing )");
  return root;
}

export const head = (e: SExpr): string | undefined => (Array.isArray(e) && typeof e[0] === "string" ? e[0] : undefined);
export const children = (e: SExpr, name: string): SExpr[][] => (Array.isArray(e) ? (e.filter((x) => Array.isArray(x) && x[0] === name) as SExpr[][]) : []);
export const child = (e: SExpr, name: string): SExpr[] | undefined => children(e, name)[0];
export const num = (e: SExpr[] | undefined, k: number, fallback = 0): number => {
  const v = e?.[k];
  const x = typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(x) ? x : fallback;
};
export const str = (e: SExpr[] | undefined, k: number): string | undefined => (typeof e?.[k] === "string" ? (e[k] as string) : undefined);
