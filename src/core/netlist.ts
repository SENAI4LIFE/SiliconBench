export class NetlistError extends Error {
  override name = "NetlistError";
}

type Token =
  | { k: "id"; v: string }
  | { k: "op"; v: string }
  | { k: "num"; v?: undefined; w: number; base: string; d: string; s?: boolean; implicitSigned?: boolean }
  | { k: "end"; v?: undefined };

type Node = { t: string; [key: string]: any };

export type Direction = "input" | "output" | "inout" | null;

export interface Port {
  name: string;
  dir: Direction;
  width: number;
  lsb: number;
  left: number;
  right: number;
}

export const MAX_NETLIST_CHARS = 16 * 1024 * 1024;
export const MAX_WIDTH = 65536;
export const MAX_SIGNALS = 1_000_000;
export const MAX_EXPANDED_INSTANCES = 16384;
export const MAX_EXPANDED_STATEMENTS = 100000;
export const MAX_LITERAL_DIGITS = 20000;
export const MAX_GENERATED_CHARS = 8 * 1024 * 1024;
const dict = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;
const bounded = (w: number, what: string) => { if (!Number.isInteger(w) || w < 1 || w > MAX_WIDTH) throw new NetlistError(`${what} must be between 1 and ${MAX_WIDTH} bits`); return w; };

export const bitOffset = (p: { left: number; right: number }, bit: number) => (p.left >= p.right ? bit - p.right : p.right - bit);

export type Value = number | bigint;

export interface Simulation {
  top: string;
  ports: Port[];
  clock: string | null;
  clockBit: number | null;
  registers: number;
  signals: number;
  wide: boolean;
  write(name: string, value: Value): void;
  read(name: string): Value;
  settle(): void;
  reset(): void;
  step(cycles?: number): void;
  signal(name: string): Value | undefined;
}

export interface CompileOptions {
  top?: string;
  clock?: string;
}

function tokenize(text: string): Token[] {
  const t: Token[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "/") { while (i < n && text[i] !== "\n") i++; continue; }
    if (c === "/" && text[i + 1] === "*") { const f = text.indexOf("*/", i + 2); i = f < 0 ? n : f + 2; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === "'" && /[z]/i.test(text[i + 1] ?? "")) throw new NetlistError("Model limit: high-impedance (Z) literals are not supported");
    if (c === "'" && /[x]/i.test(text[i + 1] ?? "")) throw new NetlistError("Model limit: unsized fill literals ('x) are not supported");
    if (c === "\\") { let j = i + 1; while (j < n && !/\s/.test(text[j])) j++; t.push({ k: "id", v: text.slice(i + 1, j) }); i = j; continue; }
    if (/[A-Za-z_$]/.test(c)) { let j = i + 1; while (j < n && /[A-Za-z0-9_$]/.test(text[j])) j++; t.push({ k: "id", v: text.slice(i, j) }); i = j; continue; }
    if (/[0-9]/.test(c)) {
      let j = i; while (j < n && /[0-9_]/.test(text[j])) j++;
      if (text[j] === "'") {
        let k = j + 1;
        const signed = /[sS]/.test(text[k] ?? "");
        if (signed) k++;
        const base = (text[k] ?? "").toLowerCase(); k++;
        if (!"bodh".includes(base) || !base) throw new NetlistError(`Unknown number base near "${text.slice(i, k)}"`);
        let m = k; while (m < n && /[0-9a-fA-FxXzZ_]/.test(text[m])) m++;
        t.push({ k: "num", w: bounded(parseInt(text.slice(i, j).replace(/_/g, ""), 10), "A literal"), base, d: text.slice(k, m).replace(/_/g, ""), ...(signed ? { s: true } : {}) });
        i = m;
      } else { t.push({ k: "num", w: 32, base: "d", d: text.slice(i, j).replace(/_/g, ""), implicitSigned: true }); i = j; }
      continue;
    }
    const three = text.slice(i, i + 3), two = text.slice(i, i + 2);
    if (["===", "!==", "<<<", ">>>"].includes(three)) { t.push({ k: "op", v: three }); i += 3; continue; }
    if (["==", "!=", "<=", ">=", "&&", "||", "<<", ">>", "~&", "~|", "~^", "^~"].includes(two)) { t.push({ k: "op", v: two }); i += 2; continue; }
    t.push({ k: "op", v: c }); i++;
  }
  t.push({ k: "end" });
  return t;
}

function numberValue(tok: { w: number; base: string; d: string }): bigint {
  const base = ({ b: 2, o: 8, d: 10, h: 16 } as Record<string, number>)[tok.base];
  // High impedance cannot be modelled by a two-state simulator.
  if (/[z?]/i.test(tok.d)) throw new NetlistError("Model limit: high-impedance (Z) literals are not supported");
  if (tok.d.length > MAX_LITERAL_DIGITS) throw new NetlistError(`Model limit: literals may contain at most ${MAX_LITERAL_DIGITS} digits`);
  // X is a synthesis don't-care (GHDL emits it for unused case defaults); the tool may pick any value, so it is taken as 0.
  const digits = tok.d.toLowerCase().replace(/x/g, "0"), mask = (1n << BigInt(tok.w)) - 1n;
  let v = 0n;
  for (const ch of digits) {
    const digit = parseInt(ch, base);
    if (!Number.isInteger(digit) || digit >= base) throw new NetlistError("Invalid literal digit");
    v = (v * BigInt(base) + BigInt(digit)) & mask;
  }
  return v;
}

interface SignalInfo { w: number; lo: number; left: number; right: number; dir: Direction }
interface Module {
  name: string;
  ports: string[];
  signals: Record<string, SignalInfo>;
  assigns: { target: Node; v: Node }[];
  comb: Node[];
  seq: { clk: string; edge: string; c: Node }[];
  init: Node[];
  inst: { mod: string; name: string; conn: Record<string, Node | null> }[];
}

