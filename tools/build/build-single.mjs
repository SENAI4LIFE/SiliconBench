import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { normalizeProject, PROJECT_FORMAT, PROJECT_FORMAT_VERSION } from "../../src/core/project.ts";
import { parseBoardview } from "../../src/importers/boardview.ts";
import { pcbToBoard } from "../../src/core/pcb-package.ts";
import { parseKicadDocument } from "../../src/importers/kicad-pcb.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const { values: a } = parseArgs({
  options: {
    project: { type: "string" },
    board: { type: "string" },
    "board-file": { type: "string" },
    boardview: { type: "string" },
    pcb: { type: "string" },
    "pcb-view": { type: "boolean", default: false },
    out: { type: "string" },
    title: { type: "string" },
    subtitle: { type: "string" },
    extension: { type: "string" },
    docs: { type: "string" },
    tests: { type: "string" },
    "legacy-api": { type: "boolean", default: false },
    "main-thread": { type: "boolean", default: false },
    template: { type: "boolean", default: false },
    editor: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false }
  }
});
if (a.help) {
  console.log(`Usage: node tools/build/build-single.mjs [--project p.json [--editor]] [--board id | --board-file b.json | --boardview f.brd | --pcb f.kicad_pcb] [--out file.html]
       [--title text] [--subtitle text] [--extension snippet.html] [--docs docs.json] [--tests tests.json] [--pcb-view] [--legacy-api] [--main-thread]
--boardview imports a .brd, .bvr, .cad or .bdv boardview as the board. Without --project it builds a PCB inspection project with no netlist.
--pcb imports a KiCad board (.kicad_pcb) or a boardview as the board. Without --project it builds a PCB inspection project with no netlist.
--pcb-view opens the project directly in the PCB view, beside its docs when it has any. The board needs a PCB document (--boardview, --pcb, or a --board-file saved from the Import page).
--extension accepts trusted executable HTML only. It runs with full page privileges and can access project data and browser storage. Never pass untrusted snippets.
Builds one self-contained HTML file from dist-single (run "npm run build:single" first).`);
  process.exit(0);
}

if (a.boardview && a.pcb) throw new Error("--pcb replaces --boardview");
const pcbFile = a.boardview ?? a.pcb;
const flag = a.boardview ? "--boardview" : "--pcb";
if (pcbFile && (a.board || a["board-file"])) throw new Error(`${flag} replaces --board and --board-file`);
if (pcbFile && a["legacy-api"]) throw new Error(`--legacy-api needs an FPGA board, not ${a.boardview ? "a boardview" : "an imported PCB"}`);
let boardview = null, origin = "boardview";
if (pcbFile) {
  const kicad = !a.boardview && /\.kicad_pcb$/i.test(pcbFile);
  if (a.pcb && !kicad && !/\.(brd|bvr|cad|bdv)$/i.test(pcbFile)) throw new Error("--pcb takes a .kicad_pcb board or a .brd, .bvr, .cad or .bdv boardview");
  origin = kicad ? "inspection" : "boardview";
  boardview = pcbToBoard(kicad ? parseKicadDocument(readFileSync(pcbFile, "utf8"), basename(pcbFile).replace(/\.[^.]+$/, "")) : parseBoardview(readFileSync(pcbFile), basename(pcbFile)));
  boardview.def.id = `${kicad ? "pcb" : "boardview"}-${basename(pcbFile).toLowerCase().replace(/\.[^.]+$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "board"}`;
}
const viewerPage = !!(a.template || ((a.project || boardview) && !a.editor && !a["legacy-api"]));
const dist = join(root, viewerPage ? "dist-viewer" : "dist-single");
const entry = join(dist, viewerPage ? "viewer.html" : "index.html");
if (!existsSync(entry)) throw new Error(viewerPage ? "Build the viewer entry first: vite build --mode viewer" : "dist-single/index.html not found: run `vite build --mode single` first");
const pack = (text) => gzipSync(Buffer.from(text, "utf8"), { level: 9 }).toString("base64");
const escAttr = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

let html = readFileSync(entry, "utf8");
const scripts = [], styles = [];
html = html.replace(/<script\b[^>]*\bsrc="\.?\/?([^"]+)"[^>]*><\/script>\s*/g, (_, src) => { scripts.push(readFileSync(join(dist, src), "utf8")); return ""; });
html = html.replace(/<link\b[^>]*rel="stylesheet"[^>]*href="\.?\/?([^"]+)"[^>]*>\s*/g, (_, href) => { styles.push(readFileSync(join(dist, href), "utf8")); return ""; });
html = html.replace(/<link\b[^>]*rel="(?:manifest|apple-touch-icon)"[^>]*>\s*/g, "").replace(/<link\b[^>]*rel="icon"[^>]*type="image\/png"[^>]*>\s*/g, "");
const icon = readFileSync(join(root, "public", "icon.svg"), "utf8");
html = html.replace(/<link rel="icon" href="[^"]*" type="image\/svg\+xml">/, `<link rel="icon" href="data:image/svg+xml;base64,${Buffer.from(icon).toString("base64")}" type="image/svg+xml">`);
if (!scripts.length) throw new Error("No application script found in dist-single/index.html");

