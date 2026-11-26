import { runExtension } from "./extension.ts";
import { validateBoard } from "../core/board.ts";
import type { Embedded } from "../core/loader.ts";
import { normalizeProject } from "../core/project.ts";
import { importedCircuitPart } from "../core/pcb-package.ts";
import { CATALOG } from "../circuit/catalog.ts";
import { restoreBoardFills } from "../circuit/pcb-load.ts";
import { $, h, storage } from "./dom.ts";
import { diagnostic } from "./diagnostics.ts";
import { getLang, setLang, t, type Lang } from "./i18n.ts";
import { viewerShellMarkup } from "./viewer-shell.ts";
import { isCircuitOnly } from "./viewer-project.ts";
import { syncViewActions } from "./interaction.ts";
import { Workbench, CIRCUIT_ONLY_VIEWS, type ExportKind } from "./workbench.ts";

export async function bootViewer(embedded: Embedded): Promise<void> {
  const app = h("div", { class: "sb-app" }, viewerShellMarkup(embedded));
  document.body.appendChild(app);
  const mount = $(app, "[data-app]");
  document.title = embedded.options?.title ?? "SiliconBench";
  const lang = $<HTMLSelectElement>(app, "[data-top=lang]");
  lang.value = getLang(); lang.onchange = () => setLang(lang.value as Lang);
  const themes = ["system", "light", "dark"] as const, names = { system: "System", light: "Light", dark: "Dark" } as const;
  const theme = $(app, "[data-top=theme]");
  let current = Math.max(0, themes.indexOf(storage.get("theme") as typeof themes[number]));
  const applyTheme = () => {
    const value = themes[current];
    if (value === "system") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", value);
    theme.querySelector("span")!.textContent = t(names[value]);
    theme.setAttribute("aria-label", t("Theme: {theme}", { theme: t(names[value]) }));
    storage.set("theme", value);
  };
  applyTheme(); theme.onclick = () => { current = (current + 1) % themes.length; applyTheme(); };
  let bench: Workbench | undefined;
  try {
    if (!embedded.project) throw new Error(t("The viewer has no embedded project or board."));
    const project = normalizeProject(embedded.project);
    const board = project.board ? embedded.board : undefined;
    if (project.board && !board) throw new Error(t("The viewer has no embedded project or board."));
    if (board) {
      const errors = validateBoard(board.def);
      if (errors.length) throw new Error(errors.join("\n"));
      if (board.pcbDocument && !CATALOG.some(d => d.type === board.def.id)) CATALOG.push(importedCircuitPart(board));
    }
    restoreBoardFills(embedded.pcbFills);
    bench = new Workbench(mount, board, project, {
      viewer: true, mainThread: embedded.options?.mainThread === true,
      views: isCircuitOnly(project) ? CIRCUIT_ONLY_VIEWS : embedded.options?.views,
      layout: embedded.options?.layout
    });
    await bench.ready;
    const actions = () => syncViewActions(app, bench!);
    mount.addEventListener("siliconbench:actions", actions);
    actions();
    runExtension();
    const exports = $<HTMLDetailsElement>(app, ".sb-viewer-exports");
    exports.addEventListener("keydown", event => {
      if (event.key === "Escape" && exports.open) { exports.open = false; exports.querySelector("summary")?.focus(); }
    });
    app.querySelectorAll<HTMLElement>("[data-export]").forEach(button => {
      button.onclick = () => {
        exports.open = false;
        exports.querySelector("summary")?.focus();
        void bench!.exportAs(button.dataset.export as ExportKind);
      };
    });
    $(app, "[data-top=capture]").onclick = () => void bench!.capture(true);
    document.dispatchEvent(new CustomEvent("siliconbench:ready", { detail: bench }));
  } catch (error) { bench?.dispose(); mount.textContent = diagnostic(error); }
}
