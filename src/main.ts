import { PcbView } from "./ui/pcb-view/view.ts";
import { importedPcbPackages, importedCircuitPart, loadImportedPcbs, pcbToBoard, saveImportedPcb } from "./ui/pcb-view/packages.ts";
import { PCB_SCOPE } from "./ui/pcb-view/translations.ts";
import { PCB_LIMITS, type PcbDocument } from "./core/pcb.ts";
import { CATALOG } from "./circuit/catalog.ts";
import { diagnostic } from "./ui/diagnostics.ts";
import { validateGltfAllocations } from "./importers/gltf-limits.ts";
import "./ui/viewer-export.ts";
import "./ui/styles.css";
import { validateBoard, type BoardIndexEntry, type BoardPackage } from "./core/board.ts";
import { fetchBoard, fetchBoardIndex, readEmbedded, type Embedded } from "./core/loader.ts";
import { normalizeProject, PROJECT_FORMAT, PROJECT_FORMAT_VERSION, type ProjectPackage } from "./core/project.ts";
import { geometryToBoard } from "./importers/kicad-pcb.ts";
import { importerFor, importers, type ImportResult } from "./importers/index.ts";
import { $, download, esc, h, storage } from "./ui/dom.ts";
import { addTranslations, getLang, setLang, t, type Lang } from "./ui/i18n.ts";
import { icon } from "./ui/icons.ts";
import { installLegacyApi } from "./ui/legacy.ts";
import { buildLibrary } from "./ui/library.ts";
import { routeExternalLinks } from "./ui/external.ts";
import { loadThree } from "./ui/view3d.ts";
import { Workbench } from "./ui/workbench.ts";
import { editHdl } from "./ui/hdl-editor.ts";

const BOARDS = `${import.meta.env.BASE_URL}boards`;
const ICON_URL = `${import.meta.env.BASE_URL}icon.svg`;

type Theme = "system" | "light" | "dark";
const applyTheme = (th: Theme) => { if (th === "system") document.documentElement.removeAttribute("data-theme"); else document.documentElement.setAttribute("data-theme", th); storage.set("theme", th); };

