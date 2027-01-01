import { blindDrillPath, substratePath } from "../core/board-substrate.ts";
import { adaptedScale, fitCamera, recenterCamera, tooltipOffset, zoomScale, cameraState, type Bounds, type Frame, type FramedCamera } from "./camera.ts";
import { diagnostic } from "./diagnostics.ts";
import type { CircuitPacket, McuSnapshot } from "../circuit/runtime.ts";
import type { createCircuitHost } from "./circuit-host.ts";
import { createEvaluator } from "../circuit/incremental.ts";
import { RATINGS, RATING_SOURCES, stresses, FailureTracker, replacePart } from "../circuit/ratings.ts";
import type { Damage } from "../circuit/model.ts";
import { loadBoardGeometry } from "../circuit/pcb-load.ts";
import { pushHistory } from "./history.ts";
import { resistanceBands } from "../circuit/resistance.ts";
import { projectIdentity, readCache } from "./identity.ts";
import { CATALOG, fpgaTemplate, partDef, runsFirmware, type PartDef, type PinDef, type PropDef } from "../circuit/catalog.ts";
import { boardLabels, boardObstacles, boardLedState, boardButtonContacts, boardDCReport, type BoardComponent, type BoardLabel } from "../circuit/boards.ts";
import { CIRCUIT_GRID as G, CIRCUIT_LIMITS, releaseLegacySeating, rotate, assemblyPin, snapOrigin, validEndpoint, emptyCircuit, nextId, pinKey, pinWorld, readCircuit, sizeOf, splitKey, MAX_CODE, MAX_FIRMWARE, type CircuitCode, type CircuitDoc, type JointQuality, type PartInst, type Rot } from "../circuit/model.ts";
import { circuitArtwork } from "./drawing-export.ts";
import { buildNets, type Nets } from "../circuit/nets.ts";
import { assemblyIndex, assemblyChecks, autoArrange, connectRails, makeBreadboardJumper, previewSeating, railGroups, snapHole, KIT_LENGTHS, KIT_COLOURS, type AssemblyIndex, type Seating } from "../circuit/breadboard.ts";
import { applyGroup, copyParts, pasteParts, previewGroup, removeParts, type CircuitClip } from "../circuit/group.ts";
// Register part names eagerly for viewer translations.
import "./part-translations.ts";
import { ribbonWires, type RouteObstacle } from "../circuit/ribbon-routing.ts";
import { LCD_MODULE, drawLcdModule, lcdOutline, paintLcd } from "./lcd-drawing.ts";
import { OLED_MODULES, drawOledModule, oledImage } from "./oled-drawing.ts";
import { bridgePath, coloursByNet, findCrossings, haloPath, routeWires, tidyWires, wireGeometry, wirePath, type Body, type Crossing, type Point, type WireGeometry } from "../circuit/wire-routing.ts";
import { WIRE_ROUTE_LIMIT, type WireStyle } from "../circuit/model.ts";
import { SEGMENTS, type CircuitState, type SimInput } from "../circuit/sim.ts";
import { ALLOYS, AMBIENT, heatColor, MAX_MOLTEN, solderAt, TAU, WETTING_MARGIN, type Alloy } from "../circuit/solder.ts";
import { runsModels } from "../mcu/avr-boards.ts";
import { MCU_BOARDS } from "../mcu/boards.ts";
import { Esp32Link } from "../mcu/esp32-link.ts";
import { $, esc, storage, svg } from "./dom.ts";
import { bridgeAddress } from "./bridge-address.ts";
import { getLang, addTranslations, t, translationIn } from "./i18n.ts";
import { icon } from "./icons.ts";
import type { SketchBoard } from "./avr-link.ts";
import type { Workbench } from "./workbench.ts";
import { InstrumentPanel, type InstrumentSnapshot } from "./instruments/panel.ts";
import { fitThumbnail, svgThumbnail } from "./thumbnail.ts";
import { CUSTOM_ERROR, CUSTOM_LIMITS, exportPartLibrary, importPartLibrary, readCustomParts } from "../circuit/parts/custom.ts";

addTranslations("pt", {
  "Floating inputs": "Entradas flutuantes", "Floating pins": "Pinos flutuantes",
  "{part}: {count} floating inputs ({pins})": "{part}: {count} entradas flutuantes ({pins})",
  "{part}: {count} floating pins ({pins})": "{part}: {count} pinos flutuantes ({pins})",
  "Error": "Erro", "Warning": "Aviso", "Information": "Informação",
  "Electrolytic capacitor": "Capacitor eletrolítico", "Jumper": "Jumper", "State": "Estado", "closed": "fechado", "open": "aberto",
  "DC open circuit. Reverse voltage above 1 V vents the capacitor (heuristic).": "Circuito aberto em CC. Tensão reversa acima de 1 V estufa o capacitor (heurística).",
  "Replace": "Substituir", "Circuit model sources": "Fontes do modelo de circuito",
  "DC operating point with heuristic source resistance and LED curves; digital levels remain the logic model. No AC or transient behaviour.": "Ponto de operação CC com resistência de fonte e curvas de LED heurísticas; os níveis digitais seguem o modelo lógico. Sem comportamento CA ou transitório.",
  "Heuristics: rails 0.5 Ω; ATmega outputs 25 Ω (typical ATmega328P curves at 5 V); FPGA and RP2040 3.3 V outputs 50 Ω; pull-ups 30 kΩ, RP2040 pull-ups and pull-downs 65 kΩ. LED knees: red 2.0 V, yellow 2.1 V, green 2.2 V, blue/white 3.2 V, plus 15 Ω. Numerical heuristics: off-diode conductance 1 pS, zero-ohm resistance 1 µΩ, 100 iterations, 10 nV tolerance, 512 unknowns per island; visual LED-on threshold 1 µA.": "Heurísticas: fontes 0,5 Ω; saídas dos ATmega 25 Ω (curvas típicas do ATmega328P a 5 V); saídas de 3,3 V do FPGA e do RP2040 com 50 Ω; pull-ups 30 kΩ, pull-ups e pull-downs do RP2040 65 kΩ. Joelhos dos LEDs: vermelho 2,0 V, amarelo 2,1 V, verde 2,2 V, azul/branco 3,2 V, mais 15 Ω. Heurísticas numéricas: condutância do diodo desligado 1 pS, resistência de zero ohm 1 µΩ, 100 iterações, tolerância de 10 nV, 512 incógnitas por ilha; limiar visual do LED aceso 1 µA.",
  "Ratings: LED 20 mA operating target / 30 mA continuous absolute maximum (WP7113ID); resistor 0.25 W (CFR-25); MCU 40 mA per pin / 200 mA VCC or GND (ATmega328P, ATmega2560), 50 mA for all pins together (RP2040); UNO USB fuse 500 mA hold (F1).": "Limites: LED alvo de operação 20 mA / máximo absoluto contínuo 30 mA (WP7113ID); resistor 0,25 W (CFR-25); MCU 40 mA por pino / 200 mA VCC ou GND (ATmega328P, ATmega2560), 50 mA na soma de todos os pinos (RP2040); fusível USB UNO retenção de 500 mA (F1).",
  "Failure heuristics: continuously above a limit for 2 s, immediately above 2×; fuse resets after 5 s only if prospective current is safe. Capacitor reverse threshold 1 V. Glow starts at 80% of a rating. Pads lift after more than 5 s above 400 °C. No thermal model beyond these heuristics. Replace clears damage on the selected part.": "Heurísticas de falha: acima de um limite continuamente por 2 s, imediatamente acima de 2×; o fusível rearma após 5 s apenas se a corrente prevista for segura. Limiar reverso do capacitor 1 V. Brilho a partir de 80% de um limite. Pads descolam após mais de 5 s acima de 400 °C. Sem modelo térmico além dessas heurísticas. Substituir remove os danos do componente selecionado.",
  "Solder heating parameters are heuristics: ambient 25 °C, time constant 1 s, neighbouring temperature coupling 0.45 and time-constant multiplier 2.2.": "Os parâmetros de aquecimento da solda são heurísticos: ambiente de 25 °C, constante de tempo de 1 s, acoplamento de temperatura vizinho de 0,45 e multiplicador da constante de tempo de 2,2.",
  "DC: floating network; voltage and current are not modelled.": "CC: rede flutuante; tensão e corrente não modeladas.",
  "DC: singular matrix; affected network is not modelled.": "CC: matriz singular; rede afetada não modelada.",
  "DC: diode iteration did not converge; affected network is not modelled.": "CC: iteração dos diodos não convergiu; rede afetada não modelada.",
  "DC: network exceeds the heuristic solver budget; not modelled.": "CC: rede excede o orçamento heurístico do solucionador; não modelada.",
  "DC: invalid resistance value; branch is not modelled.": "CC: valor de resistência inválido; ramo não modelado.",
  "Failures": "Falhas", "LED absolute maximum (WP7113ID)": "máximo absoluto do LED (WP7113ID)", "resistor rating (CFR-25)": "limite do resistor (CFR-25)",
  "I/O absolute maximum (ATmega328P, ATmega2560)": "máximo absoluto de E/S (ATmega328P, ATmega2560)", "VCC/GND absolute maximum (ATmega328P, ATmega2560)": "máximo absoluto VCC/GND (ATmega328P, ATmega2560)", "maximum of all pins together (RP2040)": "máximo da soma de todos os pinos (RP2040)",
  "USB fuse hold current (UNO F1; heuristic trip)": "corrente de retenção do fusível USB (UNO F1; disparo heurístico)", "reverse voltage (heuristic)": "tensão reversa (heurística)", "above 400 °C (pad-lift heuristic)": "acima de 400 °C (heurística de descolamento do pad)",
  "{part}: {value} {unit} > {limit} {unit} {cause}": "{part}: {value} {unit} > {limit} {unit} {cause}",
  "{part}: {value} mA > 20 mA operating target (WP7113ID).": "{part}: {value} mA > alvo de operação de 20 mA (WP7113ID).",
  "Circuit worker unavailable; MCU execution stopped.": "Worker do circuito indisponível; execução do MCU interrompida.",
  "AVR SLEEP": "SLEEP do AVR", "external AREF": "AREF externo", "external memory interface": "barramento de memória externa", "differential ADC input": "modo diferencial do ADC",
  "{part}: {feature} not emulated; execution stopped.": "{part}: {feature} não emulado; execução interrompida.",
  "UART flow control": "controle de fluxo da UART", "SPI frame format": "formato de quadro da SPI", "SPI frame size": "tamanho de quadro da SPI", "SPI slave": "modo escravo da SPI", "second core": "segundo núcleo", "RTC alarm": "alarme do RTC", "dormant mode": "modo dormant",
  "{part}: the program stopped at a breakpoint (panic, failed assertion or end of main).": "{part}: o programa parou em um breakpoint (panic, asserção falsa ou fim da main).",
  "{part}: the program stopped with a hard fault.": "{part}: o programa parou com um hard fault.",
  "{part}: the program restarted the board in USB boot mode. Load a program or reset the board.": "{part}: o programa reiniciou a placa no modo de boot USB. Carregue um programa ou reinicie a placa.",
  "{part}: running at {percent}% of real time; the program is slower than on the real board.": "{part}: executando a {percent}% do tempo real; o programa fica mais lento que na placa real.",
  "Model limit: A Raspberry Pi Pico pin is above 3.6 V. The pins are not 5 V tolerant; this damage is not modelled.": "Limite do modelo: um pino do Raspberry Pi Pico está acima de 3,6 V. Os pinos não toleram 5 V; esse dano não é modelado.",
  "Load program (.uf2 or .hex)": "Carregar programa (.uf2 ou .hex)", "Remove program": "Remover programa",
  "Load the .uf2 file that the Pico SDK, arduino-cli or the Arduino IDE builds. The .uf2 file of MicroPython also runs, with the serial monitor as its prompt.": "Carregue o arquivo .uf2 gerado pelo Pico SDK, pelo arduino-cli ou pelo Arduino IDE. O arquivo .uf2 do MicroPython também funciona, com o monitor serial como prompt.",
  "The firmware file is too large for the circuit": "O arquivo de firmware é grande demais para o circuito",
  "The bridge preserves startup serial output and stops QEMU if UART attachment fails.": "A ponte preserva a saída serial inicial e para o QEMU se a conexão UART falhar.",
  "Circuit": "Circuito", "Select and move": "Selecionar e mover", "Wire": "Fio", "Solder": "Solda", "Delete": "Apagar", "Rotate": "Girar", "Undo": "Desfazer", "Fit to view": "Enquadrar",
  "Boards": "Placas", "Prototyping": "Prototipagem", "Parts": "Componentes", "Wire colour": "Cor do fio", "Clear circuit": "Limpar circuito",
  "Nothing selected. Pick a part from the library, then click the canvas to place it.": "Nada selecionado. Escolha um componente na biblioteca e clique na área de montagem para colocá-lo.",
  "Remove the whole circuit?": "Apagar todo o circuito?", "Source": "Fonte", "Pins": "Pinos", "Net": "Rede", "Pressed": "Pressionado", "Position": "Posição",
  "holes to solder": "furos para soldar", "solder bridges": "pontes de solda", "cold joints": "soldas frias", "Short circuit: supply and ground are joined.": "Curto-circuito: alimentação e terra estão ligados.",
  "{part} has no current-limiting resistor.": "{part} está sem resistor limitador de corrente.",
  "Click a pin, then another pin, to run a wire. Esc cancels.": "Clique num pino e depois noutro para passar um fio. Esc cancela.",
  "Hold the iron on a hole and watch the joint temperature. Release once the solder has wetted (past the green mark); releasing earlier leaves a cold joint, and staying molten too long can bridge to a neighbouring joint.": "Segure o ferro sobre um furo e acompanhe a temperatura da junta. Solte depois que a solda molhar (após a marca verde); soltar antes deixa uma solda fria, e manter a solda derretida por muito tempo pode fazer ponte com uma junta vizinha.",
  "Iron": "Ferro", "Model": "Modelo",
  "First-order heating of the pad toward the tip temperature (time constant {tau} s, ambient {amb} °C). As a teaching heuristic, the joint counts as wetted at the liquidus plus {wet} °C, and staying molten for more than {max} s bridges to a neighbouring joint when one is there. Liquidus: Sn63/Pb37 183 °C, Sn60/Pb40 190 °C, SAC305 220 °C. Real wetting and bridging depend on flux, solder amount, tip size, pad copper and lead mass.": "Aquecimento de primeira ordem do pad até a temperatura da ponta (constante de tempo {tau} s, ambiente {amb} °C). Como heurística didática, a junta conta como molhada no liquidus mais {wet} °C, e ficar derretida por mais de {max} s faz ponte com uma junta vizinha quando houver. Liquidus: Sn63/Pb37 183 °C, Sn60/Pb40 190 °C, SAC305 220 °C. Molhagem e pontes reais dependem do fluxo, da quantidade de solda, da ponta, do cobre do pad e da massa do terminal.", "heating": "aquecendo", "melting": "derretendo", "wetted": "molhou", "too long": "tempo demais", "peak": "pico", "melts at {t} °C · tip {tip} °C": "funde a {t} °C · ponta {tip} °C",
  "Click a part, wire or joint to delete it.": "Clique num componente, fio ou solda para apagar.",
  "Drag parts to move them. Shift-click selects several. R rotates, Delete removes, Ctrl+D duplicates. Click buttons and switches to use them.": "Arraste para mover. Shift+clique seleciona vários. R gira, Delete apaga, Ctrl+D duplica. Clique em botões e chaves para usá-los.",
  "{count} parts selected": "{count} componentes selecionados", "Copy": "Copiar", "Duplicate": "Duplicar",
  "Drag one of them or use the arrow keys to move the group. Wires between the parts are copied with them.": "Arraste um deles ou use as setas para mover o grupo. Os fios entre os componentes são copiados junto.",
  "Good joint": "Solda boa", "Cold joint: no contact": "Solda fria: sem contato", "Solder bridge to the next pad": "Ponte de solda com o furo vizinho",
  "Your HDL design drives this header.": "O seu projeto HDL controla este conector.",
  "Load model (.json)": "Carregar modelo (.json)", "Edit code beside the circuit": "Editar o código ao lado do circuito", "A siliconbench-model file is quantised to int8 and compiled to ATmega328P firmware. Inputs are read by the ADC; the class drives its pin and is printed at 115200 Bd.": "Um arquivo siliconbench-model é quantizado em int8 e compilado para firmware do ATmega328P. As entradas são lidas pelo ADC; a classe aciona o seu pino e é enviada pela serial a 115200 Bd.",
  "Wiper (% from CCW)": "Cursor (% a partir de CCW)",
  "Load sketch (.hex)": "Carregar sketch (.hex)", "Remove sketch": "Remover sketch", "Reset": "Reiniciar", "Serial monitor": "Monitor serial",
  "In the Arduino IDE use Sketch > Export Compiled Binary, or run arduino-cli compile -e, then load the .hex file.": "No Arduino IDE use Sketch > Exportar binário compilado, ou rode arduino-cli compile -e, e carregue o arquivo .hex.",
  "Bridge address": "Endereço da ponte", "Run firmware (merged flash .bin)": "Executar firmware (.bin da flash completa)", "Stop": "Parar", "Send to serial (Enter)": "Enviar pela serial (Enter)", "Send file to serial": "Enviar arquivo pela serial",
  "idle": "parado", "connecting": "conectando", "running": "executando", "stopped": "parado", "error": "erro",
  "ESP32 firmware runs in Espressif QEMU on this computer through the local bridge: node tools/bridges/esp32-bridge.mjs. QEMU emulates the UART but not GPIO, so the serial output shows here and the pins stay idle.": "O firmware do ESP32 roda no QEMU da Espressif neste computador pela ponte local: node tools/bridges/esp32-bridge.mjs. O QEMU emula a UART mas não os GPIOs, então a saída serial aparece aqui e os pinos ficam parados.",
  "Processor": "Processador", "Simulation": "Simulação", "Licence": "Licença",
  "Colour": "Cor", "Label": "Rótulo", "Common": "Comum", "anode": "ânodo", "cathode": "cátodo"
});

// Bump when artwork changes to invalidate cached drawings.
const THUMBNAIL_REVISION = 2;
const thumbnails = new Map<string, { revision: string; drawing: string; raster?: Promise<string | null> }>();
function thumbnail(def: PartDef) {
  const revision = JSON.stringify([THUMBNAIL_REVISION, getLang(), def]);
  let entry = thumbnails.get(def.type);
  if (!entry || entry.revision !== revision) {
    entry = { revision, drawing: drawPart(def, { id: "preview", type: def.type, x: 0, y: 0 }) };
    thumbnails.set(def.type, entry);
  }
  return entry;
}

export function drawThumbnail(def: PartDef): string {
  if (def.category !== "boards") return drawPart(def, { id: "preview", type: def.type, x: 0, y: 0 });
  return thumbnail(def).drawing;
}