function parse(text: string): Record<string, Module> {
  const t = tokenize(text);
  let p = 0;
  const peek = (k = 0) => t[p + k];
  const is = (v: string) => peek().v === v;
  const take = (v?: string) => {
    const x = t[p];
    if (v !== undefined && x.v !== v) throw new NetlistError(`Expected "${v}" but found "${x.v ?? x.k}" at token ${p}`);
    p++;
    return x;
  };
  const ident = (): string => { const x = take(); if (x.k !== "id") throw new NetlistError(`Identifier expected, found "${x.v ?? x.k}"`); return x.v; };
  const constant = (n: Node): number => {
    if (n.t === "num") return Number(n.v);
    throw new NetlistError("Non-constant index is not supported");
  };
  const range = (): [number, number] | null => {
    if (!is("[")) return null;
    take("["); const a = expr(); let b = a;
    if (is(":")) { take(":"); b = expr(); }
    take("]");
    return [constant(a), constant(b)];
  };

  function primary(): Node {
    const x = peek();
    if (x.k === "num") {
      const value = numberValue(x);
      const digits = x.d.replace(/^0+/, "");
      if (x.implicitSigned && (digits.length > 10 || (digits.length === 10 && digits > "2147483647"))) throw new NetlistError("Model limit: large unsized signed literals are not supported; use an unsigned sized literal");
      p++; return { t: "num", v: value, w: x.w, s: !!(x.s || x.implicitSigned) };
    }
    if (is("(")) { take("("); const r = expr(); take(")"); return r; }
    if (is("{")) {
      take("{");
      const first = expr();
      if (is("{")) { take("{"); const inner = [expr()]; while (is(",")) { take(","); inner.push(expr()); } take("}"); take("}"); const n = constant(first); if (!Number.isInteger(n) || n < 1 || n > MAX_WIDTH) throw new NetlistError(`A replication count must be between 1 and ${MAX_WIDTH}`); return { t: "rep", n, a: { t: "cat", a: inner } }; }
      const parts = [first];
      while (is(",")) { take(","); parts.push(expr()); }
      take("}");
      return { t: "cat", a: parts };
    }
    if (x.k === "id") {
      if (x.v.startsWith("$")) throw new NetlistError(`System function not supported: ${x.v}`);
      p++;
      if (is("[")) { const f = range()!; return { t: "sel", n: x.v, hi: f[0], lo: f[1] }; }
      return { t: "id", n: x.v };
    }
    throw new NetlistError(`Unexpected expression at "${x.v ?? x.k}"`);
  }
  function unary(): Node {
    if (["~", "!", "-", "&", "|", "^", "~&", "~|", "~^"].some(is)) {
      const op = take().v, a = unary();
      return { t: "un", op, a };
    }
    return primary();
  }
  const LEVELS = [["||"], ["&&"], ["|"], ["^", "~^", "^~"], ["&"], ["==", "!=", "===", "!=="], ["<", "<=", ">", ">="], ["<<", ">>", "<<<", ">>>"], ["+", "-"], ["*"]];
  function binary(level: number): Node {
    if (level >= LEVELS.length) return unary();
    let a = binary(level + 1);
    while (peek().k === "op" && LEVELS[level].includes(peek().v as string)) {
      const op = take().v as string, b = binary(level + 1);
      a = { t: "bin", op, a, b };
    }
    return a;
  }
  function expr(): Node {
    const c = binary(0);
    if (is("?")) { take("?"); const a = expr(); take(":"); const b = expr(); return { t: "mux", c, a, b, s: a.s && b.s }; }
    return c;
  }
  function target(): Node {
    if (is("{")) { take("{"); const parts = [target()]; while (is(",")) { take(","); parts.push(target()); } take("}"); return { t: "cat", a: parts }; }
    const n = ident();
    if (is("[")) { const f = range()!; return { t: "sel", n, hi: f[0], lo: f[1] }; }
    return { t: "id", n };
  }
  function statement(): Node {
    if (is("begin")) { take("begin"); const list: Node[] = []; while (!is("end")) list.push(statement()); take("end"); return { t: "block", list }; }
    if (is("if")) { take("if"); take("("); const c = expr(); take(")"); const a = statement(); let b: Node | null = null; if (is("else")) { take("else"); b = statement(); } return { t: "if", c, a, b }; }
    if (is("case")) {
      take("case"); take("("); const sel = expr(); take(")");
      const items: { labels: Node[]; c: Node }[] = []; let dflt: Node | null = null;
      while (!is("endcase")) {
        if (is("default")) { take("default"); if (is(":")) take(":"); dflt = statement(); continue; }
        const labels = [expr()]; while (is(",")) { take(","); labels.push(expr()); }
        take(":"); items.push({ labels, c: statement() });
      }
      take("endcase");
      return { t: "case", sel, items, dflt };
    }
    if (is(";")) { take(";"); return { t: "block", list: [] }; }
    const a = target();
    const op = take().v;
    if (op !== "=" && op !== "<=") throw new NetlistError(`Assignment expected, found "${op}"`);
    const v = expr(); take(";");
    return { t: "assign", target: a, v, nb: op === "<=" };
  }

  const modules = dict<Module>();
  while (peek().k !== "end") {
    take("module");
    const name = ident();
    const m: Module = { name, ports: [], signals: dict<SignalInfo>(), assigns: [], comb: [], seq: [], init: [], inst: [] };
    const declare = (n: string, dir: Direction, f: [number, number] | null) => { if (f) bounded(Math.abs(f[0] - f[1]) + 1, `Signal ${n}`); m.signals[n] = { w: f ? Math.abs(f[0] - f[1]) + 1 : 1, lo: f ? Math.min(f[0], f[1]) : 0, left: f ? f[0] : 0, right: f ? f[1] : 0, dir }; };
    const declaredRange = (x: SignalInfo): [number, number] | null => (x.w > 1 ? [x.left, x.right] : null);
    take("(");
    let dir: Direction = null;
    let f: [number, number] | null = null;
    while (!is(")")) {
      if (is("input") || is("output") || is("inout")) {
        dir = take().v as Direction;
        if (is("wire") || is("reg")) take();
        if (is("signed")) throw new NetlistError("Model limit: Signed ports are not supported");
        f = range();
      } else if (is("[")) f = range();
      const n = ident();
      declare(n, dir, f);
      m.ports.push(n);
      if (is(",")) take(",");
    }
    take(")"); take(";");
    while (!is("endmodule")) {
      if (is("wire") || is("reg") || is("input") || is("output") || is("inout")) {
        const kind = take().v as string;
        const port = kind === "input" || kind === "output" || kind === "inout";
        if (port && (is("wire") || is("reg"))) take();
        if (is("signed")) throw new NetlistError("Model limit: Signed signals are not supported");
        const f = range();
        do {
          const n = ident();
          const old = m.signals[n];
          if (port) declare(n, kind as Direction, f ?? (old ? declaredRange(old) : null));
          else if (!old) declare(n, null, f);
          else if (f && old.w === 1) declare(n, old.dir, f);
          if (is("=")) {
            take("=");
            const v = expr();
            if (kind === "reg") m.init.push({ t: "assign", target: { t: "id", n }, v, nb: false });
            else m.assigns.push({ target: { t: "id", n }, v });
          }
        } while (is(",") && take(","));
        take(";");
      } else if (is("assign")) {
        take("assign"); const a = target(); take("="); m.assigns.push({ target: a, v: expr() }); take(";");
      } else if (is("always")) {
        take("always"); take("@");
        if (is("*")) { take("*"); m.comb.push(statement()); }
        else {
          take("(");
          if (is("*")) { take("*"); take(")"); m.comb.push(statement()); }
          else {
            const edge = take().v as string;
            if (edge !== "posedge" && edge !== "negedge") throw new NetlistError(`Sensitivity list not supported: ${edge}`);
            const clk = ident();
            if (!is(")")) throw new NetlistError(`Only one clock per block is supported (block on ${clk})`);
            take(")");
            m.seq.push({ clk, edge, c: statement() });
          }
        }
      } else if (is("initial")) {
        take("initial"); m.init.push(statement());
      } else if (peek().k === "id" && peek(1).k === "id" && peek(2).v === "(") {
        const mod = ident(), instName = ident();
        take("(");
        const conn = dict<Node | null>();
        while (!is(")")) { take("."); const port = ident(); if (Object.hasOwn(conn, port)) throw new NetlistError(`Duplicate connection ${instName}.${port}`); take("("); conn[port] = is(")") ? null : expr(); take(")"); if (is(",")) take(","); }
        take(")"); take(";");
        m.inst.push({ mod, name: instName, conn });
      } else if (peek().k === "id" && peek(1).v === "#") {
        throw new NetlistError("Parameterised instances are not supported: synthesise with generics already applied");
      } else {
        throw new NetlistError(`Unsupported construct in ${name}: "${peek().v ?? peek().k}"`);
      }
    }
    take("endmodule");
    modules[name] = m;
  }
  return modules;
}