function shell(embedded: Embedded | null): HTMLElement {
  const title = embedded?.options?.title ?? "SiliconBench";
  document.title = title;
  const app = h("div", { class: "sb-app" });
  app.innerHTML = `
  <header class="sb-topbar">
    <a class="sb-brand" href="./" data-home title="${t("Start page")}" aria-label="${t("Start page")}"><img src="" alt="" width="28" height="28" data-logo><b data-title>${esc(title)}</b><span class="sb-sep">/</span><span data-subtitle>${esc(embedded?.options?.subtitle ?? t("Simulator"))}</span></a>
    <nav class="sb-tabs" role="tablist" data-abas>
      <button role="tab" data-tab="board" aria-selected="true" aria-label="${t("Simulator")}">${icon("board")}<span>${t("Simulator")}</span></button>
      <button role="tab" data-tab="library" aria-selected="false" aria-label="${t("Library")}">${icon("breadboard")}<span>${t("Library")}</span></button>
      <button role="tab" data-tab="import" aria-selected="false" aria-label="${t("Import")}">${icon("import")}<span>${t("Import")}</span></button>
      <button role="tab" data-tab="sobre" aria-selected="false" aria-label="${t("Help")}">${icon("help")}<span>${t("Help")}</span></button>
    </nav>
    <div class="sb-tools">
      <label class="sb-tool" title="${t("Language")}">${icon("globe")}<select data-top="lang" aria-label="${t("Language")}"><option value="en">EN</option><option value="pt">PT</option></select></label>
      <div class="sb-menu"><button class="sb-tool" data-top="export" aria-label="${t("Export")}" aria-haspopup="menu" aria-expanded="false">${icon("download")}<span>${t("Export")}</span></button>
        <div role="menu" hidden>
          <button role="menuitem" data-export="png">${icon("camera")}${t("PNG image of the focused view")}</button>
          <button role="menuitem" data-export="svg">${icon("front")}${t("Board drawing (SVG)")}</button>
          <button role="menuitem" data-export="components">${icon("list")}${t("Component list (CSV)")}</button>
          <button role="menuitem" data-export="pins">${icon("pin")}${t("Pin table (CSV)")}</button>
          <button role="menuitem" data-export="viewer">${icon("doc")}${t("HTML viewer of the project (single file)")}</button>
          <button role="menuitem" data-export="layout">${icon("layout")}${t("Workspace layout (JSON)")}</button>
        </div></div>
      <button class="sb-tool" data-top="theme" title="${t("Theme")}">${icon("contrast")}<span>${t("System")}</span></button>
      <button class="sb-tool" data-top="capture" title="${t("Capture")}">${icon("camera")}<span>${t("Capture")}</span></button>
    </div>
  </header>
  <main class="sb-main">
    <section class="sb-page sb-visible" data-page="board"><div data-welcome></div><div data-app></div></section>
    <section class="sb-page" data-page="library"><div data-library></div></section>
    <section class="sb-page" data-page="import"><div data-import></div></section>
    <section class="sb-page" data-page="sobre"><div data-help></div></section>
  </main>`;
  document.body.appendChild(app);
  const bar = $(app, ".sb-topbar");
  const fit = () => { bar.classList.remove("sb-compact"); if (bar.scrollWidth > bar.clientWidth + 1) bar.classList.add("sb-compact"); };
  new ResizeObserver(fit).observe(bar);
  new MutationObserver(fit).observe(bar, { subtree: true, childList: true, characterData: true });
  const logo = $<HTMLImageElement>(app, "[data-logo]");
  const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"][type="image/svg+xml"]')?.href ?? "";
  logo.src = favicon.startsWith("data:") ? favicon : ICON_URL;
  let libraryMounted = false;
  document.addEventListener("siliconbench:pcbs-changed",()=>{libraryMounted=false;});
  const show = (tab: string) => {
    if (tab === "library" && !libraryMounted) { buildLibrary($(app, "[data-library]"), import.meta.env.BASE_URL); libraryMounted = true; }
    app.querySelectorAll<HTMLElement>("[data-tab]").forEach((b) => { const on = b.dataset.tab === tab; b.setAttribute("aria-selected", String(on)); b.classList.toggle("ativo", on); });
    app.querySelectorAll<HTMLElement>("[data-page]").forEach((p) => { const on = p.dataset.page === tab; p.classList.toggle("sb-visible", on); p.classList.toggle("visivel", on); });
    scrollTo(0, 0);
    document.dispatchEvent(new CustomEvent("siliconbench:tab", { detail: tab }));
  };
  app.querySelectorAll<HTMLElement>("[data-tab]").forEach((b) => { b.onclick = () => show(b.dataset.tab!); });
  document.addEventListener("siliconbench:open-pcb", () => show("import"));
  document.addEventListener("siliconbench:show-simulator", () => { if (!$(app, '[data-page="board"]').classList.contains("sb-visible")) show("board"); });
  const lang = $<HTMLSelectElement>(app, "[data-top=lang]");
  lang.value = getLang();
  lang.onchange = () => { setLang(lang.value as "en" | "pt"); };
  const themes: Theme[] = ["system", "light", "dark"], names = { system: "System", light: "Light", dark: "Dark" } as const;
  const themeBtn = $(app, "[data-top=theme]");
  const setTheme = (th: Theme) => { applyTheme(th); themeBtn.dataset.theme = th; themeBtn.innerHTML = `${icon(th === "dark" ? "moon" : th === "light" ? "sun" : "contrast")}<span>${t(names[th])}</span>`; };
  setTheme((themes as string[]).includes(storage.get("theme") ?? "") ? (storage.get("theme") as Theme) : "system");
  themeBtn.onclick = () => setTheme(themes[(themes.indexOf(themeBtn.dataset.theme as Theme) + 1) % themes.length]);
  const menu = $(app, ".sb-menu [role=menu]"), menuBtn = $(app, "[data-top=export]");
  const closeMenu = () => { menu.hidden = true; menuBtn.setAttribute("aria-expanded", "false"); };
  menuBtn.onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; menuBtn.setAttribute("aria-expanded", String(!menu.hidden)); if (!menu.hidden) menu.querySelector<HTMLElement>("button")?.focus(); };
  document.addEventListener("click", closeMenu);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });
  return app;
}

const readText = (f: File) => f.text();

