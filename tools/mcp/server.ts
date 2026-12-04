import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { benchTools } from "./bench.ts";
import { checkArgs, tools as baseTools, type Context } from "./tools.ts";

const tools = [...baseTools, ...benchTools];

const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_LINE = 8 * 1024 * 1024;
export function receiveLines(input: Readable, line: (s: string) => void, oversized: () => void, maxBytes = MAX_LINE) {
  let buffer = Buffer.alloc(0), size = 0, dropping = false;
  input.on("data", (chunk: Buffer | string) => {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let start = 0;
    while (start < data.length) {
      const newline = data.indexOf(10, start), end = newline < 0 ? data.length : newline;
      const length = end - start;
      if (!dropping && size + length > maxBytes) { buffer = Buffer.alloc(0); size = 0; dropping = true; oversized(); }
      if (!dropping && length) {
        if (size + length > buffer.length) {
          const grown = Buffer.allocUnsafe(Math.min(maxBytes, Math.max(size + length, buffer.length * 2, 4096)));
          buffer.copy(grown, 0, 0, size); buffer = grown;
        }
        data.copy(buffer, size, start, end); size += length;
      }
      if (newline < 0) break;
      if (!dropping) line(buffer.toString("utf8", 0, size));
      size = 0; dropping = false; start = newline + 1;
    }
  });
  input.on("end", () => { if (!dropping && size) line(buffer.toString("utf8", 0, size)); buffer = Buffer.alloc(0); size = 0; });
}
const INSTRUCTIONS = "SiliconBench tools for FPGA board packages and projects. Start with list_boards and describe_board; use format_reference for the file formats. scaffold_board creates a new board, validate_board checks it, check_constraints compares a pin file with a board, package_project builds a project package, and simulate and run_tests execute a package without a browser. compile_model turns an int8 model into Arduino firmware; bench_open, bench_run, bench_read, bench_set, bench_serial and bench_close let an agent observe and operate a circuit headlessly. File paths must be inside the SiliconBench folder or a folder given with --allow.";

interface Request { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> }
type Response = { jsonrpc: "2.0"; id: string | number | null; result?: unknown; error?: { code: number; message: string } };

export function createServer(ctx: Context, version: string) {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const reply = (id: Request["id"], result: unknown): Response => ({ jsonrpc: "2.0", id: id ?? null, result });
  const fail = (id: Request["id"], code: number, message: string): Response => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
  return function handle(msg: unknown): Response | null {
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) return fail(null, -32600, "Invalid request");
    const req = msg as Request;
    if (req.jsonrpc !== "2.0" || typeof req.method !== "string" || (req.id !== undefined && req.id !== null && typeof req.id !== "string" && typeof req.id !== "number")) return fail(typeof req.id === "string" || typeof req.id === "number" ? req.id : null, -32600, "Invalid request");
    if (req.params !== undefined && (!req.params || typeof req.params !== "object" || Array.isArray(req.params))) return req.id === undefined ? null : fail(req.id, -32602, "params must be an object");
    if (req.id === undefined) return null;
    switch (req.method) {
      case "initialize": {
        const asked = req.params?.protocolVersion;
        return reply(req.id, { protocolVersion: typeof asked === "string" && VERSIONS.includes(asked) ? asked : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: "siliconbench", version }, instructions: INSTRUCTIONS });
      }
      case "ping": return reply(req.id, {});
      case "tools/list": return reply(req.id, { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
      case "tools/call": {
        const name = req.params?.name;
        const tool = typeof name === "string" ? byName.get(name) : undefined;
        if (!tool) return fail(req.id, -32602, typeof name === "string" ? `Unknown tool ${name}` : "params.name must be a string");
        try {
          const args = req.params?.arguments ?? {};
          checkArgs(tool.inputSchema, args);
          const result = tool.run(args as Record<string, unknown>, ctx);
          return reply(req.id, { content: [{ type: "text", text: JSON.stringify(result, null, 1) }], structuredContent: result });
        } catch (e) {
          return reply(req.id, { content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], isError: true });
        }
      }
      default: return fail(req.id, -32601, `Method ${req.method} not found`);
    }
  };
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const { values } = parseArgs({ options: { allow: { type: "string", multiple: true }, help: { type: "boolean", short: "h", default: false } } });
  if (values.help) {
    console.log("Usage: node tools/mcp/server.ts [--allow <folder>]...\nModel Context Protocol server over stdio. Files are read and written only inside the SiliconBench folder and the folders given with --allow.");
    return;
  }
  const version = (JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as { version: string }).version;
  const handle = createServer({ root, allow: (values.allow ?? []).map((p) => resolve(p)) }, version);
  const send = (r: Response) => process.stdout.write(JSON.stringify(r) + "\n");
  receiveLines(process.stdin, (line) => {
    if (!line.trim()) return;
    let msg: unknown;
    try { msg = JSON.parse(line); } catch { send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); return; }
    const out = handle(msg);
    if (out) send(out);
  }, () => send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request too large" } }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
