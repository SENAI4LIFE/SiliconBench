import { assertDataBudget, boundedBytes, compressionFeature, PACKAGE_BYTES } from "../core/budgets.ts";
import { validateDocs } from "../core/docs.ts";
import { resourceDataUrl } from "./resources.ts";
import type { BoardPackage } from "../core/board.ts";
import type { ProjectPackage } from "../core/project.ts";
import type { CircuitDoc } from "../circuit/model.ts";
import { exportBoardFills } from "../circuit/pcb-load.ts";
import { viewerBoard, viewerProject } from "./viewer-project.ts";
export { isCircuitOnly } from "./viewer-project.ts";

import type { ViewId, ViewerLayout } from "./workbench.ts";
export interface ViewerOptions { title?: string; subtitle?: string; views?: ViewId[]; layout?: ViewerLayout }

const DATA = /(<script type="application\/gzip\+base64" id="siliconbench-data">)[\s\S]*?(<\/script>)/;

async function gzipBase64(text: string): Promise<string> {
  const stream = new Blob([text]).stream().pipeThrough(compressionFeature("CompressionStream", "gzip"));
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
  const css = child(doc.head, "siliconbench-css", "script", "application/gzip+base64");
  if (css && !/^[A-Za-z0-9+/=\s]+$/.test(css.textContent ?? "")) return null;
  const packedCss = css ? `<script id="siliconbench-css" type="application/gzip+base64">${css.textContent}</script>` : "";
  const notices = child(doc.head, "siliconbench-notices", "script", "text/plain")?.textContent ?? "";
  if (/<\/script/i.test(notices)) return null;
  const icon = [...doc.head.children].find(el => el.namespaceURI === "http://www.w3.org/1999/xhtml" && el.localName === "link" && el.getAttribute("rel") === "icon" && el.getAttribute("type") === "image/svg+xml");
  const href = icon?.getAttribute("href") ?? "";
  const favicon = /^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+={0,2}$/.test(href) ? `<link rel="icon" type="image/svg+xml" href="${href}">` : "";
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>SiliconBench</title>${favicon}<script type="text/plain" id="siliconbench-notices">${notices}</script><style id="siliconbench-style">${css ? "" : style.textContent}</style>${packedCss}</head><body>\n<script type="application/gzip+base64" id="siliconbench-data"></script>\n<script type="application/gzip+base64" id="siliconbench-app" data-viewer="true">${app.textContent}</script>\n<script id="siliconbench-boot">${boot.textContent}</script>\n</body></html>\n`;
}

function localTemplate(doc: Document): { html?: string; packed?: string } {
  const scripts = [...doc.body.children].filter(el => el.namespaceURI === "http://www.w3.org/1999/xhtml" && el.localName === "script");
  const app = scripts.find(el => el.id === "siliconbench-app");
  if (app?.getAttribute("data-viewer") === "true") return { html: templateFromDocument(doc) ?? undefined };
  const carriers = scripts.filter(el => el.id === "siliconbench-viewer-template" && el.getAttribute("type") === "application/gzip+base64");
  const packed = carriers.length === 1 ? carriers[0].textContent ?? "" : "";
  return /^[A-Za-z0-9+/=\s]+$/.test(packed) ? { packed } : {};
}

// Capture executable template text before mounting app content.
const initialTemplate = typeof document === "undefined" ? {} : localTemplate(document);
export async function viewerTemplate(base: string, doc: Document = document): Promise<string> {
  const local = doc === globalThis.document ? initialTemplate : localTemplate(doc);
  if (local.html) return local.html;
  let text: string;
  if (local.packed) {
    const bytes = Uint8Array.from(atob(local.packed.trim()), c => c.charCodeAt(0));
    text = new TextDecoder().decode(await boundedBytes(new Blob([bytes]).stream().pipeThrough(compressionFeature("DecompressionStream", "gzip")), PACKAGE_BYTES));
  } else {
    const r = await fetch(`${base}viewer.html`);
    if (!r.ok) throw new Error("The HTML viewer template is not available in this build");
    text = await r.text();
  }
  const verified = templateFromDocument(new DOMParser().parseFromString(text, "text/html"));
  if (!verified) throw new Error("The HTML viewer template is invalid");
  return verified;
}

const escText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

export async function buildViewer(template: string, board: BoardPackage | undefined, project: ProjectPackage, opt: ViewerOptions = {}): Promise<string> {
  if (!DATA.test(template)) throw new Error("The HTML viewer template has no data slot");
  if (project.board && !board) throw new Error("The viewer has no embedded project or board.");
  const embedded = viewerProject(project);
  const resources = new Map<string, Promise<string>>();
  let resourceCharacters = 0;
  for (const page of embedded.docs ?? []) for (const block of page.blocks) if (block.type === "image" || block.type === "pdf") {
    const key = block.type + ":" + block.src;
    if (!resources.has(key)) resources.set(key, resourceDataUrl(block.src, block.type));
    block.src = await resources.get(key)!;
    resourceCharacters += block.src.length;
    if (resourceCharacters > 48 * 1024 * 1024) throw new Error("Documentation exceeds the collection limit");
  }
  if (embedded.docs) validateDocs(embedded.docs);
  const pcbFills = await exportBoardFills(((embedded.circuit as CircuitDoc | undefined)?.parts ?? []).map(p => p.type));
  const data = { options: { viewer: true, ...(opt.title ? { title: opt.title } : {}), ...(opt.subtitle ? { subtitle: opt.subtitle } : {}), ...(opt.views ? { views: opt.views } : {}), ...(opt.layout ? { layout: opt.layout } : {}) }, ...(project.board && board ? { board: viewerBoard(board) } : {}), project: embedded,
    ...(Object.keys(pcbFills).length ? { pcbFills } : {}) };
  assertDataBudget(data);
  const packed = await gzipBase64(JSON.stringify(data));
  let html = template.replace(DATA, (_, a: string, b: string) => `${a}${packed}${b}`);
  if (opt.title) html = html.replace(/<title>[^<]*<\/title>/, () => `<title>${escText(opt.title!)}</title>`);
  return html;
}