async function start() {
  routeExternalLinks();
  let embedded: Embedded | null = null;
  try { embedded = await readEmbedded(); } catch (e) { document.body.textContent = diagnostic(e); return; }
  if (embedded?.options?.viewer === true) { await (await import("./ui/viewer-boot.ts")).bootViewer(embedded); return; }
  const app = shell(embedded);
  const welcome = $(app, "[data-welcome]"), mount = $(app, "[data-app]");
  const boot = h("div", { class: "sb-loading sb-boot" }, `<div><div class="sb-spinner"></div>${t("Starting simulation")}</div>`);
  boot.hidden = !embedded?.project;
  welcome.hidden = !!embedded?.project;
  welcome.before(boot);
  let bench: Workbench | null = null;
  let index: BoardIndexEntry[] = [];
  const boards = new Map<string, BoardPackage>();
  try { for (const b of await loadImportedPcbs()) { boards.set(b.def.id,b); if(!CATALOG.some(d=>d.type===b.def.id)) CATALOG.push(importedCircuitPart(b)); } } catch { /* Import and downloadable packages remain available without browser storage. */ }
  if (embedded?.board) boards.set(embedded.board.def.id, embedded.board);
  else { try { index = await fetchBoardIndex(BOARDS); } catch (e) { console.error(e); } }

  const boardFor = async (id: string): Promise<BoardPackage> => {
    if (boards.has(id)) return boards.get(id)!;
    const entry = index.find((b) => b.id === id);
    if (!entry) throw new Error(`Board "${id}" is not available. Boards: ${[...new Set([...boards.keys(), ...index.map((b) => b.id)])].join(", ") || "none"}`);
    const b = await fetchBoard(BOARDS, entry);
    boards.set(id, b);
    return b;
  };
  const error = (m: string) => { m = diagnostic(m); const el = welcome.querySelector<HTMLElement>("[data-error]"); if (el) { el.hidden = false; el.textContent = m; } else alert(m); };
  const open = async (project: ProjectPackage, editing = false): Promise<boolean> => {
    welcome.querySelector<HTMLElement>("[data-error]")?.setAttribute("hidden", "");
    const status = welcome.querySelector<HTMLElement>("[data-loading]");
    if (status) status.hidden = false;
    let candidate: Workbench | undefined;
    const candidateRoot = h("div", { hidden: true });
    try {
      const board = await boardFor(project.board);
      mount.appendChild(candidateRoot);
      // Only the embedded project of an exported viewer carries a fixed arrangement and view set.
      const fixed = embedded?.project && !editing ? { views: embedded.options?.views, layout: embedded.options?.layout } : {};
      candidate = new Workbench(candidateRoot, board, project, { mainThread: !!embedded?.options?.mainThread || !!embedded?.options?.legacyApi, onError: editing ? undefined : error, onEditHdl: () => showEditor(bench!.projectFile()), ...fixed });
      await candidate.ready;
      const previousRoot = bench?.root;
      bench?.dispose();
      previousRoot?.remove();
      bench = candidate;
      candidateRoot.hidden = false;
      welcome.hidden = true;
      boot.hidden = true;
      mount.hidden = false;
      $(app, "[data-subtitle]").textContent = embedded?.options?.subtitle ?? `${project.name} · ${board.def.name}`;
      (window as unknown as { siliconbench: Workbench }).siliconbench = bench;
      if (embedded?.options?.legacyApi) installLegacyApi(bench, app);
      runExtension();
      document.dispatchEvent(new CustomEvent("siliconbench:ready", { detail: bench }));
      if (!embedded?.project) rememberProject(bench.projectFile());
      return true;
    } catch (e) {
      candidate?.dispose();
      candidateRoot.remove();
      if (editing) throw e;
      boot.hidden = true;
      welcome.hidden = false;
      error(`${t("Could not load the project:")}\n${diagnostic(e)}`);
      return false;
    } finally { if (status) status.hidden = true; }
  };

  // The brand returns to the start page: the welcome screen, or the top of an embedded project.
  $(app, "[data-home]").onclick = (e) => {
    e.preventDefault();
    document.dispatchEvent(new CustomEvent("siliconbench:home"));
    if (bench && !embedded?.project) {
      if (!confirm(t("Return to the start page? The open project closes; save it first to keep unsaved changes."))) return;
      rememberProject(bench.projectFile());
      const root = bench.root; bench.dispose(); root.remove(); bench = null;
      delete (window as unknown as { siliconbench?: Workbench }).siliconbench;
      welcome.hidden = false; mount.hidden = true; renderRecent();
      $(app, "[data-subtitle]").textContent = embedded?.options?.subtitle ?? t("Simulator");
    }
    $<HTMLElement>(app, '[data-tab="board"]').click();
  };
  welcome.innerHTML = `<div class="sb-welcome">
    <div class="sb-hero"><h1>${t("Open a project")}</h1><p>${t("Simulate synthesised FPGA designs on a virtual board, cycle by cycle, in the browser.")}</p>
      <label class="sb-drop" data-drop tabindex="0">${icon("upload")}<b>${t("Drop a project package here")}</b><span>${t("or click to choose a .sbproj project or .json package, or a netlist (.v) with its constraints (.qsf, .xdc, .pcf)")}</span><input type="file" class="sb-visually-hidden" multiple accept=".sbproj,.json,.v,.qsf,.xdc,.pcf" data-file></label>
      <p><button class="sb-btn sb-primary" data-write-verilog>${t("Write Verilog")}</button></p>
      <div class="sb-form">
        <label>${t("Board")}<select class="sb-select" data-board>${[...boards.values()].map((b) => `<option value="${esc(b.def.id)}">${esc(b.def.name)}</option>`).join("")}${index.map((b) => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join("")}</select></label>
        <label>${t("Clock (Hz)")}<input class="sb-input" type="number" min="1" value="1000" data-hz></label>
        <label>${t("Top entity (optional)")}<input class="sb-input" type="text" placeholder="${t("from the constraints")}" data-top-entity></label>
      </div>
      ${embedded ? "" : `<p><button class="sb-btn sb-primary" data-example>${icon("play")}<span>${t("Open the counter example")}</span></button></p>`}
      <div class="sb-recent" data-recent hidden><h3>${t("Recent projects")}</h3><ul></ul></div>
      <p class="sb-note" data-loading hidden><span class="sb-spinner" style="display:inline-block;width:12px;height:12px;margin:0 6px -2px 0"></span>${t("Starting simulation")}</p>
      <div class="sb-error" data-error hidden></div></div>
    <div class="sb-panel"><h3>${icon("chip")}${t("Create a package")}</h3><p class="sb-note">${t("Synthesise the VHDL sources with GHDL and package the netlist, pins and clock:")}</p>
      <pre class="sb-cmd">python tools/package_project.py project.qsf -g CLK_HZ=1000 --clock-hz 1000</pre>
      <ol class="sb-steps"><li><kbd>Space</kbd> ${t("Run or pause")} · <kbd>Ctrl</kbd>+<kbd>S</kbd> ${t("Save project")} · <kbd>?</kbd> ${t("Keyboard shortcuts")}</li><li>${t("Magnifier")} · ${t("Components")} · ${t("Wiring")} · ${t("Logic analyser")}</li></ol></div>
  </div>`;
  const showEditor = (project?: ProjectPackage) => editHdl({
    boards: [...new Map([...index.map(b => [b.id, { id: b.id, name: b.name }] as const), ...[...boards.values()].map(b => [b.def.id, { id: b.def.id, name: b.def.name }] as const)]).values()],
    project,
    board: $<HTMLSelectElement>(welcome, "[data-board]").value,
    clockHz: Number($<HTMLInputElement>(welcome, "[data-hz]").value) || 1000,
    top: $<HTMLInputElement>(welcome, "[data-top-entity]").value.trim() || undefined,
    open: project => open(project, true)
  });
  $(welcome, "[data-write-verilog]").onclick = () => showEditor();
  const files = async (list: File[]) => {
    try {
      const pkg = list.find((f) => /\.(json|sbproj)$/i.test(f.name));
      if (pkg) {
        const raw = JSON.parse(await readText(pkg));
        if (raw && raw.def && raw.front) { const errors = validateBoard(raw.def); if (errors.length) throw new Error(errors.join("\n")); boards.set(raw.def.id, raw as BoardPackage); const sel = $<HTMLSelectElement>(welcome, "[data-board]"); sel.insertAdjacentHTML("afterbegin", `<option value="${esc(raw.def.id)}">${esc(raw.def.name)}</option>`); sel.value = raw.def.id; return; }
        await open(normalizeProject(raw));
        return;
      }
      const v = list.find((f) => /\.v$/i.test(f.name)), c = list.find((f) => /\.(qsf|xdc|pcf)$/i.test(f.name));
      if (!v || !c) { error(t("Choose the netlist and its constraints file together.")); return; }
      await open({ format: PROJECT_FORMAT, formatVersion: PROJECT_FORMAT_VERSION, name: v.name.replace(/\.v$/i, ""), board: $<HTMLSelectElement>(welcome, "[data-board]").value, clockHz: Number($<HTMLInputElement>(welcome, "[data-hz]").value) || 1000, top: $<HTMLInputElement>(welcome, "[data-top-entity]").value.trim() || undefined, netlist: await readText(v), constraints: { name: c.name, text: await readText(c) } });
    } catch (e) { error(`${t("Could not load the project:")}\n${diagnostic(e)}`); }
  };
  const example = welcome.querySelector<HTMLElement>("[data-example]");
  if (example) example.onclick = async () => {
    try { const r = await fetch(`${import.meta.env.BASE_URL}examples/counter/counter.json`); if (!r.ok) throw new Error(String(r.status)); await open(normalizeProject(await r.json())); }
    catch (e) { error(`${t("Could not load the project:")}
${diagnostic(e)}`); }
  };
  const drop = $(welcome, "[data-drop]");
  $<HTMLInputElement>(welcome, "[data-file]").onchange = (e) => void files([...((e.target as HTMLInputElement).files ?? [])]);
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("sb-over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("sb-over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("sb-over"); void files([...(e.dataTransfer?.files ?? [])]); });

  const renderRecent = () => {
    const box = welcome.querySelector<HTMLElement>("[data-recent]");
    if (!box || embedded?.project) return;
    const list = recentProjects();
    box.hidden = !list.length;
    box.querySelector("ul")!.innerHTML = list.map((r, i) => `<li><button class="sb-btn" data-recent-open="${i}">${icon("play")}<span>${esc(r.name)}</span></button><span class="sb-note">${esc(r.project.board)} · ${esc(new Date(r.at).toLocaleString(getLang() === "pt" ? "pt-BR" : "en"))}</span><button class="sb-tool" data-recent-remove="${i}" title="${t("Remove from the list")}" aria-label="${t("Remove from the list")}">×</button></li>`).join("");
    box.querySelectorAll<HTMLElement>("[data-recent-open]").forEach((b) => { b.onclick = () => { const r = recentProjects()[Number(b.dataset.recentOpen)]; if (r) void open(normalizeProject(r.project)); }; });
    box.querySelectorAll<HTMLElement>("[data-recent-remove]").forEach((b) => { b.onclick = () => { forgetProject(Number(b.dataset.recentRemove)); renderRecent(); }; });
  };
  renderRecent();
  // Keep the open project's latest state in the recent list when the page is hidden or closed.
  const autosave = () => { if (bench && !embedded?.project) rememberProject(bench.projectFile()); };
  addEventListener("pagehide", autosave);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") autosave(); });
  const shortcuts = h("dialog", { class: "sb-dialog sb-shortcuts" }) as HTMLDialogElement;
  shortcuts.innerHTML = `<h3>${t("Keyboard shortcuts")}</h3><table class="sb-table"><tbody>
    <tr><td><kbd>Space</kbd></td><td>${t("Run or pause")}</td></tr>
    <tr><td><kbd>Ctrl</kbd>+<kbd>S</kbd></td><td>${t("Save project")}</td></tr>
    <tr><td><kbd>Ctrl</kbd>+<kbd>Z</kbd></td><td>${t("Undo the last circuit edit")}</td></tr>
    <tr><td><kbd>R</kbd></td><td>${t("Rotate the selected circuit part")}</td></tr>
    <tr><td><kbd>Delete</kbd></td><td>${t("Remove the selected circuit part or wire")}</td></tr>
    <tr><td><kbd>Esc</kbd></td><td>${t("Close menus, dialogs and capture")}</td></tr>
    <tr><td><kbd>?</kbd></td><td>${t("Show this list")}</td></tr>
    <tr><td>${t("Board keys")}</td><td>${t("Switches and buttons use the keys shown on each board control")}</td></tr>
  </tbody></table><p><button class="sb-btn sb-primary" data-close>${t("Close")}</button></p>`;
  app.appendChild(shortcuts);
  $(shortcuts, "[data-close]").onclick = () => shortcuts.close();
  document.addEventListener("keydown", (e) => {
    const typing = (e.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable]");
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "s") { if (bench) { e.preventDefault(); bench.saveProject(); if (!embedded?.project) rememberProject(bench.projectFile()); } return; }
    if (e.key === "?" && !typing && !e.ctrlKey && !e.metaKey) { e.preventDefault(); if (shortcuts.open) shortcuts.close(); else shortcuts.showModal(); }
  });
  app.querySelectorAll<HTMLElement>("[data-export]").forEach((b) => { b.onclick = () => bench && void bench.exportAs(b.dataset.export as "png"); });
  $(app, "[data-top=capture]").onclick = () => bench && void bench.capture(true);
  buildImport($(app, "[data-import]"), (b) => { boards.set(b.def.id, b); if(!CATALOG.some(d=>d.type===b.def.id)) CATALOG.push(importedCircuitPart(b)); document.dispatchEvent(new CustomEvent("siliconbench:pcbs-changed")); const sel = welcome.querySelector<HTMLSelectElement>("[data-board]"); if (sel && ![...sel.options].some((o) => o.value === b.def.id)) sel.insertAdjacentHTML("afterbegin", `<option value="${esc(b.def.id)}">${esc(b.def.name)}</option>`); });
  buildHelp($(app, "[data-help]"));
  if (embedded?.project) await open(normalizeProject(embedded.project));
}

