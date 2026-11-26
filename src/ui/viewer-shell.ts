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
      <details class="sb-menu sb-viewer-exports"><summary class="sb-tool" aria-label="${t("Export")}" title="${t("Export")}">${icon("download")}<span>${t("Export")}</span></summary>
        <div class="sb-export-list">
          <button class="sb-btn" data-export="png">${t("PNG image of the focused view")}</button>
          <button class="sb-btn" data-export="svg">${t("SVG drawing of the focused view")}</button>
          <button class="sb-btn" data-export="pdf">${t("PDF drawing (fit to A4)")}</button>
          <button class="sb-btn" data-export="pdf-physical" title="${t("Physical-scale PDF preserves Circuit pitch. Print at Actual size (100%). Fit to A4 scales the drawing to the page.")}">${t("Circuit PDF (physical scale 1:1)")}</button>
          <button class="sb-btn" data-export="holes-csv">${t("Holes and connections (CSV)")}</button>
          <button class="sb-btn" data-export="holes-tex">${t("Holes and connections (LaTeX)")}</button>
        </div>
      </details>
      <button class="sb-tool" data-top="capture" aria-label="${t("Capture")}" title="${t("Capture")}">${icon("camera")}<span>${t("Capture")}</span></button>
    </div></header><main class="sb-main"><section class="sb-page sb-visible"><div data-app></div></section></main>`;
}
