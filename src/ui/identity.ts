import type { ProjectPackage } from "../core/project.ts";
import { storage } from "./dom.ts";

/** Content identity: independent designs and updated originals use separate caches. */
export function fingerprint(value: unknown): string {
  const text = JSON.stringify(value) ?? "";
  let a = 2166136261, b = 5381;
  for (let i = 0; i < text.length; i++) { a = Math.imul(a ^ text.charCodeAt(i), 16777619); b = Math.imul(b, 33) ^ text.charCodeAt(i); }
  return `${(a >>> 0).toString(16)}-${(b >>> 0).toString(16)}-${text.length}`;
}
export const projectIdentity = (p: ProjectPackage) => fingerprint([p.board, p.name, p.top, p.clockHz, p.netlist, p.constraints]);

/** Copy compatible legacy work once, keeping the original available for recovery. */
export function readCache<T>(key: string, legacyKey: string, decode: (value: unknown, legacy: boolean) => T | null, encode = (value: T) => JSON.stringify(value)): T | null {
  try {
    const current = storage.get(key), legacy = current === null;
    const raw = legacy ? storage.get(legacyKey) : current;
    if (raw === null) return null;
    const value = decode(JSON.parse(raw), legacy);
    if (legacy && value !== null) storage.set(key, encode(value));
    return value;
  } catch { return null; }
}