function runExtension() {
  (window as unknown as Record<string, unknown>).SiliconBenchI18n = { lang: getLang(), t, add: (lang: Lang, entries: Record<string, string>) => addTranslations(lang, entries) };
  const tpl = document.getElementById("siliconbench-extension") as HTMLTemplateElement | null;
  if (!tpl || tpl.dataset.done) return;
  tpl.dataset.done = "1";
  const frag = tpl.content.cloneNode(true) as DocumentFragment;
  const scripts = [...frag.querySelectorAll("script")];
  scripts.forEach((s) => s.remove());
  document.body.appendChild(frag);
  for (const s of scripts) {
    const n = document.createElement("script");
    for (const at of [...s.attributes]) n.setAttribute(at.name, at.value);
    n.async = false;
    n.textContent = s.textContent;
    document.body.appendChild(n);
  }
}

function buildImport(el: HTMLElement, addBoard: (b: BoardPackage) => void) {
  el.innerHTML = `<div class="sb-doc"><h2>${t("Import")}</h2>
    <label class="sb-drop" tabindex="0">${icon("import")}<b>${t("Choose a file to import")}</b><span>${importers.filter((i) => i.status === "ready").flatMap((i) => i.extensions).join(" · ")}</span><input type="file" multiple class="sb-visually-hidden" data-import-file></label>
    <p class="sb-note">${t("Select PCB layers and drills together, or a fabrication ZIP.")} ${t(PCB_SCOPE)}</p><p class="sb-note">${t("PCB input limits")}: ${t("32 MiB per file, 64 MiB total, 128 files, 250,000 primitives, 2,000,000 points.")}</p>
    <div data-import-result></div>
    <h3>${t("Importers")}</h3><table class="sb-table sb-importers"><thead><tr><th>${t("Format")}</th><th>${t("Type")}</th><th>${t("Status")}</th></tr></thead><tbody>${importers.map((i) => `<tr><td>${esc(t(i.label))}<br><span class="sb-note">${esc(t(i.notes ?? ""))}</span></td><td><code>${esc(i.extensions.join(" "))}</code></td><td><span class="sb-tag${i.status === "ready" ? " sb-used" : ""}">${t(i.status)}</span></td></tr>`).join("")}</tbody></table></div>`;
  const out = $(el, "[data-import-result]");
  let preview: PcbView | undefined;
  const showPcb = (doc:PcbDocument,existing?:BoardPackage) => {
    preview?.dispose();
    out.innerHTML=`<div class="sb-links"><button class="sb-btn sb-primary" data-save-pcb>${t("Save as board package")}</button><button class="sb-btn" data-download-pcb>${t("Download board package")}</button><output data-save-status aria-live="polite"></output></div><div class="pcb-import-preview"></div>`;
    preview=new PcbView($(out,".pcb-import-preview"),doc);
    let board=existing;
    $(out,"[data-download-pcb]").onclick=()=>{board??=pcbToBoard(doc);download(`${board.def.id}.board.json`,JSON.stringify(board),"application/json");};
    $(out,"[data-save-pcb]").onclick=async()=>{board??=pcbToBoard(doc);try{await saveImportedPcb(board);addBoard(board);$(out,"[data-save-status]").textContent=t("Board package saved");}catch{$(out,"[data-save-status]").textContent=t("Storage is unavailable or full.");}};
  };
  document.addEventListener("siliconbench:open-pcb",event=>{const board=importedPcbPackages.get((event as CustomEvent<string>).detail);if(board?.pcbDocument)showPcb(board.pcbDocument,board);});
  $<HTMLInputElement>(el, "[data-import-file]").onchange = async (e) => {
    const files = [...((e.target as HTMLInputElement).files ?? [])];
    const f = files[0];
    if (!f) return;
    const imp = importerFor(f.name);
    try {
      if (!imp) throw new Error(`No importer for ${f.name}`);
      if(files.length>PCB_LIMITS.files || files.some(file=>file.size>PCB_LIMITS.bytes) || files.reduce((n,f)=>n+f.size,0)>PCB_LIMITS.totalBytes)throw Error(t("PCB import failed. Check the file format and input limits."));
      if(files.length>1 && !imp.importFiles)throw Error(t("PCB import failed. Check the file format and input limits."));
      const sources=await Promise.all(files.map(async file=>({name:file.name,data:await file.arrayBuffer()})));
      const r: ImportResult = files.length>1 ? await imp.importFiles!(sources) : await imp.import(sources[0]);
      preview?.dispose();preview=undefined;
      if (r.kind === "pcb-document") { showPcb(r.document); }
      else if (r.kind === "board-package" && r.board.pcbDocument) { showPcb(r.board.pcbDocument,r.board); }
      else if (r.kind === "board-geometry") {
        const g = r.geometry, id = f.name.replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "imported";
        const b = geometryToBoard(g, { id, name: f.name.replace(/\.[^.]+$/, "") });
        out.innerHTML = `<div class="sb-panel"><h3>${icon("board")}${t("Imported")} · ${esc(f.name)}</h3><p>${g.footprints.length} ${t("footprints")} · ${g.nets.length} ${t("nets")} · ${g.tracks.length} ${t("tracks")} · ${g.bbox[2].toFixed(1)} × ${g.bbox[3].toFixed(1)} mm</p><div class="sb-board-frame" style="position:relative;height:320px;border-radius:8px">${""}</div><div class="sb-links"><button class="sb-btn sb-primary" data-dl>${icon("download")}<span>board.json</span></button></div><ul class="sb-warnings">${validateBoard(b.def).map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`;
        const frame = $(out, ".sb-board-frame");
        const tmp = new DOMParser().parseFromString(b.front, "image/svg+xml").documentElement;
        tmp.setAttribute("class", "sb-board");
        frame.appendChild(document.importNode(tmp, true));
        $(out, "[data-dl]").onclick = () => download(`${b.def.id}.board.json`, JSON.stringify(b), "application/json");
        if (!validateBoard(b.def).filter((x) => x !== "clock.pin is not set").length && b.def.components.length) addBoard(b);
      } else if (r.kind === "model3d") {
        const m = r.model, size = m.bbox ? m.bbox.max.map((v, i) => (v - m.bbox!.min[i]).toFixed(2)).join(" × ") : "—";
        out.innerHTML = `<div class="sb-panel"><h3>${icon("cube")}${t("Model loaded")} · ${esc(f.name)}</h3><p>${Number(m.meshes) || 0} ${t("meshes")} · ${Number(m.nodes) || 0} ${t("nodes")} · ${t("size")} ${esc(size)}</p><div class="sb-mini3d" style="height:320px"></div></div>`;
        validateGltfAllocations(m.data);
        const box = $(out, ".sb-mini3d");
        const [THREE, { GLTFLoader }] = await Promise.all([loadThree(), import("three/examples/jsm/loaders/GLTFLoader.js")]);
        const manager = new THREE.LoadingManager();
        manager.setURLModifier((url) => (/^(data|blob):/.test(url) ? url : "data:,"));
        new GLTFLoader(manager).parse(m.data, "", (gltf) => {
          const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
          renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
          renderer.outputColorSpace = THREE.SRGBColorSpace;
          box.appendChild(renderer.domElement);
          const scene = new THREE.Scene();
          scene.add(new THREE.HemisphereLight(0xffffff, 0x334455, 2.5));
          const sun = new THREE.DirectionalLight(0xffffff, 2.5); sun.position.set(3, 6, 4); scene.add(sun);
          const bounds = new THREE.Box3().setFromObject(gltf.scene), c = bounds.getCenter(new THREE.Vector3()), s = bounds.getSize(new THREE.Vector3()).length() || 1;
          gltf.scene.position.sub(c);
          scene.add(gltf.scene);
          const cam = new THREE.PerspectiveCamera(35, 1.6, s / 100, s * 20);
          let a = 0.6;
          const draw = () => { if (!box.isConnected) { renderer.dispose(); return; } const w = box.clientWidth, hh = box.clientHeight; renderer.setSize(w, hh, false); cam.aspect = w / hh; cam.updateProjectionMatrix(); a += 0.006; cam.position.set(Math.sin(a) * s * 1.4, s * 0.7, Math.cos(a) * s * 1.4); cam.lookAt(0, 0, 0); renderer.render(scene, cam); requestAnimationFrame(draw); };
          draw();
        }, (err) => { out.innerHTML += `<div class="sb-error">${esc(String(err))}</div>`; });
      } else if (r.kind === "netlist") {
        out.innerHTML = `<div class="sb-panel"><h3>${icon("chip")}${esc(f.name)}</h3><p>${r.text.split("\n").length} lines. ${t("Choose the netlist and its constraints file together.")}</p></div>`;
      }
    } catch (err) { out.innerHTML = `<div class="sb-error">${esc(t("PCB import failed. Check the file format and input limits."))}</div>`; console.error(err); }
  };
}

