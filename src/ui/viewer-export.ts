import type { BoardPackage } from "../core/board.ts";
import type { ProjectPackage } from "../core/project.ts";

export interface ViewerOptions { title?: string; subtitle?: string }

const DATA = /(<script type="application\/gzip\+base64" id="siliconbench-data">)[\s\S]*?(<\/script>)/;

async function gzipBase64(text: string): Promise<string> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** The single-file viewer shell: from this page when it is itself a single file, else viewer.html next to the app. */
export async function viewerTemplate(base: string, doc: Document = document): Promise<string> {
  const app = doc.getElementById("siliconbench-app"), boot = doc.getElementById("siliconbench-boot"), style = doc.getElementById("siliconbench-style");
  if (app && boot && style) {
    const icon = doc.querySelector<HTMLLinkElement>('link[rel="icon"]')?.getAttribute("href") ?? "";
    return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>SiliconBench</title>${icon.startsWith("data:") ? `<link rel="icon" href="${icon}" type="image/svg+xml">` : ""}<style id="siliconbench-style">${style.textContent}</style></head><body>\n<script type="application/gzip+base64" id="siliconbench-data"></script>\n<script type="application/gzip+base64" id="siliconbench-app">${app.textContent}</script>\n<script id="siliconbench-boot">${boot.textContent}</script>\n</body></html>\n`;
  }
  const r = await fetch(`${base}viewer.html`);
  if (!r.ok) throw new Error("The HTML viewer template is not available in this build");
  return r.text();
}

const escText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/** Builds a self-contained HTML page that opens the project on its board. */
export async function buildViewer(template: string, board: BoardPackage, project: ProjectPackage, opt: ViewerOptions = {}): Promise<string> {
  if (!DATA.test(template)) throw new Error("The HTML viewer template has no data slot");
  const data = { options: { ...(opt.title ? { title: opt.title } : {}), ...(opt.subtitle ? { subtitle: opt.subtitle } : {}) }, board, project };
  const packed = await gzipBase64(JSON.stringify(data));
  let html = template.replace(DATA, (_, a: string, b: string) => `${a}${packed}${b}`);
  if (opt.title) html = html.replace(/<title>[^<]*<\/title>/, `<title>${escText(opt.title)}</title>`);
  return html;
}
