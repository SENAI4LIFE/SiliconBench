import { importedPcbPackages } from "./pcb-view/packages.ts";
import { PCB_SCOPE } from "./pcb-view/translations.ts";
import { CATALOG, type PartDef } from "../circuit/catalog.ts";
import { loadBoardGeometry } from "../circuit/pcb-load.ts";
import { esc } from "./dom.ts";
import { addTranslations, t } from "./i18n.ts";
import { icon } from "./icons.ts";
import { boardViewBox, drawThumbnail } from "./circuit-view.ts";
import type { BoardPcb } from "../circuit/pcb/types.ts";

export function pcbAttribution(source: BoardPcb["source"]): string {
  return `<p class="sb-note lib-attribution">${esc(source.creator)}<br>${source.copyright.map(esc).join("<br>")}<br><a href="${esc(source.licenceUrl)}" target="_blank" rel="noopener noreferrer">${esc(source.licence)}</a> · <a href="${esc(source.url)}" target="_blank" rel="noopener noreferrer">${esc(source.file)}</a> (${esc(source.revision)})<br>${esc(source.changes)}</p>`;
}

addTranslations("pt", {
  "Library": "Biblioteca", "Boards and templates": "Placas e modelos",
  "Development boards with published schematics and pinouts. Add them in the Circuit view.": "Placas de desenvolvimento com esquemáticos e pinagens publicados. Adicione-as na vista Circuito.",
  "Open-source templates": "Modelos de código aberto",
  "Example code from the official vendor repositories. Each card shows the licence as the repository states it; check the notice in each file before reuse. The links open GitHub, and the ZIP holds source code only.": "Código de exemplo dos repositórios oficiais dos fabricantes. Cada cartão mostra a licença declarada no repositório; confira o aviso de cada arquivo antes de reutilizar. Os links abrem o GitHub, e o ZIP contém apenas código-fonte.",
  "Pinout": "Pinagem", "On-board components": "Componentes da placa", "Ref.": "Ref.", "Part": "Peça", "Function": "Função", "Hide pinout": "Ocultar pinagem", "Browse": "Ver", "Download ZIP": "Baixar ZIP", "Download": "Baixar", "Pin": "Pino", "Name": "Nome", "Type": "Tipo",
  "power": "alimentação", "ground": "terra", "signal": "sinal", "Processor": "Processador", "Simulation": "Simulação", "Licence": "Licença", "Publisher": "Publicado por", "Boards": "Placas",
  "FPGA design that ships with SiliconBench: netlist, pin constraints, docs and tests.": "Projeto de FPGA incluído no SiliconBench: netlist, restrições de pinos, documentação e testes."
});

interface Template { title: string; publisher: string; licence: string; boards: string; text: string; browse: string; zip?: string; local?: boolean }

const TEMPLATES: Template[] = [
  { title: "SiliconBench counter example", publisher: "SiliconBench", licence: "No licence chosen yet", boards: "Cyclone V GX Starter Kit", text: "FPGA design that ships with SiliconBench: netlist, pin constraints, docs and tests.", browse: "examples/counter/counter.json", local: true },
  { title: "Arduino built-in examples", publisher: "Arduino (github.com/arduino)", licence: "CC0-1.0", boards: "Arduino UNO, Nano, Mega", text: "Blink, Button, AnalogReadSerial, Debounce and the other sketches from the Arduino IDE File > Examples menu.", browse: "https://github.com/arduino/arduino-examples/tree/main/examples", zip: "https://github.com/arduino/arduino-examples/archive/refs/heads/main.zip" },
  { title: "Raspberry Pi Pico examples", publisher: "Raspberry Pi (github.com/raspberrypi)", licence: "BSD-3-Clause", boards: "Raspberry Pi Pico, Raspberry Pi Pico 2 W", text: "C examples for the Pico SDK: GPIO, PWM, ADC, UART, I²C, SPI, PIO and more.", browse: "https://github.com/raspberrypi/pico-examples", zip: "https://github.com/raspberrypi/pico-examples/archive/refs/heads/master.zip" },
  { title: "ESP-IDF get-started examples", publisher: "Espressif (github.com/espressif)", licence: "Per-file notices (many examples CC0); framework Apache-2.0", boards: "ESP32-DevKitC", text: "Hello world, blink and the other first projects of the official ESP32 framework. The full repository is large, so browse the folder.", browse: "https://github.com/espressif/esp-idf/tree/master/examples/get-started" },
  { title: "Arduino core for ESP32 examples", publisher: "Espressif (github.com/espressif)", licence: "Per-file notices; core LGPL-2.1", boards: "ESP32-DevKitC", text: "Arduino-style sketches for the ESP32: GPIO, touch, timers, deep sleep and more.", browse: "https://github.com/espressif/arduino-esp32/tree/master/libraries/ESP32/examples" },
  { title: "STM32CubeF1 projects", publisher: "STMicroelectronics (github.com/STMicroelectronics)", licence: "Mixed, see LICENSE.md (drivers BSD-3-Clause)", boards: "STM32F103 Blue Pill", text: "Official HAL and low-level driver examples for STM32F1 parts.", browse: "https://github.com/STMicroelectronics/STM32CubeF1/tree/master/Projects" },
  { title: "Project IceStorm examples", publisher: "YosysHQ (github.com/YosysHQ)", licence: "ISC", boards: "iCE40 boards such as iCEBreaker", text: "Verilog examples and pin files for the open iCE40 toolchain (Yosys, nextpnr, IceStorm).", browse: "https://github.com/YosysHQ/icestorm/tree/main/examples", zip: "https://github.com/YosysHQ/icestorm/archive/refs/heads/main.zip" }
];

