import { runExtension } from "./ui/extension.ts";
import { assertDataBudget, assertFileSize, PACKAGE_BYTES } from "./core/budgets.ts";
import { Generations } from "./ui/lifecycle.ts";
import { importedCircuitPart, loadImportedPcbs } from "./ui/pcb-view/packages.ts";
import { CATALOG } from "./circuit/catalog.ts";
import { diagnostic } from "./ui/diagnostics.ts";
import "./ui/viewer-export.ts";
import "./ui/styles.css";
import { validateBoard, type BoardIndexEntry, type BoardPackage } from "./core/board.ts";
import { fetchBoard, fetchBoardIndex, readEmbedded, type Embedded } from "./core/loader.ts";
import { normalizeProject, PROJECT_FORMAT, PROJECT_FORMAT_VERSION, type ProjectPackage } from "./core/project.ts";
import { $, esc, h, storage } from "./ui/dom.ts";
import { getLang, setLang, t } from "./ui/i18n.ts";
import { icon } from "./ui/icons.ts";
import { installLegacyApi } from "./ui/legacy.ts";
import { routeExternalLinks } from "./ui/external.ts";
import { syncViewActions } from "./ui/interaction.ts";
import type { ExportKind, Workbench } from "./ui/workbench.ts";

const BOARDS = `${import.meta.env.BASE_URL}boards`;
const ICON_URL = `${import.meta.env.BASE_URL}icon.svg`;

type Theme = "system" | "light" | "dark";
const applyTheme = (th: Theme) => { if (th === "system") document.documentElement.removeAttribute("data-theme"); else document.documentElement.setAttribute("data-theme", th); storage.set("theme", th); };