function flatten(modules: Record<string, Module>, top: string) {
  if (!modules[top]) throw new NetlistError(`Top module "${top}" not found in the netlist`);
  const signals = dict<SignalInfo>();
  let count = 0, instances = 0, statements = 0;
  const statementCount = (c: Node): number => 1 + (c.list?.reduce((n: number, x: Node) => n + statementCount(x), 0) ?? 0)
    + (c.t === "if" ? statementCount(c.a) + (c.b ? statementCount(c.b) : 0) : 0)
    + (c.items?.reduce((n: number, x: { c: Node }) => n + statementCount(x.c), 0) ?? 0) + (c.dflt ? statementCount(c.dflt) : 0);
  const costs = Object.fromEntries(Object.values(modules).map((m) => [m.name, m.assigns.length + [...m.comb, ...m.seq.map((s) => s.c), ...m.init].reduce((n, c) => n + statementCount(c), 0) + m.inst.reduce((n, i) => n + Object.keys(i.conn).length, 0)]));
  const assigns: { target: Node; v: Node }[] = [], comb: Node[] = [], seq: { clk: string; edge: string; c: Node }[] = [], init: Node[] = [];
  const rename = (node: Node | null, pre: string): Node | null => {
    if (!node) return node;
    if (node.t === "id" || node.t === "sel") return { ...node, n: pre + node.n };
    const r: Node = { ...node };
    for (const k of ["a", "b", "c", "v", "sel", "target"]) if (node[k] && typeof node[k] === "object" && !Array.isArray(node[k])) r[k] = rename(node[k], pre);
    if (Array.isArray(node.a)) r.a = node.a.map((x: Node) => rename(x, pre));
    if (node.list) r.list = node.list.map((x: Node) => rename(x, pre));
    if (node.items) r.items = node.items.map((it: { labels: Node[]; c: Node }) => ({ labels: it.labels.map((x) => rename(x, pre)), c: rename(it.c, pre) }));
    if (node.dflt) r.dflt = rename(node.dflt, pre);
    return r;
  };
  const expand = (name: string, pre: string, stack: string[]) => {
    if (stack.includes(name)) throw new NetlistError(`Recursive hierarchy in ${name}`);
    const m = modules[name];
    if (!m) throw new NetlistError(`Module "${name}" is not defined in the netlist`);
    if (++instances > MAX_EXPANDED_INSTANCES) throw new NetlistError(`Model limit: expanded instances exceed ${MAX_EXPANDED_INSTANCES}`);
    if ((statements += costs[name]) > MAX_EXPANDED_STATEMENTS) throw new NetlistError(`Model limit: expanded statements exceed ${MAX_EXPANDED_STATEMENTS}`);
    if ((count += Object.keys(m.signals).length) > MAX_SIGNALS) throw new NetlistError(`The flattened design has more than ${MAX_SIGNALS} signals`);
    for (const n in m.signals) signals[pre + n] = { ...m.signals[n], dir: pre ? null : m.signals[n].dir };
    for (const a of m.assigns) assigns.push({ target: rename(a.target, pre)!, v: rename(a.v, pre)! });
    for (const c of m.comb) comb.push(rename(c, pre)!);
    for (const s of m.seq) seq.push({ clk: pre + s.clk, edge: s.edge, c: rename(s.c, pre)! });
    for (const i of m.init) init.push(rename(i, pre)!);
    for (const inst of m.inst) {
      const child = modules[inst.mod];
      if (!child) throw new NetlistError(`Module "${inst.mod}" is not defined in the netlist`);
      for (const port of Object.keys(inst.conn)) if (!child.ports.includes(port)) throw new NetlistError(`Unknown connection ${inst.name}.${port} on ${inst.mod}`);
      const preC = pre + inst.name + "/";
      expand(inst.mod, preC, stack.concat(name));
      for (const port of child.ports) {
        const conn = inst.conn[port];
        if (conn === undefined || conn === null) continue;
        const dir = child.signals[port].dir;
        if (dir === "input") assigns.push({ target: { t: "id", n: preC + port }, v: rename(conn, pre)! });
        else if (dir === "output") assigns.push({ target: rename(conn, pre)!, v: { t: "id", n: preC + port } });
        else throw new NetlistError(`Inout port not supported: ${inst.mod}.${port}`);
      }
    }
  };
  expand(top, "", []);
  const tm = modules[top];
  return { top, ports: tm.ports.map((n): Port => ({ name: n, dir: tm.signals[n].dir, width: tm.signals[n].w, lsb: tm.signals[n].lo, left: tm.signals[n].left, right: tm.signals[n].right })), signals, assigns, comb, seq, init };
}

