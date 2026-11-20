import type { Embedded } from "../core/loader.ts";
import { esc } from "./dom.ts";
import { t } from "./i18n.ts";
import { icon } from "./icons.ts";

/** The exported page offers only actions on the finished project. */
export function viewerShellMarkup(embedded: Embedded): string {
  return `<header class="sb-topbar">
    <div class="sb-brand"><b data-title>${esc(embedded.options?.title ?? "SiliconBench")}</b><span class="sb-sep">/</span><span data-subtitle>${esc(embedded.options?.subtitle ?? t("Project viewer"))}</span></div>
    <div class="sb-tools">
      <label class="sb-tool" title="${t("Language")}">${icon("globe")}<select data-top="lang" aria-label="${t("Language")}"><option value="en">EN</option><option value="pt">PT</option></select></label>
      <button class="sb-tool" data-top="theme" title="${t("Theme")}">${icon("contrast")}<span>${t("System")}</span></button>
      <button class="sb-tool" data-export="png">${icon("camera")}<span>${t("PNG image of the focused view")}</span></button>
      <button class="sb-tool" data-export="svg">${icon("front")}<span>${t("Board drawing (SVG)")}</span></button>
      <button class="sb-tool" data-top="capture">${icon("camera")}<span>${t("Capture")}</span></button>
    </div></header><main class="sb-main"><section class="sb-page sb-visible"><div data-app></div></section></main>`;
}