function shell(embedded: Embedded | null, addBoard: (board: BoardPackage) => void): HTMLElement {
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
          <button role="menuitem" data-export="svg">${icon("front")}${t("SVG drawing of the focused view")}</button>
          <button role="menuitem" data-export="pdf">${icon("doc")}${t("PDF drawing (fit to A4)")}</button>
          <button role="menuitem" data-export="pdf-physical">${icon("ruler")}${t("Circuit PDF (physical scale 1:1)")}</button>
          <button role="menuitem" data-export="holes-csv">${icon("list")}${t("Holes and connections (CSV)")}</button>
          <button role="menuitem" data-export="holes-tex">${icon("list")}${t("Holes and connections (LaTeX)")}</button>
          <button role="menuitem" data-export="components">${icon("list")}${t("Component list (CSV)")}</button>
          <button role="menuitem" data-export="pins">${icon("pin")}${t("Pin table (CSV)")}</button>
          <button role="menuitem" data-export="viewer">${icon("doc")}${t("HTML viewer of the project (single file)")}</button>
          <button role="menuitem" data-export="layout">${icon("layout")}${t("Workspace layout (JSON)")}</button>
        </div></div>
      <button class="sb-tool" data-top="theme" title="${t("Theme")}">${icon("contrast")}<span>${t("System")}</span></button>
      <button class="sb-tool" data-top="capture" title="${t("Capture")}" aria-label="${t("Capture")}">${icon("camera")}<span>${t("Capture")}</span></button>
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
  let libraryMounted = false, importMounted = false;
  const tabs = [...app.querySelectorAll<HTMLButtonElement>("[data-tab]")];
  for (const tab of tabs) {
    const id = tab.dataset.tab!;
    const panel = $(app, `[data-page="${id}"]`);
    tab.id = `sb-nav-${id}`;
    tab.tabIndex = id === "board" ? 0 : -1;
    panel.id = `sb-page-${id}`;
    tab.setAttribute("aria-controls", panel.id);
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", tab.id);
  }
  const mountImport = () => import("./ui/import-page.ts").then(({ buildImport }) => buildImport($(app, "[data-import]"), addBoard));
  document.addEventListener("siliconbench:pcbs-changed",()=>{libraryMounted=false;});
  const show = (tab: string) => {
    if (tab === "library" && !libraryMounted) { libraryMounted = true; void import("./ui/library.ts").then(({ buildLibrary }) => buildLibrary($(app, "[data-library]"), import.meta.env.BASE_URL)); }
    if (tab === "import" && !importMounted) { importMounted = true; void mountImport(); }
    tabs.forEach((b) => { const on = b.dataset.tab === tab; b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1; b.classList.toggle("ativo", on); });
    app.querySelectorAll<HTMLElement>("[data-page]").forEach((p) => { const on = p.dataset.page === tab; p.classList.toggle("sb-visible", on); p.classList.toggle("visivel", on); });
    scrollTo(0, 0);
    document.dispatchEvent(new CustomEvent("siliconbench:tab", { detail: tab }));
  };
  tabs.forEach((b, i) => {
    b.onclick = () => show(b.dataset.tab!);
    b.onkeydown = event => {
      const next = { ArrowLeft: (i + tabs.length - 1) % tabs.length, ArrowRight: (i + 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      tabs[next].click();
      tabs[next].focus();
    };
  });
  document.addEventListener("siliconbench:open-pcb", () => show("import"));
  document.addEventListener("siliconbench:show-simulator", () => { if (!$(app, '[data-page="board"]').classList.contains("sb-visible")) show("board"); });
  const lang = $<HTMLSelectElement>(app, "[data-top=lang]");
  lang.value = getLang();
  lang.onchange = () => { setLang(lang.value as "en" | "pt"); };
  const themes: Theme[] = ["system", "light", "dark"], names = { system: "System", light: "Light", dark: "Dark" } as const;
  const themeBtn = $(app, "[data-top=theme]");
  const setTheme = (th: Theme) => {
    applyTheme(th);
    themeBtn.dataset.theme = th;
    themeBtn.innerHTML = `${icon(th === "dark" ? "moon" : th === "light" ? "sun" : "contrast")}<span>${t(names[th])}</span>`;
    themeBtn.setAttribute("aria-label", t("Theme: {theme}", { theme: t(names[th]) }));
  };
  setTheme((themes as string[]).includes(storage.get("theme") ?? "") ? (storage.get("theme") as Theme) : "system");
  themeBtn.onclick = () => setTheme(themes[(themes.indexOf(themeBtn.dataset.theme as Theme) + 1) % themes.length]);
  const menu = $(app, ".sb-menu [role=menu]"), menuBtn = $(app, "[data-top=export]");
  const closeMenu = () => { menu.hidden = true; menuBtn.setAttribute("aria-expanded", "false"); };
  menuBtn.onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; menuBtn.setAttribute("aria-expanded", String(!menu.hidden)); if (!menu.hidden) menu.querySelector<HTMLElement>("button:not([hidden]):not(:disabled)")?.focus(); };
  const items = [...menu.querySelectorAll<HTMLButtonElement>("[role=menuitem]")];
  menu.addEventListener("keydown", event => {
    const visible = items.filter(item => !item.hidden && !item.disabled);
    const i = visible.indexOf(event.target as HTMLButtonElement);
    const next = { ArrowDown: (i + 1) % visible.length, ArrowUp: (i + visible.length - 1) % visible.length, Home: 0, End: visible.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    visible[next]?.focus();
  });
  document.addEventListener("click", () => {
    if (!menu.hidden && menu.contains(document.activeElement)) menuBtn.focus();
    closeMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !menu.hidden) { closeMenu(); menuBtn.focus(); }
  });
  return app;
}

const readText = (f: File) => { assertFileSize(f); return f.text(); };

async function start() {
  routeExternalLinks();
  let embedded: Embedded | null = null;
  try { embedded = await readEmbedded(); } catch (e) { document.body.textContent = diagnostic(e); return; }
  if (embedded?.options?.viewer === true) { await (await import("./ui/viewer-boot.ts")).bootViewer(embedded); return; }
  const app = shell(embedded, b => { boards.set(b.def.id, b); if (!CATALOG.some(d => d.type === b.def.id)) CATALOG.push(importedCircuitPart(b)); document.dispatchEvent(new CustomEvent("siliconbench:pcbs-changed")); const sel = welcome.querySelector<HTMLSelectElement>("[data-board]"); if (sel && ![...sel.options].some(o => o.value === b.def.id)) sel.insertAdjacentHTML("afterbegin", `<option value="${esc(b.def.id)}">${esc(b.def.name)}</option>`); });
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
  const opens = new Generations();
  const open = async (project: ProjectPackage, editing = false, generation = opens.next()): Promise<boolean> => {
    if (!opens.current(generation)) return false;
    welcome.querySelector<HTMLElement>("[data-error]")?.setAttribute("hidden", "");
    const status = welcome.querySelector<HTMLElement>("[data-loading]");
    if (status) status.hidden = false;
    let candidate: Workbench | undefined;
    const candidateRoot = h("div", { hidden: true });
    try {
      const board = project.board ? await boardFor(project.board) : undefined;
      if (!opens.current(generation)) return false;
      const { Workbench } = await import("./ui/workbench.ts");
      if (!opens.current(generation)) return false;
      mount.appendChild(candidateRoot);
      const fixed = embedded?.project && !editing ? { views: embedded.options?.views, layout: embedded.options?.layout } : {};
      candidate = new Workbench(candidateRoot, board, project, { mainThread: !!embedded?.options?.mainThread || !!embedded?.options?.legacyApi, onError: editing ? undefined : error, onEditHdl: () => showEditor(bench!.projectFile()), ...fixed });
      await candidate.ready;
      if (!opens.current(generation)) { candidate.dispose(); candidateRoot.remove(); return false; }
      const previousRoot = bench?.root;
      bench?.dispose();
      previousRoot?.remove();
      bench = candidate;
      candidateRoot.hidden = false;
      welcome.hidden = true;
      boot.hidden = true;
      mount.hidden = false;
      const subtitle = $(app, "[data-subtitle]");
      subtitle.textContent = subtitle.title = embedded?.options?.subtitle ?? `${project.name} · ${board?.def.name ?? t("Circuit")}`;
      (window as unknown as { siliconbench: Workbench }).siliconbench = bench;
      if (board && embedded?.options?.legacyApi) installLegacyApi(bench, app);
      const actions = () => syncViewActions(app, candidate!);
      candidateRoot.addEventListener("siliconbench:actions", actions);
      actions();
      runExtension();
      document.dispatchEvent(new CustomEvent("siliconbench:ready", { detail: bench }));
      if (!embedded?.project) rememberProject(bench.projectFile());
      return true;
    } catch (e) {
      candidate?.dispose();
      candidateRoot.remove();
      if (!opens.current(generation)) return false;
      if (editing) throw e;
      boot.hidden = true;
      welcome.hidden = false;
      error(`${t("Could not load the project:")}\n${diagnostic(e)}`);
      return false;
    } finally { if (opens.current(generation) && status) status.hidden = true; }
  };

  document.addEventListener("siliconbench:inspect-pcb", (event) => {
    const board = boards.get((event as CustomEvent<string>).detail);
    if (!board?.pcbDocument) return;
    void open({ format: PROJECT_FORMAT, formatVersion: PROJECT_FORMAT_VERSION, name: board.def.name, board: board.def.id, origin: "inspection", clockHz: 1000 }).then((ok) => { if (ok) document.dispatchEvent(new CustomEvent("siliconbench:show-simulator")); });
  });

  $(app, "[data-home]").onclick = (e) => {
    e.preventDefault();
    document.dispatchEvent(new CustomEvent("siliconbench:home"));
    if (bench && !embedded?.project) {
      if (!confirm(t("Return to the start page? The open project closes; save it first to keep unsaved changes."))) return;
      opens.next();
      rememberProject(bench.projectFile());
      const root = bench.root; bench.dispose(); root.remove(); bench = null;
      delete (window as unknown as { siliconbench?: Workbench }).siliconbench;
      welcome.hidden = false; mount.hidden = true; renderRecent();
      const subtitle = $(app, "[data-subtitle]");
      subtitle.textContent = subtitle.title = embedded?.options?.subtitle ?? t("Simulator");
    }
    opens.next();
    $<HTMLElement>(app, '[data-tab="board"]').click();
  };
  welcome.innerHTML = `<div class="sb-welcome">
    <div class="sb-hero"><h1>${t("Open a project")}</h1><p>${t("Build a breadboard circuit or simulate a synthesised FPGA design.")}</p>
      <label class="sb-drop" data-drop>${icon("upload")}<b>${t("Drop a project package here")}</b><span>${t("or click to choose a .sbproj project or .json package, or a netlist (.v) with its constraints (.qsf, .xdc, .pcf)")}</span><input type="file" class="sb-visually-hidden" multiple accept=".sbproj,.json,.v,.qsf,.xdc,.pcf" data-file></label>
      <form class="sb-form" data-new-circuit>
        <label>${t("Project name")}<input class="sb-input" name="projectName" required maxlength="80" value="${esc(t("Breadboard project"))}"></label>
        <button class="sb-btn sb-primary" type="submit">${t("Create breadboard project")}</button>
      </form>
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
      <pre class="sb-cmd">python tools/cli/package_project.py project.qsf -g CLK_HZ=1000 --clock-hz 1000</pre>
      <ol class="sb-steps"><li><kbd>Space</kbd> <span>${t("Run or pause")}</span> · <kbd>Ctrl</kbd>+<kbd>S</kbd> <span>${t("Save project")}</span> · <kbd>?</kbd> <span>${t("Keyboard shortcuts")}</span></li><li><span>${t("Magnifier")}</span> · <span>${t("Components")}</span> · <span>${t("Wiring")}</span> · <span>${t("Logic analyser")}</span></li></ol></div>
  </div>`;
  $<HTMLFormElement>(welcome, "[data-new-circuit]").onsubmit = e => {
    e.preventDefault();
    const name = $<HTMLInputElement>(welcome, "[name=projectName]").value.trim() || t("Breadboard project");
    void open(normalizeProject({ format: PROJECT_FORMAT, formatVersion: PROJECT_FORMAT_VERSION, name }));
  };
  const showEditor = async (project?: ProjectPackage) => (await import("./ui/hdl-editor.ts")).editHdl({
    boards: [...new Map([...index.map(b => [b.id, { id: b.id, name: b.name }] as const), ...[...boards.values()].map(b => [b.def.id, { id: b.def.id, name: b.def.name }] as const)]).values()],
    project,
    board: $<HTMLSelectElement>(welcome, "[data-board]").value,
    clockHz: Number($<HTMLInputElement>(welcome, "[data-hz]").value) || 1000,
    top: $<HTMLInputElement>(welcome, "[data-top-entity]").value.trim() || undefined,
    open: project => open(project, true)
  });
  $(welcome, "[data-write-verilog]").onclick = () => showEditor();
  const files = async (list: File[]) => {
    const generation = opens.next();
    try {
      if (list.length > 128 || list.reduce((n, file) => n + file.size, 0) > PACKAGE_BYTES) throw new Error("Input exceeds the size limit");
      list.forEach(file => assertFileSize(file));
      const pkg = list.find((f) => /\.(json|sbproj)$/i.test(f.name));
      if (pkg) {
        const raw = JSON.parse(await readText(pkg));
        if (!opens.current(generation)) return;
        assertDataBudget(raw);
        if (raw && raw.def && raw.front) { const errors = validateBoard(raw.def); if (errors.length) throw new Error(errors.join("\n")); boards.set(raw.def.id, raw as BoardPackage); const sel = $<HTMLSelectElement>(welcome, "[data-board]"); sel.insertAdjacentHTML("afterbegin", `<option value="${esc(raw.def.id)}">${esc(raw.def.name)}</option>`); sel.value = raw.def.id; return; }
        await open(normalizeProject(raw), false, generation);
        return;
      }
      const v = list.find((f) => /\.v$/i.test(f.name)), c = list.find((f) => /\.(qsf|xdc|pcf)$/i.test(f.name));
      if (!v || !c) { error(t("Choose the netlist and its constraints file together.")); return; }
      await open({ format: PROJECT_FORMAT, formatVersion: PROJECT_FORMAT_VERSION, name: v.name.replace(/\.v$/i, ""), board: $<HTMLSelectElement>(welcome, "[data-board]").value, clockHz: Number($<HTMLInputElement>(welcome, "[data-hz]").value) || 1000, top: $<HTMLInputElement>(welcome, "[data-top-entity]").value.trim() || undefined, netlist: await readText(v), constraints: { name: c.name, text: await readText(c) } }, false, generation);
    } catch (e) { if (opens.current(generation)) error(`${t("Could not load the project:")}\n${diagnostic(e)}`); }
  };
  const example = welcome.querySelector<HTMLElement>("[data-example]");
  if (example) example.onclick = async () => {
    const generation = opens.next();
    try {
      const r = await fetch(`${import.meta.env.BASE_URL}examples/counter/counter.json`);
      if (!opens.current(generation)) return;
      if (!r.ok) throw new Error(String(r.status));
      const data = await r.json();
      if (!opens.current(generation)) return;
      await open(normalizeProject(data), false, generation);
    }
    catch (e) { if (opens.current(generation)) error(`${t("Could not load the project:")}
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
    box.querySelector("ul")!.innerHTML = list.map((r, i) => `<li><button class="sb-btn" data-recent-open="${i}" title="${esc(r.name)}">${icon("play")}<span title="${esc(r.name)}">${esc(r.name)}</span></button><span class="sb-recent-name" aria-hidden="true">${esc(r.name)}</span><span class="sb-note">${esc(r.project.board ?? t("Circuit"))} · ${esc(new Date(r.at).toLocaleString(getLang() === "pt" ? "pt-BR" : "en"))}</span><button class="sb-tool" data-recent-remove="${i}" title="${t("Remove from the list")}" aria-label="${t("Remove from the list")}">×</button></li>`).join("");
    box.querySelectorAll<HTMLElement>("[data-recent-open]").forEach((b) => { b.onclick = () => { const r = recentProjects()[Number(b.dataset.recentOpen)]; if (r) void open(normalizeProject(r.project)); }; });
    box.querySelectorAll<HTMLElement>("[data-recent-remove]").forEach((b) => { b.onclick = () => { forgetProject(Number(b.dataset.recentRemove)); renderRecent(); }; });
  };
  renderRecent();
  const autosave = () => { if (bench && !embedded?.project) rememberProject(bench.projectFile()); };
  addEventListener("pagehide", autosave);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") autosave(); });
  const shortcuts = h("dialog", { class: "sb-dialog sb-shortcuts", "aria-labelledby": "sb-shortcuts-title" }) as HTMLDialogElement;
  shortcuts.innerHTML = `<h3 id="sb-shortcuts-title">${t("Keyboard shortcuts")}</h3><table class="sb-table"><tbody>
    <tr><td><kbd>Space</kbd></td><td>${t("Run or pause")}</td></tr>
    <tr><td><kbd>Ctrl</kbd>+<kbd>S</kbd></td><td>${t("Save project")}</td></tr>
    <tr><td><kbd>Ctrl</kbd>+<kbd>Z</kbd></td><td>${t("Undo the last circuit edit")}</td></tr>
    <tr><td><kbd>R</kbd></td><td>${t("Rotate the selected circuit part")}</td></tr>
    <tr><td><kbd>Delete</kbd></td><td>${t("Remove the selected circuit part or wire")}</td></tr>
    <tr><td><kbd>+</kbd> <kbd>−</kbd> <kbd>0</kbd></td><td>${t("With a Top, Bottom, 3D, PCB, Circuit or Schematic canvas focused, use plus and minus to zoom and zero to fit.")}</td></tr>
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
  app.querySelectorAll<HTMLElement>("[data-export]").forEach((b) => { b.onclick = () => bench && void bench.exportAs(b.dataset.export as ExportKind); });
  $(app, "[data-top=capture]").onclick = () => bench && void bench.capture(true);

  buildHelp($(app, "[data-help]"));
  if (embedded?.project) await open(normalizeProject(embedded.project));
}


function buildHelp(el: HTMLElement) {
  el.innerHTML = `<div class="sb-doc"><h2>${t("How it works")}</h2>
    <h3>${t("Circuit and schematic")}</h3>
    <p>${t("Use More for jumper options and breadboard assembly. Open Properties and connections to inspect the selected part or trace a net. Wheel or pinch to zoom, and use Fit to frame the drawing.")}</p>
    <p>${t("With a Top, Bottom, 3D, PCB, Circuit or Schematic canvas focused, use plus and minus to zoom and zero to fit.")}</p>
    <p>${t("Physical-scale PDF preserves Circuit pitch. Print at Actual size (100%). Fit to A4 scales the drawing to the page.")}</p>
    <h3>${t("FPGA simulation")}</h3>
    <p>${t("SiliconBench compiles the structural Verilog netlist of a synthesised design into JavaScript and runs it cycle by cycle in a Web Worker. Pins come from the constraints file (.qsf, .xdc or .pcf): each top-level port is tied to a switch, button, LED or display of the board by its pin name.")}</p>
    <h3>${t("1. Package a project")}</h3><pre class="sb-cmd">python tools/cli/package_project.py path/to/project.qsf -g CLK_HZ=1000 --clock-hz 1000</pre>
    <p>${t("The tool reads the VHDL files, language version and top entity from the .qsf, synthesises with GHDL and writes a project package. With <code>--html</code> it also writes a single page that opens with the project loaded.")}</p>
    <h3>${t("2. Clock")}</h3><p>${t("A browser runs a few million cycles per second, well below a 50 MHz board clock. Synthesise with reduced timing generics and pass the same value to <code>--clock-hz</code>, so times on screen match the real board.")}</p>
    <h3>${t("Keyboard")}</h3><ul><li><kbd>Space</kbd> ${t("Run or pause")}</li><li>${t("Board definitions bind keys to inputs (C5G: <kbd>0</kbd>–<kbd>9</kbd> switches, <kbd>Q</kbd> <kbd>W</kbd> <kbd>E</kbd> <kbd>R</kbd> buttons).")}</li></ul>
    <h3>${t("Limits")}</h3><ul><li>${t("Synchronous logic with one rising-edge clock.")}</li><li>${t("Simulated peripherals: switches, buttons, LEDs and 7-segment displays. Video, audio, memories and expansion headers are drawn but not simulated.")}</li><li>${t("Sized X literals are converted to zero; Z literals are rejected.")}</li></ul>
    <h3>${t("Licences")}</h3><p>${t("SiliconBench is open source under the MIT License. The Arduino and iCEBreaker layouts are under CC BY-SA 4.0.")}</p>
    <details><summary>${t("Copyright and licence notices")}</summary><pre class="sb-cmd" data-notices tabindex="0"></pre></details></div>`;
  void licenceNotices().then(text => { $(el, "[data-notices]").textContent = text; });
}

async function licenceNotices(): Promise<string> {
  const text = (await import("../THIRD-PARTY-NOTICES.txt?raw")).default;
  if (!("__TAURI_INTERNALS__" in window)) return text;
  // The desktop app also links Rust libraries. It answers index.html for a file that is missing.
  const crates = await fetch("crate-notices.txt");
  return crates.headers.get("content-type")?.startsWith("text/plain") ? `${text}\n\n${await crates.text()}` : text;
}

void start();

interface RecentProject { name: string; at: number; project: ProjectPackage }
const RECENT_KEY = "siliconbench:recent-projects", RECENT_MAX = 6, RECENT_BYTES = 3_000_000;
function recentProjects(): RecentProject[] {
  try { const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]"); return Array.isArray(list) ? list.filter((r) => r && typeof r.name === "string" && typeof r.at === "number" && r.project && (r.project.board === undefined || typeof r.project.board === "string")) : []; } catch { return []; }
}
function rememberProject(project: ProjectPackage) {
  try {
    const entry: RecentProject = { name: project.name || "Project", at: Date.now(), project };
    let list = [entry, ...recentProjects().filter((r) => r.name !== entry.name || r.project.board !== project.board)].slice(0, RECENT_MAX);
    while (list.length > 1 && JSON.stringify(list).length > RECENT_BYTES) list = list.slice(0, -1);
    if (JSON.stringify(list).length > RECENT_BYTES) return;
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch { /* Recent projects are optional when storage fails. */ }
}
function forgetProject(i: number) {
  try { const list = recentProjects(); list.splice(i, 1); localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch { }
}