const data = { options: { legacyApi: a["legacy-api"], mainThread: a["main-thread"] || a["legacy-api"], ...(viewerPage && (a.project || boardview) ? { viewer: true } : {}) } };
if (a.title) data.options.title = a.title;
if (a.subtitle) data.options.subtitle = a.subtitle;
let project = null;
if (a.project) { project = JSON.parse(readFileSync(a.project, "utf8")); data.project = project; }
if (boardview) {
  project = project ? { ...normalizeProject(project), board: boardview.def.id, origin } : { format: PROJECT_FORMAT, formatVersion: PROJECT_FORMAT_VERSION, name: basename(pcbFile).replace(/\.[^.]+$/, ""), board: boardview.def.id, origin, clockHz: 1000 };
  data.project = project;
}
if (a.tests) { if (!project) throw new Error("--tests needs --project, --boardview or --pcb"); project.tests = JSON.parse(readFileSync(a.tests, "utf8")); }
if (a.docs) { if (!project) throw new Error("--docs needs --project, --boardview or --pcb"); project.docs = JSON.parse(readFileSync(a.docs, "utf8")); }
const projectBoard = project ? normalizeProject(project).board : undefined;
const boardId = project && !projectBoard ? undefined : a.board ?? projectBoard ?? (!a.template && !a["board-file"] ? JSON.parse(readFileSync(join(root, "public", "boards", "index.json"), "utf8"))[0]?.id : undefined);
if (boardview) data.board = boardview;
else if (a["board-file"] && (!project || projectBoard)) data.board = JSON.parse(readFileSync(a["board-file"], "utf8"));
else if (boardId) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(String(boardId))) throw new Error(`Board id ${boardId} must be lowercase letters, digits and dashes`);
  const dir = join(root, "public", "boards", boardId);
  if (!existsSync(join(dir, "board.json"))) throw new Error(`Unknown board ${boardId}. Boards: ${readdirSync(join(root, "public", "boards"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).join(", ")}`);
  const def = JSON.parse(readFileSync(join(dir, "board.json"), "utf8"));
  const art = (name) => { if (typeof name !== "string" || !/^[\w][\w.-]*\.svg$/.test(name)) throw new Error(`Board ${boardId}: art file ${name} must be an .svg file name without folders`); return readFileSync(join(dir, name), "utf8"); };
  data.board = { def, front: art(def.art.front), ...(def.art.back ? { back: art(def.art.back) } : {}) };
}
if (a["pcb-view"]) {
  if (!project) throw new Error("--pcb-view needs --project, --boardview or --pcb");
  if (!data.board?.pcbDocument) throw new Error("--pcb-view needs a board with a PCB document: use --boardview, --pcb or a --board-file saved from the Import page");
  data.options.layout = project.docs?.length ? { layout: "2v", views: ["pcb", "notes"], focus: 0, maximised: null } : { layout: "1", views: ["pcb"], focus: 0, maximised: null };
}
if (a.title) html = html.replace(/<title>[^<]*<\/title>/, () => `<title>${escAttr(a.title)}</title>`);

const boot = `<script id="siliconbench-boot">(function(){var el=document.getElementById("siliconbench-app");if(typeof DecompressionStream==="undefined"){document.body.insertAdjacentHTML("beforeend","<p style=\\"font:16px sans-serif;margin:2em\\">This page needs a newer browser: Chrome or Edge 80, Firefox 113 or Safari 16.4.</p>");return}function unpack(carrier){var bin=Uint8Array.from(atob(carrier.textContent),function(c){return c.charCodeAt(0)});return new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream("gzip"))).text()}var css=document.getElementById("siliconbench-css");Promise.all([unpack(el),css?unpack(css):null]).then(function(parts){if(css)document.getElementById("siliconbench-style").textContent=parts[1];var s=document.createElement("script");s.textContent=parts[0];document.body.appendChild(s)})})();</script>`;
const extension = a.extension ? `<script type="application/octet-stream" id="siliconbench-extension">${Buffer.from(readFileSync(a.extension, "utf8"), "utf8").toString("base64")}</script>\n` : "";
// Embed the smaller viewer runtime for offline exports.
const viewerFile = join(root, "dist-viewer", "template.html");
const viewer = !viewerPage && existsSync(viewerFile) ? `<script type="application/gzip+base64" id="siliconbench-viewer-template">${pack(readFileSync(viewerFile, "utf8"))}</script>\n` : "";
const body = `${extension}${viewer}<script type="application/gzip+base64" id="siliconbench-data">${a.template ? "" : pack(JSON.stringify(data))}</script>
<script type="application/gzip+base64" id="siliconbench-app"${viewerPage ? ' data-viewer="true"' : ""}>${pack(scripts.join("\n;\n"))}</script>
${boot}
`;
// The notices travel with every page, because the bundler drops the ones in the libraries.
const notices = `<script type="text/plain" id="siliconbench-notices">\n${readFileSync(join(root, "THIRD-PARTY-NOTICES.txt"), "utf8")}</script>`;
const css = styles.join("\n");
const style = viewerPage && css
  ? `<style id="siliconbench-style"></style><script id="siliconbench-css" type="application/gzip+base64">${pack(css)}</script>`
  : `<style id="siliconbench-style">\n${css}\n</style>`;
html = html.replace("</head>", () => `${notices}\n${style}\n</head>`).replace("</body>", () => `${body}</body>`);
const out = a.out ?? join(root, "dist-single", "siliconbench.html");
writeFileSync(out, html);
console.log(`Wrote ${out} (${(Buffer.byteLength(html) / 1024).toFixed(0)} KB${data.board ? `, board ${data.board.def.id}` : ""}${project ? `, project ${project.name ?? project.nome}` : ""})`);