const kind = (p: PartDef["pins"][number]) => (p.power === 1 || p.kind === "power" ? "power" : p.power === 0 ? "ground" : "signal");

export function boardDimensions(d: PartDef): [number, number] {
  const outline = d.style?.outline ?? d.style?.substrate?.contours.flat();
  if (!outline?.length) return [d.w * 2.54, d.h * 2.54];
  const xs = outline.map(point => point[0]), ys = outline.map(point => point[1]);
  return [(Math.max(...xs) - Math.min(...xs)) * 2.54, (Math.max(...ys) - Math.min(...ys)) * 2.54];
}

function pinout(d: PartDef): string {
  return `<div class="lib-pinout"><div class="lib-left"><div class="lib-preview-scroll" tabindex="0"><svg data-board-preview="${esc(d.type)}" viewBox="${boardViewBox(d)}" class="lib-big" role="img" aria-label="${esc(t(d.name))}">${drawThumbnail(d)}</svg></div>
    ${d.style?.components?.length ? `<div class="lib-table" tabindex="0" role="region" aria-label="${esc(t(d.name))} ${t("On-board components")}"><table class="sb-table"><thead><tr><th>${t("Ref.")}</th><th>${t("Part")}</th><th>${t("Function")}</th></tr></thead><tbody>${d.style.components.map((c) => `<tr><td><code>${esc(c.ref)}</code></td><td>${esc(t(c.name))}${c.value && c.value!==c.name ? `<br><small>${esc(c.value)}</small>` : ""}${c.package ? `<br><small>${esc(t(c.package))}</small>` : ""}</td><td>${esc(t(c.detail.split(" position approximate; from ")[0]))}${c.approx && c.layoutSource ? `<br><small>${t("Approximate position")} &middot; <a href="${esc(c.layoutSource)}" target="_blank" rel="noopener noreferrer">${t("Component layout")}</a></small>` : ""}${c.source ? `<br><a href="${esc(c.source)}" target="_blank" rel="noopener noreferrer">${t("Source")}</a>` : ""}</td></tr>`).join("")}</tbody></table></div>` : ""}
    <div class="lib-table" tabindex="0" role="region" aria-label="${esc(t(d.name))} ${t("Pinout")}"><table class="sb-table"><thead><tr><th>${t("Pin")}</th><th>${t("Name")}</th><th>${t("Type")}</th></tr></thead><tbody>${d.pins.map((p) => `<tr><td><code>${esc(p.id)}</code></td><td>${esc(p.label ?? p.id)}</td><td class="lib-${kind(p)}">${t(kind(p))}${p.detail ? `<br><small>${esc(t(p.detail))}</small>` : ""}</td></tr>`).join("")}</tbody></table></div></div>`;
}

