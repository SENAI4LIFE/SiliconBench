import { validateDocs, type DocPage } from "./docs.ts";
import { validateTests, type TestSuite } from "./tests.ts";

export const PROJECT_FORMAT = "siliconbench-project";
export const PROJECT_FORMAT_VERSION = 1;

export interface ProjectPackage {
  format: typeof PROJECT_FORMAT;
  formatVersion: number;
  name: string;
  board: string;
  top?: string;
  clockHz: number;
  netlist: string;
  constraints: { name: string; text: string };
  details?: [string, string][];
  roles?: Record<string, string>;
  roleLabel?: string;
  docs?: DocPage[];
  tests?: TestSuite[];
  /** Circuit builder document (parts, wires and solder joints), validated when loaded. */
  circuit?: unknown;
}

const rate = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n <= 1e9 ? n : 1000; };

export function normalizeProject(raw: unknown): ProjectPackage {
  if (!raw || typeof raw !== "object") throw new Error("Project package must be a JSON object");
  const r = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);
  if (r.format === PROJECT_FORMAT) {
    if (r.formatVersion !== PROJECT_FORMAT_VERSION) throw new Error(`Unsupported project formatVersion ${String(r.formatVersion)}`);
    const p = r as unknown as ProjectPackage;
    if (!str(p.netlist)) throw new Error("Project package has no netlist");
    if (!p.constraints || typeof p.constraints.text !== "string" || typeof p.constraints.name !== "string") throw new Error("Project package has no constraints");
    if (!str(p.name) || !str(p.board)) throw new Error("Project package needs a name and a board");
    if (p.top !== undefined && typeof p.top !== "string") throw new Error("Project top must be a string");
    if (p.details !== undefined && !(Array.isArray(p.details) && p.details.every((d) => Array.isArray(d) && typeof d[0] === "string" && typeof d[1] === "string"))) throw new Error("Project details must be [label, value] pairs");
    if (p.roles !== undefined && !(p.roles && typeof p.roles === "object" && !Array.isArray(p.roles) && Object.values(p.roles).every((v) => typeof v === "string"))) throw new Error("Project roles must map component ids to text");
    if (p.roleLabel !== undefined && typeof p.roleLabel !== "string") throw new Error("Project roleLabel must be a string");
    return { ...p, clockHz: rate(p.clockHz), ...(p.docs !== undefined ? { docs: validateDocs(p.docs) } : {}), ...(p.tests !== undefined ? { tests: validateTests(p.tests) } : {}) };
  }
  if (r.format !== undefined) throw new Error(`Unknown project format ${String(r.format)}`);
  if (typeof r.netlist === "string") {
    return {
      format: PROJECT_FORMAT,
      formatVersion: PROJECT_FORMAT_VERSION,
      name: str(r.nome) ?? str(r.name) ?? "project",
      board: str(r.placa) ?? str(r.board) ?? "c5g",
      top: str(r.topo) ?? str(r.top),
      clockHz: rate(r.clockHz),
      netlist: r.netlist,
      constraints: { name: "project.qsf", text: typeof r.qsf === "string" ? r.qsf : "" },
      details: Array.isArray(r.detalhes) ? (r.detalhes as [string, string][]) : undefined,
      roles: (r.papeis as Record<string, string>) ?? undefined,
      roleLabel: str(r.rotuloPapel)
    };
  }
  throw new Error("Not a SiliconBench project package");
}
