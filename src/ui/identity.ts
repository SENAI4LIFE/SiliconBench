import type { ProjectPackage } from "../core/project.ts";

/** Content identity: independent designs and updated originals use separate caches. */
export function fingerprint(value: unknown): string {
  const text = JSON.stringify(value) ?? "";
  let a = 2166136261, b = 5381;
  for (let i = 0; i < text.length; i++) { a = Math.imul(a ^ text.charCodeAt(i), 16777619); b = Math.imul(b, 33) ^ text.charCodeAt(i); }
  return `${(a >>> 0).toString(16)}-${(b >>> 0).toString(16)}-${text.length}`;
}
export const projectIdentity = (p: ProjectPackage) => fingerprint([p.board, p.name, p.top, p.clockHz, p.netlist, p.constraints]);
