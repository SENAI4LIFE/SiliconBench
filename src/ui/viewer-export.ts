import { resourceDataUrl } from "./resources.ts";
import type { BoardPackage } from "../core/board.ts";
import type { ProjectPackage } from "../core/project.ts";

import type { ViewId, ViewerLayout } from "./workbench.ts";
export interface ViewerOptions { title?: string; subtitle?: string; views?: ViewId[]; layout?: ViewerLayout }

/** True when the project's circuit has parts but does not place the FPGA board template. */
export function isCircuitOnly(project: ProjectPackage): boolean {
  const parts = (project.circuit as { parts?: { type?: string }[] } | undefined)?.parts;
  return Array.isArray(parts) && parts.length > 0 && !parts.some((p) => p?.type === "fpga-board");
}

const DATA = /(<script type="application\/gzip\+base64" id="siliconbench-data">)[\s\S]*?(<\/script>)/;

async function gzipBase64(text: string): Promise<string> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Only trusted HTML children can supply executable template text. */
export function templateFromDocument(doc: Document): string | null {
  const child = (parent: Element, id: string, tag: string, type: string) => {
    const found = [...parent.children].filter(e => e.id === id);
    const el = found[0];
    return found.length === 1 && el.namespaceURI === "http://www.w3.org/1999/xhtml" && el.localName === tag && (el.getAttribute("type") ?? "") === type ? el : null;
  };
  const app = child(doc.body, "siliconbench-app", "script", "application/gzip+base64");
  const boot = child(doc.body, "siliconbench-boot", "script", "");
  const style = child(doc.head, "siliconbench-style", "style", "");
  if (!app || !boot || !style || !/^[A-Za-z0-9+/=\s]+$/.test(app.textContent ?? "")) return null;
  const icon = [...doc.head.children].find(el => el.namespaceURI === "http://www.w3.org/1999/xhtml" && el.localName === "link" && el.getAttribute("rel") === "icon" && el.getAttribute("type") === "image/svg+xml");
  const href = icon?.getAttribute("href") ?? "";
  const favicon = /^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+={0,2}$/.test(href) ? `<link rel="icon" type="image/svg+xml" href="${href}">` : "";
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>SiliconBench</title>${favicon}<style id="siliconbench-style">${style.textContent}</style></head><body>\n<script type="application/gzip+base64" id="siliconbench-data"></script>\n<script type="application/gzip+base64" id="siliconbench-app">${app.textContent}</script>\n<script id="siliconbench-boot">${boot.textContent}</script>\n</body></html>\n`;
}

// Captured before application content is mounted; later DOM changes cannot alter it.
const initialTemplate = typeof document === "undefined" ? null : templateFromDocument(document);
export async function viewerTemplate(base: string, doc: Document = document): Promise<string> {
  const local = doc === globalThis.document ? initialTemplate : templateFromDocument(doc);
  if (local) return local;
  const r = await fetch(`${base}viewer.html`);
  if (!r.ok) throw new Error("The HTML viewer template is not available in this build");
  const verified = templateFromDocument(new DOMParser().parseFromString(await r.text(), "text/html"));
  if (!verified) throw new Error("The HTML viewer template is invalid");
  return verified;
}

const escText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/** Builds a self-contained HTML page that opens the project on its board. */
export async function buildViewer(template: string, board: BoardPackage, project: ProjectPackage, opt: ViewerOptions = {}): Promise<string> {
  if (!DATA.test(template)) throw new Error("The HTML viewer template has no data slot");
  const embedded = structuredClone(project);
  const resources = new Map<string, Promise<string>>();
  for (const page of embedded.docs ?? []) for (const block of page.blocks) if (block.type === "image" || block.type === "pdf") {
    const key = block.type + ":" + block.src;
    if (!resources.has(key)) resources.set(key, resourceDataUrl(block.src, block.type));
    block.src = await resources.get(key)!;
  }
  const data = { options: { ...(opt.title ? { title: opt.title } : {}), ...(opt.subtitle ? { subtitle: opt.subtitle } : {}), ...(opt.views ? { views: opt.views } : {}), ...(opt.layout ? { layout: opt.layout } : {}) }, board, project: embedded };
  const packed = await gzipBase64(JSON.stringify(data));
  let html = template.replace(DATA, (_, a: string, b: string) => `${a}${packed}${b}`);
  if (opt.title) html = html.replace(/<title>[^<]*<\/title>/, () => `<title>${escText(opt.title!)}</title>`);
  return html;
}