export function buildLibrary(root: HTMLElement, base: string) {
  const boards = CATALOG.filter((d) => d.category === "boards" && d.family !== "Imported PCBs");
  root.innerHTML = `<div class="lib">
    <header class="lib-head"><h1>${t("Boards and templates")}</h1><p>${t("Development boards with published schematics and pinouts. Add them in the Circuit view.")}</p></header>
    <h2>${icon("board")}${t("Boards")}</h2>
    <div class="lib-grid">${boards.map((d) => `<article class="lib-card">
      <div class="lib-thumb"><svg data-board-preview="${esc(d.type)}" viewBox="${boardViewBox(d)}" aria-hidden="true">${drawThumbnail(d)}</svg></div>
      <h3>${esc(t(d.name))}</h3><p class="sb-note">${boardDimensions(d).map(n => n.toFixed(1)).join(" × ")} mm</p>
      <dl>${d.mcu ? `<dt>${t("Processor")}</dt><dd>${esc(d.mcu)}</dd>` : ""}${d.run ? `<dt>${t("Simulation")}</dt><dd>${esc(t(d.run))}</dd>` : ""}${d.licence ? `<dt>${t("Licence")}</dt><dd>${esc(t(d.licence))}</dd>` : ""}</dl>
      ${d.style?.pcb ? pcbAttribution(d.style.pcb.source) : ""}
      ${(() => { const parts = (d.style?.components ?? []).filter((c) => c.kind !== "passive" && c.populated !== false && c.w > 0 && c.h > 0), shown = parts.slice(0, 10); return parts.length ? `<ul class="lib-parts" aria-label="${t("On-board components")}">${shown.map((c) => `<li title="${esc(t(c.detail))}">${esc(t(c.name))}</li>`).join("")}${parts.length > shown.length ? `<li class="lib-parts-more">+${parts.length - shown.length}</li>` : ""}</ul>` : ""; })()}
      ${d.note ? `<p class="sb-note">${esc(t(d.note))}</p>` : ""}
      <div class="lib-actions"><button class="sb-btn" data-pinout="${esc(d.type)}" aria-haspopup="dialog">${icon("pin")}<span>${t("Pinout")}</span></button>${(d.docs ?? []).map((x) => `<a class="sb-btn sb-ghost" href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${icon("doc")}<span>${esc(t(x.label))}</span></a>`).join("")}</div>
      </article>`).join("")}</div>
    <section><h2>${t("Imported PCBs")}</h2><p class="sb-note">${t(PCB_SCOPE)}</p><div class="lib-grid">${[...importedPcbPackages.values()].map(b=>`<article class="lib-card"><h3>${esc(b.def.name)}</h3><p>${b.pcbDocument!.layers.length} ${t("Layers")} | ${b.pcbDocument!.parts.length} ${t("Components")}</p><button class="sb-btn" data-open-pcb="${esc(b.def.id)}">${t("Open PCB")}</button></article>`).join("") || `<p>${t("No imported PCBs saved.")}</p>`}</div></section>
    <h2>${icon("download")}${t("Open-source templates")}</h2>
    <p class="sb-note">${t("Example code from the official vendor repositories. Each card shows the licence as the repository states it; check the notice in each file before reuse. The links open GitHub, and the ZIP holds source code only.")}</p>
    <div class="lib-grid">${TEMPLATES.map((x) => `<article class="lib-card lib-tpl"${x.local ? " data-local" : ""}>
      <h3>${esc(t(x.title))}</h3><span class="lib-licence">${esc(t(x.licence))}</span>
      <p>${esc(t(x.text))}</p>
      <dl><dt>${t("Publisher")}</dt><dd>${esc(x.publisher)}</dd><dt>${t("Boards")}</dt><dd>${esc(x.boards)}</dd></dl>
      <div class="lib-actions">${x.local ? `<a class="sb-btn sb-primary" href="${esc(base + x.browse)}" download>${icon("download")}<span>${t("Download")}</span></a>` : `<a class="sb-btn" href="${esc(x.browse)}" target="_blank" rel="noopener noreferrer">${icon("external")}<span>${t("Browse")}</span></a>${x.zip ? `<a class="sb-btn sb-primary" href="${esc(x.zip)}" rel="noopener noreferrer">${icon("download")}<span>${t("Download ZIP")}</span></a>` : ""}`}</div></article>`).join("")}</div>
  </div><dialog class="sb-dialog lib-detail" aria-label="${t("Pinout")}"><form method="dialog"><b data-pinout-title></b><button class="sb-btn">${t("Close")}</button></form><div class="sb-links"><button class="sb-btn" data-pinout-zoom="out">${t("Zoom out")}</button><button class="sb-btn" data-pinout-zoom="in">${t("Zoom in")}</button></div><div data-pinout-detail></div></dialog>`;
  for (const d of boards) void loadBoardGeometry(d.type).then(loaded => {
    if (!loaded) return;
    for (const svg of root.querySelectorAll<SVGSVGElement>("svg[data-board-preview]")) if (svg.dataset.boardPreview === d.type) {
      svg.innerHTML = drawThumbnail(d);
      svg.setAttribute("viewBox", boardViewBox(d));
    }
  }).catch(() => { /* The metadata drawing remains available offline. */ });
  root.querySelectorAll<HTMLElement>("[data-open-pcb]").forEach(button=>button.onclick=()=>document.dispatchEvent(new CustomEvent("siliconbench:open-pcb",{detail:button.dataset.openPcb})));
  const local = root.querySelector<HTMLElement>("[data-local]");
  if (local) fetch(base + "examples/counter/counter.json", { method: "HEAD" }).then((r) => { if (!r.ok) local.remove(); }, () => local.remove());
  const detail = root.querySelector<HTMLDialogElement>(".lib-detail")!;
  let zoom = 1;
  const changeZoom = (factor: number) => {
    zoom = Math.min(8, Math.max(1, zoom * factor));
    detail.style.setProperty("--lib-preview-zoom", `${zoom * 100}%`);
  };
  detail.querySelector<HTMLButtonElement>('[data-pinout-zoom="out"]')!.onclick = () => changeZoom(.8);
  detail.querySelector<HTMLButtonElement>('[data-pinout-zoom="in"]')!.onclick = () => changeZoom(1.25);
  root.querySelectorAll<HTMLButtonElement>("[data-pinout]").forEach(button => {
    button.onclick = () => {
      const board = boards.find(d => d.type === button.dataset.pinout)!;
      detail.querySelector("[data-pinout-title]")!.textContent = t(board.name);
      detail.querySelector("[data-pinout-detail]")!.innerHTML = pinout(board);
      zoom = 1; changeZoom(1);
      detail.showModal();
    };
  });
}

