import { outputPins } from "../core/board.ts";
import { icon, ICONS } from "./icons.ts";
import type { ViewId, Workbench } from "./workbench.ts";

const VIEW: Record<string, ViewId> = { pcb: "top", verso: "bottom", "3d": "3d", esquematico: "wiring", biblioteca: "components", eletronica: "electronics", analise: "analyser", camadas: "layers" };
const EXPORT: Record<string, "png" | "svg" | "components" | "pins" | "layout"> = { png: "png", svg: "svg", componentes: "components", pinos: "pins", layout: "layout" };

const CSS = `
:root { --c5g-painel: var(--sb-surface); --c5g-linha: var(--sb-border); --c5g-sombra: var(--sb-shadow-1); --c5g-codigo: var(--sb-code); --c5g-destaque: var(--sb-accent); --c5g-destaque-claro: var(--sb-accent-soft); --c5g-suave: var(--sb-text-3); --c5g-texto: var(--sb-text); --c5g-ok: var(--sb-ok); --c5g-fundo: var(--sb-bg); }
.aba:not(.visivel) { display: none !important; }
.aba.visivel { display: block !important; }
.sb-tabs button.ativo { color: #fff; background: rgba(255, 255, 255, .1); }
.c5g-bt { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 10px; font: 500 var(--sb-text-m)/1 var(--sb-font); color: var(--sb-text); background: var(--sb-surface); border: 1px solid var(--sb-border); border-radius: var(--sb-radius-s); cursor: pointer; }
.c5g-bt:hover { background: var(--sb-surface-3); }
.c5g-bt.ativo { color: var(--sb-accent); background: var(--sb-accent-soft); }
.c5g-bt .ic { width: 16px; height: 16px; }
.g6-rot { margin-top: var(--sb-space-3); }
`;

export function installLegacyApi(bench: Workbench, app: HTMLElement) {
  if (!bench.board || !bench.host) return;
  const host = bench.host;
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.appendChild(style);
  app.querySelectorAll<HTMLElement>("[data-tab]").forEach((b) => { b.dataset.aba = b.dataset.tab; });
  app.querySelectorAll<HTMLElement>("[data-page]").forEach((p) => { p.classList.add("aba"); p.id = `aba-${p.dataset.page}`; if (p.classList.contains("sb-visible")) p.classList.add("visivel"); });
  const def = bench.board.def;
  const PINOS: Record<string, string | string[] | string[][]> = { CLOCK: def.clock.pin };
  for (const i of def.inputs) if (i.pins) PINOS[i.id.toUpperCase()] = i.pins.length === 1 ? i.pins[0] : i.pins;
  for (const o of def.outputs) PINOS[o.id.toUpperCase()] = o.kind === "segments" ? o.groups ?? [] : outputPins(o);
  const engine = () => { const e = host.engine(); if (!e) throw new Error("The legacy API needs the main-thread engine"); return e; };
  const w = window as unknown as Record<string, unknown>;
  w.PlacaC5G = { id: def.id, NOME: def.name, PINOS };
  w.SimuladorC5G = { icone: (d: string, cls?: string) => icon(d, cls ?? "ic"), ICONE_UI: { tocar: ICONS.play, pausar: ICONS.pause, reiniciar: ICONS.restart, lupa: ICONS.zoom } };
  w.simulador = {
    hz: bench.project.clockHz,
    get ciclos() { return engine().cycles; },
    pausa: (v: boolean) => { engine().running = !v; bench.redraw(); },
    religa: () => { engine().reset(); bench.redraw(); },
    define: (id: string, i: number, v: number) => engine().forceInput(id, i, v),
    executa: (n: number) => engine().run(Math.max(0, Math.floor(n))),
    roda: (n: number) => { engine().run(Math.max(0, Math.floor(n))); bench.redraw(); },
    redesenha: () => bench.redraw(),
    saidaPino: (pin: string) => engine().pinLevel(pin),
    entrada: (id: string, i: number, v: number) => bench.setInput(id, i, v),
    aoInteragir: (f: () => void) => bench.onInteract(f),
    aoAtualizar: (f: () => void) => bench.onUpdate(f),
    mostraVista: (id: string) => bench.showView(VIEW[id] ?? (id as ViewId)),
    exporta: (tipo: string) => bench.exportAs(EXPORT[tipo] ?? "png"),
    captura: (v?: boolean) => bench.capture(v),
    tempo: () => engine().cycles / bench.project.clockHz,
    avisos: bench.info?.warnings ?? []
  };
}
