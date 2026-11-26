import type { DisplayCase } from "../core/docs.ts";
import { esc } from "./dom.ts";
import { t } from "./i18n.ts";

const LIT: Record<string, string> = {
  "0": "abcdef", "1": "bc", "2": "abdeg", "3": "abcdg", "4": "bcfg", "5": "acdfg", "6": "acdefg", "7": "abc",
  "8": "abcdefg", "9": "abcdfg", a: "abcefg", b: "cdefg", c: "adef", d: "bcdeg", e: "adefg", f: "aefg", "-": "g", " ": ""
};
const SEGMENTS: Record<string, string> = {
  a: "12,6 48,6 42,12 18,12", b: "50,8 50,46 44,42 44,14", c: "50,54 50,92 44,86 44,58", d: "12,94 48,94 42,88 18,88",
  e: "10,54 16,58 16,86 10,92", f: "10,8 16,14 16,42 10,46", g: "12,50 18,46 42,46 48,50 42,54 18,54"
};

export const litSegments = (ch: string) => LIT[ch.toLowerCase()] ?? "";

function digit(ch: string, i: number, name: string): string {
  const lit = litSegments(ch);
  return `<button type="button" class="sb-seg7-digit" data-pos="${i}" aria-label="${esc(name)}: ${esc(ch.trim() || t("blank"))}">
    <svg viewBox="0 0 60 100" aria-hidden="true">${Object.entries(SEGMENTS).map(([s, p]) => `<polygon points="${p}" class="${lit.includes(s) ? "on" : "off"}"/>`).join("")}</svg>
    <span class="sb-seg7-pos">${esc(name)}</span></button>`;
}

/** A row of seven-segment digits that steps through readings; hovering or focusing a digit explains it. */
export function renderDisplay(el: HTMLElement, title: string | undefined, positions: string[], cases: DisplayCase[]) {
  let current = 0, focused = -1;
  const id = `sb-seg7-${Math.random().toString(36).slice(2, 8)}`;
  el.innerHTML = `${title ? `<h4>${esc(title)}</h4>` : ""}
    <div class="sb-seg sb-seg7-cases" role="group" aria-label="${t("Readings")}">${cases.map((c, i) => `<button type="button" class="sb-btn" data-case="${i}" aria-pressed="${i === 0}">${esc(c.label)}</button>`).join("")}</div>
    <div class="sb-seg7-board" data-row></div>
    <p class="sb-seg7-explain" id="${id}" aria-live="polite"></p>
    <p class="sb-note">${t("Point at or focus a digit to see what it means in this reading.")}</p>`;
  const row = el.querySelector<HTMLElement>("[data-row]")!, explain = el.querySelector<HTMLElement>(`#${id}`)!;
  const show = () => {
    const c = cases[current];
    explain.innerHTML = focused >= 0
      ? `<b>${esc(positions[focused])} = ${esc(c.value[focused].trim() || t("blank"))}</b> · ${esc(c.notes[focused])}`
      : c.summary ? esc(c.summary) : `<b>${esc(c.label)}</b>`;
    row.querySelectorAll<HTMLElement>("[data-pos]").forEach((d) => d.classList.toggle("sb-seg7-active", Number(d.dataset.pos) === focused));
    const tip = row.querySelector<HTMLElement>("[data-tip]")!;
    if (focused < 0) { tip.hidden = true; return; }
    tip.hidden = false;
    tip.textContent = c.notes[focused];
    const d = row.querySelector<HTMLElement>(`[data-pos="${focused}"]`)!;
    tip.style.left = `${Math.max(0, Math.min(d.offsetLeft, row.clientWidth - tip.offsetWidth))}px`;
  };
  const draw = () => {
    const c = cases[current];
    row.innerHTML = [...c.value].map((ch, i) => digit(ch, i, positions[i])).join("") + `<div class="sb-seg7-tip" data-tip role="tooltip" hidden></div>`;
    row.querySelectorAll<HTMLElement>("[data-pos]").forEach((d) => {
      d.setAttribute("aria-describedby", id);
      const on = () => { focused = Number(d.dataset.pos); show(); };
      d.addEventListener("pointerenter", on);
      d.addEventListener("focus", on);
      d.addEventListener("pointerleave", () => { if (document.activeElement !== d) { focused = -1; show(); } });
      d.addEventListener("blur", () => { focused = -1; show(); });
    });
    el.querySelectorAll<HTMLElement>("[data-case]").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.case) === current)));
    show();
  };
  el.querySelectorAll<HTMLElement>("[data-case]").forEach((b) => { b.onclick = () => { current = Number(b.dataset.case); focused = -1; draw(); }; });
  draw();
}