export function boardThumbnail(def: PartDef, rasterize = svgThumbnail): Promise<string | null> {
  const entry = thumbnail(def);
  entry.raster ??= Promise.resolve().then(() => rasterize(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${boardViewBox(def)}">${entry.drawing}</svg>`)).catch(() => null);
  return entry.raster;
}

const simulationFlag = (d: PartDef) => d.simulation ?? (["board", "esp32-devkitc"].includes(d.role) ? "placement only" : "simulated");

export function drawRailVoltages(index: AssemblyIndex, voltage: (key: string) => number | null | undefined): string {
  return index.hosts.flatMap(({ part, def }) => railGroups(index, part.id).map(group => {
    const hole = group[0], value = voltage(hole.key);
    if (value == null || !Number.isFinite(value)) return "";
    const prefix = hole.id.replace(/\d+$/, ""), siblings = railGroups(index, part.id).filter(g => g[0].id.startsWith(prefix));
    const onLeft = siblings.length > 1 && siblings[0][0].key === hole.key;
    const pin = def.pins.find(p => p.id === hole.id)!;
    const [x, y] = pinWorld(def, part, { ...pin, x: onLeft ? -1 : def.w + 1, y: pin.y + (prefix.endsWith("p") ? -.2 : .2) });
    return `<text data-rail-voltage="${esc(hole.key)}" data-rail-transform="translate(${x * G} ${y * G}) rotate(${part.rot ?? 0})" transform="translate(${x * G} ${y * G}) rotate(${part.rot ?? 0})" text-anchor="${onLeft ? "end" : "start"}" dominant-baseline="middle" font-size="11" font-weight="600" fill="var(--sb-text)" stroke="var(--sb-canvas)" stroke-width="3" paint-order="stroke" pointer-events="none">${prefix.endsWith("p") ? "+" : "−"} ${Number(value.toPrecision(3))} V</text>`;
  })).join("");
}
const COLORS = ["#d93636", "#1f2937", "#2563eb", "#16a34a", "#e8a400", "#ffffff", "#9333ea"];
const LED_RGB: Record<string, string> = { red: "#ff3b30", green: "#22d35a", yellow: "#ffd21f", blue: "#3b82ff", white: "#f4f7ff" };
type Tool = "select" | "wire" | "solder" | "delete" | "probe";
const BAND = ["#000", "#7a3f12", "#d42020", "#f07c00", "#f5d000", "#1f9d3a", "#1d4fd8", "#7c3aed", "#808080", "#fff"];

/** Why a program stopped by itself. Any other diagnostic names a feature that is not emulated. */
const STOPS: Record<string, string> = {
  "breakpoint": "{part}: the program stopped at a breakpoint (panic, failed assertion or end of main).",
  "hard fault": "{part}: the program stopped with a hard fault.",
  "USB boot mode": "{part}: the program restarted the board in USB boot mode. Load a program or reset the board."
};
function damageLabel(key: string, damage: Damage): string {
  const causes = { device:"device rating (see part datasheet)", led: "LED absolute maximum (WP7113ID)", resistor: "resistor rating (CFR-25)", pin: "I/O absolute maximum (ATmega328P, ATmega2560)", mcu: "VCC/GND absolute maximum (ATmega328P, ATmega2560)", rp2040: "maximum of all pins together (RP2040)", polyfuse: "USB fuse hold current (UNO F1; heuristic trip)", reverse: "reverse voltage (heuristic)", pad: "above 400 °C (pad-lift heuristic)" };
  return t("{part}: {value} {unit} > {limit} {unit} {cause}", { part: key, value: Number(damage.measured.toPrecision(4)), limit: damage.limit, unit: damage.unit, cause: t(causes[damage.cause]) });
}

function bands(value: string): string[] {
  const b = resistanceBands(value);
  return b ? [BAND[b[0]], BAND[b[1]], b[2] === -1 ? "#c9a227" : b[2] === -2 ? "#aaa" : BAND[b[2]], "#c9a227"] : [];
}

function matrix(def: PartDef, rot: Rot = 0): string {
  const w = def.w - 1, hh = def.h - 1;
  return rot === 90 ? `matrix(0 1 -1 0 ${hh} 0)` : rot === 180 ? `matrix(-1 0 0 -1 ${w} ${hh})` : rot === 270 ? `matrix(0 -1 1 0 0 ${w})` : "";
}

const holes = (pins: PinDef[], r: number) => pins.map((p) => `M${p.x - r} ${p.y - r}h${2 * r}v${2 * r}h${-2 * r}z`).join("");
const pads = (pins: PinDef[], r: number) => pins.map((p) => `M${p.x - r} ${p.y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`).join("");
const fitSize = (s: string, max: number) => Math.min(max, 0.92 / Math.max(1, s.length * 0.58));
const label = (x: number, y: number, s: string, size = 0.55, cls = "") => `<text x="${x}" y="${y}" font-size="${size}" class="${cls}" text-anchor="middle">${esc(s)}</text>`;

/** Place component markings in the shared layout pass. */
function componentTooltip(c: BoardComponent): string {
  return `${c.ref} · ${t(c.name)}: ${t(c.detail)}`
    + (c.package ? ` · ${t(c.package)}` : "")
    + (c.name === "Addressable RGB LED" ? ` ${t("RGB colour decoding is not modelled; the indicator follows the data pin.")}` : "")
    + (c.source ? ` ${t("Source")}: ${c.source}` : "");
}

function drawComponent(c: BoardComponent): string {
  const { x, y, w, h: hh } = c, cx = x + w / 2, cy = y + hh / 2, small = Math.min(w, hh);
  const title = `<title>${esc(componentTooltip(c))}</title>`;
  let body = "";
  switch (c.kind) {
    case "ic": case "module": {
      const pins = c.kind === "ic" && small >= 1.2 ? Math.max(2, Math.floor(Math.min(w, hh) / 0.45)) : 0;
      if (pins) for (let i = 0; i < pins; i++) {
        const tx = x + ((i + 0.5) * w) / pins, ty = y + ((i + 0.5) * hh) / pins;
        body += `<rect x="${tx - 0.07}" y="${y - 0.18}" width="0.14" height="0.18" class="cv-lead-pad"/><rect x="${tx - 0.07}" y="${y + hh}" width="0.14" height="0.18" class="cv-lead-pad"/><rect x="${x - 0.18}" y="${ty - 0.07}" width="0.18" height="0.14" class="cv-lead-pad"/><rect x="${x + w}" y="${ty - 0.07}" width="0.18" height="0.14" class="cv-lead-pad"/>`;
      }
      body += `<rect x="${x}" y="${y}" width="${w}" height="${hh}" rx="0.12" class="${c.kind === "module" ? "cv-metal" : "cv-ic"}"/>`;
      if (c.kind === "ic") body += `<circle cx="${x + 0.3}" cy="${y + 0.3}" r="0.1" class="cv-ic-dot"/>`;
      break;
    }
    case "crystal": case "oscillator":
      body += `<rect x="${x}" y="${y}" width="${w}" height="${hh}" rx="${c.kind === "crystal" ? small / 2 : 0.1}" class="cv-metal"/>`;
      break;
    case "button":
      body += `<rect x="${x}" y="${y}" width="${w}" height="${hh}" rx="0.1" class="cv-btn-sq"/><circle cx="${cx}" cy="${cy}" r="${small * 0.3}" class="cv-btn-cap"/>`;
      break;
    case "led":
      body += `<rect x="${x}" y="${y}" width="${w}" height="${hh}" rx="0.05" class="cv-smd-led"${c.pin ? ` data-led="${esc(c.pin)}"` : ""}/>`;
      break;
    case "usb": case "jack": case "connector":
      body += `<rect x="${x}" y="${y}" width="${w}" height="${hh}" rx="0.15" class="${c.kind === "usb" ? "cv-metal" : "cv-jack"}"/>`;
      break;
    case "regulator":
      body += `<rect x="${x}" y="${y}" width="${w}" height="${hh}" rx="0.08" class="cv-ic"/><rect x="${x + w * 0.2}" y="${y - 0.15}" width="${w * 0.6}" height="0.15" class="cv-lead-pad"/>`;
      break;
    case "jumper":
      body += `<rect x="${x}" y="${y}" width="${w}" height="${hh}" class="cv-header"/>`;
      break;
    default:
      body += `<rect x="${x}" y="${y}" width="${w}" height="${hh}" rx="0.08" class="${c.kind === "inductor" ? "cv-ic" : "cv-res"}"/>`;
  }
  const pads = (c.pads ?? []).map(([px, py, pw, ph]) => `<rect x="${px}" y="${py}" width="${pw}" height="${ph}" class="cv-lead-pad"/>`).join("");
  return `<g class="cv-onboard" data-ref="${esc(c.ref)}"${c.control ? ` data-board-button="${esc(c.ref)}"` : ""}${c.side === "bottom" ? ' opacity=".24"' : ""}>${title}${pads}${body}</g>`;
}

function drawBoardLabel(l: BoardLabel, dark = false): string {
  const [x, y, w, h] = l.box;
  const leader = l.leader ? `<path data-label-leader="${esc(l.id)}" d="M${l.leader.join(" ")}L${x + w / 2} ${y + h / 2}" fill="none" stroke="#b6c8ce" stroke-width=".035" pointer-events="none"/>` : "";
  return leader + `<text data-board-label="${esc(l.id)}"${l.owner ? ` data-label-owner="${esc(l.owner)}"` : ""} x="${l.x}" y="${l.y}" font-size="${l.size}" style="font-family:Arial,sans-serif;stroke:none${dark ? ";fill:#182126" : ""}" text-anchor="${l.anchor??"middle"}" class="cv-silk"${l.rotate ? ` transform="rotate(${l.rotate} ${l.x} ${l.y})"` : ""}>${esc(l.text)}</text>`;
}

export function boardViewBox(def: PartDef): string {
  const boxes = def.style ? [...(def.style.outline ?? []).map(([x,y]) => [x,y,0,0]), ...boardObstacles(def).map(o => o.box), ...boardLabels(def).map(l => l.box)] : def.type === LCD_MODULE ? [lcdOutline(def)] : [];
  const x = Math.min(-0.5, ...boxes.map(b => b[0])) - 0.3, y = Math.min(-0.5, ...boxes.map(b => b[1])) - 0.3;
  const right = Math.max(def.w - 0.5, ...boxes.map(b => b[0] + b[2])) + 0.3;
  const bottom = Math.max(def.h - 0.5, ...boxes.map(b => b[1] + b[3])) + 0.3;
  return `${x} ${y} ${right - x} ${bottom - y}`;
}

export function drawBoard(def: PartDef): string {
  const st = def.style!;
  const ring = 0.12;
  const outline = st.substrate ? substratePath(st.substrate) : st.outline?.length ? `M${st.outline.map(([x, y]) => `${x} ${y}`).join("L")}Z` : `M-0.5 -0.5H${def.w - 0.5}V${def.h - 0.5}H-0.5Z`;
  const bores = (st.holes ?? []).map(([x, y, r]) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`).join("")
    + (st.pcb?.cutouts ?? []).map(p => `M${p.map(q => q.join(" ")).join("L")}Z`).join("");
  let s = `<path d="${outline}${bores}" fill-rule="evenodd" fill="${esc(st.color)}" class="cv-devboard"/>`;
  if (st.substrate) { const blind = blindDrillPath(st.substrate, 0); if (blind) s += `<path d="${blind}" fill="#142a21"/>`; }
  if (st.finish === "glossy") s += `<defs><linearGradient id="cv-gloss" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".1"/><stop offset=".45" stop-color="#fff" stop-opacity="0"/></linearGradient></defs><path d="${outline}${bores}" fill-rule="evenodd" fill="url(#cv-gloss)" class="cv-gloss" pointer-events="none"/>`;
  if (st.pcb) {
    const pcb = st.pcb;
    const rgb = [1, 3, 5].map(i => parseInt(st.color.slice(i, i + 2), 16));
    const copper = `rgb(${rgb.map(v => Math.round(v + (255 - v) * 0.24)).join(",")})`;
    for (const side of ["bottom", "top"] as const) {
      s += `<g data-pcb-layer="${side}" fill="none" stroke="${copper}" stroke-linecap="round" stroke-linejoin="round" opacity="${side === "bottom" ? 0.2 : 0.75}">`;
      const fills = pcb.fills[side];
      if (fills.length) {
        const [scale, x, y] = pcb.fills.transform ?? [1, 0, 0];
        s += `<g data-pcb-fill="" transform="translate(${x} ${y}) scale(${scale})">`;
        for (const [width, path, filled] of fills) {
          const fill = filled || !width ? ` fill="${copper}" fill-rule="evenodd"` : "";
          const stroke = width ? ` stroke-width="${width}"` : ' stroke="none"';
          s += `<path${fill}${stroke} d="${path}"/>`;
        }
        s += `</g>`;
      }
      for (const [width, path] of pcb.tracks[side]) s += `<path stroke-width="${width}" d="${path}"/>`;
      s += `</g>`;
    }
    s += `<g data-pcb-pads="" fill="#c8cdd0">`;
    for (const [i, [x, y, w, h, rot, shape, side, drill, radius]] of pcb.pads.entries()) {
      s += `<g transform="translate(${x} ${y}) rotate(${rot})"${side === "bottom" ? ' opacity=".3"' : ""}>`;
      s += pcb.padShapes[i] ? `<path d="${pcb.padShapes[i]}"/>` : shape === "circle" ? `<ellipse rx="${w / 2}" ry="${h / 2}"/>`
        : `<rect x="${-w / 2}" y="${-h / 2}" width="${w}" height="${h}" rx="${shape === "oblong" ? Math.min(w, h) / 2 : radius}"/>`;
      if (drill) s += `<circle r="${drill / 2}" fill="#172027"/>`;
      s += `</g>`;
    }
    s += `</g><g data-pcb-vias="" fill="#b5bdc2">`;
    for (const [i, [x, y, r]] of pcb.vias.entries()) s += `<circle cx="${x}" cy="${y}" r="${r}"/><circle cx="${x}" cy="${y}" r="${pcb.viaDrills[i]}" fill="#172027"/>`;
    s += `</g>`;
    for (const side of ["bottom", "top"] as const) s += `<path d="${pcb.silk[side]}" fill="none" stroke="#e1e6dc" stroke-width=".035" opacity="${side === "bottom" ? 0.12 : 0.55}"/>`;
  }
  for (const [x, y, r] of st.holes ?? []) s += `<circle cx="${x}" cy="${y}" r="${r + ring / 2}" fill="none" stroke-width="${ring}" class="cv-hole-ring"/>`;

  if (st.usb) s += `<rect x="${st.usb[0]}" y="${st.usb[1]}" width="${st.usb[2]}" height="${st.usb[3]}" rx="0.2" class="cv-metal"/>`;
  for (const [i, [x, y, w, hh]] of st.headers.entries()) {
    const component = st.components?.find(c => c.headerIndex === i);
    s += `<g${component ? ` class="cv-onboard" data-ref="${esc(component.ref)}"` : ""}>${component ? `<title>${esc(componentTooltip(component))}</title>` : ""}<rect x="${x}" y="${y}" width="${w}" height="${hh}" class="cv-header"/></g>`;
  }
  if (st.chip) { const [x, y, w, hh, name] = st.chip; s += `<rect x="${x}" y="${y}" width="${w}" height="${hh}" rx="0.15" class="cv-ic"/>` + label(x + w / 2, y + hh / 2 + 0.2, name, fitSize(name, 0.55) * Math.min(1.6, w / 2.2), "cv-ic-txt"); }
  if (st.led) s += `<circle cx="${st.led[0]}" cy="${st.led[1]}" r="0.3" class="cv-smd-led" data-led="L"/>` + label(st.led[0] + 0.7, st.led[1] + 0.2, "L", 0.42, "cv-silk");
  for (const c of [...(st.components ?? [])].sort((a, b) => Number(a.side !== "bottom") - Number(b.side !== "bottom"))) {
    if (c.headerIndex !== undefined) continue;
    if (!st.pcb) { s += drawComponent(c); continue; }
    const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
    const metal = ["usb", "crystal", "oscillator"].includes(c.kind);
    const fill = c.kind === "led" ? "#c3d987" : c.kind === "passive" ? "#9b8a6c" : metal ? "#b8bec3" : "#23282d";
    s += `<g class="cv-onboard" data-ref="${esc(c.ref)}" data-side="${c.side}"${c.control ? ` data-board-button="${esc(c.ref)}"` : ""} transform="rotate(${c.rot ?? 0} ${cx} ${cy})"${c.side === "bottom" ? ' opacity=".24"' : ""}><title>${esc(componentTooltip(c))}</title>`;
    s += `<rect x="${c.x}" y="${c.y}" width="${c.w}" height="${c.h}" rx=".04" fill="${fill}"${c.kind === "led" ? ' class="cv-smd-led"' : ""}${c.pin ? ` data-led="${esc(c.pin)}"` : ""}/>`;
    if (c.kind === "button") s += `<circle cx="${cx}" cy="${cy}" r="${Math.min(c.w, c.h) * 0.28}" class="cv-btn-cap" fill="#8b9093"/>`;
    s += `</g>`;
  }
  if (st.pcb) {
    for (const pin of def.pins) {
      const r = st.pcb.pads[st.pcb.pinPads[pin.id]][7] / 2;
      s += `<circle cx="${pin.x}" cy="${pin.y}" r="${r}" class="cv-hole"/>`;
    }
  } else s += def.pins.map(q => `<circle cx="${q.x}" cy="${q.y}" r=".18" class="cv-hole"><title>${esc(`${q.number ?? q.id}: ${q.label ?? q.id}${q.fpga ? ` · ${q.fpga}` : ""}${q.detail ? ` · ${t(q.detail)} · ${q.source ?? ""}` : ""}`)}</title></circle>`).join("");
  if (def.role === "fpga") s += `<path data-pin-one="P1" d="M2.55 4.55h.3l-.3 .3Z" fill="#fff"/><title>${esc(t("Pin 1"))}: P1</title>`;
  const labels = boardLabels(def);
  s += labels.filter(l => l.kind !== "pin").map(l => drawBoardLabel(l,
    !!l.owner && (st.components ?? []).some(c => c.ref === l.owner && ["usb", "module", "crystal", "oscillator"].includes(c.kind)))).join("");
  s += `<g data-pin-labels="" fill="#fff">${labels.filter(l => l.kind === "pin").map(l => {
    const pin = def.pins.find(p => p.id === l.id)!;
    return `<g><title>${esc(`${pin.number ?? pin.id}: ${pin.label ?? pin.id}${pin.fpga ? ` · ${pin.fpga}` : ""}${pin.detail ? ` · ${t(pin.detail)} · ${pin.source ?? ""}` : ""}`)}</title>${drawBoardLabel(l)}</g>`;
  }).join("")}</g>`;
  return s;
}

export function drawPart(def: PartDef, inst: PartInst): string {
  if (def.style) return drawBoard(def);
  const body = (cls: string, rx = 0.3) => `<rect x="-0.5" y="-0.5" width="${def.w}" height="${def.h}" rx="${rx}" class="${cls}"/>`;
  const p = inst.props ?? {};
  const lead = (index: number, x: number, y: number) => {
    const pin = assemblyPin(def, inst, def.pins[index]);
    return `<line x1="${x}" y1="${y}" x2="${pin.x}" y2="${pin.y}" class="cv-lead"/>`;
  };
  if (OLED_MODULES.includes(def.type)) return drawOledModule(def, inst);
  if (def.type === LCD_MODULE) return drawLcdModule(def, inst);
  if (["logic", "component", "contacts", "indicator", "network", "custom"].includes(def.role)) {
    let drawing = body("cv-ic") + label((def.w - 1) / 2, .65, def.physical?.label || def.name, Math.min(.55, def.w / Math.max(1, def.name.length * .6)), "cv-silk");
    if (def.physical) {
      const ph = def.physical, [ox, oy] = ph.origin ?? [0, 0];
      const leads = def.pins.map(pin => {
        const x = Math.max(ox / 2.54, Math.min((ox + ph.body[0]) / 2.54, pin.x));
        const y = Math.max(oy / 2.54, Math.min((oy + ph.body[1]) / 2.54, pin.y));
        return x === pin.x && y === pin.y ? "" : `<line x1="${x}" y1="${y}" x2="${pin.x}" y2="${pin.y}" class="cv-lead"/>`;
      }).join("");
      drawing = leads + `<rect x="${ox / 2.54}" y="${oy / 2.54}" width="${ph.body[0] / 2.54}" height="${ph.body[1] / 2.54}" fill="${esc(ph.color ?? "#28566b")}" stroke="#aebdca" stroke-width=".08"/>` + label((ox + ph.body[0] / 2) / 2.54, (oy + ph.body[1] / 2) / 2.54, ph.label || def.name, .5, "cv-silk") + def.pins.map(pin => { const pad=ph.pins.find(p=>p.id===pin.id)?.pad??ph.pad;return `<rect x="${pin.x-pad[0]/5.08}" y="${pin.y-pad[1]/5.08}" width="${pad[0]/2.54}" height="${pad[1]/2.54}" fill="#dcb56b"/>`; }).join("");
    }
    if (def.role === "logic") drawing += `<circle cx=".25" cy="${def.h - 1.5}" r=".14" fill="#eee"/>`;
    drawing += def.pins.map(pin => label(pin.x, pin.y + .5, `${pin.number ?? pin.id} ${pin.label ?? ""}`, .3, "cv-silk")).join("");
    if (def.diodes) {
      if (def.type.startsWith("seg7-4")) {
        const paths = ["M.2 0h.6", "M.9 .1v.6", "M.9 .9v.6", "M.2 1.6h.6", "M.1 .9v.6", "M.1 .1v.6", "M.2 .8h.6", "M1.1 1.6h.04"];
        drawing += Array.from({ length: 4 }, (_, i) => `<g transform="translate(${1 + i * 4.5} 1.4) scale(3)">${SEGMENTS.map((s, j) => `<path d="${paths[j]}" data-seg="${i + 1}.${s}" class="cv-seg" fill="none" stroke="#ff493d" stroke-width=".15"/>`).join("")}</g>`).join("");
      } else drawing += def.diodes.map((s, i) => {
        const matrix = def.type === "led-matrix-8x8", x = matrix ? 1 + i % 8 * 1.45 : .4 + i * (def.w - 1) / def.diodes!.length, y = matrix ? 1.2 + Math.floor(i / 8) * 1.45 : def.h / 2;
        return `<circle cx="${x}" cy="${y}" r="${matrix ? .4 : .3}" fill="${LED_RGB[s.color ?? "red"]}" data-seg="${esc(s.key)}" class="cv-seg"/>`;
      }).join("");
    }
    if (def.contacts === "dip") drawing += Array.from({ length: def.pins.length / 2 }, (_, i) => `<g data-contact="${i}"><rect x="${i - .32}" y="1" width=".64" height="1.2" fill="#991e27"/><rect x="${i - .22}" y="${(p.switches ?? "")[i] === "1" ? 1.05 : 1.65}" width=".44" height=".5" fill="#fff"/></g>`).join("");
    if (def.contacts === "keypad") drawing += Array.from({ length: 16 }, (_, i) => `<g data-contact="${i}"><rect x="${i % 4 * 2}" y="${1.6 + Math.floor(i / 4) * 1.7}" width="1.7" height="1.4" rx=".2" fill="${p.key === String(i + 1) ? "#3186a0" : "#53667a"}"/>${label(i % 4 * 2 + .85, 2.5 + Math.floor(i / 4) * 1.7, ["1", "2", "3", "A", "4", "5", "6", "B", "7", "8", "9", "C", "*", "0", "#", "D"][i], .65, "cv-silk")}</g>`).join("");
    if (def.contacts === "shunt") { const shunt = p.shunt ?? "1-2"; if (shunt !== "removed") drawing += `<rect x="${shunt === "2-3" ? .8 : -.2}" y=".65" width="1.4" height=".7" rx=".1" fill="#e3bc32"/>`; }
    if (def.contacts === "encoder") drawing += `<circle data-encoder="dial" cx="2.5" cy="2.5" r="1.4" fill="#789"/><path d="M2.5 2.5v-1.2" stroke="#fff" stroke-width=".2" transform="rotate(${Number(p.phase ?? 0) * 90} 2.5 2.5)" pointer-events="none"/><circle data-encoder="push" cx="2.5" cy="2.5" r=".55" fill="${p.push === "pressed" ? "#1ca" : "#345"}"/><text data-encoder="back" x=".3" y="4" fill="white" font-size="1.2">↶</text><text data-encoder="forward" x="4" y="4" fill="white" font-size="1.2">↷</text>`;
    return drawing;
  }
  switch (def.role) {
    case "breadboard": {
      const cols = def.w - 3;
      let s = body("cv-bb", 0.4) + `<rect x="-0.5" y="9.1" width="${def.w}" height="0.8" class="cv-bb-gap"/>`;
      for (const [y, cls] of [[0.4, "cv-rail-p"], [2.6, "cv-rail-n"], [17.4, "cv-rail-p"], [19.6, "cv-rail-n"]] as const) s += `<line x1="1.5" x2="${cols + 1.5}" y1="${y}" y2="${y}" class="${cls}"/>`;
      s += `<path d="${holes(def.pins, 0.16)}" class="cv-hole"/>`;
      for (let c = 1; c <= cols; c += c === 1 ? 4 : 5) s += label(c + 1, 3.3, String(c), 0.5, "cv-bb-txt") + label(c + 1, 16.9, String(c), 0.5, "cv-bb-txt");
      "abcde".split("").forEach((r, k) => { s += label(0.6, 4.2 + k, r, 0.5, "cv-bb-txt"); });
      "fghij".split("").forEach((r, k) => { s += label(0.6, 11.2 + k, r, 0.5, "cv-bb-txt"); });
      return s;
    }
    case "perfboard": {
      const strips = !!def.groups?.length;
      let s = body("cv-perf", 0.2);
      if (strips) for (let r = 1; r < def.h; r++) s += `<rect x="0.55" y="${r - 0.38}" width="${def.w - 2.1}" height="0.76" class="cv-strip"/>`;
      return s + `<path d="${pads(def.pins, 0.33)}" class="cv-pad"/><path d="${pads(def.pins, 0.13)}" class="cv-drill"/>`;
    }
    case "avr": {
      let s = body("cv-uno", 0.8) + `<rect x="-1.4" y="2.5" width="4.6" height="4.6" rx="0.2" class="cv-metal"/><rect x="-0.9" y="13.6" width="5" height="3.6" rx="0.3" class="cv-jack"/>`;
      s += `<rect x="11" y="9" width="13.8" height="3.6" rx="0.2" class="cv-ic"/>` + label(17.9, 11.2, "ATMEGA328P", 0.7, "cv-ic-txt");
      s += `<rect x="7.5" y="0.5" width="10" height="1" class="cv-header"/><rect x="18.1" y="0.5" width="8" height="1" class="cv-header"/><rect x="9.1" y="19.5" width="8" height="1" class="cv-header"/><rect x="18.1" y="19.5" width="6" height="1" class="cv-header"/>`;
      s += `<path d="${holes(def.pins, 0.18)}" class="cv-hole"/>` + def.pins.map((q) => label(q.x, q.y === 1 ? 2.3 : 19.1, q.label ?? q.id, fitSize(q.label ?? q.id, 0.42), "cv-silk")).join("");
      s += label(8, 6, "UNO", 1.6, "cv-silk cv-bold") + `<circle cx="13" cy="4.5" r="0.35" class="${"cv-smd-led"}" data-led="L"/>` + label(13, 3.6, "L", 0.45, "cv-silk");
      return s;
    }
    case "esp32-devkitc": {
      let s = body("cv-esp", 0.4) + `<rect x="5" y="2" width="15.2" height="7" rx="0.3" class="cv-metal"/>` + label(12.6, 5.9, "ESP32-WROOM-32", 0.9, "cv-ic-txt");
      s += `<rect x="-0.9" y="4" width="2.4" height="3" rx="0.2" class="cv-metal"/><rect x="2" y="3" width="1.4" height="1.4" class="cv-btn-sq"/><rect x="2" y="6.6" width="1.4" height="1.4" class="cv-btn-sq"/>`;
      s += label(4.2, 3.9, "EN", 0.45, "cv-silk") + label(4.2, 7.5, "BOOT", 0.45, "cv-silk");
      s += `<rect x="0.5" y="0.5" width="19" height="1" class="cv-header"/><rect x="0.5" y="9.5" width="19" height="1" class="cv-header"/><path d="${holes(def.pins, 0.18)}" class="cv-hole"/>`;
      return s + def.pins.map((q) => label(q.x, q.y === 1 ? 2.1 : 9.3, q.label ?? q.id, fitSize(q.label ?? q.id, 0.4), "cv-silk")).join("");
    }
    case "fpga": {
      return drawBoard({ ...def, style: { color: "#235d8a", headers: [[2.5, 4.5, 20, 2]] } });
    }
    case "led": {
      const c = LED_RGB[p.color ?? "red"] ?? LED_RGB.red;
      return `${lead(0, 0, 0.6)}${lead(1, 1, 0.6)}<path d="M-0.35 0.8V0a0.85 0.85 0 0 1 1.7 0v0.8z" fill="${c}" class="cv-led-body"/><path d="M-0.35 0.8V0a0.85 0.85 0 0 1 1.7 0v0.8z" fill="${c}" class="cv-led-glow"/>` + label(1.6, -0.6, p.label ?? "", 0.55, "cv-tag");
    }
    case "resistor": {
      const b = bands(p.value ?? "330 Ω");
      return `${lead(0, 0.9, 0)}${lead(1, 3.1, 0)}<rect x="0.9" y="-0.42" width="2.2" height="0.84" rx="0.38" class="cv-res"/>` + b.map((col, i) => `<rect x="${1.25 + i * 0.42 + (i === 3 ? 0.2 : 0)}" y="-0.42" width="0.2" height="0.84" fill="${col}"/>`).join("") + label(2, -0.7, p.label || p.value || "", 0.5, "cv-tag");
    }
    case "button":
      return `<rect x="-0.3" y="-0.3" width="2.6" height="2.6" rx="0.2" class="cv-btn-body"/><circle cx="1" cy="1" r="0.75" class="cv-btn-cap${inst.pressed ? " cv-on" : ""}"/>` + label(1, -0.6, p.label ?? "", 0.55, "cv-tag");
    case "capacitor":
      return `${lead(0, 0, 1)}${lead(1, 2, 1)}<path d="M-.2 0Q1-.6 2.2 0V2Q1 2.6-.2 2z" fill="#344861" stroke="#96a4b5" stroke-width=".12"/><ellipse cx="1" cy="0" rx="1.2" ry=".45" fill="#b7c0cb"/><path d="M.4 0h1.2M1-.3v.6M1.8.6v1" stroke="#263448" stroke-width=".12"/>`;
    case "jumper":
      return `${lead(0, .25, 0)}${lead(1, 1.75, 0)}<rect x=".25" y="-.35" width="1.5" height=".7" rx=".15" fill="${(p.state ?? "closed") === "closed" ? "#e3bc32" : "#555"}"/>`;
    case "switch":
      return `<rect x="-0.4" y="-0.4" width="2.8" height="1.1" rx="0.15" class="cv-btn-body"/><rect x="${inst.pos === 1 ? 1.25 : 0}" y="-0.25" width="0.75" height="0.8" rx="0.1" class="cv-slider"/>` + label(1, -0.7, p.label ?? "", 0.55, "cv-tag");
    case "seg7": {
      const S: Record<string, string> = { a: "M1 0.6h2l-.3.4h-1.4z", b: "M3.15 0.75v2.1l-.4.25v-1.95z", c: "M3.15 3.25v2.1l-.4-.35v-1.5z", d: "M1 5.4h2l-.3-.4h-1.4z", e: "M.85 3.25v2.1l.4-.35v-1.5z", f: "M.85 .75v2.1l.4.25v-1.95z", g: "M1.1 3h1.8l-.25.25h-1.3zM1.1 3h1.8l-.25-.25h-1.3z" };
      const c = LED_RGB[p.color ?? "red"] ?? LED_RGB.red;
      return `<rect x="-0.4" y="-0.3" width="4.8" height="6.6" rx="0.2" class="cv-seg-body"/><g transform="translate(0 0.1) scale(1.0)">${SEGMENTS.filter((s) => s !== "dp").map((s) => `<path d="${S[s]}" data-seg="${s}" fill="${c}" class="cv-seg"/>`).join("")}<circle cx="3.6" cy="5.3" r="0.22" data-seg="dp" fill="${c}" class="cv-seg"/></g>`;
    }
  }
  return body("cv-devboard");
}

interface PinHit { key: string; x: number; y: number; host: boolean; label: string }

const CIRCUIT_STYLES = `<style>
      .cv-dc-effects{pointer-events:none}.cv-dc-warm{fill:#ff8b29;opacity:var(--dc-warm,0);filter:blur(.25px)}
      .cv .cv-cat{display:block}.cv-cat summary{cursor:pointer;font-weight:600;padding:9px 0}.cv-cat .cv-item{width:100%;margin-bottom:5px}.cv-cat [hidden]{display:none}.cv-item small{display:block;color:var(--sb-text-3);font-size:10px}.cv-lib>input{width:100%;margin:8px 0}.cv-lib>.sb-btn{width:100%;margin:3px 0}.cv .cv-cat[hidden]{display:none}.cv .cv-cat:not([open])>.cv-item{display:none}
      .cv-dc-label{font-size:.65px;fill:var(--sb-text);paint-order:stroke;stroke:var(--sb-bg);stroke-width:.12px}
      .cv-dc-smoke{fill:none;stroke:#6b6461;stroke-width:.18;opacity:0;animation:cv-dc-wisp 1.4s ease-out 1}
      @keyframes cv-dc-wisp{0%{opacity:0;transform:translateY(0)}20%{opacity:.4}100%{opacity:0;transform:translateY(-3px)}}
      @media(prefers-reduced-motion:reduce){.cv-dc-smoke{animation:none;display:none}}
      </style>`;
const CIRCUIT_SVG = `<svg xmlns="http://www.w3.org/2000/svg"><defs><radialGradient id="cv-solder" cx="35%" cy="30%"><stop offset="0" stop-color="#ffffff"/><stop offset=".45" stop-color="#c9ced6"/><stop offset="1" stop-color="#7b828d"/></radialGradient></defs><g class="cv-world"></g><g class="cv-overlay"></g></svg>`;

const drawerButton = (id: string, glyph: string, label: string) => `<button class="sb-btn sb-icon-only" data-open-drawer="${id}" aria-expanded="false" title="${t(label)}" aria-label="${t(label)}">${icon(glyph)}</button>`;
const inspectorTab = (id: string, label: string, selected: boolean) => `<button class="sb-btn" role="tab" data-inspector-tab="${id}" aria-selected="${selected}" tabindex="${selected ? 0 : -1}">${t(label)}</button>`;
const circuitStatus = () => `<footer class="cv-footer"><span data-assembly-message role="status"></span><button class="cv-status sb-btn" data-status aria-expanded="false" hidden></button><span data-crossing-count></span></footer>`;

export class CircuitView {
  readonly root: HTMLElement;
  private readonly bench: Workbench;
  doc: CircuitDoc;
  private readonly fpga?: PartDef;
  private readonly extra: PartDef[];
  get definitions(): PartDef[] { return [...(this.extra ?? []), ...CATALOG.filter(p=>p.family==="Imported PCBs"), ...(this.doc?.customParts ?? [])]; }
  private svgEl!: SVGSVGElement;
  private world!: SVGGElement;
  private overlay!: SVGGElement;
  private mounted = false;
  private tool: Tool = "select";
  private instruments: InstrumentPanel | null = null;
  private placing: string | null = null;
  private draggingType: string | null = null;
  private selected: string | null = null;
  private readonly heldBoardButtons = new Map<string, Set<string>>();
  private get simulationDoc(): CircuitDoc {
    const contacts = this.doc.parts.flatMap(p => {
      const def = this.def(p);
      return def ? boardButtonContacts(def, this.heldBoardButtons.get(p.id) ?? []).map(([a, b], i) => ({
        id: `contact-${p.id}-${i}`, a: pinKey(p.id, a), b: pinKey(p.id, b)
      })) : [];
    });
    return contacts.length ? { ...this.doc, wires: [...this.doc.wires, ...contacts] } : this.doc;
  }
  private wireFrom: PinHit | null = null;
  private wireColor = COLORS[0];
  private wireStyle: WireStyle = "flexible";
  private showCrossings = true;
  private crossingCount = 0;
  private wireCacheKey = "";
  private wireGeometryCache: WireGeometry[] = [];
  private wireLanes = new Map<string, number>();
  private wireCrossings: Crossing[] = [];
  private wireHighlight = "";
  private selectedWires = new Set<string>();
  private selectedParts = new Set<string>();
  private clipboard: CircuitClip | null = null;
  private adjusting: string | null = null;
  private assembly: AssemblyIndex | null = null;
  private seatingIndex: AssemblyIndex | null = null;
  private seatingPreview: Seating | null = null;
  private kitColours = [...KIT_COLOURS];
  private view = { x: 20, y: 20, k: 1.6 };
  private viewport: Frame = { width: 0, height: 0 };
  private fitScale = 1.6;
  private savedCamera?: FramedCamera;
  private inspectorReveal = false;
  private nets: Nets | null = null;
  private state: CircuitState | null = null;
  private pins: PinHit[] = [];
  private disposed = false;
  private resizeObserver: ResizeObserver | null = null;
  private uploadGeneration = new Map<string, number>();
  private uploadSequence = 0;
  private runtimeError = "";
  private readonly modelReports = new Map<string, { text: string; error: boolean; hex?: string }>();
  private firmwareTicket = 0;
  private migrationWarning = "";
  private remote: ReturnType<typeof createCircuitHost> | null = null;
  private remotePending = false;
  private remoteMcus = new Map<string, McuSnapshot>();
  private displays = new Map<string, string | null>();
  private lastRemoteInput = "";
  private localEvaluator: ReturnType<typeof createEvaluator> | null = null;
  private evaluatedNets: Nets | null = null;
  private readonly geometryRequested = new Set<string>();
  private readonly partMarkup = new Map<string, { key: string; html: string }>();
  private movementFrame = 0;
  private moving: string | null = null;
  private undo: string[] = [];
  private redo: string[] = [];
  private sent: Record<string, number | null> = {};
  private readonly storeKey: string;
  private hoverKey: string | null = null;
  private saveFailed = false;
  private solderHold: { hole: PinHit; start: number; raf: number } | null = null;
  private alloy: Alloy = (Object.hasOwn(ALLOYS, storage.get("solder-alloy") ?? "") ? storage.get("solder-alloy") : "Sn63Pb37") as Alloy;
  private tipTemp = [300, 330, 350, 370, 400, 450].includes(Number(storage.get("solder-tip"))) ? Number(storage.get("solder-tip")) : 350;
  private readonly source: string;
  private readonly esp = new Map<string, Esp32Link>();
  private failures = new FailureTracker();
  private lastElectrical = performance.now();
  private animatedFailures = new Set<string>();
  private cancelGesture: () => void = () => {};
  private resolving = false;
  private importedEvents = new AbortController();
  private touchReleases = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(root: HTMLElement, bench: Workbench) {
    this.root = root;
    this.bench = bench;
    if(!bench.viewer && typeof document!=="undefined") document.addEventListener("siliconbench:pcbs-changed", () => { if(this.mounted)this.refreshLibrary(); this.remote?.configure(this.doc,this.definitions); }, {signal:this.importedEvents.signal});
    const def = bench.board?.def;
    if (def && !bench.circuitOnly) {
      const table = def.wiring?.tables["GPIO 2x20"] ?? [];
      this.fpga = fpgaTemplate(def.name, Object.fromEntries(table.map((r) => [String(r[0]), String(r[1])])), def.id === "c5g" ? "JP9" : undefined);
    }
    this.extra = this.fpga ? [this.fpga] : [];
    this.storeKey = `circuit:${projectIdentity(bench.project)}`;
    this.source = bench.project.circuit === undefined ? "" : JSON.stringify(bench.project.circuit);
    const saved = bench.viewer ? null : readCache(this.storeKey, `circuit:${def?.id ?? "breadboard"}:${bench.project.name}`, (value, legacy) => {
      const v = value as { source?: unknown; doc?: unknown; parts?: unknown } | null;
      if (v?.doc) return v.source === this.source ? v.doc : null;
      return legacy && Array.isArray(v?.parts) && !this.source ? v : null;
    }, doc => JSON.stringify({ source: this.source, doc }));
    const initial = saved ?? bench.project.circuit;
    this.doc = initial ? readCircuit(initial, this.definitions, warning => { this.migrationWarning = warning; }) : this.starter();
    this.animatedFailures = new Set(Object.keys(this.doc.damage ?? {}));
    if (typeof Worker !== "undefined") {
      this.remotePending = true;
      void import("./circuit-host.ts").then(({ createCircuitHost }) => {
        if (this.disposed) return;
        this.remote = createCircuitHost(packet => this.receiveCircuit(packet), error => this.workerFailed(error));
        this.remotePending = false;
        this.remote.configure(this.doc, this.definitions); for (const id of this.profiled) this.remote.profile(id, true); this.simulate();
      }).catch(() => this.workerFailed(t("Circuit worker unavailable; MCU execution stopped.")));
    } else this.runtimeError = t("Circuit worker unavailable; MCU execution stopped.");
    this.rebuild();
    if (this.fpga) {
      const pins = this.fpga.pins.map((q) => q.fpga).filter((q): q is string => !!q);
      bench.host?.send({ type: "watch", pins });
    }
    bench.externalTicks.push(() => this.tick());
  }

  private mountEditor() {
    if (this.mounted) return;
    this.mounted = true;
    const root = this.root;
    root.innerHTML = this.template();
    if (!this.bench.viewer) void this.mountThumbnails();
    this.svgEl = $(root, ".cv-canvas svg") as unknown as SVGSVGElement;
    this.world = $(root, ".cv-world") as unknown as SVGGElement;
    this.overlay = $(root, ".cv-overlay") as unknown as SVGGElement;
    this.instruments = new InstrumentPanel($(root, "[data-instruments]"), () => this.instrumentSnapshot(), key => this.highlightNet(key));
    this.wire();
    this.rebuild();
  }

  private async mountThumbnails() {
    await Promise.all([...this.extra, ...CATALOG, ...(this.doc.customParts ?? [])].map(async def => {
      if (def.category === "boards") try { await loadBoardGeometry(def.type); } catch { }
      if (this.disposed) return;
      const button = [...this.root.querySelectorAll<HTMLElement>("[data-place]")].find(b => b.dataset.place === def.type);
      const svg = button?.querySelector("svg"); if (!svg) return;
      svg.innerHTML = drawThumbnail(def);
      try { fitThumbnail(svg); } catch { /* Keep the live SVG if measurement is unavailable. */ }
      const raster = await boardThumbnail(def);
      if (raster && !this.disposed) {
        const image = document.createElement("img"); image.src = raster; image.alt = ""; image.width = 44; image.height = 30;
        svg.replaceWith(image);
      }
    }));
  }

  private starter(): CircuitDoc {
    const doc = emptyCircuit();
    if (this.fpga) doc.parts.push({ id: "board1", type: "fpga-board", x: 0, y: 0 });
    doc.parts.push({ id: "bb1", type: "breadboard-half", x: 0, y: this.fpga ? 12 : 0 });
    return doc;
  }

  private template(): string {
    if (typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) return CircuitView.prototype.viewerMarkup.call(this);
    if (this.bench?.viewer) return CircuitView.prototype.viewerMarkup.call(this);
    const lib = CircuitView.prototype.libraryMarkup.call(this);
    const tool = (id: Tool, ic: string, name: string, key: string) => `<button class="sb-btn sb-icon-only" data-tool="${id}" aria-pressed="${id === this.tool}" title="${t(name)} (${key})" aria-label="${t(name)}">${icon(ic)}</button>`;
    return `<div class="cv">${CIRCUIT_STYLES}
      <div class="cv-bar">
        <div class="sb-seg">${tool("select", "M5 3l13 8-6 1.5L9 19z", "Select and move", "V")}${tool("wire", "M4 18c4 0 4-12 8-12s4 12 8 12M4 18h.01M20 18h.01", "Wire", "W")}</div>
        <button class="sb-btn sb-icon-only" data-act="fit" title="${t("Fit to view")}" aria-label="${t("Fit to view")}">${icon("maximize")}</button>
        ${drawerButton("library", "breadboard", "Part library")}
        ${drawerButton("inspector", "layout", "Properties and connections")}
        ${drawerButton("info", "info", "Circuit information")}
        ${drawerButton("more", "more", "More")}
      </div>
      <div class="cv-popover cv-more" data-drawer="more" hidden>
        <div class="cv-actions">${tool("solder", "M14 3l7 7-3 3-7-7zM11 6l-7 7v3h3l7-7M5 21h4", "Solder", "S")}${tool("delete", "trash", "Delete", "X")}${tool("probe", "M4 20 16 8M14 6l4 4M16 4l4 4M3 21l3-1", "Probe", "P")}<button class="sb-btn sb-icon-only" data-act="rotate" title="${t("Rotate")} (R)" aria-label="${t("Rotate")}">${icon("restart")}</button><button class="sb-btn sb-icon-only" data-act="undo" title="${t("Undo")} (Ctrl+Z)" aria-label="${t("Undo")}">${icon("M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3")}</button><button class="sb-btn sb-ghost sb-icon-only" data-act="clear" title="${t("Clear circuit")}" aria-label="${t("Clear circuit")}">${icon("close")}</button></div>
        <button class="sb-btn" data-act="instruments" aria-expanded="false">${t("Serial plotter")}</button>
        <div class="cv-solder-set" data-solder-set hidden><label class="sb-field">${t("Solder")}<select class="sb-select" data-alloy>${Object.entries(ALLOYS).map(([k, a]) => `<option value="${k}"${k === this.alloy ? " selected" : ""}>${esc(a.name)}</option>`).join("")}</select></label><label class="sb-field">${t("Iron")}<select class="sb-select" data-tip>${[300, 330, 350, 370, 400, 450].map((v) => `<option value="${v}"${v === this.tipTemp ? " selected" : ""}>${v} °C</option>`).join("")}</select></label><details><summary>${t("Model")}</summary><p>${t("First-order heating of the pad toward the tip temperature (time constant {tau} s, ambient {amb} °C). As a teaching heuristic, the joint counts as wetted at the liquidus plus {wet} °C, and staying molten for more than {max} s bridges to a neighbouring joint when one is there. Liquidus: Sn63/Pb37 183 °C, Sn60/Pb40 190 °C, SAC305 220 °C. Real wetting and bridging depend on flux, solder amount, tip size, pad copper and lead mass.", { tau: TAU, amb: AMBIENT, wet: WETTING_MARGIN, max: MAX_MOLTEN })}</p></details></div>
        <details open><summary>${t("Jumper options")}</summary><div class="cv-colors" title="${t("Wire colour")}">${COLORS.map((c, i) => `<button data-color="${c}" style="--c:${c}" aria-pressed="${i === 0}" aria-label="${t("Wire colour")} ${i + 1}"></button>`).join("")}</div>
<label class="sb-field">${t("New jumper style")}<select class="sb-select" data-wire-default>${CircuitView.prototype.wireStyleOptions(this.wireStyle ?? "flexible")}</select></label>
<label class="cv-crossings"><input type="checkbox" data-crossings checked>${t("Show crossings")}</label>
          <div class="cv-actions"><button class="sb-btn" data-act="tidy">${t("Tidy jumpers")}</button><button class="sb-btn" data-act="ribbons" title="${t("Bundle jumpers between the same parts into right-angle ribbons that go around components")}">${t("Ribbon jumpers")}</button><button class="sb-btn" data-act="net-colours">${t("Colour by net")}</button></div>
        </details>
        <details><summary>${t("Breadboard assembly")}</summary>
          <p>${t("Shift-click parts to select a group. Choose a breadboard in the assembly board list.")}</p><select class="sb-select" data-assembly-board aria-label="${t("Assembly board")}"></select>
        <label class="sb-field">${t("Hole ID")} <input class="sb-input" data-hole-id placeholder="A12" aria-label="${t("Hole ID")}"></label><button class="sb-btn" data-act="inspect-hole">${t("Inspect hole")}</button>
        <label class="sb-field">${t("Jumper end hole")} <input class="sb-input" data-hole-end placeholder="A14" aria-label="${t("Jumper end hole")}"></label><button class="sb-btn" data-act="hole-jumper">${t("Place breadboard jumper")}</button>
        <details><summary>${t("Jumper-kit legend")}</summary><p>${t("Lengths use 0.1 in (2.54 mm) pitch. Kit colours are not standardised; pick colours to match your kit.")}</p><div>${KIT_LENGTHS.map((length, i) => `<label>${length / 10} in (${length} × 2.54 mm) <input type="color" data-kit-colour="${i}" value="${this.kitColours?.[i] ?? KIT_COLOURS[i]}" aria-label="${t("Wire colour")} ${length / 10} in"></label>`).join(" ")}</div></details>
          <div class="cv-actions"><button class="sb-btn" data-act="arrange">${t("Auto-arrange on breadboard")}</button><select class="sb-select" data-rail-mode aria-label="${t("Rail connections")}"><option value="top-bottom">${t("Top and bottom rails")}</option><option value="split">${t("Split rails")}</option></select><button class="sb-btn" data-act="rails">${t("Connect rails")}</button></div>
        </details>
        <details data-checks><summary>${t("Assembly checks")} <span class="sb-tag" data-check-count>0</span></summary>
          <div data-assembly-checks></div>
        </details>
      </div>
      <div class="cv-popover" data-drawer="info" hidden>
        <ul data-status-full></ul>
        <p data-migration-warning${this.migrationWarning ? "" : " hidden"}>${esc(t(this.migrationWarning ?? ""))}</p>
        <p class="sb-error" data-save-warning${this.saveFailed ? "" : " hidden"}>${t("Circuit changes could not be saved in this browser. Save a .sbproj before closing.")}</p>
        <p class="cv-limits">${t("DC operating point with heuristic source resistance and LED curves; digital levels remain the logic model. No AC or transient behaviour.")} ${t("FPGA and MCU clocks are independent; cross-device pulses and feedback timing are not modelled. Speed applies to FPGA only.")} ${t("Keyboard: choose a library part, then Enter on the canvas places it at the centre. Full keyboard wiring is not supported.")}</p>
        <details><summary>${t("Circuit model sources")}</summary>
        <p>${t("Heuristics: rails 0.5 Ω; ATmega outputs 25 Ω (typical ATmega328P curves at 5 V); FPGA and RP2040 3.3 V outputs 50 Ω; pull-ups 30 kΩ, RP2040 pull-ups and pull-downs 65 kΩ. LED knees: red 2.0 V, yellow 2.1 V, green 2.2 V, blue/white 3.2 V, plus 15 Ω. Numerical heuristics: off-diode conductance 1 pS, zero-ohm resistance 1 µΩ, 100 iterations, 10 nV tolerance, 512 unknowns per island; visual LED-on threshold 1 µA.")}</p>
        <p>${t("Ratings: LED 20 mA operating target / 30 mA continuous absolute maximum (WP7113ID); resistor 0.25 W (CFR-25); MCU 40 mA per pin / 200 mA VCC or GND (ATmega328P, ATmega2560), 50 mA for all pins together (RP2040); UNO USB fuse 500 mA hold (F1).")}</p>
        <p>${t("Failure heuristics: continuously above a limit for 2 s, immediately above 2×; fuse resets after 5 s only if prospective current is safe. Capacitor reverse threshold 1 V. Glow starts at 80% of a rating. Pads lift after more than 5 s above 400 °C. No thermal model beyond these heuristics. Replace clears damage on the selected part.")}</p>
        <p>${t("Solder heating parameters are heuristics: ambient 25 °C, time constant 1 s, neighbouring temperature coupling 0.45 and time-constant multiplier 2.2.")}</p>
        ${Object.entries(RATING_SOURCES).map(([key, url]) => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc({led:"Kingbright WP7113ID",resistor:"Yageo CFR-25",avr:"ATmega328P",mega:"ATmega2560",rp2040:"RP2040",uno:"UNO R3 F1"}[key as keyof typeof RATING_SOURCES])}</a>`).join(" | ")}
      </details>
      </div>
      <div class="cv-body">
        <aside class="cv-lib cv-sidebar" data-drawer="library" aria-label="${t("Part library")}">${lib}</aside>
        <div class="cv-canvas" tabindex="0" role="region" aria-label="${t("Circuit canvas")}">${CIRCUIT_SVG}<div class="cv-hint" data-hint></div><div class="cv-thermo" data-thermo hidden></div><div class="cv-tip" hidden></div></div>
        <section class="cv-instruments" data-instruments aria-label="${t("Circuit instruments")}" hidden></section>
        <aside class="cv-inspector cv-sidebar" data-drawer="inspector" aria-label="${t("Properties and connections")}">
          <div class="cv-tabs" role="tablist" aria-label="${t("Properties and connections")}">${inspectorTab("props", "Properties", true)}${inspectorTab("connections", "Connections", false)}</div>
          <div class="cv-props cv-scroll" role="tabpanel" aria-label="${t("Properties")}" data-props data-sheet="props"></div>
          <div class="cv-scroll" role="tabpanel" aria-label="${t("Connections")}" data-sheet="connections" hidden data-circuit-text></div>
        </aside>
      </div><div class="cv-popover cv-warnings" data-warnings tabindex="0" role="region" aria-label="${t("Warnings")}" hidden><ul data-warning-list></ul></div>${circuitStatus()}</div>`;
  }

  private libraryMarkup(): string {
    if (typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) return "";
    const categories = new Map<string, PartDef[]>();
    for (const d of [...(this.extra ?? []), ...CATALOG, ...(this.doc?.customParts ?? [])]) { const name = d.family ?? (d.category === "boards" ? "Boards" : d.category === "prototyping" ? "Prototyping" : "Parts"); if (!categories.has(name)) categories.set(name, []); categories.get(name)!.push(d); }
    return `<button class="sb-btn" data-design>${t("Design part")}</button><button class="sb-btn" data-library-export>${t("Export part library")}</button><label class="sb-btn">${t("Import part library")}<input type="file" accept=".json,application/json" class="sb-visually-hidden" data-library-import></label><input class="sb-input" type="search" data-search aria-label="${t("Search parts")}" placeholder="${t("Search parts")}"><p class="sb-note" data-library-message role="status"></p>` + [...categories].map(([name, items]) => `<details class="cv-cat"${["Parts", "Indicators", "Custom parts"].includes(name) ? " open" : ""}><summary>${t(name)} (${items.length})</summary>${items.map(d => `<button class="cv-item" data-place="${esc(d.type)}" data-search-text="${esc(`${d.name} ${translationIn(d.name, "pt")} ${d.type} ${name} ${translationIn(name, "pt")}`)}" draggable="true" title="${esc(t(d.name))}"><svg viewBox="${boardViewBox(d)}" aria-hidden="true">${drawThumbnail(d)}</svg><span>${esc(t(d.name))}<small>${t(simulationFlag(d))}</small></span></button>`).join("")}</details>`).join("");
  }

  private viewerMarkup(): string {
    return `<div class="cv cv-viewer">${CIRCUIT_STYLES}
      <div class="cv-bar"><button class="sb-btn sb-icon-only" data-act="instruments" title="${t("Serial plotter")}" aria-label="${t("Serial plotter")}" aria-expanded="false">${icon("wave")}</button>
        <button class="sb-btn sb-icon-only" data-act="fit" title="${t("Fit to view")}" aria-label="${t("Fit to view")}">${icon("maximize")}</button>
        ${drawerButton("inspector", "list", "Parts, pins and connections")}</div>
      <div class="cv-body">
        <div class="cv-canvas" tabindex="0" role="region" aria-label="${t("Circuit canvas")}">${CIRCUIT_SVG}
          <div class="cv-hint" data-hint></div><div class="cv-tip" hidden></div></div>
        <section class="cv-instruments" data-instruments aria-label="${t("Circuit instruments")}" hidden></section>
        <aside class="cv-inspector cv-sidebar" data-drawer="inspector" aria-label="${t("Parts, pins and connections")}" hidden>
          <div class="cv-scroll" data-circuit-text></div>
        </aside>
      </div><div class="cv-popover cv-warnings" data-warnings tabindex="0" role="region" aria-label="${t("Warnings")}" hidden><ul data-warning-list></ul></div>${circuitStatus()}</div>`;
  }

  private refreshLibrary() { $(this.root, ".cv-lib").innerHTML = this.libraryMarkup(); this.wireLibrary(); void this.mountThumbnails(); }

  private wireLibrary() {
    if (typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) return;
    if (this.bench?.viewer) return;
    const library = $(this.root, ".cv-lib");
    const query = library.querySelector?.<HTMLInputElement>("[data-search]");
    if (!query) return;
    query.oninput = () => {
      const normalize = (v: string) => v.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(), terms = normalize(query.value).split(/\s+/).filter(Boolean);
      library.querySelectorAll<HTMLDetailsElement>("details").forEach(group => {
        if (group.dataset.wasOpen === undefined) group.dataset.wasOpen = String(group.open);
        group.querySelectorAll<HTMLElement>("[data-place]").forEach(b => b.hidden = !terms.every(term => normalize(b.dataset.searchText ?? "").includes(term)));
        group.hidden = ![...group.querySelectorAll<HTMLElement>("[data-place]")].some(b => !b.hidden);
        group.open = terms.length ? !group.hidden : group.dataset.wasOpen === "true";
        if (!terms.length) delete group.dataset.wasOpen;
      });
    };
    library.querySelectorAll<HTMLElement>("[data-place]").forEach(b => {
      b.onclick = () => {
        const on = this.placing !== b.dataset.place;
        this.setTool("select");
        this.placing = on ? b.dataset.place! : null;
        library.querySelectorAll(".cv-active").forEach(el => el.classList.remove("cv-active"));
        b.classList.toggle("cv-active", on);
        if (on && this.compactDrawers) {
          this.root.querySelector<HTMLButtonElement>('[data-open-drawer="library"]')?.click();
          $(this.root, ".cv-canvas").focus();
        }
      };
      b.addEventListener("dragstart", e => { this.draggingType = b.dataset.place!; e.dataTransfer?.setData("text/x-siliconbench-part", this.draggingType); });
      b.addEventListener("dragend", () => { this.draggingType = null; this.clearSeating(); });
    });
    library.querySelector<HTMLButtonElement>("[data-design]")!.onclick = async () => {
      const { designPart } = await import("./designer/dialog.ts");
      designPart(this.root, `custom-${crypto.randomUUID()}`, part => { const parts = readCustomParts([...(this.doc.customParts ?? []), part]); this.snapshot(); this.doc.customParts = parts; this.changed(); this.refreshLibrary(); });
    };
    library.querySelector<HTMLButtonElement>("[data-library-export]")!.onclick = () => {
      const url = URL.createObjectURL(new Blob([exportPartLibrary(this.doc.customParts ?? [])], { type: "application/json" })); const a = document.createElement("a"); a.href = url; a.download = "parts.json"; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    library.querySelector<HTMLInputElement>("[data-library-import]")!.onchange = async e => {
      const file = (e.target as HTMLInputElement).files?.[0]; if (!file) return;
      try { if (file.size > CUSTOM_LIMITS.bytes + 1024) throw new Error(CUSTOM_ERROR); const imported = importPartLibrary(await file.text()), parts = readCustomParts([...(this.doc.customParts ?? []), ...imported]); this.snapshot(); this.doc.customParts = parts; this.changed(); this.refreshLibrary(); $(this.root, "[data-library-message]").textContent = t("Part library imported."); }
      catch { $(this.root, "[data-library-message]").textContent = t("Part library could not be imported."); }
    };
  }

  private grid(e: { clientX: number; clientY: number }): [number, number] {
    const r = this.svgEl.getBoundingClientRect();
    return [(e.clientX - r.left - this.view.x) / this.view.k / G, (e.clientY - r.top - this.view.y) / this.view.k / G];
  }

  private def(p: PartInst): PartDef | undefined { return partDef(p.type, this.definitions); }

  private pinAt(x: number, y: number, preferHost = false): PinHit | null {
    let best: PinHit | null = null, bd = 0.45;
    for (const q of this.pins) {
      const d = Math.hypot(q.x - x, q.y - y);
      if (d < bd - 1e-6 || (best && Math.abs(d - bd) < 1e-6 && q.host === preferHost)) { best = q; bd = d; }
    }
    return best;
  }

  private recordUndo(snapshot: string) { this.redo = []; pushHistory(this.undo, snapshot); }
  private snapshot() { this.cancelGesture(); this.wireFrom = null; if (this.overlay) this.overlay.innerHTML = ""; this.recordUndo(JSON.stringify(this.doc)); }

  private persist() {
    if (this.bench?.viewer) return;
    this.saveFailed = !storage.set(this.storeKey, JSON.stringify({ source: this.source, doc: this.doc }));
    const warning = this.root.querySelector<HTMLElement>("[data-save-warning]");
    if (warning) warning.hidden = !this.saveFailed;
  }

  private changed() { this.persist(); this.rebuild(); }

  private rebuild() {
    this.assembly = assemblyIndex(this.doc, this.definitions);
    this.seatingIndex = null;
    const boards = this.root.querySelector<HTMLSelectElement>("[data-assembly-board]");
    if (boards) { const previous = boards.value; boards.innerHTML = this.doc.parts.filter(p => ["breadboard", "perfboard"].includes(this.def(p)?.role ?? "")).map(p => `<option value="${esc(p.id)}">${esc(p.id)}</option>`).join(""); if ([...boards.options].some(o => o.value === previous)) boards.value = previous; }
    const migration = this.root.querySelector<HTMLElement>("[data-migration-warning]");
    if (migration) { migration.hidden = !this.migrationWarning; migration.textContent = t(this.migrationWarning); }
    this.lastElectrical = performance.now(); this.failures = new FailureTracker(); this.localEvaluator = null;
    const ids = new Set(this.doc.parts.map(p => p.id));
    for (const id of this.partMarkup.keys()) if (!ids.has(id)) this.partMarkup.delete(id);
    this.nets = buildNets(this.simulationDoc, this.definitions);
    this.pins = [];
    for (const p of this.doc.parts) {
      const d = this.def(p);
      if (!d) continue;
      const host = d.role === "breadboard" || d.role === "perfboard";
      for (const pin of d.pins) { const [x, y] = pinWorld(d, p, pin); this.pins.push({ key: pinKey(p.id, pin.id), x, y, host, label: `${p.id} · ${pin.label ?? pin.id}${pin.detail ? ` · ${t(pin.detail)} · ${pin.source ?? ""}` : ""}` }); }
    }
    for (const p of this.mounted ? this.doc.parts : []) if (!this.geometryRequested.has(p.type)) {
      this.geometryRequested.add(p.type);
      void loadBoardGeometry(p.type).then(loaded => { if (loaded && !this.disposed) { this.partMarkup.clear(); this.render(); if (!this.userView) this.fit(); this.simulate(); } }).catch(() => { if (!this.disposed) this.bench.toast(t("PCB geometry could not be loaded")); });
    }
    this.syncMcus();
    for (const [id, link] of this.esp) if (!this.doc.parts.some((p) => p.id === id && p.type === "esp32-devkitc-v4")) { link.stop(); this.esp.delete(id); }
    this.render();
    this.simulate();
    this.showAssemblyChecks();
    if (!this.userView) this.fit();
    this.bench?.updateSchematic?.();
  }

  private syncMcus() { this.remote?.configure(this.simulationDoc, this.definitions); }

  private markup(d: PartDef, p: PartInst): string {
    const key = JSON.stringify([p.type, p.props, p.pressed, p.pos, p.leadSpan]);
    let cached = this.partMarkup.get(p.id);
    if (!cached || cached.key !== key) {
      const html = drawPart(d, p);
      cached = { key, html }; this.partMarkup.set(p.id, cached);
    }
    return cached.html;
  }

  private wireStyleOptions(style: WireStyle): string {
    return (["flexible", "straight", "orthogonal", "breadboard"] as const).map(value => `<option value="${value}"${style === value ? " selected" : ""}>${t({ flexible: "Flexible", straight: "Straight", orthogonal: "Right-angle", breadboard: "Breadboard jumper" }[value])}</option>`).join("");
  }

  private assemblyMessage(message: string) { const el = this.root.querySelector<HTMLElement>("[data-assembly-message]"); if (el) { el.textContent = message; el.title = message; } }

  private assemblyBoard(): string {
    const selected = this.doc.parts.find(p => p.id === this.selected);
    return selected && ["breadboard", "perfboard"].includes(this.def(selected)?.role ?? "") ? selected.id : this.root.querySelector<HTMLSelectElement>("[data-assembly-board]")?.value ?? "";
  }

  private showAssemblyChecks() {
    if (typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) return;
    const el = this.root.querySelector<HTMLElement>("[data-assembly-checks]"); if (!el) return;
    const checks = assemblyChecks(this.doc, this.definitions);
    const badge = this.root.querySelector<HTMLElement>("[data-check-count]"); if (badge) badge.textContent = String(checks.length);
    if (!this.root.querySelector<HTMLDetailsElement>("[data-checks]")?.open) return;
    el.innerHTML = checks.length ? `<ul style="list-style:none;margin:0;padding:0">${checks.map(c => {
      const severity = ["Shorted supplies", "Occupied hole", "Both leads in one strip"].includes(c.kind) ? "Error" : ["Crossings", "Unused jumper"].includes(c.kind) ? "Information" : "Warning";
      const text = c.pins ? t(c.kind === "Floating inputs" ? "{part}: {count} floating inputs ({pins})" : "{part}: {count} floating pins ({pins})", { part: c.item, count: c.pins.length, pins: c.detail }) : `${t(c.kind)}: ${c.detail}`;
      return `<li><button class="sb-btn cv-check" data-check-item="${esc(c.item)}"><span role="img" aria-label="${t(severity)}" style="color:var(${severity === "Error" ? "--sb-danger" : severity === "Warning" ? "--sb-warn" : "--sb-text-2"})">${severity === "Error" ? "⛔" : severity === "Warning" ? "⚠" : "ⓘ"}</span><span>${esc(text)}</span></button></li>`;
    }).join("")}</ul>` : `<p>${t("No assembly problems")}</p>`;
    el.querySelectorAll<HTMLButtonElement>("[data-check-item]").forEach(button => { button.onclick = () => { this.selected = button.dataset.checkItem!; this.selectedParts.clear(); this.selectedWires.clear(); this.render(); this.simulate(); }; });
  }

  private drawSeating(seat: Seating) {
    if (typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) return;
    this.seatingPreview = seat;
    this.overlay.querySelectorAll("[data-seating]").forEach(n => n.remove());
    if (!seat.board) { this.assemblyMessage(""); return; }
    const shown = new Set<string>();
    for (const pin of seat.pins) for (const key of pin.hole?.strip ?? []) {
      if (shown.has(key)) continue; shown.add(key);
      const hole = this.seatingIndex?.holes.get(key) ?? this.assembly?.holes.get(key); if (!hole) continue;
      svg("circle", { "data-seating": "", cx: hole.point[0] * G, cy: hole.point[1] * G, r: 3.6, fill: seat.valid ? "#16a34a" : "#ef4444", opacity: .45, "pointer-events": "none" }, this.overlay);
    }
    for (const pin of seat.pins) if (pin.hole) svg("circle", { "data-seating": "", cx: pin.hole.point[0] * G, cy: pin.hole.point[1] * G, r: 4.8, fill: "none", stroke: pin.problem ? "#ef4444" : "#16a34a", "stroke-width": 1.5, "pointer-events": "none" }, this.overlay);
    this.assemblyMessage([...seat.problems.map(p => t(p)), ...seat.pins.map(p => `${p.pin} → ${p.hole?.strip.map(k => splitKey(k)[1].toUpperCase()).join(", ") ?? t("Pin off board")}`)].join(" · "));
  }

  private clearSeating() { this.seatingPreview = null; this.seatingIndex = null; this.overlay.querySelectorAll("[data-seating]").forEach(n => n.remove()); }

  private holeDescription(key: string): string | null {
    const index = this.assembly, hole = index?.holes.get(key); if (!hole) return null;
    return `${hole.board} · ${hole.id.toUpperCase()} · ${t("Strip")}: ${hole.strip.map(k => splitKey(k)[1].toUpperCase()).join(", ")} · ${t("Inserted")}: ${index!.occupied.get(key)?.join(", ") ?? t("Empty hole")}`;
  }

  private placeBreadboardJumper(a: string, b: string) {
    if (typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) return;
    const wire = makeBreadboardJumper(this.doc, a, b, this.definitions, this.breadboardColour(a, b));
    this.snapshot(); this.doc.wires.push(wire); this.changed(); this.assemblyMessage("");
  }

  private breadboardColour(a: string, b: string): string {
    if (typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) return "";
    const index = this.assembly ?? assemblyIndex(this.doc, this.definitions);
    if (!index.holes.has(a) || !index.holes.has(b)) return this.wireColor;
    const ah = index.holes.get(a)!, bh = index.holes.get(b)!, length = Math.round(Math.hypot(ah.point[0] - bh.point[0], ah.point[1] - bh.point[1]));
    return this.kitColours[KIT_LENGTHS.indexOf(length as typeof KIT_LENGTHS[number])] ?? this.wireColor;
  }

  private previewPlacement(type: string, gx: number, gy: number) {
    if (typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) return;
    const d = partDef(type, this.definitions); if (!d) return;
    const big = d.category === "boards" || d.role === "breadboard" || d.role === "perfboard";
    const [x, y] = snapOrigin(d, gx - (big ? d.w / 2 : 0), gy - (big ? d.h / 2 : 0));
    this.seatingIndex ??= this.assembly ?? assemblyIndex(this.doc, this.definitions);
    this.drawSeating(previewSeating(this.seatingIndex, d, { id: "placement", type: d.type, x, y }));
  }

  private wireEndpoints(): Map<string, Point> { return new Map(this.pins.map(p => [p.key, [p.x, p.y]])); }
  private endpointName(key: string): string {
    const [id, pin] = splitKey(key), part = this.doc.parts.find(p => p.id === id), d = part && this.def(part);
    return `${id}:${d?.pins.find(q => q.id === pin)?.label ?? pin}`;
  }
  /** Drawn footprint. The module outline of the LCD is larger than its header grid. */
  private partBox(p: PartInst, d: PartDef): Body {
    if (d.type !== LCD_MODULE) { const [w, h] = sizeOf(d, p.rot); return { x: p.x - 0.5, y: p.y - 0.5, w, h }; }
    const [x, y, w, h] = lcdOutline(d), corner = (x: number, y: number) => pinWorld(d, p, { id: "", x, y });
    const a = corner(x, y), b = corner(x + w, y + h);
    return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(b[0] - a[0]), h: Math.abs(b[1] - a[1]) };
  }
  /** Ribbons only weakly avoid breadboards and perfboards. */
  private routeObstacles(): RouteObstacle[] {
    return this.doc.parts.flatMap(p => {
      const d = this.def(p); if (!d) return [];
      const soft = d.role === "breadboard" || d.role === "perfboard";
      return [{ ...this.partBox(p, d), cost: soft ? 8 : 30, part: p.id }];
    });
  }

  /** Raised bodies obstruct jumpers. Carriers sit below them. */
  private partLayer(p: PartInst): 0 | 1 | 2 {
    const r = this.def(p)?.role;
    return r === "breadboard" || r === "perfboard" ? 0 : r === "fpga" || r === "avr" || r === "rp2040" || r === "board" || r === "esp32-devkitc" ? 1 : 2;
  }
  private wireBodies(): Body[] {
    return this.doc.parts.flatMap(p => {
      const d = this.def(p); if (!d || this.partLayer(p) === 0) return [];
      return [this.partBox(p, d)];
    });
  }

  private prepareWires() {
    const endpoints = this.wireEndpoints(), bodies = this.wireBodies(), key = JSON.stringify([bodies, this.doc.wires.map(w => [w.id, w.a, w.b, w.route, w.style, w.z, endpoints.get(w.a), endpoints.get(w.b)])]);
    if (key === this.wireCacheKey) return;
    this.wireCacheKey = key;
    const routed = routeWires(this.doc.wires.flatMap(wire => { const a = endpoints.get(wire.a), b = endpoints.get(wire.b); return a && b ? [{ wire, a, b }] : []; }), bodies);
    this.wireGeometryCache = routed.geometry; this.wireLanes = routed.lanes;
    this.wireCrossings = findCrossings(this.wireGeometryCache);
    this.crossingCount = this.wireCrossings.length;
  }

  /** Defer crossing recomputation until the gesture ends. */
  private previewWire(id: string) {
    if (!this.world.classList.contains("cv-routing-preview")) {
      this.world.classList.add("cv-routing-preview");
      this.world.querySelectorAll<SVGGElement>("[data-hops]").forEach(node => node.querySelectorAll("path").forEach(path => path.setAttribute("d", node.dataset.base!)));
    }
    const w = this.doc.wires.find(w => w.id === id), node = this.world.querySelector(`[data-wire="${CSS.escape(id)}"]`);
    if (!w || !node) return;
    const a = this.pins.find(p => p.key === w.a), b = this.pins.find(p => p.key === w.b); if (!a || !b) return;
    const d = wirePath(wireGeometry(w, [a.x, a.y], [b.x, b.y], this.wireBodies(), this.wireLanes.get(id)));
    node.querySelectorAll("path").forEach(path => path.setAttribute("d", d));
    [...node.querySelectorAll<SVGCircleElement>("[data-end]"), ...this.world.querySelectorAll<SVGCircleElement>(`[data-cap="${CSS.escape(id)}"]`)].forEach(circle => { const p = circle.dataset.end === "a" ? a : b; circle.setAttribute("cx", String(p.x * G)); circle.setAttribute("cy", String(p.y * G)); });
    node.querySelectorAll<SVGCircleElement>("[data-bend]").forEach(circle => { const p = w.route?.[Number(circle.dataset.bend)]; if (p) { circle.setAttribute("cx", String(p[0] * G)); circle.setAttribute("cy", String(p[1] * G)); } });
  }

  /** Moves the group from its positions in base and shows the holes it would use. */
  private moveGroup(base: CircuitDoc, ids: ReadonlySet<string>, dx: number, dy: number) {
    if (typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) return;
    const move = previewGroup(base, ids, dx, dy, this.definitions);
    applyGroup(this.doc, move);
    this.drawSeating({ part: move.parts[0], board: move.pins.find(pin => pin.hole)?.hole!.board, pins: move.pins, problems: move.problems, valid: move.valid });
    this.assemblyMessage(move.problems.map(p => t(p)).join(" · "));
  }

  private nudgeGroup(dx: number, dy: number): boolean {
    if (typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) return false;
    const move = previewGroup(this.doc, this.group(), dx, dy, this.definitions);
    if (!move.valid) { this.assemblyMessage(move.problems.map(p => t(p)).join(" · ")); return false; }
    this.snapshot(); applyGroup(this.doc, move); this.changed();
    return true;
  }

  private queueMovement(id: string) {
    this.moving = id;
    if (!this.movementFrame) this.movementFrame = requestAnimationFrame(() => { this.movementFrame = 0; this.updateMovement(); });
  }

  private updateMovement() {
    if (!this.moving) return;
    const id = this.moving; this.moving = null;
    const p = this.doc.parts.find(p => p.id === id), def = p && this.def(p);
    if (!p || !def) return;
    this.nets = buildNets(this.doc, this.definitions);
    this.remote?.configure(this.doc, this.definitions);
    const ids = this.selectedParts?.has(id) ? this.group() : new Set([id]), moved = new Map(this.doc.parts.filter(p => ids.has(p.id)).map(p => [p.id, p]));
    const pins = new Map([...moved.values()].flatMap(p => { const d = this.def(p); return d?.pins.map(pin => [pinKey(p.id, pin.id), pinWorld(d, p, pin)] as const) ?? []; }));
    for (const pin of this.pins) { const at = pins.get(pin.key); if (at) [pin.x, pin.y] = at; }
    for (const p of moved.values()) this.world.querySelector(`[data-part="${CSS.escape(p.id)}"]`)?.setAttribute("transform", `translate(${p.x * G} ${p.y * G}) scale(${G})`);
    for (const w of this.doc.wires) if (moved.has(splitKey(w.a)[0]) || moved.has(splitKey(w.b)[0])) {
      this.previewWire(w.id);
    }
    this.world.querySelectorAll(".cv-todo").forEach(node => node.remove());
    for (const hole of this.nets.unsoldered) {
      const pin = this.pins.find(pin => pin.key === hole);
      if (pin) svg("circle", { cx: pin.x * G, cy: pin.y * G, r: 4, class: "cv-todo" }, this.world);
    }
    this.simulate();
  }

  private render() {
    if (this.disposed || this.mounted === false) return;
    let s = "", split = -1;
    for (const p of [...this.doc.parts].sort((a, b) => this.partLayer(a) - this.partLayer(b))) {
      const d = this.def(p);
      if (!d) continue;
      if (this.partLayer(p) === 2 && split < 0) split = s.length;
      s += `<g class="cv-part cv-r-${d.role}${p.id === this.selected || this.selectedParts?.has(p.id) ? " cv-sel" : ""}" data-part="${esc(p.id)}" tabindex="0" role="button" aria-label="${esc(p.id)}" transform="translate(${p.x * G} ${p.y * G}) scale(${G})"><g data-dc-under transform="${matrix(d, p.rot)}"></g><g data-hardware transform="${matrix(d, p.rot)}">${this.markup(d, p)}</g><g class="cv-dc-effects" data-dc-effects transform="${matrix(d, p.rot)}"></g>`;
      if (d.role !== "breadboard" && d.role !== "perfboard") s += d.pins.map((pin) => { const [x, y] = pinWorld(d, { ...p, x: 0, y: 0 }, pin); return `<circle cx="${x}" cy="${y}" r="0.17" class="cv-pin"/>`; }).join("");
      s += "</g>";
    }
    const raised = split < 0 ? "" : s.slice(split);
    if (split >= 0) s = s.slice(0, split);
    s += `<g data-rail-labels></g>`;
    for (const j of this.doc.joints) {
      const a = this.pins.find((q) => q.key === j.at);
      if (!a) continue;
      if (j.quality === "bridge" && j.bridge) { const b = this.pins.find((q) => q.key === j.bridge); if (b) s += `<line x1="${a.x * G}" y1="${a.y * G}" x2="${b.x * G}" y2="${b.y * G}" class="cv-bridge" data-joint="${esc(j.at)}"/>`; }
      s += `<circle cx="${a.x * G}" cy="${a.y * G}" r="${j.quality === "cold" ? 3.2 : 3.6}" class="cv-joint cv-${j.quality}" data-joint="${esc(j.at)}"><title>${t(j.quality === "good" ? "Good joint" : j.quality === "cold" ? "Cold joint: no contact" : "Solder bridge to the next pad")}${j.peak ? ` · ${t("peak")} ${j.peak} °C` : ""}</title></circle>`;
    }
    for (const hole of this.nets?.unsoldered ?? []) { const a = this.pins.find((q) => q.key === hole); if (a) s += `<circle cx="${a.x * G}" cy="${a.y * G}" r="4" class="cv-todo"/>`; }
    this.prepareWires();
    this.world.classList.remove("cv-routing-preview");
    const hops = new Map<string, Crossing[]>();
    if (this.showCrossings) for (const crossing of this.wireCrossings) { if (!hops.has(crossing.over)) hops.set(crossing.over, []); hops.get(crossing.over)!.push(crossing); }
    const wires = new Map(this.doc.wires.map(w => [w.id, w])), parts = new Map(this.doc.parts.map(p => [p.id, p]));
    let flat = "", bridgeHalos = "", bridges = "", caps = "";
    for (const g of [...this.wireGeometryCache].sort((a, b) => (a.wire.z ?? 0) - (b.wire.z ?? 0))) {
      const w = wires.get(g.wire.id)!, a = g.points[0], b = g.points.at(-1)!, selected = w.id === this.selected || this.selectedWires.has(w.id), d = wirePath(g, hops.get(w.id)), color = esc(w.color ?? COLORS[0]), bridge = hops.has(w.id) ? bridgePath(g, hops.get(w.id)!) : "";
      if (bridge) {
        const open = `<g class="cv-wire cv-wire-bridge${selected ? " cv-sel" : ""}" data-bridge data-net="${esc(this.nets?.net(w.a) ?? "")}"><path d="${bridge}" class="cv-wire-`;
        bridgeHalos += `${open}halo"/></g>`; bridges += `${open}line" stroke="${color}"/></g>`;
      }
      for (const [end, key, p] of [["a", w.a, a], ["b", w.b, b]] as const) {
        const part = parts.get(splitKey(key)[0]);
        if (part && this.partLayer(part) === 2) caps += `<circle class="cv-wire-cap" data-cap="${esc(w.id)}" data-end="${end}" cx="${p[0] * G}" cy="${p[1] * G}" r="1.8" fill="${color}"/>`;
      }
      flat += `<g class="cv-wire${selected ? " cv-sel" : ""}" data-wire="${esc(w.id)}" data-net="${esc(this.nets?.net(w.a) ?? "")}"${hops.has(w.id) ? ` data-hops data-base="${wirePath(g)}"` : ""} tabindex="0" role="button" aria-label="${t("Jumper")} ${esc(w.id)}" aria-pressed="${selected}"><title>${esc(this.endpointName(w.a))} → ${esc(this.endpointName(w.b))}</title><path d="${d}" class="cv-wire-hit"/>${hops.has(w.id) ? `<path d="${haloPath(g, hops.get(w.id)!)}" class="cv-wire-halo"/>` : ""}<path d="${d}" class="cv-wire-line" stroke="${color}"/><circle data-end="a" cx="${a[0] * G}" cy="${a[1] * G}" r="1.8" fill="${color}"/><circle data-end="b" cx="${b[0] * G}" cy="${b[1] * G}" r="1.8" fill="${color}"/>${selected ? (w.route ?? []).map((p, i) => `<circle class="cv-wire-bend" data-bend="${i}" cx="${p[0] * G}" cy="${p[1] * G}" r="4" tabindex="0" role="button" aria-label="${t("Bend")} ${i + 1}"/>`).join("") : ""}</g>`;
    }
    s += flat + bridgeHalos + bridges + raised + (caps ? `<g class="cv-wire-caps">${caps}</g>` : "");
    // Preserve board nodes and geometry during movement.
    const fragment = document.createElementNS("http://www.w3.org/2000/svg", "g");
    fragment.innerHTML = s;
    const retained = new Map([...this.world.children].filter(e => e.hasAttribute("data-part")).map(e => [e.getAttribute("data-part"), e]));
    const children = [...fragment.children].map(next => {
      const id = next.getAttribute("data-part"), current = id && retained.get(id);
      if (!current || current.innerHTML !== next.innerHTML) return next;
      current.setAttribute("class", next.getAttribute("class")!);
      current.setAttribute("transform", next.getAttribute("transform")!);
      return current;
    });
    this.world.replaceChildren(...children);
    $(this.root, "[data-crossing-count]").textContent = t("{count} crossings", { count: this.crossingCount });
    this.wireHighlight = "";
    this.applyView();
    this.renderProps();
    this.renderText();
    this.instruments?.update();
  }

  private applyView() {
    this.world.setAttribute("transform", `translate(${this.view.x} ${this.view.y}) scale(${this.view.k})`);
    this.overlay.setAttribute("transform", this.world.getAttribute("transform")!);
    const surface = this.svgEl.parentElement;
    if (surface) {
      const step = G * this.view.k;
      surface.style.backgroundSize = `${step}px ${step}px`;
      surface.style.backgroundPosition = `${this.view.x}px ${this.view.y}px`;
      surface.classList.toggle("cv-grid", step >= 6);
    }
    const canvas = this.svgEl.getBoundingClientRect();
    for (const label of this.world.querySelectorAll<SVGGraphicsElement>(".cv-dc-label, .cv-tag, [data-rail-voltage]")) {
      const base = label.dataset.railTransform ?? "";
      if (base) label.setAttribute("transform", base); else label.removeAttribute("transform");
      let rect = label.getBoundingClientRect(), matrix = label.getScreenCTM();
      if (!matrix || !rect.width || !canvas.width || !canvas.height) continue;
      const scale = Math.min(1, canvas.width / rect.width, canvas.height / rect.height);
      if (scale < 1) { const b = label.getBBox(); label.setAttribute("transform", `${base} translate(${b.x} ${b.y}) scale(${scale}) translate(${-b.x} ${-b.y})`); rect = label.getBoundingClientRect(); matrix = label.getScreenCTM(); }
      if (!matrix) continue;
      if (rect.right < canvas.left || rect.left > canvas.right || rect.bottom < canvas.top || rect.top > canvas.bottom) continue;
      const dx = rect.left < canvas.left ? canvas.left - rect.left : rect.right > canvas.right ? canvas.right - rect.right : 0;
      const dy = rect.top < canvas.top ? canvas.top - rect.top : rect.bottom > canvas.bottom ? canvas.bottom - rect.bottom : 0;
      const det = matrix.a * matrix.d - matrix.b * matrix.c;
      if (det && (dx || dy)) {
        const x = (matrix.d * dx - matrix.c * dy) / det, y = (-matrix.b * dx + matrix.a * dy) / det;
        label.setAttribute("transform", `${label.getAttribute("transform") ?? ""} translate(${x} ${y})`);
      }
    }
  }

  private partBounds(part: PartInst, geometry?: DOMRect): Bounds | undefined {
    const def = this.def(part);
    if (!def) return;
    const box = geometry ?? { x: -.5, y: -.5, width: def.w, height: def.h };
    const points = [[box.x, box.y], [box.x + box.width, box.y], [box.x, box.y + box.height], [box.x + box.width, box.y + box.height],
      ...(def.style?.outline ?? []), ...(def.style?.substrate?.contours.flat() ?? []),
      ...def.pins.map(pin => { const { x, y } = assemblyPin(def, part, pin); return [x, y]; })];
    const bounds: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of points) {
      const [px, py] = rotate(def, { x, y }, part.rot);
      const wx = (part.x + px) * G, wy = (part.y + py) * G;
      bounds[0] = Math.min(bounds[0], wx);
      bounds[1] = Math.min(bounds[1], wy);
      bounds[2] = Math.max(bounds[2], wx);
      bounds[3] = Math.max(bounds[3], wy);
    }
    return bounds;
  }

  fit() {
    if (!this.svgEl) return;
    const frame = this.svgEl.getBoundingClientRect();
    if (!frame.width || !frame.height || !this.doc.parts.length) return;
    const bounds: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
    const include = ([x0, y0, x1, y1]: Bounds) => {
      bounds[0] = Math.min(bounds[0], x0); bounds[1] = Math.min(bounds[1], y0);
      bounds[2] = Math.max(bounds[2], x1); bounds[3] = Math.max(bounds[3], y1);
    };
    this.world.classList.add("cv-measuring");
    try {
      const parts = new Map([...this.world.querySelectorAll<SVGGraphicsElement>("[data-hardware]")]
        .map(el => [el.parentElement?.getAttribute("data-part"), el]));
      for (const part of this.doc.parts) {
        const extent = this.partBounds(part, parts.get(part.id)?.getBBox?.());
        if (extent) include(extent);
      }
      for (const route of this.wireGeometryCache) for (const [x, y] of route.points) include([x * G - 5, y * G - 5, x * G + 5, y * G + 5]);
      for (const path of this.world.querySelectorAll<SVGGraphicsElement>(".cv-wire-line")) {
        const b = path.getBBox?.();
        if (b) include([b.x - 3, b.y - 3, b.x + b.width + 3, b.y + b.height + 3]);
      }
    } finally { this.world.classList.remove("cv-measuring"); }
    if (!bounds.every(Number.isFinite)) return;
    this.view = fitCamera(bounds, frame);
    this.viewport = frame;
    this.fitScale = this.view.k;
    this.applyView();
  }

  private revealSelected(frame: Frame) {
    const part = this.doc.parts.find(p => p.id === this.selected);
    const geometry = part && [...this.world.querySelectorAll<SVGGraphicsElement>("[data-hardware]")]
      .find(el => el.parentElement?.getAttribute("data-part") === part.id)?.getBBox?.();
    const bounds = part && this.partBounds(part, geometry);
    if (!bounds) return;
    const [left, top, right, bottom] = bounds;
    const { k, x, y } = this.view;
    if (left * k + x >= 8 && top * k + y >= 8 && right * k + x <= frame.width - 8 && bottom * k + y <= frame.height - 8) return;
    this.view = fitCamera(bounds, frame, 12, k);
  }

  navState() {
    const { width, height } = this.viewport;
    const { x, y, k } = this.view;
    return this.savedCamera ?? (this.userView ? { x: (width / 2 - x) / k, y: (height / 2 - y) / k, k, frame: { width, height } } : null);
  }

  restoreNav(value: unknown) {
    if (!cameraState(value)) return;
    this.userView = true;
    this.savedCamera = value;
  }

  private renderText() {
    const container = this.root.querySelector<HTMLElement>("[data-circuit-text]");
    if (!container) return;
    const signature = JSON.stringify([getLang(), this.doc.parts, this.doc.wires, this.doc.joints]);
    if (container.dataset.revision === signature) return;
    container.dataset.revision = signature;
    container.innerHTML = this.doc.parts.map(part => {
      const def = this.def(part);
      return `<details><summary>${esc(part.id)} ${esc(t(def?.name ?? part.type))}</summary><button class="sb-btn" data-text-part="${esc(part.id)}">${t("Select part")}</button><ul>${(def?.pins ?? []).map(pin => {
        const key = pinKey(part.id, pin.id);
        const connections = this.doc.wires.filter(w => w.a === key || w.b === key).map(w => `${w.id}: ${w.a} → ${w.b}`).join(", ");
        return `<li><button class="sb-btn" data-text-pin="${esc(key)}">${esc(pin.label ?? pin.id)}</button> ${t("Net")}: ${esc(this.nets?.net(key) ?? key)}; ${esc(connections)} <span data-text-state="${esc(key)}"></span></li>`;
      }).join("")}</ul></details>`;
    }).join("");
    container.querySelectorAll<HTMLElement>("[data-text-part]").forEach(button => { button.onclick = () => { this.selected = button.dataset.textPart!; this.selectedParts?.clear(); this.render(); this.simulate(); }; });
    container.querySelectorAll<HTMLElement>("[data-text-pin]").forEach(button => { button.onclick = () => { this.highlightNet(button.dataset.textPin!); }; });
  }

  private drive(): Map<string, 0 | 1> {
    const m = new Map<string, 0 | 1>(), f = this.bench.frame;
    for (const p of this.doc.parts) {
      if (p.type !== "fpga-board" || !f?.pins) continue;
      for (const pin of (this.fpga?.pins ?? [])) { const v = pin.fpga ? f.pins[pin.fpga] : null; if (v === 0 || v === 1) m.set(pinKey(p.id, pin.id), v); }
    }
    return m;
  }

  private pinNamed(p: PartInst, name: string): string | undefined {
    return this.def(p)?.pins.find((q) => (q.label ?? q.id) === name)?.id;
  }

  private tick() { this.simulate(!!this.root.offsetParent); }

  private workerFailed(error: string) {
    if (this.disposed) return;
    this.runtimeError = error; this.remote?.close(); this.remote = null;
    this.remotePending = false; this.remoteMcus.clear(); this.lastRemoteInput = "";
    this.simulate();
  }

  private receiveCircuit(packet: CircuitPacket) {
    if (!this.nets || this.disposed) return;
    if (packet.damage && JSON.stringify(packet.damage) !== JSON.stringify(this.doc.damage ?? {})) {
      this.doc.damage = packet.damage; this.persist(); if (this.mounted) this.renderProps(); this.bench?.updateSchematic?.();
    }
    const levels = new Map(packet.levels), voltages = new Map(packet.voltages);
    this.state = { dc: packet.dc, level: key => levels.get(this.nets!.net(key)) ?? null, voltage: key => voltages.get(this.nets!.net(key)) ?? null, leds: new Map(packet.leds), segments: new Map(packet.segments), warnings: packet.warnings };
    this.remoteMcus = new Map(packet.mcus);
    if (packet.samples) for (const [id, samples] of packet.samples) this.onSamples?.(id, samples);
    this.displays = new Map(packet.displays ?? []);
    this.sendExternal();
    if (this.root.offsetParent) this.paintState(this.state);
    const selected = this.selected && this.remoteMcus.get(this.selected);
    const out = selected && this.root.querySelector<HTMLElement>("[data-serial]");
    if (out && out.textContent !== selected.serial) { out.textContent = selected.serial; out.scrollTop = out.scrollHeight; }
  }

  private sendExternal() {
    if (!this.state || this.bench.testExecution) return;
    const ext: Record<string, number | null> = {};
    for (const p of this.doc.parts) if (p.type === "fpga-board") for (const pin of (this.fpga?.pins ?? [])) if (pin.fpga && this.bench.info?.pins[pin.fpga]) {
      const out = this.bench.frame?.pins?.[pin.fpga];
      if (out !== 0 && out !== 1) ext[pin.fpga] = this.state.level(pinKey(p.id, pin.id));
    }
    for (const key in this.sent) if (!(key in ext)) ext[key] = null;
    const diff = Object.fromEntries(Object.entries(ext).filter(([k,v]) => this.sent[k] !== v));
    if (Object.keys(diff).length) { this.bench.host?.send({ type: "external", levels: diff }); for (const [key, value] of Object.entries(diff)) { if (value === null) delete this.sent[key]; else this.sent[key] = value; } }
  }

  private evaluateLocal(input: SimInput) {
    if (!this.localEvaluator || this.evaluatedNets !== this.nets) { this.localEvaluator = createEvaluator(this.doc, this.nets!); this.evaluatedNets = this.nets; }
    let state = this.localEvaluator.update(input).state;
    const now = performance.now(), seconds = (now - (this.lastElectrical ?? now)) / 1000; this.lastElectrical = now;
    this.failures ??= new FailureTracker();
    if (state.dc && this.failures.update(this.doc, this.nets!, state.dc, seconds, input)) {
      this.localEvaluator = createEvaluator(this.doc, this.nets!); state = this.localEvaluator.update(input).state;
      this.persist(); if (this.mounted) this.renderProps(); this.bench?.updateSchematic?.();
    }
    return state;
  }

  simulate(paint = true) {
    if (this.remote || this.remotePending) {
      const frame = this.bench.frame;
      const input = { powered: frame?.powered !== false, running: frame?.running ?? this.bench.circuitRunning !== false, testing: this.bench.testExecution, pins: frame?.pins ?? {} };
      const key = JSON.stringify(input);
      if (this.remote && key !== this.lastRemoteInput) { this.lastRemoteInput = key; this.remote.update(input); }
      if (paint && this.state) this.paintState(this.state);
      return;
    }
    if (!this.nets || this.resolving || this.bench.testExecution) return;
    this.resolving = true;
    try {
      const f = this.bench.frame;
      const unpowered = new Set(f && !f.powered ? this.doc.parts.filter((p) => p.type === "fpga-board").map((p) => p.id) : []);
      const weak = new Map<string, 0 | 1>(), voltages = new Map<string, number>();
      for (const p of this.doc.parts) {
        if (p.type === "fpga-board") for (const pin of (this.fpga?.pins ?? [])) voltages.set(pinKey(p.id, pin.id), f?.pins?.[pin.fpga ?? ""] === 0 ? 0 : 3.3);
        const mcu = MCU_BOARDS.get(p.type), reset = mcu && this.pinNamed(p, mcu.reset);
        if (reset) { weak.set(pinKey(p.id, reset), 1); voltages.set(pinKey(p.id, reset), mcu.volts); }
      }
      const st = this.evaluateLocal({ drive: this.drive(), weak, voltages, unpowered });
      this.state = st;
      const ext: Record<string, number | null> = {}, info = this.bench.info;
      for (const p of this.doc.parts) {
        if (p.type !== "fpga-board") continue;
        for (const pin of (this.fpga?.pins ?? [])) {
          if (!pin.fpga || !info?.pins[pin.fpga]) continue;
          const out = f?.pins?.[pin.fpga];
          if (out === 0 || out === 1) continue;
          const v = st.level(pinKey(p.id, pin.id));
          if (ext[pin.fpga] === undefined || ext[pin.fpga] === null) ext[pin.fpga] = v;
        }
      }
      for (const k in this.sent) if (!(k in ext)) ext[k] = null;
      const diff: Record<string, number | null> = {};
      for (const k in ext) if (this.sent[k] !== ext[k]) diff[k] = ext[k];
      if (Object.keys(diff).length) { this.bench.host?.send({ type: "external", levels: diff }); for (const k in diff) { if (diff[k] === null) delete this.sent[k]; else this.sent[k] = diff[k]; } }
      if (!paint) return;
      this.paintState(st);
    } finally { this.resolving = false; }
  }

  private paintState(st: CircuitState) {
    if (this.disposed || this.mounted === false || !this.root.offsetParent) return;
    this.instruments?.update();
    this.root.querySelectorAll<HTMLElement>("[data-text-state]").forEach(node => { const key = node.dataset.textState!, value = `${t("State")}: ${st.level(key) ?? t("not modelled")}; ${st.voltage(key) ?? t("not modelled")} V`; if (node.textContent !== value) node.textContent = value; });
    this.highlightNet(this.hoverKey);
    this.paintElectrical(st);
    this.world.querySelectorAll<SVGGElement>("[data-rail-labels]").forEach(layer => {
      if (this.assembly) { const html = drawRailVoltages(this.assembly, key => st.voltage(key)); if (layer.innerHTML !== html) layer.innerHTML = html; }
    });
      this.world.querySelectorAll<SVGGElement>(".cv-r-led").forEach((g) => g.classList.toggle("cv-lit", !!st.leds.get(g.dataset.part!)));
      this.world.querySelectorAll<SVGImageElement>("[data-oled-screen],[data-oled-glow]").forEach((image) => {
        const id = image.closest<SVGGElement>("[data-part]")?.dataset.part ?? "", part = this.doc.parts.find(q => q.id === id);
        const url = oledImage(this.displays.get(id) ?? null, part?.props?.colour);
        if (image.getAttribute("href") !== url) image.setAttribute("href", url);
      });
      this.world.querySelectorAll<SVGGElement>("[data-lcd]").forEach((group) => {
        const id = group.closest<SVGGElement>("[data-part]")?.dataset.part ?? "";
        paintLcd(group, this.displays.get(id) ?? null, this.doc.parts.find(q => q.id === id)?.props?.colour);
      });
      this.world.querySelectorAll<SVGGElement>(".cv-r-seg7,.cv-r-indicator").forEach((g) => { const seg = st.segments.get(g.dataset.part!); g.querySelectorAll<SVGElement>("[data-seg]").forEach((e) => e.classList.toggle("cv-on", !!seg?.[e.dataset.seg!])); });
      for (const p of this.doc.parts) {
        const def = this.def(p);
        const d13 = def?.role === "avr" ? this.pinNamed(p, "D13") : undefined;
        if (d13) this.world.querySelectorAll(`[data-part="${CSS.escape(p.id)}"] [data-led=L], [data-part="${CSS.escape(p.id)}"] [data-led=D13]`).forEach((e) => e.classList.toggle("cv-on", st.level(pinKey(p.id, d13)) === 1));
        if (def) for (const component of def.style?.components ?? []) {
          if (!component.control && !(component.source && component.kind === "led")) continue;
          const group = this.world.querySelector(`[data-part="${CSS.escape(p.id)}"] [data-ref="${CSS.escape(component.ref)}"]`);
          if (component.source && component.kind === "led") {
            const lit = boardLedState(def, component, pin => st.level(pinKey(p.id, pin)), pin => st.voltage(pinKey(p.id, pin))) ?? (def.role === "rp2040" ? this.mcuDisplay().get(p.id)?.led ?? null : null); // GP25 has no header pin
            group?.querySelectorAll(".cv-smd-led").forEach(e => e.classList.toggle("cv-on", lit === true));
          }
          if (component.control) group?.querySelector(".cv-btn-cap")?.classList.toggle("cv-on", this.heldBoardButtons.get(p.id)?.has(component.ref) === true);
        }
      }
      const dcPanel = this.root?.querySelector<HTMLElement>("[data-onboard-dc]");
      const selected = this.doc.parts.find(p => p.id === this.selected);
      if (dcPanel && selected) { const html = this.onboardDC(selected); if (dcPanel.innerHTML !== html) dcPanel.innerHTML = html; }
      this.status(st);
  }

  private onboardDC(part: PartInst): string {
    const def = this.def(part);
    if (!def) return "";
    const reports = boardDCReport(def, pin => this.state?.dc?.branchCurrents[pinKey(part.id, pin)], pin => this.state?.voltage(pinKey(part.id, pin)) ?? null);
    if (!reports.length) return "";
    const number = (v: number | null) => v == null ? t("not modelled") : String(Number(v.toPrecision(4)));
    return `<p>${t("On-board DC report")}</p><p class="sb-note">${t("Modelled rail load only; unmodelled internal consumption and thermal limits are excluded.")}</p>`
      + reports.map(r => `<p><code>${esc(r.ref)}</code>: ${number(r.voltage)} V`
        + (r.modelledAmps == null ? "" : ` · ${number(r.modelledAmps * 1000)} mA ${t("modelled load")}`)
        + (r.maxAmps == null ? "" : ` · ${r.maxAmps * 1000} mA ${t("device output rating")}`)
        + (r.supplyRange ? ` · ${r.supplyRange.join("–")} V ${t("VDD operating range")}` : "")
        + (r.maxAmps && r.modelledAmps != null && r.modelledAmps > r.maxAmps ? ` · ${t("Above device output rating")}` : "")
        + ` <a href="${esc(r.source)}" target="_blank" rel="noopener noreferrer">${t("Datasheet")}</a></p>`).join("");
  }

  /** CSS controls the smoke animation. */
  private paintElectrical(st: CircuitState) {
    const stress = st.dc && this.nets ? stresses(this.doc, this.nets, st.dc) : [];
    const parts = new Map(this.doc.parts.map(p => [p.id, p])), ratios = new Map<string, number>(), damages = new Map<string, [string, Damage][]>();
    for (const s of stress) { const id = s.key.includes(":") ? splitKey(s.key)[0] : s.key; ratios.set(id, Math.max(ratios.get(id) ?? 0, s.ratio)); }
    for (const entry of Object.entries(this.doc.damage ?? {})) { const id = entry[0].includes(":") ? splitKey(entry[0])[0] : entry[0]; damages.set(id, [...(damages.get(id) ?? []), entry]); }
    for (const group of this.world.querySelectorAll<SVGGElement>("[data-part]")) {
      const id = group.dataset.part!, part = parts.get(id), def = part && this.def(part);
      const layer = group.querySelector<SVGGElement>("[data-dc-effects]"); if (!def || !layer) continue;
      const damage = damages.get(id) ?? [], ratio = ratios.get(id) ?? 0;
      // Smoke opacity and shape are visual heuristics.
      layer.style.setProperty("--dc-warm", String(damage.length ? 0 : Math.max(0, Math.min(1, (ratio - RATINGS.glowStart) / (1 - RATINGS.glowStart))) * 0.35));
      const signature = JSON.stringify(damage.map(([key, d]) => [key, damageLabel(key, d)]));
      if (layer.dataset.effect === signature) continue;
      layer.dataset.effect = signature;
      const under = group.querySelector<SVGGElement>("[data-dc-under]");
      if (under) under.innerHTML = damage.length && def.role === "resistor" ? `<ellipse cx="2" cy=".1" rx="2" ry=".85" fill="#251b16" opacity=".65"/>` : "";
      let html = `<rect x="-.6" y="-.7" width="${def.w + .2}" height="${def.h + .2}" rx=".7" class="cv-dc-warm"/>`;
      if (damage.length) {
        const fresh = damage.some(([key]) => !this.animatedFailures.has(key));
        if (def.role === "resistor") html += `<path d="M1-.2h2" stroke="#16100e" stroke-width=".35"/>`;
        if (def.role === "led") html += `<path d="M.3-.7l.4.45-.35.3.5.6" fill="none" stroke="#221d1a" stroke-width=".12"/>`;
        if (def.role === "capacitor") html += `<path d="M-.2 0Q1-1.1 2.2 0L2 1.9Q1 2.8 0 1.9z" fill="#677486"/><path d="M.4-.1L1-.4l.6.4M1-.4v.7" stroke="#231f1d" fill="none" stroke-width=".12"/>`;
        for (const [key, d] of damage) if (d.kind === "pad") { const pin = def.pins.find(p => p.id === splitKey(key)[1]); if (pin) html += `<circle cx="${pin.x}" cy="${pin.y}" r=".4" fill="#281d14"/><path d="M${pin.x - .3} ${pin.y + .1}l.5-.5" stroke="#cd8b4f" stroke-width=".15"/>`; }
        if (fresh) html += `<path d="M1 0q-1-1 0-2t0-2M2 .3q1-1 0-2t0-2" class="cv-dc-smoke"/>`;
        html += damage.map(([key, d], i) => `<text x="0" y="${def.h + .5 + i * .85}" class="cv-dc-label">${esc(damageLabel(key, d))}</text>`).join("");
        damage.forEach(([key]) => this.animatedFailures.add(key));
      }
      if (layer.innerHTML !== html) layer.innerHTML = html;
    }
    if (this.view && this.svgEl && this.overlay) this.applyView();
  }

  private status(st: CircuitState) {
    if (this.disposed || this.mounted === false || !this.root.offsetParent) return;
    const msgs = [this.runtimeError, t(this.migrationWarning || ""), this.saveFailed ? t("Circuit changes could not be saved in this browser. Save a .sbproj before closing.") : ""].filter(Boolean);
    for(const message of new Set(st.warnings.filter(w=>w.startsWith("Model limit:"))))msgs.push(t(message));
    const failures = Object.entries(this.doc.damage ?? {});
    if (failures.length) msgs.push(`${t("Failures")}: ${failures.map(([key, d]) => damageLabel(key, d)).join("; ")}`);
    const dcWarnings = { floating: "DC: floating network; voltage and current are not modelled.", singular: "DC: singular matrix; affected network is not modelled.", "non-convergence": "DC: diode iteration did not converge; affected network is not modelled.", budget: "DC: network exceeds the heuristic solver budget; not modelled.", resistance: "DC: invalid resistance value; branch is not modelled." };
    for (const [kind, message] of Object.entries(dcWarnings)) if (st.warnings.some(w => w.startsWith(`dc:${kind}:`))) msgs.push(t(message));
    for (const [id, op] of Object.entries(st.dc?.parts ?? {})) if (this.doc.parts.some(p => p.id === id && this.def(p)?.role === "led") && (op.current ?? 0) > RATINGS.ledRecommended) msgs.push(t("{part}: {value} mA > 20 mA operating target (WP7113ID).", { part: id, value: Number((op.current! * 1000).toPrecision(4)) }));
    for (const [id, m] of this.mcuDisplay()) if (m.error) msgs.push(`${id}: ${diagnostic(m.error)}`);
    for (const [id, m] of this.mcuDisplay()) if (m.diagnostic) msgs.push(t(STOPS[m.diagnostic] ?? "{part}: {feature} not emulated; execution stopped.", { part: id, feature: t(m.diagnostic) }));
    if (st.warnings.some(w => w.startsWith("supply-conflict:"))) msgs.push(t("Incompatible supply rails are joined (3.3 V / 5 V)."));
    if (st.warnings.some(w => w.startsWith("not-modelled:"))) msgs.push(t("Not modelled: divider, diode network or unknown analog voltage. Do not rely on displayed states."));
    if (st.warnings.includes("not-modelled:logic-feedback")) msgs.push(t("Unstable logic feedback; behaviour is not modelled."));
    const late = [...this.mcuDisplay()].filter(([id, m]) => m.pendingCycles > (MCU_BOARDS.get(this.doc.parts.find(p => p.id === id)?.type ?? "")?.hz ?? 0) / 100).map(([id, m]) => ({ id, m, pico: m.led !== undefined, percent: Math.round(m.speedRatio * 100) }));
    for (const { id, percent } of late.filter(x => x.pico)) msgs.push(t("{part}: running at {percent}% of real time; the program is slower than on the real board.", { part: id, percent }));
    if (late.some(x => !x.pico)) msgs.push(t("MCU slowdown: {percent}% of 16 MHz; outstanding simulation time is retained.", { percent: Math.min(...late.filter(x => !x.pico).map(x => x.percent)) }));
    if (this.doc.parts.some(p => this.def(p)?.role === "resistor" && !resistanceBands(p.props?.value ?? "330 \u03a9"))) msgs.push(t("Unsupported resistance value; colour bands are unavailable."));
    if (st.warnings.some((w) => w.startsWith("short:"))) msgs.push(t("Short circuit: supply and ground are joined."));
    for (const w of st.warnings) if (w.startsWith("no-resistor:")) msgs.push(t("{part} has no current-limiting resistor.", { part: w.slice(12) }));
    const todo = this.nets?.unsoldered.length ?? 0;
    if (todo) msgs.push(`${todo} ${t("holes to solder")}`);
    const bridges = this.doc.joints.filter((j) => j.quality === "bridge").length, cold = this.doc.joints.filter((j) => j.quality === "cold").length;
    if (bridges) msgs.push(`${bridges} ${t("solder bridges")}`);
    if (cold) msgs.push(`${cold} ${t("cold joints")}`);
    const el = $(this.root, "[data-status]");
    const list = msgs.map(message => `<li>${esc(message)}</li>`).join("");
    this.root.querySelectorAll<HTMLElement>("[data-status-full], [data-warning-list]").forEach(panel => {
      if (panel.dataset.messages !== list) { panel.innerHTML = list; panel.dataset.messages = list; }
    });
    el.textContent = t("Warnings ({count})", { count: msgs.length });
    el.hidden = !msgs.length;
    if (!msgs.length) {
      $(this.root, "[data-warnings]").hidden = true;
      el.setAttribute("aria-expanded", "false");
    }
    const hint = $(this.root, "[data-hint]");
    if (this.bench?.viewer) { hint.textContent = t("Pan and zoom to explore. Click buttons and switches to use them."); return; }
    if (this.tool === "probe") { hint.textContent = t("Click a pin or wire, or select a pin here."); return; }
    hint.textContent = this.placing ? "" : t(this.tool === "wire" ? "Click a pin, then another pin, to run a wire. Esc cancels." : this.tool === "solder" ? "Hold the iron on a hole and watch the joint temperature. Release once the solder has wetted (past the green mark); releasing earlier leaves a cold joint, and staying molten too long can bridge to a neighbouring joint." : this.tool === "delete" ? "Click a part, wire or joint to delete it." : "Drag parts to move them. Shift-click selects several. R rotates, Delete removes, Ctrl+D duplicates. Click buttons and switches to use them.");
  }

  private readonly profiled = new Set<string>();
  onSamples: ((id: string, samples: [number, number][]) => void) | null = null;
  /** Arduino parts, whose sketches the code view compiles. */
  mcuParts(): { id: string; board: SketchBoard; models: boolean }[] {
    return this.doc.parts.filter(p => this.def(p)?.role === "avr").map(p => ({ id: p.id, board: p.type === "arduino-mega-2560" ? "mega" : p.type === "arduino-nano" ? "nano" : "uno", models: runsModels(p.type) }));
  }
  codeOf(id: string): CircuitCode | undefined { return this.doc.code?.[id]; }
  setCode(id: string, code: CircuitCode) {
    if (this.bench?.viewer || !this.doc.parts.some(p => p.id === id) || code.text.length > MAX_CODE) return;
    (this.doc.code ??= {})[id] = code; this.persist();
  }
  firmwareOf(id: string): string | undefined { return this.doc.firmware?.[id]; }
  uploadFirmware(id: string, hex: string) {
    if (!this.doc.parts.some(p => p.id === id)) return;
    this.modelReports.delete(id); ++this.firmwareTicket;
    this.snapshot(); (this.doc.firmware ??= {})[id] = hex; this.changed();
  }
  resetMcu(id: string) { this.remote?.reset(id); }
  sendSerial(id: string, bytes: Uint8Array) { this.remote?.serial(id, bytes); }
  mcuState(id: string): McuSnapshot | undefined { return this.remoteMcus.get(id); }
  /** Samples the program counter of one MCU; samples arrive through onSamples. */
  profile(id: string, on: boolean) {
    if (on) this.profiled.add(id); else this.profiled.delete(id);
    this.remote?.profile(id, on);
  }

  private mcuDisplay(): Map<string, McuSnapshot> {
    return this.remoteMcus;
  }

  private instrumentSnapshot(): InstrumentSnapshot {
    const drive = this.drive(), weak = new Map<string, 0 | 1>(), opaquePins = new Set<string>();
    for (const p of this.doc.parts) {
      const board = MCU_BOARDS.get(p.type);
      if (board) for (const pin of this.def(p)?.pins ?? []) {
        const name = pin.label ?? pin.id, key = pinKey(p.id, pin.id);
        if (name === board.reset) weak.set(key, 1);
        if (!Object.hasOwn(board.pins, name)) continue;
        if (this.remote && this.doc.firmware?.[p.id]) opaquePins.add(key);
      }
    }
    const unpowered = new Set(this.bench.frame?.powered === false ? this.doc.parts.filter(p => p.type === "fpga-board").map(p => p.id) : []);
    for (const key of drive.keys()) if (unpowered.has(splitKey(key)[0])) drive.delete(key);
    const mcus = [...this.mcuDisplay()];
    return { doc: this.doc, nets: this.nets!, state: this.state, input: { drive, weak, unpowered }, opaquePins,
      serial: new Map(mcus.map(([id, m]) => [id, m.serial])),
      serialOffsets: new Map(mcus.map(([id, m]) => [id, m.serialOffset])),
      serialStartsLine: new Map(mcus.map(([id, m]) => [id, m.serialStartsLine])) };
  }

  private renderProps() {
    if (typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) return;
    if (this.bench?.viewer) return;
    const el = $(this.root, "[data-props]");
    const wire = this.doc.wires.find(w => w.id === this.selected);
    if (wire) {
      delete el.dataset.part;
      if (wire.style === "breadboard") {
        const a = this.pins.find(p => p.key === wire.a), b = this.pins.find(p => p.key === wire.b), length = a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
        el.innerHTML = `<h4>${t("Breadboard jumper")} ${esc(wire.id)}</h4><p>${esc(wire.a)} → ${esc(wire.b)} · ${Number((length * 2.54).toFixed(2))} mm</p><p>${t("Custom length uses the selected wire colour.")}</p><button class="sb-btn" data-flexible>${t("Flexible")}</button>`;
        el.querySelector<HTMLButtonElement>("[data-flexible]")!.onclick = () => { this.snapshot(); wire.style = "flexible"; this.changed(); };
        return;
      }
      el.innerHTML = `<h4>${t("Jumper")} ${esc(wire.id)}</h4><p class="sb-note">${esc(wire.a)} → ${esc(wire.b)}</p>
        <label class="cv-prop">${t("Routing style")}<select class="sb-select" data-wire-style>${this.wireStyleOptions(wire.style ?? "flexible")}</select></label>
        <button class="sb-btn" data-wire-order="front">${t("Bring to front")}</button><button class="sb-btn" data-wire-order="back">${t("Send to back")}</button>
        <p class="sb-note">${t("Drag a selected jumper to add a bend. Double-click a bend to remove it. Shift-click selects multiple jumpers.")}</p>
        <p class="sb-note">${t("Bend handles: arrow keys move one hole; Delete removes. Coordinates use the 0.1 inch grid.")}</p>
        <button class="sb-btn" data-add-bend${(wire.route?.length ?? 0) >= WIRE_ROUTE_LIMIT ? " disabled" : ""}>${t("Add bend")}</button>
        ${(wire.route ?? []).map((p, i) => `<fieldset class="cv-bend-fields"><legend>${t("Bend")} ${i + 1}</legend>${[0, 1].map(axis => `<label>${axis ? "Y" : "X"}<input class="sb-input" type="number" min="${CIRCUIT_LIMITS.min}" max="${CIRCUIT_LIMITS.max}" step="1" data-bend-coordinate="${i},${axis}" value="${p[axis]}"></label>`).join("")}<button class="sb-btn" data-remove-bend="${i}" aria-label="${t("Remove bend")} ${i + 1}">${t("Remove bend")}</button></fieldset>`).join("")}`;
      el.querySelector<HTMLSelectElement>("[data-wire-style]")!.onchange = e => {
        const style = (e.target as HTMLSelectElement).value as WireStyle;
        try { const rigid = style === "breadboard" ? makeBreadboardJumper({ ...this.doc, wires: this.doc.wires.filter(w => w.id !== wire.id) }, wire.a, wire.b, this.definitions, this.breadboardColour(wire.a, wire.b)) : null; this.snapshot(); wire.style = style; if (rigid) { wire.color = rigid.color; delete wire.route; } this.changed(); }
        catch (error) { this.assemblyMessage(t((error as Error).message)); this.renderProps(); }
        el.querySelector<HTMLSelectElement>("[data-wire-style]")?.focus();
      };
      el.querySelectorAll<HTMLButtonElement>("[data-wire-order]").forEach(button => { button.onclick = () => {
        this.snapshot();
        // Renumber wire ranks before numeric precision runs out.
        const ordered = [...this.doc.wires].sort((a, b) => (a.z ?? 0) - (b.z ?? 0)).filter(w => w !== wire);
        if (button.dataset.wireOrder === "front") ordered.push(wire); else ordered.unshift(wire);
        ordered.forEach((w, i) => { w.z = i; }); this.changed(); el.querySelector<HTMLButtonElement>(`[data-wire-order="${button.dataset.wireOrder}"]`)?.focus();
      }; });
      el.querySelector<HTMLButtonElement>("[data-add-bend]")!.onclick = () => {
        const g = this.wireGeometryCache.find(g => g.wire.id === wire.id); if (!g) return;
        const a = g.points[0], b = g.points.at(-1)!;
        const bound = (n: number) => Math.max(CIRCUIT_LIMITS.min, Math.min(CIRCUIT_LIMITS.max, Math.round(n)));
        this.snapshot(); (wire.route ??= []).push([bound((a[0] + b[0]) / 2), bound((a[1] + b[1]) / 2)]); this.changed(); el.querySelector<HTMLInputElement>(`[data-bend-coordinate="${wire.route.length - 1},0"]`)?.focus();
      };
      el.querySelectorAll<HTMLInputElement>("[data-bend-coordinate]").forEach(input => { input.onchange = () => {
        const [i, axis] = input.dataset.bendCoordinate!.split(",").map(Number), value = Number(input.value);
        if (!input.value || !Number.isFinite(value) || value < CIRCUIT_LIMITS.min || value > CIRCUIT_LIMITS.max) { this.renderProps(); return; }
        this.snapshot(); wire.route![i][axis] = Math.round(value); this.changed(); el.querySelector<HTMLInputElement>(`[data-bend-coordinate="${i},${axis}"]`)?.focus();
      }; });
      el.querySelectorAll<HTMLButtonElement>("[data-remove-bend]").forEach(button => { button.onclick = () => { this.snapshot(); wire.route!.splice(Number(button.dataset.removeBend), 1); this.changed(); }; });
      return;
    }
    const group = this.group();
    if (group.size > 1) {
      delete el.dataset.part;
      el.innerHTML = `<h4>${t("{count} parts selected", { count: group.size })}</h4><p class="sb-note">${[...group].map(id => `<code>${esc(id)}</code>`).join(", ")}</p>
        <button class="sb-btn" data-group="copy">${t("Copy")}</button><button class="sb-btn" data-group="duplicate">${t("Duplicate")}</button><button class="sb-btn" data-group="delete">${t("Delete")}</button>
        <p class="sb-note">${t("Drag one of them or use the arrow keys to move the group. Wires between the parts are copied with them.")}</p>`;
      el.querySelector<HTMLButtonElement>('[data-group="copy"]')!.onclick = () => { this.copySelection(); };
      el.querySelector<HTMLButtonElement>('[data-group="duplicate"]')!.onclick = () => this.duplicateSelection();
      el.querySelector<HTMLButtonElement>('[data-group="delete"]')!.onclick = () => this.removeSelection();
      return;
    }
    const p = this.doc.parts.find((q) => q.id === this.selected);
    const d = p && this.def(p);
    // Rebuilding the panel would take the slider from under the pointer.
    if (p && this.adjusting === p.id) return;
    this.adjusting = null;
    if (!p || !d) { delete el.dataset.part; el.innerHTML = `<p class="sb-note">${t("Nothing selected. Pick a part from the library, then click the canvas to place it.")}</p>`; return; }
    const samePart = el.dataset.part === p.id;
    const open = (name: string, defaultOpen = false) =>
      (samePart ? el.querySelector<HTMLDetailsElement>(`[data-property-section="${name}"]`)?.open ?? defaultOpen : defaultOpen) ? " open" : "";
    el.dataset.part = p.id;
    const pico = d.role === "rp2040";
    el.innerHTML = `<h4>${esc(t(d.name))}</h4><p class="sb-note"><code>${esc(p.id)}</code> · ${t(simulationFlag(d))}${simulationFlag(d) === "placement only" ? ` · ${t("not modelled")}` : ""}</p>
      ${Object.entries(this.doc.damage ?? {}).filter(([key]) => key === p.id || splitKey(key)[0] === p.id).map(([key, damage]) => `<p class="sb-error">${esc(damageLabel(key, damage))}</p>`).join("")}
      <button class="sb-btn" data-replace>${t("Replace")}</button>
      ${Object.entries(d.props ?? {}).map(([k, pd]) => `<label class="cv-prop">${t(pd.label)}${pd.kind === "select" ? `<select class="sb-select" data-prop="${esc(k)}">${pd.options!.map((o) => `<option${(p.props?.[k] ?? pd.default) === o ? " selected" : ""} value="${esc(o)}">${esc(t(o))}</option>`).join("")}</select>` : pd.kind === "range" ? this.rangeFields(k, pd, p) : `<input class="sb-input" data-prop="${esc(k)}" maxlength="24" value="${esc(p.props?.[k] ?? pd.default)}">`}</label>`).join("")}
      <details data-property-section="overview"${open("overview", true)}><summary>${t("Overview")}</summary>
      ${d.note ? `<p class="sb-note">${esc(t(d.note))}</p>` : ""}
      ${d.contacts ? `<p class="sb-note">${t("Click a segment to toggle a DIP switch; click a key to press or release it. Click the encoder arrows or drag its dial; click the centre to toggle its push button.")}</p>` : ""}
      <p class="sb-note">${t("Pins")}: ${d.pins.length}</p>
      ${d.style?.components?.some(c => c.dc) ? `<div data-onboard-dc>${this.onboardDC(p)}</div>` : ""}
      ${d.mcu || d.run ? `<dl class="cv-facts">${d.mcu ? `<dt>${t("Processor")}</dt><dd>${esc(d.mcu)}</dd>` : ""}${d.run ? `<dt>${t("Simulation")}</dt><dd>${esc(t(d.run))}</dd>` : ""}</dl>` : ""}
      </details>
      ${d.source || d.docs?.length || d.licence ? `<details data-property-section="docs"${open("docs")}><summary>${t("Documentation")}</summary>
        ${d.licence ? `<p class="sb-note">${t("Licence")}: ${esc(t(d.licence))}</p>` : ""}
        ${d.source ? `<a class="sb-btn sb-ghost cv-doc" href="${esc(d.source.url)}" target="_blank" rel="noopener noreferrer">${icon("external")}<span>${esc(t(d.source.label))}</span></a>` : ""}
        ${(d.docs ?? []).map((x) => `<a class="sb-btn sb-ghost cv-doc" href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${icon("doc")}<span>${esc(t(x.label))}</span></a>`).join("")}</details>` : ""}
      ${runsFirmware(d.role) || d.role === "esp32-devkitc" ? `<details data-property-section="firmware"${open("firmware")}><summary>${t("Firmware and serial")}</summary>
      ${runsFirmware(d.role) ? `<div class="cv-mcu"><label class="sb-btn">${icon("upload")}<span>${t(pico ? "Load program (.uf2 or .hex)" : "Load sketch (.hex)")}</span><input type="file" accept="${pico ? ".uf2," : ""}.hex,.ihex" class="sb-visually-hidden" data-hex></label>
        ${runsModels(d.type) ? `<label class="sb-btn">${icon("upload")}<span>${t("Load model (.json)")}</span><input type="file" accept=".json" class="sb-visually-hidden" data-model></label>` : ""}
        ${pico ? "" : `<button class="sb-btn" data-code-beside>${icon("code")}<span>${t("Edit code beside the circuit")}</span></button>`}
        ${this.doc.firmware?.[p.id] ? `<button class="sb-btn" data-mcu="reset">${icon("restart")}<span>${t("Reset")}</span></button><button class="sb-btn sb-ghost" data-mcu="remove">${icon("trash")}<span>${t(pico ? "Remove program" : "Remove sketch")}</span></button>` : ""}
        ${this.mcuDisplay().get(p.id)?.error ? `<p class="sb-error">${esc(diagnostic(this.mcuDisplay().get(p.id)!.error!))}</p>` : ""}
        <p class="sb-note">${t(pico ? "Load the .uf2 file that the Pico SDK, arduino-cli or the Arduino IDE builds. The .uf2 file of MicroPython also runs, with the serial monitor as its prompt." : "In the Arduino IDE use Sketch > Export Compiled Binary, or run arduino-cli compile -e, then load the .hex file.")}</p>
        ${runsModels(d.type) ? `<p class="sb-note">${t("A siliconbench-model file is quantised to int8 and compiled to ATmega328P firmware. Inputs are read by the ADC; the class drives its pin and is printed at 115200 Bd.")}</p>` : ""}
        ${this.modelReport(p.id) ? `<pre class="cv-model-report${this.modelReport(p.id)!.error ? " sb-error" : ""}" data-model-report>${esc(this.modelReport(p.id)!.text)}</pre>` : ""}
        <h4>${t("Serial monitor")}</h4><pre class="cv-serial" data-serial>${esc(this.mcuDisplay().get(p.id)?.serial ?? "")}</pre>
        ${this.doc.firmware?.[p.id] ? `<input class="sb-input" data-mcu-in placeholder="${t("Send to serial (Enter)")}" aria-label="${t("Send to serial (Enter)")}">
        <label class="sb-btn sb-ghost">${icon("upload")}<span>${t("Send file to serial")}</span><input type="file" class="sb-visually-hidden" data-mcu-file></label>` : ""}</div>` : ""}
      ${d.role === "esp32-devkitc" ? this.espPanel(p.id) : ""}</details>` : ""}`;
    if (d.role === "esp32-devkitc") this.wireEsp(el, p.id);
    el.querySelector<HTMLButtonElement>("[data-replace]")!.onclick = () => {
      this.snapshot(); this.failures.replace(this.doc, p.id);
      for (const key of this.animatedFailures) if (key === p.id || splitKey(key)[0] === p.id) this.animatedFailures.delete(key);
      this.localEvaluator = null; this.lastElectrical = performance.now(); this.changed();
    };
    el.querySelector<HTMLInputElement>("[data-hex]")?.addEventListener("change", async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      const doc = this.doc, ticket = ++this.firmwareTicket;
      let text: string;
      try {
        if (file.size >= MAX_FIRMWARE) throw new Error("The firmware file is too large for the circuit");
        text = pico && /\.uf2$/i.test(file.name) ? (await import("../hw/uf2.ts")).uf2ToHex(new Uint8Array(await file.arrayBuffer())) : await file.text();
        if (text.length >= MAX_FIRMWARE) throw new Error("The firmware file is too large for the circuit");
      } catch (error) { if (!this.disposed) this.bench.toast(diagnostic(error)); return; }
      if (doc !== this.doc || ticket !== this.firmwareTicket || !doc.parts.includes(p)) return;
      this.modelReports.delete(p.id);
      this.snapshot(); (this.doc.firmware ??= {})[p.id] = text; this.changed();
    });
    el.querySelector<HTMLInputElement>("[data-model]")?.addEventListener("change", async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      const doc = this.doc, ticket = ++this.firmwareTicket, current = () => doc === this.doc && ticket === this.firmwareTicket && doc.parts.includes(p);
      try {
        if (file.size > 4 << 20) throw new Error("Model files are limited to 4 MB");
        const [{ compileModel, formatReport }, text] = await Promise.all([import("../ml/compile.ts"), file.text()]);
        if (!current()) return;
        const { image, report } = compileModel(JSON.parse(text));
        this.modelReports.set(p.id, { text: formatReport(report), error: false, hex: image.hex });
        this.snapshot(); (this.doc.firmware ??= {})[p.id] = image.hex; this.changed();
      } catch (error) {
        if (!current()) return;
        this.modelReports.set(p.id, { text: error instanceof Error ? error.message : String(error), error: true }); this.rebuild();
      }
    });
    el.querySelector<HTMLButtonElement>("[data-code-beside]")?.addEventListener("click", () => this.bench.showBeside("code", p.id));
    const serialIn = el.querySelector<HTMLInputElement>("[data-mcu-in]");
    if (serialIn) serialIn.onkeydown = (e) => { if (e.key === "Enter") { this.remote?.serial(p.id, new TextEncoder().encode(serialIn.value + (pico ? "\r\n" : "\n"))); serialIn.value = ""; } }; // terminals end a line with CR, which MicroPython waits for
    el.querySelector<HTMLInputElement>("[data-mcu-file]")?.addEventListener("change", async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (file && file.size <= 16 << 20) this.remote?.serial(p.id, new Uint8Array(await file.arrayBuffer()));
    });
    el.querySelectorAll<HTMLElement>("[data-mcu]").forEach((b) => { b.onclick = () => {
      if (b.dataset.mcu === "remove") { this.modelReports.delete(p.id); this.snapshot(); delete this.doc.firmware?.[p.id]; this.changed(); return; }
      this.remote?.reset(p.id); this.rebuild();
    }; });
    el.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-prop]").forEach((inp) => {
      inp.onchange = () => { this.snapshot(); (p.props ??= {})[inp.dataset.prop!] = inp.value.slice(0, 24); this.changed(); };
    });
    el.querySelectorAll<HTMLInputElement>("[data-range]").forEach(range => {
      const k = range.dataset.range!, number = el.querySelector<HTMLInputElement>(`[data-range-number="${CSS.escape(k)}"]`)!;
      // One undo step per gesture, while the simulation follows every position.
      range.oninput = () => {
        if (this.adjusting !== p.id) { this.snapshot(); this.adjusting = p.id; }
        number.value = range.value; (p.props ??= {})[k] = range.value; this.rebuild();
      };
      const finish = () => {
        if (this.adjusting !== p.id) return;
        const focused = document.activeElement === range;
        this.adjusting = null; this.changed();
        if (focused) this.root.querySelector<HTMLInputElement>(`[data-range="${CSS.escape(k)}"]`)?.focus();
      };
      range.onchange = finish; range.onpointerup = finish; range.onblur = finish;
      number.onchange = () => {
        const value = Number(number.value);
        if (!number.value || !Number.isFinite(value)) { this.renderProps(); return; }
        this.snapshot(); (p.props ??= {})[k] = String(Math.max(Number(range.min), Math.min(Number(range.max), value))).slice(0, 24); this.changed();
      };
    });
  }

  private rangeFields(k: string, pd: PropDef, p: PartInst): string {
    if (typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) return "";
    const [min, max] = pd.range!, saved = Number.parseFloat(p.props?.[k] ?? pd.default), value = Number.isFinite(saved) ? Math.max(min, Math.min(max, saved)) : Number(pd.default);
    const limits = `min="${min}" max="${max}" value="${value}" aria-label="${esc(t(pd.label))}"`;
    return `<span class="cv-range"><input type="range" step="1" data-range="${esc(k)}" ${limits}><input class="sb-input" type="number" step="any" data-range-number="${esc(k)}" ${limits}></span>`;
  }

  /** A report shows while its firmware is the part's firmware; an error shows until the next upload. */
  private modelReport(id: string) {
    const r = this.modelReports.get(id);
    return r && (r.error || r.hex === this.doc.firmware?.[id]) ? r : undefined;
  }

  private espPanel(id: string): string {
    const link = this.esp.get(id), url = bridgeAddress.get("esp32-bridge") ?? "";
    return `<div class="cv-mcu"><label class="cv-prop">${t("Bridge address")}<input class="sb-input" data-esp="url" placeholder="ws://127.0.0.1:8765/?token=…" value="${esc(url)}"></label>
      <label class="sb-btn">${icon("upload")}<span>${t("Run firmware (merged flash .bin)")}</span><input type="file" accept=".bin" class="sb-visually-hidden" data-esp="bin"></label>
      ${link && (link.state === "running" || link.state === "connecting") ? `<button class="sb-btn" data-esp="stop">${icon("close")}<span>${t("Stop")}</span></button>` : ""}
      <p class="sb-note" data-esp="state">${esc(link ? `${t(link.state)}${link.message ? ` · ${diagnostic(link.message)}` : ""}` : "")}</p>
      <p class="sb-note">${t("The bridge preserves startup serial output and stops QEMU if UART attachment fails.")}</p><p class="sb-note">${t("ESP32 firmware runs in Espressif QEMU on this computer through the local bridge: node tools/bridges/esp32-bridge.mjs. QEMU emulates the UART but not GPIO, so the serial output shows here and the pins stay idle.")}</p>
      <h4>${t("Serial monitor")}</h4><pre class="cv-serial" data-serial>${esc(link?.serial ?? "")}</pre>
      <input class="sb-input" data-esp="input" placeholder="${t("Send to serial (Enter)")}"></div>`;
  }

  private wireEsp(el: HTMLElement, id: string) {
    const url = el.querySelector<HTMLInputElement>("[data-esp=url]")!;
    url.onchange = () => bridgeAddress.set("esp32-bridge", url.value.trim());
    el.querySelector<HTMLInputElement>("[data-esp=bin]")!.onchange = async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file || file.size > 16 * 1024 * 1024) return;
      const generation = ++this.uploadSequence;
      const part = this.doc.parts.find(part => part.id === id);
      this.uploadGeneration.set(id, generation);
      let bytes: ArrayBuffer;
      try { bytes = await file.arrayBuffer(); } catch (error) { if (!this.disposed) this.bench.toast(diagnostic(error)); return; }
      if (this.disposed || this.uploadGeneration.get(id) !== generation || !part || !this.doc.parts.includes(part) || this.def(part)?.role !== "esp32-devkitc") return;
      let link = this.esp.get(id);
      if (!link) { link = new Esp32Link(); this.esp.set(id, link); }
      link.onChange = () => {
        if (this.selected !== id) return;
        const out = this.root.querySelector<HTMLElement>("[data-serial]"), st = this.root.querySelector<HTMLElement>("[data-esp=state]");
        if (out && out.textContent !== link!.serial) { out.textContent = link!.serial; out.scrollTop = out.scrollHeight; }
        if (st) st.textContent = `${t(link!.state)}${link!.message ? ` · ${diagnostic(link!.message)}` : ""}`;
      };
      link.start(url.value.trim(), bytes);
      this.renderProps();
    };
    const stop = el.querySelector<HTMLElement>("[data-esp=stop]");
    if (stop) stop.onclick = () => { this.uploadGeneration.set(id, ++this.uploadSequence); this.esp.get(id)?.stop(); this.renderProps(); };
    const input = el.querySelector<HTMLInputElement>("[data-esp=input]")!;
    input.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") { this.esp.get(id)?.send(`${input.value}\r\n`); input.value = ""; } };
  }

  private showInstruments(visible: boolean) {
    $(this.root, "[data-instruments]").hidden = !visible;
    $(this.root, "[data-act=instruments]").setAttribute("aria-expanded", String(visible));
    this.instruments?.update();
  }

  private setTool(tool: Tool) {
    this.seatingPreview = null; this.seatingIndex = null;
    this.tool = tool; this.placing = null; this.wireFrom = null; this.overlay.innerHTML = "";
    this.root.querySelectorAll<HTMLElement>("button[data-tool]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tool === tool)));
    this.root.querySelectorAll<HTMLElement>("[data-place]").forEach((b) => b.classList.remove("cv-active"));
    $(this.root, ".cv-canvas").dataset.tool = tool;
    $(this.root, "[data-solder-set]").hidden = tool !== "solder";
    if (tool === "probe") {
      const more = this.root.querySelector<HTMLElement>('[data-drawer="more"]');
      if (more) more.hidden = true;
      this.root.querySelector('[data-open-drawer="more"]')?.setAttribute("aria-expanded", "false");
      this.showInstruments(true);
    }
    this.instruments?.update();
    $(this.root, ".cv-colors").hidden = tool === "solder";
    if (this.state) this.status(this.state);
  }

  private place(type: string, gx: number, gy: number) {
    const d = partDef(type, this.definitions);
    if (!d) return;
    if (this.doc.parts.length >= CIRCUIT_LIMITS.parts) { alert(t("Circuit exceeds document limits")); return; }
    const id = nextId(this.doc, type === "fpga-board" ? "board" : d.role === "breadboard" ? "bb" : d.role === "perfboard" ? "pcb" : d.role === "resistor" ? "R" : d.role === "led" ? "D" : d.role === "button" ? "SW" : d.role === "switch" ? "S" : d.role === "seg7" ? "HEX" : d.role === "capacitor" ? "C" : d.role === "jumper" ? "J" : "U");
    const props: Record<string, string> = {};
    for (const [k, pd] of Object.entries(d.props ?? {})) props[k] = pd.default;
    const big = d.role === "breadboard" || d.role === "perfboard" || d.category === "boards";
    const [x, y] = snapOrigin(d, gx - (big ? d.w / 2 : 0), gy - (big ? d.h / 2 : 0));
    const seat = previewSeating(this.assembly ?? assemblyIndex(this.doc, this.definitions), d, { id, type, x, y, props });
    if (!seat.valid) { this.drawSeating(seat); return; }
    this.snapshot(); this.clearSeating();
    this.doc.parts.push(seat.part);
    this.selectedParts?.clear();
    this.selected = id;
    this.changed();
  }

  /** Selected parts that still exist; undo and loading can remove some. */
  private group(): Set<string> {
    return new Set(this.doc.parts.filter(p => p.id === this.selected || this.selectedParts?.has(p.id)).map(p => p.id));
  }

  private copySelection(): boolean {
    if (typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) return false;
    const ids = this.group();
    if (ids.size) this.clipboard = copyParts(this.doc, ids);
    return !!ids.size;
  }

  private paste(clip: CircuitClip | null) {
    if (typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) return;
    if (!clip) return;
    const next = structuredClone(this.doc);
    let ids: string[];
    try { ids = pasteParts(next, clip, this.definitions, (p, d) => this.partBox(p, d)); }
    catch (error) { this.assemblyMessage(t((error as Error).message)); return; }
    if (!ids.length) return;
    this.snapshot(); this.doc = next;
    this.selectedWires.clear(); this.selectedParts = new Set(ids); this.selected = ids.at(-1)!;
    this.changed();
  }

  private duplicateSelection() {
    if (typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) return;
    const ids = this.group();
    if (ids.size) this.paste(copyParts(this.doc, ids));
  }

  private removeSelection() {
    if (typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) return;
    const parts = this.group(), wires = new Set(this.doc.wires.filter(w => w.id === this.selected || this.selectedWires.has(w.id)).map(w => w.id));
    if (!parts.size && !wires.size) return;
    this.snapshot();
    this.doc.wires = this.doc.wires.filter(w => !wires.has(w.id));
    this.dropParts(parts);
    this.selected = null; this.selectedParts.clear(); this.selectedWires.clear();
    this.changed();
  }

  private dropParts(ids: ReadonlySet<string>) {
    if (typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) return;
    removeParts(this.doc, ids);
    for (const id of ids) { this.uploadGeneration.delete(id); replacePart(this.doc, id); }
  }

  private remove(target: Element | null) {
    const part = target?.closest<SVGElement>("[data-part]")?.dataset.part, wire = target?.closest<SVGElement>("[data-wire]")?.dataset.wire, joint = target?.closest<SVGElement>("[data-joint]")?.dataset.joint;
    if (!part && !wire && !joint) return;
    this.snapshot();
    if (joint) this.doc.joints = this.doc.joints.filter((j) => j.at !== joint);
    else if (wire) { this.doc.wires = this.doc.wires.filter((w) => w.id !== wire); this.selectedWires.delete(wire); if (this.selected === wire) this.selected = null; }
    else if (part) {
      this.dropParts(new Set([part]));
      this.selectedParts?.delete(part);
      if (this.selected === part) this.selected = null;
    }
    this.changed();
  }

  private rotateSelected() {
    const p = this.doc.parts.find((q) => q.id === this.selected);
    if (!p) return;
    const candidate = { ...p, rot: (((p.rot ?? 0) + 90) % 360) as Rot };
    [candidate.x, candidate.y] = snapOrigin(this.def(p)!, candidate.x, candidate.y, candidate.rot);
    const seat = previewSeating(assemblyIndex(this.doc, this.definitions, new Set([p.id])), this.def(p)!, candidate);
    if (!seat.valid) { this.assemblyMessage(seat.problems.map(p => t(p)).join(" · ")); return; }
    this.snapshot(); releaseLegacySeating(this.doc, p.id); Object.assign(p, seat.part);
    this.changed();
  }

  private solderStart(hole: PinHit) {
    const start = performance.now(), alloy = this.alloy, tip = this.tipTemp, a = ALLOYS[alloy];
    const neighbours = this.pins.filter((q) => q.host && q.key !== hole.key && splitKey(q.key)[0] === splitKey(hole.key)[0] && Math.hypot(q.x - hole.x, q.y - hole.y) < 1.5);
    const draw = () => {
      const st = solderAt((performance.now() - start) / 1000, tip, alloy), cx = hole.x * G, cy = hole.y * G;
      if (st.lifted && !this.doc.damage?.[hole.key]) {
        (this.doc.damage ??= {})[hole.key] = { kind: "pad", cause: "pad", measured: st.above400For, limit: 5, unit: "s" };
        this.changed();
      }
      const glow = (id: string, temp: number) => `<radialGradient id="${id}"><stop offset="0" stop-color="${heatColor(temp)}" stop-opacity=".9"/><stop offset=".55" stop-color="${heatColor(temp)}" stop-opacity=".45"/><stop offset="1" stop-color="${heatColor(temp)}" stop-opacity="0"/></radialGradient>`;
      let s = `<defs>${glow("cv-heat-j", st.temp)}${glow("cv-heat-n", st.neighbour)}</defs><circle cx="${cx}" cy="${cy}" r="${10 + Math.min(10, st.t * 5)}" fill="url(#cv-heat-j)" class="cv-heat"/>`;
      for (const q of neighbours) s += `<circle cx="${q.x * G}" cy="${q.y * G}" r="5" fill="url(#cv-heat-n)" class="cv-heat"/>`;
      if (st.molten) s += `<circle cx="${cx}" cy="${cy}" r="${Math.min(4.6, 1.5 + st.moltenFor * 1.6)}" class="cv-molten${st.wetted ? " cv-wet" : ""}"/>`;
      if (st.moltenFor > MAX_MOLTEN * 0.8 && neighbours[0]) s += `<line x1="${cx}" y1="${cy}" x2="${cx + (neighbours[0].x * G - cx) * Math.min(1, (st.moltenFor - MAX_MOLTEN * 0.8) / (MAX_MOLTEN * 0.2))}" y2="${cy + (neighbours[0].y * G - cy) * Math.min(1, (st.moltenFor - MAX_MOLTEN * 0.8) / (MAX_MOLTEN * 0.2))}" class="cv-bridge cv-flow"/>`;
      s += `<path d="M${cx + 2} ${cy - 2}l26 -26l5 5l-26 26z" class="cv-iron"/><path d="M${cx + 2} ${cy - 2}l5 -5l2 2z" class="cv-iron-tip" style="fill:${heatColor(tip)}"/>`;
      const scale = (v: number) => `${(Math.max(0, Math.min(1, (v - AMBIENT) / (tip - AMBIENT))) * 100).toFixed(1)}%`;
      const box = $(this.root, "[data-thermo]"), r = this.svgEl.getBoundingClientRect(), cr = $(this.root, ".cv-canvas").getBoundingClientRect();
      box.hidden = false;
      box.style.left = `${Math.min(cr.width - 190, Math.max(4, this.view.x + cx * this.view.k + 16 + r.left - cr.left))}px`;
      box.style.top = `${Math.max(4, this.view.y + cy * this.view.k - 74 + r.top - cr.top)}px`;
      box.innerHTML = `<div class="cv-thermo-row"><b>${Math.round(st.temp)} °C</b><span class="cv-thermo-q ${st.quality}">${esc(t(st.quality === "cold" ? (st.molten ? "melting" : "heating") : st.quality === "good" ? "wetted" : "too long"))}</span></div><div class="cv-thermo-bar"><i style="width:${scale(st.temp)};background:${heatColor(st.temp)}"></i><u style="left:${scale(a.liquidus)}"></u><u class="good" style="left:${scale(a.liquidus + WETTING_MARGIN)}"></u></div><small>${esc(t("melts at {t} °C · tip {tip} °C", { t: a.liquidus, tip }))} · ${st.t.toFixed(1)} s</small>`;
      this.overlay.innerHTML = s;
      if (this.solderHold) this.solderHold.raf = requestAnimationFrame(draw);
    };
    this.solderHold = { hole, start, raf: requestAnimationFrame(draw) };
  }

  private solderEnd() {
    const s = this.solderHold;
    if (!s) return;
    cancelAnimationFrame(s.raf);
    this.solderHold = null;
    this.overlay.innerHTML = "";
    $(this.root, "[data-thermo]").hidden = true;
    const st = solderAt((performance.now() - s.start) / 1000, this.tipTemp, this.alloy);
    const quality: JointQuality = st.quality;
    if (this.doc.joints.length >= CIRCUIT_LIMITS.joints && !this.doc.joints.some(j => j.at === s.hole.key)) { alert(t("Circuit exceeds document limits")); return; }
    this.snapshot();
    this.doc.joints = this.doc.joints.filter((j) => j.at !== s.hole.key);
    if (st.lifted) (this.doc.damage ??= {})[s.hole.key] = { kind: "pad", cause: "pad", measured: st.above400For, limit: 5, unit: "s" };
    let bridge: string | undefined;
    if (quality === "bridge") {
      const [part] = splitKey(s.hole.key);
      const near = this.pins.filter((q) => q.host && q.key !== s.hole.key && splitKey(q.key)[0] === part && Math.hypot(q.x - s.hole.x, q.y - s.hole.y) < 1.01);
      const occupied = new Set([...(this.nets?.seated.values() ?? []), ...this.doc.joints.map((j) => j.at)]);
      bridge = near.find((q) => occupied.has(q.key))?.key;
    }
    this.doc.joints.push({ at: s.hole.key, quality: bridge || quality !== "bridge" ? quality : "good", peak: Math.round(st.temp), ...(bridge ? { bridge } : {}) });
    this.changed();
  }

  private showTip(e: PointerEvent, text: string | null) {
    const tip = $(this.root, ".cv-tip");
    if (!text) { tip.hidden = true; return; }
    const r = $(this.root, ".cv-canvas").getBoundingClientRect();
    tip.hidden = false; tip.textContent = text;
    tip.style.maxWidth = `${Math.max(0, r.width - 8)}px`;
    tip.style.maxHeight = `${Math.max(0, r.height - 8)}px`;
    const { width, height } = tip.getBoundingClientRect();
    tip.style.left = `${tooltipOffset(e.clientX - r.left, width, r.width)}px`;
    tip.style.top = `${tooltipOffset(e.clientY - r.top, height, r.height)}px`;
  }

  private highlightNet(key: string | null) {
    this.hoverKey = key;
    const selected = this.selected ? this.doc.wires.find(w => w.id === this.selected) : undefined;
    key = selected?.a ?? key;
    const net = key && this.nets ? this.nets.net(key) : null;
    const highlight = `${selected?.id ?? ""}:${selected ? net : ""}`;
    if (this.wireHighlight !== highlight) {
      this.wireHighlight = highlight;
      this.world.querySelectorAll<SVGGElement>("[data-wire], [data-bridge]").forEach(node => {
        node.classList.toggle("cv-net-dim", !!selected && node.dataset.net !== net);
        node.classList.toggle("cv-net-selected", !!selected && node.dataset.net === net);
      });
    }
    if (!net || !this.nets) { this.overlay.querySelectorAll(".cv-netdot").forEach((e) => e.remove()); return; }
    const same = this.pins.filter((q) => this.nets!.net(q.key) === net);
    this.overlay.querySelectorAll(".cv-netdot").forEach((e) => e.remove());
    const lv = this.state?.level(key!);
    for (const q of same.slice(0, 400)) svg("circle", { cx: q.x * G, cy: q.y * G, r: 2.6, class: `cv-netdot ${lv === 1 ? "hi" : lv === 0 ? "lo" : ""}` }, this.overlay);
  }

  private wire() {
    this.selectedWires ??= new Set<string>();
    this.selectedParts ??= new Set<string>();
    this.kitColours ??= [...KIT_COLOURS];
    this.wireLibrary();
    const warningButton = $(this.root, "[data-status]"), warnings = $(this.root, "[data-warnings]");
    const showWarnings = (open: boolean) => { warnings.hidden = !open; warningButton.setAttribute("aria-expanded", String(open)); };
    warningButton.onclick = () => showWarnings(Boolean(warnings.hidden));
    this.root.addEventListener("keydown", event => { if (event.key === "Escape" && !warnings.hidden) showWarnings(false); });
    $(this.root, "[data-act=instruments]").onclick = () => this.showInstruments(!!$(this.root, "[data-instruments]").hidden);
    this.root.querySelector<HTMLElement>("[data-close-instruments]")?.addEventListener("click", () => {
      this.showInstruments(false);
      $(this.root, "[data-act=instruments]").focus();
    });
    const canvas = $(this.root, ".cv-canvas");
    CircuitView.prototype.wireDrawers.call(this, canvas);
    canvas.dataset.tool = this.tool;
    $(this.root, "[data-act=fit]").onclick = () => { this.userView = false; this.fit(); };
    if (!(typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__) && !this.bench.viewer) {
    this.root.querySelectorAll<HTMLElement>("button[data-tool]").forEach((b) => { b.onclick = () => this.setTool(b.dataset.tool as Tool); });
    this.root.querySelectorAll<HTMLElement>("[data-color]").forEach((b) => { b.onclick = () => { this.wireColor = b.dataset.color!; this.root.querySelectorAll("[data-color]").forEach((o) => o.setAttribute("aria-pressed", String(o === b))); const w = this.doc.wires.find((q) => q.id === this.selected); if (w) { this.snapshot(); w.color = this.wireColor; this.changed(); } }; });
    $<HTMLSelectElement>(this.root, "[data-wire-default]").onchange = e => { this.wireStyle = (e.target as HTMLSelectElement).value as WireStyle; };
    this.root.querySelectorAll<HTMLInputElement>("[data-kit-colour]").forEach(input => { input.onchange = () => { this.kitColours[Number(input.dataset.kitColour)] = input.value; }; });
    $(this.root, "[data-act=inspect-hole]").onclick = () => {
      const key = pinKey(this.assemblyBoard(), $<HTMLInputElement>(this.root, "[data-hole-id]").value.trim().toLowerCase());
      this.assemblyMessage(this.holeDescription(key) ?? t("Hole not found"));
    };
    $(this.root, "[data-act=hole-jumper]").onclick = () => {
      const board = this.assemblyBoard(), key = (selector: string) => pinKey(board, $<HTMLInputElement>(this.root, selector).value.trim().toLowerCase());
      try { this.placeBreadboardJumper(key("[data-hole-id]"), key("[data-hole-end]")); }
      catch (error) { this.assemblyMessage(t((error as Error).message)); }
    };
    $(this.root, "[data-act=arrange]").onclick = () => {
      try { const selected = new Set(this.selectedParts); if (this.selected) selected.add(this.selected); const doc = autoArrange(this.doc, this.assemblyBoard(), selected, this.definitions); this.snapshot(); this.doc = doc; this.changed(); this.assemblyMessage(t("Assembly arranged")); }
      catch (error) { this.assemblyMessage(t((error as Error).message)); }
    };
    $(this.root, "[data-act=rails]").onclick = () => {
      try { const mode = $<HTMLSelectElement>(this.root, "[data-rail-mode]").value === "split" ? "split" : "top-bottom", doc = connectRails(this.doc, this.assemblyBoard(), mode, this.definitions); if (JSON.stringify(doc) === JSON.stringify(this.doc)) { this.assemblyMessage(t("Rails already connected or no matching rails")); return; } this.snapshot(); this.doc = doc; this.changed(); this.assemblyMessage(t("Rails connected")); }
      catch (error) { this.assemblyMessage(t((error as Error).message)); }
    };
    this.root.querySelector("[data-checks]")?.addEventListener("toggle", () => this.showAssemblyChecks());
    $<HTMLInputElement>(this.root, "[data-crossings]").onchange = e => { this.showCrossings = (e.target as HTMLInputElement).checked; this.render(); this.simulate(); };
    $(this.root, "[data-act=tidy]").onclick = () => {
      const selected = new Set(this.doc.wires.filter(w => this.selectedWires.has(w.id) || w.id === this.selected).map(w => w.id));
      const targets = this.doc.wires.filter(w => w.style !== "breadboard" && (!selected.size || selected.has(w.id))); if (!targets.length) return;
      this.snapshot(); const tidied = new Map(tidyWires(targets, this.wireEndpoints()).map(w => [w.id, w]));
      this.doc.wires = this.doc.wires.map(w => tidied.get(w.id) ?? w); this.changed();
    };
    $(this.root, "[data-act=ribbons]").onclick = () => {
      const selected = new Set(this.doc.wires.filter(w => this.selectedWires.has(w.id) || w.id === this.selected).map(w => w.id));
      const targets = this.doc.wires.filter(w => w.style !== "breadboard" && (!selected.size || selected.has(w.id))); if (!targets.length) return;
      try {
        const routed = new Map(ribbonWires(targets, this.wireEndpoints(), this.routeObstacles(), key => splitKey(key)[0]).map(w => [w.id, w]));
        this.snapshot(); this.doc.wires = this.doc.wires.map(w => routed.get(w.id) ?? w); this.changed();
      } catch (error) { this.assemblyMessage(t((error as Error).message)); }
    };
    $(this.root, "[data-act=net-colours]").onclick = () => {
      if (!this.doc.wires.length || !this.nets) return;
      const colours = coloursByNet(this.doc, this.nets); this.snapshot();
      for (const w of this.doc.wires) if (w.style !== "breadboard") w.color = colours.get(w.id); this.changed();
    };
    $<HTMLSelectElement>(this.root, "[data-alloy]").onchange = (e) => { this.alloy = (e.target as HTMLSelectElement).value as Alloy; storage.set("solder-alloy", this.alloy); };
    $<HTMLSelectElement>(this.root, "[data-tip]").onchange = (e) => { this.tipTemp = Number((e.target as HTMLSelectElement).value); storage.set("solder-tip", String(this.tipTemp)); };
    $(this.root, "[data-act=rotate]").onclick = () => this.rotateSelected();
    $(this.root, "[data-act=undo]").onclick = () => this.undoLast();
    $(this.root, "[data-act=clear]").onclick = () => { if (!confirm(t("Remove the whole circuit?"))) return; this.snapshot(); this.doc = emptyCircuit(); this.selected = null; this.changed(); this.refreshLibrary(); };
    canvas.addEventListener("dragover", (e) => { if (e.dataTransfer?.types.includes("text/x-siliconbench-part")) { e.preventDefault(); const type = this.draggingType; if (type) this.previewPlacement(type, ...this.grid(e)); } });
    canvas.addEventListener("drop", (e) => { const type = e.dataTransfer?.getData("text/x-siliconbench-part"); if (!type) return; e.preventDefault(); const [gx, gy] = this.grid(e); this.place(type, gx, gy); });
    }

    const pointers = new Map<number, [number, number]>();
    let boardPress: { part: string; ref: string } | null = null;
    const releaseBoardButton = () => {
      if (!boardPress) return;
      this.heldBoardButtons.get(boardPress.part)?.delete(boardPress.ref);
      boardPress = null;
      this.rebuild();
    };
    let encoderDrag: { id: string; x: number; steps: number; phase: number; snap: string } | null = null;
    let bendDrag: { id: string; index: number | null; insertAt: number; x: number; y: number; snap: string; moved: boolean } | null = null;
    let drag: { id: string; dx: number; dy: number; moved: boolean; snap: string; group?: { base: CircuitDoc; ids: Set<string>; at: string } } | null = null, pan: { x: number; y: number; vx: number; vy: number } | null = null, pinch: { d: number; k: number } | null = null;
    let pendingTouch: PointerEvent | null = null;
    const act = (e: PointerEvent) => {
      this.bench.interact();
      const [gx, gy] = this.grid(e);
      const target = e.target as Element;
      if (this.bench.viewer) {
        const p = this.doc.parts.find(p => p.id === target.closest<SVGElement>("[data-part]")?.dataset.part);
        const d = p && this.def(p);
        if (!p || !d || !(d.role === "button" || d.role === "switch" || d.contacts && d.contacts !== "shunt" || target.closest("[data-board-button]"))) {
          pan = { x: e.clientX, y: e.clientY, vx: this.view.x, vy: this.view.y };
          canvas.setPointerCapture(e.pointerId); return;
        }
      }
      if (this.tool === "probe") {
        const pin = this.pinAt(gx, gy), id = target.closest<SVGElement>("[data-wire]")?.dataset.wire;
        const key = pin?.key ?? this.doc.wires.find(w => w.id === id)?.a;
        if (key) this.instruments?.select(key);
        return;
      }
      if (this.placing) { this.place(this.placing, gx, gy); this.placing = null; this.root.querySelectorAll(".cv-active").forEach((x) => x.classList.remove("cv-active")); return; }
      if (this.tool === "delete") { this.remove(target); return; }
      if (this.tool === "wire") {
        const rigid = this.wireStyle === "breadboard";
        const hole = rigid ? snapHole(this.assembly ?? assemblyIndex(this.doc, this.definitions), gx, gy, false) : undefined;
        const pin = rigid ? this.pins.find(p => p.key === hole?.key) : this.pinAt(gx, gy);
        if (rigid && pin && this.assembly?.occupied.has(pin.key)) { this.assemblyMessage(t("Occupied hole")); return; }
        if (!pin) { this.wireFrom = null; this.overlay.innerHTML = ""; return; }
        if (!this.wireFrom) { this.wireFrom = pin; return; }
        if (pin.key !== this.wireFrom.key && validEndpoint(this.doc, this.wireFrom.key, this.definitions) && validEndpoint(this.doc, pin.key, this.definitions)) {
          if (this.doc.wires.length >= CIRCUIT_LIMITS.wires) { alert(t("Circuit exceeds document limits")); return; }
          const a = this.wireFrom.key;
          try {
            if (rigid) this.placeBreadboardJumper(a, pin.key);
            else { const wire = { id: nextId(this.doc, "w"), a, b: pin.key, color: this.wireColor, style: this.wireStyle }; this.snapshot(); this.doc.wires.push(wire); this.changed(); this.assemblyMessage(""); }
          } catch (error) { this.assemblyMessage(t((error as Error).message)); }
        }
        this.wireFrom = null; this.overlay.innerHTML = "";
        return;
      }
      if (this.tool === "solder") {
        const hole = this.pinAt(gx, gy, true);
        if (hole?.host && this.def(this.doc.parts.find((p) => p.id === splitKey(hole.key)[0])!)?.solder) { canvas.setPointerCapture(e.pointerId); this.solderStart(hole); }
        return;
      }
      const partEl = target.closest<SVGElement>("[data-part]"), wireEl = target.closest<SVGElement>("[data-wire]");
      if (partEl) {
        const p = this.doc.parts.find((q) => q.id === partEl.dataset.part)!;
        this.selectedWires.clear();
        if (e.shiftKey) {
          if (this.selected && this.doc.parts.some(q => q.id === this.selected)) this.selectedParts.add(this.selected);
          if (this.selectedParts.has(p.id)) this.selectedParts.delete(p.id); else this.selectedParts.add(p.id);
          this.selected = this.selectedParts.has(p.id) ? p.id : [...this.selectedParts].at(-1) ?? null;
          this.render(); this.simulate(); return;
        }
        const d = this.def(p)!, control = target.closest<SVGElement>("[data-contact],[data-encoder]");
        const onboard = target.closest<SVGElement>("[data-board-button]");
        // A press on a selected part may start a group drag; the release without movement narrows the selection.
        const ids = this.group(), grouped = ids.size > 1 && ids.has(p.id) && !control && !onboard;
        if (!grouped) this.selectedParts.clear();
        this.selectedParts.add(p.id);
        this.selected = p.id;
        if (onboard?.dataset.boardButton) {
          const ref = onboard.dataset.boardButton;
          if (!this.heldBoardButtons.has(p.id)) this.heldBoardButtons.set(p.id, new Set());
          this.heldBoardButtons.get(p.id)!.add(ref);
          boardPress = { part: p.id, ref };
          canvas.setPointerCapture(e.pointerId); this.rebuild(); return;
        }
        if (d.contacts === "encoder" && control?.dataset.encoder === "dial") {
          encoderDrag = { id: p.id, x: e.clientX, steps: 0, phase: Number(p.props?.phase ?? 0), snap: JSON.stringify(this.doc) }; canvas.setPointerCapture(e.pointerId); return;
        }
        if (control && d.contacts) {
          this.snapshot(); const props = p.props ??= {}, index = Number(control.dataset.contact);
          if (d.contacts === "dip") { const bits = (props.switches ?? "0".repeat(d.pins.length / 2)).split(""); bits[index] = bits[index] === "1" ? "0" : "1"; props.switches = bits.join(""); }
          if (d.contacts === "keypad") props.key = props.key === String(index + 1) ? "released" : String(index + 1);
          if (d.contacts === "encoder") { if (control.dataset.encoder === "push") props.push = props.push === "pressed" ? "released" : "pressed"; else props.phase = String((Number(props.phase ?? 0) + (control.dataset.encoder === "back" ? 3 : 1)) % 4); }
          this.changed(); return;
        }
        drag = { id: p.id, dx: gx - p.x, dy: gy - p.y, moved: false, snap: JSON.stringify(this.doc) };
        if (grouped) drag.group = { base: JSON.parse(drag.snap) as CircuitDoc, ids, at: "0,0" };
        this.seatingIndex = assemblyIndex(this.doc, this.definitions, new Set([p.id]));
        canvas.setPointerCapture(e.pointerId);
        const role = this.def(p)?.role;
        if (role === "button") { clearTimeout(this.touchReleases.get(p.id)); this.touchReleases.delete(p.id); p.pressed = true; this.rebuild(); }
        else { this.render(); this.simulate(); }
        return;
      }
      const wireId = wireEl?.dataset.wire;
      if (wireId || !e.shiftKey) this.selectedParts.clear();
      if (wireId && e.shiftKey) {
        if (this.selected && this.doc.wires.some(w => w.id === this.selected)) this.selectedWires.add(this.selected);
        if (this.selectedWires.has(wireId)) this.selectedWires.delete(wireId); else this.selectedWires.add(wireId);
        this.selected = this.selectedWires.has(wireId) ? wireId : [...this.selectedWires].at(-1) ?? null;
        this.render(); this.simulate(); return;
      }
      if (wireId && this.doc.wires.find(w => w.id === wireId)?.style !== "breadboard" && (wireId === this.selected || this.selectedWires.has(wireId))) {
        const handle = target.closest<SVGElement>("[data-bend]"), g = this.wireGeometryCache.find(g => g.wire.id === wireId);
        let insertAt = 0, distance = Infinity;
        if (g) for (let i = 1; i < g.points.length; i++) {
          const a = g.points[i - 1], b = g.points[i], dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((gx - a[0]) * dx + (gy - a[1]) * dy) / (dx * dx + dy * dy))), d = Math.hypot(gx - a[0] - dx * t, gy - a[1] - dy * t);
          if (d < distance) { distance = d; insertAt = g.insertAt[i - 1]; }
        }
        bendDrag = { id: wireId, index: handle ? Number(handle.dataset.bend) : null, insertAt, x: e.clientX, y: e.clientY, snap: JSON.stringify(this.doc), moved: false };
        if (handle) handle.setPointerCapture(e.pointerId); else canvas.setPointerCapture(e.pointerId); return;
      }
      this.selectedWires.clear();
      this.selected = wireId ?? null;
      this.render(); this.simulate();
      pan = { x: e.clientX, y: e.clientY, vx: this.view.x, vy: this.view.y };
      canvas.setPointerCapture(e.pointerId);
    };
    canvas.addEventListener("pointerdown", (e) => {
      canvas.focus({ preventScroll: true });
      pointers.set(e.pointerId, [e.clientX, e.clientY]);
      if (pointers.size >= 2) { pendingTouch = null; const [a, b] = [...pointers.values()]; pinch = { d: Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])), k: this.view.k }; cancel(); return; }
      if (e.pointerType === "touch") {
        pendingTouch = e; canvas.setPointerCapture(e.pointerId); pan = { x: e.clientX, y: e.clientY, vx: this.view.x, vy: this.view.y };
        // Commit joints only on single-touch release.
        const touchedWire = (e.target as Element).closest<SVGElement>("[data-wire]")?.dataset.wire;
        if (!this.placing && (this.tool === "solder" || this.tool === "select" && touchedWire && (touchedWire === this.selected || this.selectedWires.has(touchedWire)))) { pendingTouch = null; pan = null; act(e); }
        return;
      }
      act(e);
    });
    canvas.addEventListener("pointermove", (e) => {
      if (encoderDrag) {
        const steps = Math.trunc((e.clientX - encoderDrag.x) / 12), p = this.doc.parts.find(p => p.id === encoderDrag!.id);
        if (p && steps !== encoderDrag.steps) {
          const direction = steps > encoderDrag.steps ? 1 : -1;
          while (encoderDrag.steps !== steps) { encoderDrag.steps += direction; (p.props ??= {}).phase = String(((encoderDrag.phase + encoderDrag.steps) % 4 + 4) % 4); this.rebuild(); }
        }
        return;
      }
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, [e.clientX, e.clientY]);
      if (pinch && pointers.size === 2) { const [a, b] = [...pointers.values()]; this.zoomAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (pinch.k * Math.hypot(a[0] - b[0], a[1] - b[1])) / pinch.d / this.view.k); return; }
      if (pendingTouch) {
        if (Math.hypot(e.clientX - pendingTouch.clientX, e.clientY - pendingTouch.clientY) <= 8) return;
        const start = pendingTouch; pendingTouch = null;
        if (!this.placing && this.tool === "select" && (start.target as Element).closest("[data-part]")) { pan = null; act(start); }
      }
      const [gx, gy] = this.grid(e);
      if (bendDrag) {
        if (!bendDrag.moved && Math.hypot(e.clientX - bendDrag.x, e.clientY - bendDrag.y) < 3) return;
        const w = this.doc.wires.find(w => w.id === bendDrag!.id); if (!w) return;
        const point: Point = [Math.max(CIRCUIT_LIMITS.min, Math.min(CIRCUIT_LIMITS.max, Math.round(gx))), Math.max(CIRCUIT_LIMITS.min, Math.min(CIRCUIT_LIMITS.max, Math.round(gy)))];
        if (bendDrag.index === null) {
          if ((w.route?.length ?? 0) >= WIRE_ROUTE_LIMIT) return;
          bendDrag.index = bendDrag.insertAt; (w.route ??= []).splice(bendDrag.index, 0, point);
          const node = this.world.querySelector(`[data-wire="${CSS.escape(w.id)}"]`);
          node?.querySelectorAll("[data-bend]").forEach(n => n.remove());
          (w.route ?? []).forEach((p, i) => { if (node) svg("circle", { class: "cv-wire-bend", "data-bend": i, cx: p[0] * G, cy: p[1] * G, r: 4 }, node); });
        } else w.route![bendDrag.index] = point;
        bendDrag.moved = true; this.previewWire(w.id); return;
      }
      if (drag) {
        if (this.bench.viewer) return;
        const p = this.doc.parts.find((q) => q.id === drag!.id);
        if (!p) { cancel(); return; }
        const [sx, sy] = snapOrigin(this.def(p)!, gx - drag.dx, gy - drag.dy, p.rot);
        if (drag.group) {
          const { base, ids, at } = drag.group, start = base.parts.find(q => q.id === p.id)!, dx = sx - start.x, dy = sy - start.y;
          if (at === `${dx},${dy}`) return;
          drag.group.at = `${dx},${dy}`; drag.moved = true;
          if (p.pressed) p.pressed = false;
          this.moveGroup(base, ids, dx, dy); this.queueMovement(p.id);
          return;
        }
        this.seatingIndex ??= assemblyIndex(this.doc, this.definitions, new Set([p.id]));
        const seat = previewSeating(this.seatingIndex, this.def(p)!, { ...p, x: sx, y: sy });
        this.drawSeating(seat);
        const { x: nx, y: ny } = seat.part;
        if (nx !== p.x || ny !== p.y) { if (this.def(p)?.role === "button" && p.pressed) p.pressed = false; releaseLegacySeating(this.doc, p.id); p.x = nx; p.y = ny; drag.moved = true; this.queueMovement(p.id); }
        return;
      }
      if (pan) { this.userView = true; this.view.x = pan.vx + e.clientX - pan.x; this.view.y = pan.vy + e.clientY - pan.y; this.applyView(); return; }
      if (this.solderHold) return;
      const pin = this.pinAt(gx, gy, this.tool === "solder");
      const hole = this.assembly && snapHole(this.assembly, gx, gy, false, .45);
      this.showTip(e, hole ? this.holeDescription(hole.key) : pin?.label ?? null);
      if (this.placing) this.previewPlacement(this.placing, gx, gy);
      this.highlightNet(pin?.key ?? null);
      if (this.tool === "wire" && this.wireFrom) {
        this.overlay.querySelectorAll(".cv-rubber").forEach((x) => x.remove());
        svg("line", { x1: this.wireFrom.x * G, y1: this.wireFrom.y * G, x2: (pin?.x ?? gx) * G, y2: (pin?.y ?? gy) * G, class: "cv-rubber", stroke: this.wireColor }, this.overlay);
      }
    });
    const cancel = () => {
      if (bendDrag) { const gesture = bendDrag; bendDrag = null; if (gesture.moved) { this.recordUndo(gesture.snap); this.changed(); } }
      releaseBoardButton();
      if (encoderDrag) { this.recordUndo(encoderDrag.snap); encoderDrag = null; this.persist(); }
      if (this.solderHold) { cancelAnimationFrame(this.solderHold.raf); this.solderHold = null; this.overlay.innerHTML = ""; $(this.root, "[data-thermo]").hidden = true; }
      if (drag) {
        if (this.seatingPreview && !this.seatingPreview.valid) { this.doc = JSON.parse(drag.snap) as CircuitDoc; drag.moved = false; }
        const p = this.doc.parts.find((q) => q.id === drag!.id);
        if (p?.pressed) p.pressed = false;
        if (drag.moved) { this.recordUndo(drag.snap); this.persist(); }
        drag = null;
        this.clearSeating();
        this.rebuild();
      }
      pan = null;
    };
    this.cancelGesture = () => { pendingTouch = null; cancel(); };
    const up = (e: PointerEvent) => {
      if (bendDrag) { const gesture = bendDrag; bendDrag = null; if (gesture.moved) { this.recordUndo(gesture.snap); this.changed(); } }
      if (encoderDrag) {
        const p = this.doc.parts.find(p => p.id === encoderDrag!.id);
        if (p && encoderDrag.steps === 0) (p.props ??= {}).phase = String((encoderDrag.phase + 1) % 4);
        this.recordUndo(encoderDrag.snap); encoderDrag = null; this.changed();
      }
      if (pendingTouch?.pointerId === e.pointerId && !pinch) {
        const tap = pendingTouch; pendingTouch = null; pan = null; act(tap);
        const press = boardPress;
        if (press) {
          boardPress = null;
          const key = `${press.part}#${press.ref}`;
          clearTimeout(this.touchReleases.get(key));
          this.touchReleases.set(key, setTimeout(() => { this.touchReleases.delete(key); this.heldBoardButtons.get(press.part)?.delete(press.ref); this.rebuild(); }, 100));
        }
      }
      releaseBoardButton();
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      if (this.solderHold) { this.solderEnd(); return; }
      if (drag) {
        if (this.seatingPreview && !this.seatingPreview.valid) { this.doc = JSON.parse(drag.snap) as CircuitDoc; drag.moved = false; }
        const p = this.doc.parts.find((q) => q.id === drag!.id);
        const role = p && this.def(p)?.role;
        if (p && role === "button") {
          if (e.pointerType === "touch") this.touchReleases.set(p.id, setTimeout(() => {
            this.touchReleases.delete(p.id);
            const current = this.doc.parts.find(q => q.id === p.id);
            if (current) { current.pressed = false; this.rebuild(); }
          }, 100));
          else p.pressed = false;
        }
        if (p && role === "switch" && !drag.moved) { p.pos = p.pos === 1 ? 0 : 1; }
        if (p && this.def(p)?.contacts === "shunt" && !drag.moved) { const props = p.props ??= {}, options = this.def(p)!.props!.shunt.options!; props.shunt = options[(options.indexOf(props.shunt ?? "1-2") + 1) % options.length]; }
        if (drag.group && !drag.moved) this.selectedParts = new Set([drag.id]);
        if (drag.moved || role === "switch" || p && this.def(p)?.contacts === "shunt") { this.recordUndo(drag.snap); this.persist(); }
        drag = null;
        this.clearSeating();
        this.rebuild();
      }
      pan = null;
    };
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("dblclick", e => {
      if (this.bench.viewer) return;
      const target = e.target as Element, handle = target.closest<SVGElement>("[data-bend]"), id = target.closest<SVGElement>("[data-wire]")?.dataset.wire;
      const w = this.doc.wires.find(w => w.id === id);
      if (this.tool !== "select" || !handle || !w?.route) return;
      e.preventDefault(); this.snapshot(); w.route.splice(Number(handle.dataset.bend), 1); this.changed();
    });
    canvas.addEventListener("pointercancel", (e) => { pendingTouch = null; pointers.delete(e.pointerId); if (pointers.size < 2) pinch = null; cancel(); });
    canvas.addEventListener("pointerleave", () => { $(this.root, ".cv-tip").hidden = true; this.highlightNet(null); });
    canvas.addEventListener("wheel", (e) => { e.preventDefault(); this.zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
    canvas.addEventListener("keydown", (e) => {
      const k = e.key.toLowerCase();
      const target = e.target as Element, partId = target.closest<SVGElement>("[data-part]")?.dataset.part;
      if (target === canvas && !partId && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const delta = { arrowleft: [32, 0], arrowright: [-32, 0], arrowup: [0, 32], arrowdown: [0, -32] }[k];
        if (delta) {
          this.userView = true;
          this.view.x += delta[0]; this.view.y += delta[1];
          this.applyView();
        } else if (k === "0") {
          this.userView = false;
          this.fit();
        } else if (k === "+" || k === "=" || k === "-") {
          const box = this.svgEl.getBoundingClientRect();
          this.zoomAt(box.left + box.width / 2, box.top + box.height / 2, k === "-" ? .8 : 1.25);
        }
        if (delta || ["0", "+", "=", "-"].includes(k)) { e.preventDefault(); e.stopPropagation(); return; }
      }
      if (this.bench.viewer) return;
      e.stopPropagation();
      const handle = target.closest<SVGElement>("[data-bend]"), id = target.closest<SVGElement>("[data-wire]")?.dataset.wire;
      const part = this.doc.parts.find(p => p.id === partId);
      if (part && !e.ctrlKey && !e.metaKey && !e.altKey && ["enter", " ", "arrowleft", "arrowright", "arrowup", "arrowdown"].includes(k)) {
        e.preventDefault();
        if (k === "enter" || k === " ") {
          if (!e.shiftKey) this.selectedParts.clear();
          if (e.shiftKey && this.selectedParts.has(part.id)) this.selectedParts.delete(part.id); else this.selectedParts.add(part.id);
          this.selected = this.selectedParts.has(part.id) ? part.id : [...this.selectedParts].at(-1) ?? null;
        } else if (this.group().size > 1 && this.group().has(part.id)) {
          if (!this.nudgeGroup(k === "arrowleft" ? -1 : k === "arrowright" ? 1 : 0, k === "arrowup" ? -1 : k === "arrowdown" ? 1 : 0)) return;
        } else {
          const candidate = { ...part, x: part.x + (k === "arrowleft" ? -1 : k === "arrowright" ? 1 : 0), y: part.y + (k === "arrowup" ? -1 : k === "arrowdown" ? 1 : 0) };
          const seat = previewSeating(assemblyIndex(this.doc, this.definitions, new Set([part.id])), this.def(part)!, candidate);
          if (!seat.valid) { this.assemblyMessage(seat.problems.map(p => t(p)).join(" · ")); return; }
          this.snapshot(); Object.assign(part, seat.part); releaseLegacySeating(this.doc, part.id); this.changed();
        }
        this.render(); this.simulate(); this.world.querySelector<SVGElement>(`[data-part="${CSS.escape(part.id)}"]`)?.focus(); return;
      }
      const w = this.doc.wires.find(w => w.id === id);
      if (w && !handle && !e.ctrlKey && !e.metaKey && !e.altKey && (k === "delete" || k === "backspace")) { e.preventDefault(); this.remove(target.closest("[data-wire]")); return; }
      if (w && (k === "enter" || k === " ")) { e.preventDefault(); if (!e.shiftKey) this.selectedWires.clear(); this.selectedWires.add(w.id); this.selected = w.id; this.render(); this.simulate(); this.world.querySelector<SVGElement>(`[data-wire="${CSS.escape(w.id)}"]`)?.focus(); return; }
      if (w?.route && handle && !e.ctrlKey && !e.metaKey && !e.altKey && ["arrowleft", "arrowright", "arrowup", "arrowdown", "delete", "backspace"].includes(k)) {
        e.preventDefault(); const i = Number(handle.dataset.bend); this.snapshot();
        if (k === "delete" || k === "backspace") w.route.splice(i, 1);
        else { const axis = k === "arrowleft" || k === "arrowright" ? 0 : 1, delta = k === "arrowleft" || k === "arrowup" ? -1 : 1; w.route[i][axis] = Math.max(CIRCUIT_LIMITS.min, Math.min(CIRCUIT_LIMITS.max, Math.round(w.route[i][axis]) + delta)); }
        this.changed(); this.world.querySelector<SVGElement>(`[data-wire="${CSS.escape(w.id)}"] [data-bend="${i}"]`)?.focus(); return;
      }
      if ((e.ctrlKey || e.metaKey) && (k === "z" || k === "y")) { e.preventDefault(); if (e.shiftKey || k === "y") this.redoLast(); else this.undoLast(); return; }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        if (k === "c" && this.copySelection() || k === "v" && this.clipboard || k === "d" && this.group().size) e.preventDefault(); else return;
        if (k === "v") this.paste(this.clipboard); else if (k === "d") this.duplicateSelection();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (k === "enter" && this.placing) { const r = this.svgEl.getBoundingClientRect(), [x, y] = this.grid({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }); this.place(this.placing, x, y); this.placing = null; }
      else if (k === "escape") { this.setTool(this.tool); this.selected = null; this.selectedParts.clear(); this.selectedWires.clear(); this.render(); this.simulate(); }
      else if (k === "r") this.rotateSelected();
      else if (k === "delete" || k === "backspace") this.removeSelection();
      else if (k === "v") this.setTool("select");
      else if (k === "w") this.setTool("wire");
      else if (k === "s") this.setTool("solder");
      else if (k === "x") this.setTool("delete");
      else if (k === "p") this.setTool("probe");
      else return;
      e.preventDefault();
    });
    const frame = $(this.root, ".cv");
    this.resizeObserver = new ResizeObserver(entries => {
      if (this.disposed) return;
      if (entries.some(entry => entry.target === frame)) this.setDrawerMode(frame.clientWidth);
      if (!entries.some(entry => entry.target === canvas)) return;
      const next = { width: canvas.clientWidth, height: canvas.clientHeight };
      if (!next.width || !next.height) return;
      if (this.savedCamera) {
        const saved = this.savedCamera, k = Math.min(8, adaptedScale(saved, next));
        this.view = { k, x: next.width / 2 - saved.x * k, y: next.height / 2 - saved.y * k };
        this.savedCamera = undefined;
        this.applyView();
      } else if (!this.userView) { this.fitted = true; this.fit(); }
      else { this.view = recenterCamera(this.view, this.viewport, next); this.applyView(); }
      this.viewport = next;
      if (this.inspectorReveal || this.compactDrawers && !$(this.root, ".cv-inspector").hidden) {
        this.revealSelected(next); this.applyView(); this.inspectorReveal = false;
      }
    });
    this.resizeObserver.observe(frame);
    this.resizeObserver.observe(canvas);
  }

  private fitted = false;
  private userView = false;
  private compactDrawers?: boolean;

  private setDrawerMode(width: number) {
    if (!width) return;
    const compact = width < 1100;
    if (compact === this.compactDrawers) return;
    this.compactDrawers = compact;
    const frame = $(this.root, ".cv");
    frame.classList.toggle("cv-compact", compact);
    for (const name of ["library", "inspector"]) {
      const button = frame.querySelector<HTMLElement>(`[data-open-drawer="${name}"]`);
      const panel = frame.querySelector<HTMLElement>(`[data-drawer="${name}"]`);
      if (!panel || !button) continue;
      panel.hidden = compact;
      button.setAttribute("aria-expanded", String(!panel.hidden));
    }
  }

  private wireDrawers(canvas: HTMLElement) {
    const buttons = [...this.root.querySelectorAll<HTMLButtonElement>("[data-open-drawer]")];
    if (!buttons.length) return;
    const sidebar = (name: string) => name === "library" || name === "inspector";
    const panelFor = (button: HTMLButtonElement) => $(this.root, `[data-drawer="${button.dataset.openDrawer}"]`);
    const set = (button: HTMLButtonElement, open: boolean) => {
      panelFor(button).hidden = !open;
      button.setAttribute("aria-expanded", String(open));
    };
    const isOverlay = (button: HTMLButtonElement) => button.dataset.openDrawer === "library" && this.compactDrawers || !sidebar(button.dataset.openDrawer!);
    const close = (target: Node | null) => {
      for (const button of buttons) {
        const panel = panelFor(button);
        if (panel.hidden || !isOverlay(button) || target && (panel.contains(target) || button.contains(target))) continue;
        set(button, false);
        if (!target || panel.contains(document.activeElement)) button.focus();
      }
    };
    for (const button of buttons) button.onclick = () => {
      const open = Boolean(panelFor(button).hidden);
      close(button);
      set(button, open);
      this.inspectorReveal = open && button.dataset.openDrawer === "inspector";
      if (open && isOverlay(button)) {
        const panel = panelFor(button);
        panel.tabIndex = -1;
        panel.focus();
      }
    };
    this.root.addEventListener("pointerdown", event => close(event.target as Node));
    this.root.addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      if (buttons.some(button => !panelFor(button).hidden && isOverlay(button))) close(null);
      const inspector = buttons.find(button => button.dataset.openDrawer === "inspector");
      if (inspector && this.compactDrawers && panelFor(inspector).contains(event.target as Node)) {
        set(inspector, false);
        inspector.focus();
      }
    });
    const tabs = [...this.root.querySelectorAll<HTMLButtonElement>("[data-inspector-tab]")];
    tabs.forEach((tab, i) => {
      tab.onclick = () => {
        for (const button of tabs) {
          button.setAttribute("aria-selected", String(button === tab));
          button.tabIndex = button === tab ? 0 : -1;
          $(this.root, `[data-sheet="${button.dataset.inspectorTab}"]`).hidden = button !== tab;
        }
      };
      tab.onkeydown = event => {
        const next = { ArrowLeft: (i + tabs.length - 1) % tabs.length, ArrowRight: (i + 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        tabs[next].click();
        tabs[next].focus();
      };
    });
    if (this.compactDrawers === undefined) this.setDrawerMode(canvas.closest<HTMLElement>(".cv")!.clientWidth);
  }

  private zoomAt(cx: number, cy: number, f: number) {
    const r = this.svgEl.getBoundingClientRect();
    this.userView = true;
    const k = zoomScale(this.view.k, f, this.fitScale), q = k / this.view.k;
    const px = cx - r.left, py = cy - r.top;
    this.view = { k, x: px - (px - this.view.x) * q, y: py - (py - this.view.y) * q };
    this.applyView();
  }

  private undoLast() {
    this.cancelGesture(); this.wireFrom = null; this.overlay.innerHTML = "";
    const s = this.undo.pop();
    if (!s) return;
    pushHistory(this.redo ??= [], JSON.stringify(this.doc));
    const restored = JSON.parse(s) as CircuitDoc;
    this.doc = readCircuit({ ...restored, damage: { ...restored.damage, ...this.doc.damage } }, this.extra);
    if (this.mounted) this.refreshLibrary();
    this.changed();
  }

  private redoLast() {
    this.cancelGesture(); this.wireFrom = null; this.overlay.innerHTML = "";
    const s = this.redo?.pop(); if (!s) return;
    pushHistory(this.undo, JSON.stringify(this.doc));
    const restored = JSON.parse(s) as CircuitDoc;
    this.doc = readCircuit({ ...restored, damage: { ...restored.damage, ...this.doc.damage } }, this.extra);
    if (this.mounted) this.refreshLibrary(); this.changed();
  }

  load(raw: unknown) { if (this.bench?.viewer) return; this.snapshot(); this.migrationWarning = ""; this.doc = readCircuit(raw, this.definitions, warning => { this.migrationWarning = warning; }); this.animatedFailures = new Set(Object.keys(this.doc.damage ?? {})); this.selected = null; this.changed(); if (this.mounted) this.refreshLibrary(); }

  artwork(): string { return circuitArtwork(this.svgEl, t("Circuit")); }

  frameChanged() { this.simulate(false); }

  resumeAfterTest() { this.sent = {}; this.simulate(); }

  shown() { this.mountEditor(); if (!this.fitted && !this.userView) { this.fitted = true; requestAnimationFrame(() => { if (!this.userView) this.fit(); }); } this.simulate(); }

  private closeDevices() {
    this.uploadGeneration.clear();
    this.remote?.close();
    this.remote = null;
    for (const link of this.esp.values()) link.stop();
    this.esp.clear();
    this.remoteMcus.clear();
  }

  private closeGestures() {
    this.cancelGesture();
    if (this.solderHold) cancelAnimationFrame(this.solderHold.raf);
    this.solderHold = null;
    if (this.movementFrame) cancelAnimationFrame(this.movementFrame);
    this.movementFrame = 0;
    this.touchReleases.forEach(clearTimeout);
    this.touchReleases.clear();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.importedEvents.abort();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.closeGestures();
    this.closeDevices();
    this.instruments?.dispose();
    if (Object.keys(this.sent).length) this.bench.host?.send({ type: "external", levels: Object.fromEntries(Object.keys(this.sent).map(k => [k, null])) });
    this.sent = {};
  }
}
