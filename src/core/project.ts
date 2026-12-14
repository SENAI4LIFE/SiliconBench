import { assertDataBudget } from "./budgets.ts";
import { assertCircuitLimits } from "../circuit/model.ts";
import { readCustomParts } from "../circuit/parts/custom.ts";
import { validateDocs, type DocPage } from "./docs.ts";
import { validateTests, type TestSuite } from "./tests.ts";
import { validateSources, validateVhdlOptions, type SourceFile, type VhdlOptions } from "./synth.ts";

export const PROJECT_FORMAT = "siliconbench-project";
export const PROJECT_FORMAT_VERSION = 1;

export interface ProjectPackage {
  format: typeof PROJECT_FORMAT;
  formatVersion: number;
  name: string;
  board?: string;
  origin?: "boardview" | "inspection";
  top?: string;
  clockHz: number;
  netlist?: string;
  sources?: SourceFile[];
  vhdl?: VhdlOptions;
  constraints?: { name: string; text: string };
  details?: [string, string][];
  roles?: Record<string, string>;
  roleLabel?: string;
  docs?: DocPage[];
  tests?: TestSuite[];
  circuit?: unknown;
  bitstream?: Bitstream;
}

export interface Bitstream { name: string; base64: string; sha256: string; reports?: { name: string; text: string }[] }

export const MAX_BITSTREAM = 24 * 1024 * 1024;
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function validateBitstream(raw: unknown): Bitstream {
  const b = raw as Partial<Bitstream> | null;
  if (!b || typeof b !== "object") throw new Error("Project bitstream must be an object");
  if (typeof b.name !== "string" || !/^[\w .-]{1,80}\.sof$/i.test(b.name)) throw new Error("Project bitstream needs a .sof file name");
  if (typeof b.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(b.sha256)) throw new Error("Project bitstream needs a SHA-256 hash");
  const data = b.base64;
  const badData = () => new Error("Project bitstream data must be canonical base64 within 24 MiB");
  if (typeof data !== "string" || !data.length || data.length % 4 || data.length > MAX_BITSTREAM * 4 / 3 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw badData();
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  if (padding && BASE64.indexOf(data[data.length - padding - 1]) % (padding === 2 ? 16 : 4)) throw badData();

  const bit: Bitstream = { name: b.name, sha256: b.sha256, base64: data };
  if (b.reports !== undefined) {
    if (!Array.isArray(b.reports) || b.reports.length > 8 || b.reports.some((r) =>
      !r || typeof r.name !== "string" || !r.name.trim() || r.name.length > 80 ||
      typeof r.text !== "string" || r.text.length > 256 * 1024)) throw new Error("Project bitstream reports must be up to 8 named texts");
    bit.reports = b.reports.map(({ name, text }) => ({ name, text }));
  }
  return bit;
}

/** A boardview or inspection project may have no netlist: it opens for PCB inspection only. */
export function isPcbOnly(project: Pick<ProjectPackage, "board" | "origin" | "netlist">): boolean {
  return project.board !== undefined && (project.origin === "boardview" || project.origin === "inspection") && project.netlist === undefined;
}

const rate = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n <= 1e9 ? n : 1000; };

export function normalizeProject(raw: unknown): ProjectPackage {
  if (!raw || typeof raw !== "object") throw new Error("Project package must be a JSON object");
  assertDataBudget(raw);
  const r = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);
  if (r.format === PROJECT_FORMAT) {
    if (r.formatVersion !== PROJECT_FORMAT_VERSION) throw new Error(`Unsupported project formatVersion ${String(r.formatVersion)}`);
    const p = r as unknown as ProjectPackage;
    if (!str(p.name)) throw new Error("Project package needs a name");
    if (p.board !== undefined && !str(p.board)) throw new Error("Project board id must be a non-empty string");
    if (p.origin !== undefined && p.origin !== "boardview" && p.origin !== "inspection") throw new Error("Project origin must be \"boardview\" or \"inspection\"");
    const pcbOnly = isPcbOnly(p);
    if (p.board !== undefined ? !pcbOnly && !str(p.netlist) : p.netlist !== undefined && typeof p.netlist !== "string") throw new Error("Project package has no netlist");
    if ((p.board !== undefined && !pcbOnly) || p.constraints !== undefined) {
      if (!p.constraints || typeof p.constraints.text !== "string" || typeof p.constraints.name !== "string") throw new Error("Project package has no constraints");
    }
    if (p.top !== undefined && typeof p.top !== "string") throw new Error("Project top must be a string");
    if (p.details !== undefined && !(Array.isArray(p.details) && p.details.every((d) => Array.isArray(d) && typeof d[0] === "string" && typeof d[1] === "string"))) throw new Error("Project details must be [label, value] pairs");
    if (p.roles !== undefined && !(p.roles && typeof p.roles === "object" && !Array.isArray(p.roles) && Object.values(p.roles).every((v) => typeof v === "string"))) throw new Error("Project roles must map component ids to text");
    if (p.roleLabel !== undefined && typeof p.roleLabel !== "string") throw new Error("Project roleLabel must be a string");
    assertCircuitLimits(p.circuit);
    const circuit = p.circuit as { customParts?: unknown } | undefined;
    return { ...p, ...(circuit?.customParts !== undefined ? { circuit: { ...circuit, customParts: readCustomParts(circuit.customParts) } } : {}), clockHz: rate(p.clockHz), ...(p.sources !== undefined ? { sources: validateSources(p.sources) } : {}), ...(p.vhdl !== undefined ? { vhdl: typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__ ? undefined : validateVhdlOptions(p.vhdl) } : {}), ...(p.docs !== undefined ? { docs: validateDocs(p.docs) } : {}), ...(p.tests !== undefined ? { tests: validateTests(p.tests) } : {}), ...(p.bitstream !== undefined ? { bitstream: validateBitstream(p.bitstream) } : {}) };
  }
  if (r.format !== undefined) throw new Error(`Unknown project format ${String(r.format)}`);
  if (typeof r.netlist === "string") {
    const field = (old: string, current: string, fallback?: unknown) => r[old] !== undefined ? r[old] : r[current] !== undefined ? r[current] : fallback;
    return normalizeProject({
      format: PROJECT_FORMAT,
      formatVersion: PROJECT_FORMAT_VERSION,
      name: field("nome", "name", "project"),
      board: field("placa", "board", "c5g"),
      top: field("topo", "top"),
      clockHz: rate(r.clockHz),
      netlist: r.netlist,
      constraints: { name: "project.qsf", text: r.qsf === undefined ? "" : r.qsf },
      details: field("detalhes", "details"),
      roles: field("papeis", "roles"),
      roleLabel: field("rotuloPapel", "roleLabel"),
      docs: r.docs,
      tests: r.tests,
      sources: r.sources
    });
  }
  throw new Error("Not a SiliconBench project package");
}