function buildHelp(el: HTMLElement) {
  el.innerHTML = `<div class="sb-doc"><h2>${t("How it works")}</h2>
    <p>${t("SiliconBench compiles the structural Verilog netlist of a synthesised design into JavaScript and runs it cycle by cycle in a Web Worker. Pins come from the constraints file (.qsf, .xdc or .pcf): each top-level port is tied to a switch, button, LED or display of the board by its pin name.")}</p>
    <h3>${t("1. Package a project")}</h3><pre class="sb-cmd">python tools/package_project.py path/to/project.qsf -g CLK_HZ=1000 --clock-hz 1000</pre>
    <p>${t("The tool reads the VHDL files, language version and top entity from the .qsf, synthesises with GHDL and writes a project package. With <code>--html</code> it also writes a single page that opens with the project loaded.")}</p>
    <h3>${t("2. Clock")}</h3><p>${t("A browser runs a few million cycles per second, well below a 50 MHz board clock. Synthesise with reduced timing generics and pass the same value to <code>--clock-hz</code>, so times on screen match the real board.")}</p>
    <h3>${t("Keyboard")}</h3><ul><li><kbd>Space</kbd> ${t("Run or pause")}</li><li>${t("Board definitions bind keys to inputs (C5G: <kbd>0</kbd>–<kbd>9</kbd> switches, <kbd>Q</kbd> <kbd>W</kbd> <kbd>E</kbd> <kbd>R</kbd> buttons).")}</li></ul>
    <h3>${t("Limits")}</h3><ul><li>${t("Synchronous logic with one rising-edge clock.")}</li><li>${t("Simulated peripherals: switches, buttons, LEDs and 7-segment displays. Video, audio, memories and expansion headers are drawn but not simulated.")}</li><li>${t("Sized X literals are converted to zero; Z literals are rejected.")}</li></ul></div>`;
}

void start();

interface RecentProject { name: string; at: number; project: ProjectPackage }
const RECENT_KEY = "siliconbench:recent-projects", RECENT_MAX = 6, RECENT_BYTES = 3_000_000;
function recentProjects(): RecentProject[] {
  try { const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]"); return Array.isArray(list) ? list.filter((r) => r && typeof r.name === "string" && typeof r.at === "number" && r.project && typeof r.project.board === "string") : []; } catch { return []; }
}
/** Browser-local list of recently opened projects; it never leaves this device. */
function rememberProject(project: ProjectPackage) {
  try {
    const entry: RecentProject = { name: project.name || "Project", at: Date.now(), project };
    let list = [entry, ...recentProjects().filter((r) => r.name !== entry.name || r.project.board !== project.board)].slice(0, RECENT_MAX);
    while (list.length > 1 && JSON.stringify(list).length > RECENT_BYTES) list = list.slice(0, -1);
    if (JSON.stringify(list).length > RECENT_BYTES) return;
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch { /* Storage unavailable or full: the list is a convenience only. */ }
}
function forgetProject(i: number) {
  try { const list = recentProjects(); list.splice(i, 1); localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch { /* ignore */ }
}
