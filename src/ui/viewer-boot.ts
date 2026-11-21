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
import { Workbench, CIRCUIT_ONLY_VIEWS } from "./workbench.ts";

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
    theme.querySelector("span")!.textContent = t(names[value]); storage.set("theme", value);
  };
  applyTheme(); theme.onclick = () => { current = (current + 1) % themes.length; applyTheme(); };
  let bench: Workbench | undefined;
  try {
    if (!embedded.board || !embedded.project) throw new Error(t("The viewer has no embedded project or board."));
    const errors = validateBoard(embedded.board.def);
    if (errors.length) throw new Error(errors.join("\n"));
    const project = normalizeProject(embedded.project);
    restoreBoardFills(embedded.pcbFills);
    if (embedded.board.pcbDocument && !CATALOG.some(d => d.type === embedded.board!.def.id)) CATALOG.push(importedCircuitPart(embedded.board));
    bench = new Workbench(mount, embedded.board, project, {
      viewer: true, mainThread: embedded.options?.mainThread === true,
      views: isCircuitOnly(project) ? CIRCUIT_ONLY_VIEWS : embedded.options?.views,
      layout: embedded.options?.layout
    });
    await bench.ready;
    runExtension();
    app.querySelectorAll<HTMLElement>("[data-export]").forEach(b => { b.onclick = () => void bench!.exportAs(b.dataset.export as "png" | "svg"); });
    $(app, "[data-top=capture]").onclick = () => void bench!.capture(true);
    document.dispatchEvent(new CustomEvent("siliconbench:ready", { detail: bench }));
  } catch (error) { bench?.dispose(); mount.textContent = diagnostic(error); }
}