type Range = [string, number, number];

export function compile(text: string, options: CompileOptions = {}): Simulation {
  if (typeof text !== "string" || text.length > MAX_NETLIST_CHARS) throw new NetlistError(`The netlist is larger than ${MAX_NETLIST_CHARS / 1024 / 1024} MB`);
  const modules = parse(text);
  let top = options.top;
  if (!top) {
    const used = new Set<string>();
    for (const m of Object.values(modules)) for (const i of m.inst) used.add(i.mod);
    const roots = Object.keys(modules).filter((n) => !used.has(n));
    if (roots.length !== 1) throw new NetlistError(`Could not find the top module: candidates ${roots.join(", ")}`);
    top = roots[0];
  }
  const d = flatten(modules, top);
  const names = Object.keys(d.signals);
  const index = dict<number>();
  names.forEach((n, i) => { index[n] = i; });
  // A full-width copy between equal-width signals shares one slot instead of running as a statement.
  const fixed = new Set(d.ports.filter((x) => x.dir === "input").map((x) => x.name));
  for (const s of d.seq) targetsOf(s.c, fixed);
  for (const i of d.init) targetsOf(i, fixed);
  const sourceOf = dict<string>(), copies = new Set<{ target: Node; v: Node }>();
  for (const a of d.assigns) {
    const t = a.target.n, src = a.v.n;
    if (a.target.t !== "id" || a.v.t !== "id" || t === src || !(t in d.signals) || !(src in d.signals) || fixed.has(t) || t in sourceOf || d.signals[t].w !== d.signals[src].w) continue;
    sourceOf[t] = src; copies.add(a);
  }
  const rootOf = (n: string) => { const seen = new Set<string>(); let r = n; while (r in sourceOf && !seen.has(r)) { seen.add(r); r = sourceOf[r]; } return r in sourceOf ? null : r; };
  for (const t in sourceOf) { const r = rootOf(t); if (r === null) copies.forEach((a) => { if (a.target.n === t) copies.delete(a); }); else index[t] = index[r]; }
  const wOf = (n: string) => { if (!(n in d.signals)) throw new NetlistError(`Undeclared signal: ${n}`); return d.signals[n].w; };
  let big = names.some((n) => d.signals[n].w > 32);
  const L = (w: number) => (big ? `${((1n << BigInt(w)) - 1n)}n` : w >= 32 ? null : String(2 ** w - 1));
  const lit = (v: bigint) => (big ? `${v}n` : String(Number(v)));
  const mask = (code: string, w: number) => (big ? `((${code})&${L(w)})` : w >= 32 ? `((${code})>>>0)` : `((${code})&${L(w)})`);
  const zero = () => (big ? "0n" : "0");
  const one = () => (big ? "1n" : "1");
  const sh = (k: number) => (big ? `${k}n` : String(k));
  const ref = (n: string) => `v[${index[n]}]`;
  const slice = (node: Node): [number, number] => {
    if (d.signals[node.n] === undefined) wOf(node.n);
    const sig = d.signals[node.n];
    const lo = Math.min(bitOffset(sig, node.hi), bitOffset(sig, node.lo)), w = Math.abs(node.hi - node.lo) + 1;
    if (!Number.isInteger(lo) || lo < 0 || lo + w > sig.w) throw new NetlistError(`Select ${node.n}[${node.hi}${node.hi === node.lo ? "" : `:${node.lo}`}] is outside the signal`);
    return [lo, w];
  };

  function width(node: Node): number {
    switch (node.t) {
      case "num": return node.w;
      case "id": return wOf(node.n);
      case "sel": return Math.abs(node.hi - node.lo) + 1;
      case "cat": return bounded(node.a.reduce((s: number, x: Node) => s + width(x), 0), "A concatenation");
      case "rep": return bounded(node.n * width(node.a), "A replication");
      case "un": return ["!", "&", "|", "^", "~&", "~|", "~^"].includes(node.op) ? 1 : width(node.a);
      case "bin": return ["==", "!=", "===", "!==", "<", "<=", ">", ">=", "&&", "||"].includes(node.op) ? 1 : ["<<", ">>", "<<<", ">>>"].includes(node.op) ? width(node.a) : Math.max(width(node.a), width(node.b));
      case "mux": return Math.max(width(node.a), width(node.b));
    }
    throw new NetlistError(`Unknown node ${node.t}`);
  }
  const maxWidth = (node: Node | null): number => {
    if (!node || typeof node !== "object") return 0;
    let m = node.t && ["num", "id", "sel", "cat", "rep", "un", "bin", "mux"].includes(node.t) ? width(node) : 0;
    for (const k of ["a", "b", "c", "v", "sel", "target", "dflt"]) if (node[k] && typeof node[k] === "object") m = Math.max(m, Array.isArray(node[k]) ? Math.max(0, ...node[k].map(maxWidth)) : maxWidth(node[k]));
    if (node.list) m = Math.max(m, 0, ...node.list.map(maxWidth));
    if (node.items) for (const it of node.items) m = Math.max(m, maxWidth(it.c), ...it.labels.map(maxWidth));
    return m;
  };
  const widths = [...d.assigns.map((a) => Math.max(maxWidth(a.v), maxWidth(a.target))), ...d.comb.map(maxWidth), ...d.seq.map((x) => maxWidth(x.c)), ...d.init.map(maxWidth)];
  if (!big) big = widths.some((w) => w > 32);
  const bool = (c: string) => `(${c})!==${zero()}`;
  const comparisons = ["==", "!=", "===", "!==", "<", "<=", ">", ">="];
  const shifts = ["<<", ">>", "<<<", ">>>"];
  function signed(node: Node): boolean {
    if (node.t === "num") return !!node.s;
    if (node.t === "un") return ["~", "-"].includes(node.op) && signed(node.a);
    if (node.t === "bin") return ![...comparisons, "&&", "||"].includes(node.op) && signed(node.a) && (shifts.includes(node.op) || signed(node.b));
    return node.t === "mux" && signed(node.a) && signed(node.b);
  }
  const signedLimit = () => { throw new NetlistError("Model limit: Signed extension, comparison and arithmetic right shift are not supported; use unsigned operands"); };
  let generated = 0;
  const reserve = (n: number) => { if ((generated += n) > MAX_GENERATED_CHARS) throw new NetlistError("Generated code exceeds budget"); };
  function gen(node: Node, ctx = 0, unsigned = false): string {
    reserve(512 + Math.ceil(Math.max(ctx, width(node)) / 3));
    return genInner(node, ctx, unsigned);
  }
  function genInner(node: Node, ctx = 0, unsigned = false): string {
    if (!unsigned && signed(node) && ctx > width(node)) signedLimit();
    switch (node.t) {
      case "num": reserve(String(node.v).length); return lit(node.v);
      case "id": return ref(node.n);
      case "sel": {
        const [lo, w] = slice(node);
        return mask(lo ? `${ref(node.n)}${big ? ">>" : ">>>"}${sh(lo)}` : ref(node.n), w);
      }
      case "cat": {
        let code: string | null = null, acc = 0;
        for (let i = node.a.length - 1; i >= 0; i--) {
          const w = width(node.a[i]);
          const part = acc ? `(${gen(node.a[i])}<<${sh(acc)})` : `(${gen(node.a[i])})`;
          code = code ? `(${code}|${part})` : part;
          acc += w;
        }
        if (!big && acc > 31) code = `((${code})>>>0)`;
        return code as string;
      }
      case "rep": return gen({ t: "cat", a: Array(node.n).fill(node.a) });
      case "un": {
        if (node.op === "~" || node.op === "-") { const wu = Math.max(width(node.a), ctx); return mask(`${node.op}${gen(node.a, wu, unsigned || !signed(node))}`, wu); }
        const a = gen(node.a), w = width(node.a);
        if (node.op === "!") return `((${a})===${zero()}?${one()}:${zero()})`;
        const all = big ? L(w) : w >= 32 ? "4294967295" : L(w);
        if (node.op === "&") return `((${a})===${all}?${one()}:${zero()})`;
        if (node.op === "~&") return `((${a})===${all}?${zero()}:${one()})`;
        if (node.op === "|") return `((${a})!==${zero()}?${one()}:${zero()})`;
        if (node.op === "~|") return `((${a})!==${zero()}?${zero()}:${one()})`;
        const par = big ? `(()=>{let x=${a},p=0n;while(x){p^=x&1n;x>>=1n;}return p;})()` : `(()=>{let x=${a},p=0;while(x){p^=x&1;x>>>=1;}return p;})()`;
        return node.op === "^" ? par : `(${par}^${one()})`;
      }
      case "bin": {
        const context = ["&", "|", "^", "~^", "^~", "+", "-", "*"].includes(node.op);
        const shift = ["<<", ">>", "<<<", ">>>"].includes(node.op);
        const compare = ["==", "!=", "===", "!==", "<", "<=", ">", ">="].includes(node.op);
        const w = context || shift ? Math.max(width(node), ctx) : width(node);
        const wc = compare ? Math.max(width(node.a), width(node.b)) : 0;
        const operandUnsigned = compare ? !(signed(node.a) && signed(node.b)) : unsigned || !signed(node);
        if (compare && !operandUnsigned && ["<", "<=", ">", ">="].includes(node.op)) signedLimit();
        if (node.op === ">>>" && !operandUnsigned) signedLimit();
        const a = gen(node.a, context || shift ? w : wc, (context || shift || compare) && operandUnsigned);
        const b = gen(node.b, context ? w : wc, (context || compare) && operandUnsigned);
        switch (node.op) {
          case "&": case "|": case "^": return mask(`${a}${node.op}${b}`, w);
          case "~^": case "^~": return mask(`~(${a}^${b})`, w);
          case "+": case "-": case "*": {
            if (big) return mask(`${a}${node.op}${b}`, w);
            const e = node.op === "*" ? `Math.imul(${a},${b})` : `${a}${node.op}${b}`;
            return w >= 32 ? `((${e})>>>0)` : mask(e, w);
          }
          case "==": case "===": return `(${a}===${b}?${one()}:${zero()})`;
          case "!=": case "!==": return `(${a}!==${b}?${one()}:${zero()})`;
          case "<": case "<=": case ">": case ">=": return `(${a}${node.op}${b}?${one()}:${zero()})`;
          case "&&": return `((${bool(a)})&&(${bool(b)})?${one()}:${zero()})`;
          case "||": return `((${bool(a)})||(${bool(b)})?${one()}:${zero()})`;
          case "<<": case "<<<": return `((_a,_b)=>_b>=${sh(w)}?${zero()}:${mask("_a<<_b", w)})(${a},${b})`;
          case ">>": case ">>>": return `((_a,_b)=>_b>=${sh(w)}?${zero()}:(_a${big ? ">>" : ">>>"}_b))(${a},${b})`;
        }
        throw new NetlistError(`Unsupported operator: ${node.op}`);
      }
      case "mux": { const wm = Math.max(width(node), ctx), u = unsigned || !signed(node); return `(${bool(gen(node.c))}?${gen(node.a, wm, u)}:${gen(node.b, wm, u)})`; }
    }
    throw new NetlistError(`Unknown node ${node.t}`);
  }
  function write(t: Node, value: string, dest: (n: string) => string): string {
    if (t.t === "id") return `${dest(t.n)}=${mask(value, wOf(t.n))};`;
    if (t.t === "sel") {
      const [lo, w] = slice(t), total = wOf(t.n);
      const inv = big ? `${(((1n << BigInt(total)) - 1n) ^ (((1n << BigInt(w)) - 1n) << BigInt(lo)))}n` : String((2 ** total - 1) - (2 ** w - 1) * 2 ** lo);
      return `${dest(t.n)}=${mask(`(${dest(t.n)}&${inv})|(${mask(value, w)}<<${sh(lo)})`, total)};`;
    }
    if (t.t === "cat") {
      let code = `{const _t=${value};`, acc = 0;
      for (let i = t.a.length - 1; i >= 0; i--) { const w = width(t.a[i]); code += write(t.a[i], acc ? `(_t${big ? ">>" : ">>>"}${sh(acc)})` : "_t", dest); acc += w; }
      return code + "}";
    }
    throw new NetlistError("Invalid assignment target");
  }
  function targetsOf(c: Node | null, s: Set<string>): Set<string> {
    if (!c) return s;
    if (c.t === "assign") { const mark = (a: Node) => { if (a.t === "cat") a.a.forEach(mark); else s.add(a.n); }; mark(c.target); }
    if (c.t === "block") c.list.forEach((x: Node) => targetsOf(x, s));
    if (c.t === "if") { targetsOf(c.a, s); targetsOf(c.b, s); }
    if (c.t === "case") { c.items.forEach((it: { c: Node }) => targetsOf(it.c, s)); targetsOf(c.dflt, s); }
    return s;
  }
  function statementJs(c: Node | null, dest: (n: string) => string, sequential = false): string {
    if (!c) return "";
    switch (c.t) {
      case "assign": {
        const code = write(c.target, gen(c.v, width(c.target)), dest);
        if (!sequential || c.nb) return code;
        return `{const _b=${gen(c.v, width(c.target))};${write(c.target, "_b", ref)}${write(c.target, "_b", dest)}}`;
      }
      case "block": return c.list.map((x: Node) => statementJs(x, dest, sequential)).join("");
      case "if": return `if(${bool(gen(c.c))}){${statementJs(c.a, dest, sequential)}}${c.b ? `else{${statementJs(c.b, dest, sequential)}}` : ""}`;
      case "case": {
        const wc = Math.max(width(c.sel), ...c.items.flatMap((it: { labels: Node[] }) => it.labels.map(width)));
        const u = !signed(c.sel) || c.items.some((it: { labels: Node[] }) => it.labels.some(r => !signed(r)));
        let code = `{const _s=${gen(c.sel, wc, u)};`;
        c.items.forEach((it: { labels: Node[]; c: Node }, i: number) => { code += `${i ? "else " : ""}if(${it.labels.map((r) => `_s===${gen(r, wc, u)}`).join("||")}){${statementJs(it.c, dest, sequential)}}`; });
        if (c.dflt) code += c.items.length ? `else{${statementJs(c.dflt, dest, sequential)}}` : statementJs(c.dflt, dest, sequential);
        return code + "}";
      }
    }
    throw new NetlistError(`Unknown statement ${c.t}`);
  }

  const regs = new Set<string>();
  for (const s of d.seq) targetsOf(s.c, regs);
  const rangeOf = (node: Node): Range => { if (node.t === "sel") { const [lo, w] = slice(node); return [node.n, lo, lo + w - 1]; } return [node.n, 0, wOf(node.n) - 1]; };
  const readRanges = (node: Node | null, list: Range[]): Range[] => {
    if (!node || typeof node !== "object") return list;
    if (node.t === "id" || node.t === "sel") { list.push(rangeOf(node)); return list; }
    if (node.t === "assign") return readRanges(node.v, list);
    for (const k of ["a", "b", "c", "v", "sel", "dflt"]) if (node[k] && typeof node[k] === "object") { if (Array.isArray(node[k])) node[k].forEach((x: Node) => readRanges(x, list)); else readRanges(node[k], list); }
    if (node.list) node.list.forEach((x: Node) => readRanges(x, list));
    if (node.items) node.items.forEach((it: { labels: Node[]; c: Node }) => { it.labels.forEach((x) => readRanges(x, list)); readRanges(it.c, list); });
    return list;
  };
  const writeRanges = (c: Node | null, list: Range[]): Range[] => {
    if (!c) return list;
    if (c.t === "assign") { const mark = (a: Node) => { if (a.t === "cat") a.a.forEach(mark); else list.push(rangeOf(a)); }; mark(c.target); }
    if (c.t === "block") c.list.forEach((x: Node) => writeRanges(x, list));
    if (c.t === "if") { writeRanges(c.a, list); writeRanges(c.b, list); }
    if (c.t === "case") { c.items.forEach((it: { c: Node }) => writeRanges(it.c, list)); writeRanges(c.dflt, list); }
    return list;
  };
  const overlaps = (x: Range, y: Range) => x[0] === y[0] && x[1] <= y[2] && y[1] <= x[2];
  // Reads after a blocking write depend on the newly assigned value, not the prior settle.
  const uncovered = (reads: Range[], written: Range[]) => written.reduce((rs, w) => rs.flatMap((r): Range[] => {
    if (!overlaps(r, w)) return [r];
    return [...(r[1] < w[1] ? [[r[0], r[1], w[1] - 1] as Range] : []), ...(r[2] > w[2] ? [[r[0], w[2] + 1, r[2]] as Range] : [])];
  }), reads);
  const blockReads = (c: Node | null, written: Range[], reads: Range[]): Range[] => {
    if (!c) return written;
    if (c.t === "assign") { reads.push(...uncovered(readRanges(c.v, []), written)); return c.nb ? written : [...written, ...writeRanges(c, [])]; }
    if (c.t === "block") { for (const x of c.list) written = blockReads(x, written, reads); return written; }
    reads.push(...uncovered(readRanges(c.t === "if" ? c.c : c.sel, []), written));
    const branches = c.t === "if" ? [c.a, c.b] : [...c.items.map((it: { labels: Node[]; c: Node }) => { it.labels.forEach((x) => reads.push(...uncovered(readRanges(x, []), written))); return it.c; }), c.dflt];
    const ends = branches.map((x: Node | null) => blockReads(x, [...written], reads));
    return ends.reduce((common: Range[], end: Range[]) => common.flatMap((r) => end.filter((w) => overlaps(r, w)).map((w): Range => [r[0], Math.max(r[1], w[1]), Math.min(r[2], w[2])])));
  };
  interface CombNode { targets: Set<string>; writes: Range[]; reads: Range[]; block: boolean; code: string }
  const nodes: CombNode[] = [];
  for (const a of d.assigns) { const c = { t: "assign", target: a.target, v: a.v }; nodes.push({ targets: targetsOf(c, new Set()), writes: writeRanges(c, []), reads: readRanges(c, []), block: false, code: copies.has(a) ? "" : write(a.target, gen(a.v, width(a.target)), ref) }); }
  for (const c of d.comb) { const reads: Range[] = []; blockReads(c, [], reads); nodes.push({ targets: targetsOf(c, new Set()), writes: writeRanges(c, []), reads, block: true, code: statementJs(c, ref) }); }
  const drivers = dict<{ process: number; range: Range }[]>();
  [...nodes.map((n) => n.writes), ...d.seq.map((s) => writeRanges(s.c, []))].forEach((ranges, process) => {
    for (const range of ranges) {
      const previous = drivers[range[0]] ??= [];
      if (previous.some((x) => x.process !== process && overlaps(x.range, range))) throw new NetlistError(`Model limit: overlapping drivers on ${range[0]}`);
      previous.push({ process, range });
    }
  });
  const writer = dict<[number, Range][]>();
  nodes.forEach((node, i) => {
    for (const f of node.writes) (writer[f[0]] = writer[f[0]] || []).push([i, f]);
    if (node.reads.some((l) => node.writes.some((w) => overlaps(l, w)))) throw new NetlistError(`Model limit: Combinational loop in ${[...node.targets].join(", ")}`);
  });
  const order: number[] = [], mark = new Array(nodes.length).fill(0);
  const visit = (i: number) => {
    if (mark[i] === 2) return;
    if (mark[i] === 1) throw new NetlistError(`Combinational loop involving ${[...nodes[i].targets].join(", ")}`);
    mark[i] = 1;
    for (const l of nodes[i].reads) for (const [j, f] of writer[l[0]] || []) if (j !== i && overlaps(l, f)) visit(j);
    mark[i] = 2;
    order.push(i);
  };
  nodes.forEach((_, i) => visit(i));

  const resolveClock = (n: string): [string, number] => {
    let cur = n, bit = 0;
    const seen = new Set<string>();
    if (wOf(n) !== 1) throw new NetlistError(`Model limit: Clock ${n} must be one bit`);
    while (!seen.has(`${cur}:${bit}`)) {
      seen.add(`${cur}:${bit}`);
      if (d.signals[cur].dir === "input" && !writer[cur] && !regs.has(cur)) return [cur, bit];
      const a = d.assigns.find((x) => (x.target.t === "id" || x.target.t === "sel") && overlaps(rangeOf(x.target), [cur, bit, bit]));
      if (!a || !["id", "sel"].includes(a.v.t)) break;
      const target = rangeOf(a.target), source = rangeOf(a.v);
      bit = bit - target[1] + source[1];
      if (bit > source[2]) break;
      cur = source[0];
    }
    throw new NetlistError(`Model limit: Clock ${n} is undriven, derived or gated; registers must use a top-level clock input bit`);
  };
  const resolvedClocks = d.seq.map((s) => resolveClock(s.clk));
  const clocks = new Set(resolvedClocks.map(([n, bit]) => `${n}:${bit}`));
  const blocking: Range[] = [], deferred: Range[] = [];
  const kinds = (c: Node | null) => {
    if (!c) return;
    if (c.t === "assign") writeRanges(c, c.nb ? deferred : blocking);
    if (c.t === "block") c.list.forEach(kinds);
    if (c.t === "if") { kinds(c.a); kinds(c.b); }
    if (c.t === "case") { c.items.forEach((it: { c: Node }) => kinds(it.c)); kinds(c.dflt); }
  };
  d.seq.forEach((s) => kinds(s.c));
  for (const r of blocking) if (deferred.some((x) => overlaps(r, x))) throw new NetlistError(`Register ${r[0]} mixes blocking and non-blocking assignments`);
  if (clocks.size > 1) throw new NetlistError(`More than one clock in the design: ${[...clocks].join(", ")}`);
  const [topClock, clockBit] = resolvedClocks[0] ?? [null, null];
  if (options.clock && topClock && topClock !== options.clock) throw new NetlistError(`Registers use ${topClock}, not the clock ${options.clock}`);
  if (d.seq.some((s) => s.edge !== "posedge")) throw new NetlistError("Falling-edge registers are not supported");

  const clocked: Range[] = topClock === null || clockBit === null ? [] : [[topClock, clockBit, clockBit]];
  for (const i of order) if (clocked.length && nodes[i].reads.some((r) => clocked.some((x) => overlaps(r, x)))) clocked.push(...nodes[i].writes);
  const phaseFree = clocked.length > 0 && !d.seq.some((s) => readRanges(s.c, []).some((r) => clocked.some((x) => overlaps(r, x))));

  let initCode = "";
  for (const i of d.init) initCode += statementJs(i, ref);
  const combCode = order.map((i) => nodes[i].code).join("\n");
  const regList = [...regs];
  const next = dict<string>();
  regList.forEach((r, k) => { next[r] = `p[${k}]`; });
  let seqCode = regList.map((r, k) => `p[${k}]=${ref(r)};`).join("");
  for (const s of d.seq) seqCode += statementJs(s.c, (n) => next[n], true);
  seqCode += regList.map((r, k) => `${ref(r)}=p[${k}];`).join("");

  const factory = new Function("v", "p", `return {init(){${initCode}},comb(){${combCode}},edge(){${seqCode}}};`) as (v: Value[], p: Value[]) => { init(): void; comb(): void; edge(): void };
  const v: Value[] = new Array(names.length).fill(big ? 0n : 0);
  const p: Value[] = new Array(regList.length).fill(big ? 0n : 0);
  const f = factory(v, p);
  f.init();
  f.comb();
  let settled = true;
  const byName = dict<Port>();
  d.ports.forEach((x) => { byName[x.name] = x; });
  return {
    top,
    ports: d.ports,
    clock: topClock,
    clockBit,
    registers: regList.length,
    signals: names.length,
    wide: big,
    write(name, value) {
      if (!byName[name] || byName[name].dir !== "input") throw new NetlistError(`No such input: ${name}`);
      const w = byName[name].width;
      v[index[name]] = big ? BigInt(value) & ((1n << BigInt(w)) - 1n) : w >= 32 ? Number(value) >>> 0 : Number(value) % 2 ** w;
      settled = false;
    },
    read(name) { return v[index[name]]; },
    settle() { f.comb(); settled = true; },
    reset() {
      const inputs = d.ports.filter((x) => x.dir === "input").map((x) => [index[x.name], v[index[x.name]]] as const);
      v.fill(big ? 0n : 0); p.fill(big ? 0n : 0); f.init();
      for (const [i, x] of inputs) v[i] = x;
      f.comb();
      settled = true;
    },
    step(cycles = 1) {
      const at = topClock === null ? -1 : index[topClock];
      const clock = (high: boolean) => {
        if (at < 0 || clockBit === null) return;
        if (big) { const bit = 1n << BigInt(clockBit), value = v[at] as bigint; v[at] = high ? value | bit : value & ~bit; }
        else { const bit = 2 ** clockBit, value = v[at] as number, set = Math.floor(value / bit) % 2 === 1; v[at] = high ? (set ? value : value + bit) : (set ? value - bit : value); }
      };
      if (!settled) { clock(false); f.comb(); settled = true; }
      // When no register reads a signal derived from the clock, the clock-high settle cannot change any register update.
      if (phaseFree) { for (let i = 0; i < cycles; i++) { f.edge(); f.comb(); } return; }
      for (let i = 0; i < cycles; i++) { clock(true); f.comb(); f.edge(); f.comb(); clock(false); f.comb(); }
    },
    signal(name) { return name in index ? v[index[name]] : undefined; }
  };
}
