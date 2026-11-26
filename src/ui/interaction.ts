/** Shared toolbar/keyboard action so automated runs see either interaction. */
export function toggleRun(target: { frame: { running: boolean } | null; interact(): void; host: { send(command: { type: "running"; value: boolean }): void } }) {
  target.interact();
  target.host.send({ type: "running", value: !(target.frame?.running ?? true) });
}

export function bindMomentary(button: HTMLElement, set: (value: 0 | 1) => void) {
  let pressed = false;
  const down = () => { if (!pressed) { pressed = true; set(1); } };
  const up = () => { if (pressed) { pressed = false; set(0); } };
  button.addEventListener("pointerdown", e => { e.preventDefault(); down(); });
  for (const event of ["pointerup", "pointerleave", "pointercancel", "lostpointercapture", "blur"]) button.addEventListener(event, up);
  button.addEventListener("keydown", e => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); e.stopPropagation(); if (!e.repeat) down(); } });
  button.addEventListener("keyup", e => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); e.stopPropagation(); up(); } });
}

export function bindPaneFocus(element: HTMLElement, focus: () => void) {
  element.addEventListener("pointerdown", focus, true);
  element.addEventListener("focusin", focus);
}

export function inputAccessibility(element: Element, mode: string, value: number) {
  element.setAttribute(mode === "toggle" ? "aria-checked" : "aria-pressed", String(!!value));
}

export const supportsImageExport = (view: string, kind: "png" | "svg" | "pdf" | "pdf-physical") =>
  kind === "pdf-physical" ? view === "circuit" :
    view === "circuit" || view === "schematic" ||
    kind !== "pdf" && (view === "top" || view === "bottom" || kind === "png" && ["3d", "analyser", "pcb"].includes(view));

export function syncViewActions(shell: HTMLElement, bench: { canExport(kind: string): boolean; canRecord(): boolean }) {
  shell.querySelectorAll<HTMLButtonElement>("[data-export]").forEach(button => {
    button.hidden = !bench.canExport(button.dataset.export ?? "");
  });
  const capture = shell.querySelector<HTMLButtonElement>("[data-top=capture]");
  if (capture) capture.disabled = !bench.canExport("png") && !bench.canRecord();
}
