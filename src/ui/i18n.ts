import { storage } from "./dom.ts";

export type Lang = "en" | "pt";

const PT: Record<string, string> = {
  "Run": "Executar", "Pause": "Pausar", "Power cycle": "Religar", "Power": "Energia", "Speed": "Velocidade", "Magnifier": "Lupa", "Real size": "Tamanho real",
  "Layout": "Layout", "Reset layout": "Layout padrão e tamanhos iguais", "1 pane": "1 painel", "2 side by side": "2 lado a lado", "2 stacked": "2 empilhados", "3 panes": "3 painéis", "4 panes": "4 painéis",
  "Running": "Executando", "Paused": "Pausado", "Off": "Desligada", "of real time": "do tempo real",
  "Top": "Frente", "Bottom": "Verso", "3D": "3D", "Wiring": "Ligações", "Components": "Componentes", "Electronics": "Eletrônica", "Logic analyser": "Analisador lógico", "Layers": "Camadas",
  "Project": "Projeto", "Top-level ports": "Portas do topo", "Warnings": "Avisos", "Top entity": "Topo", "Board": "Placa", "Simulated clock": "Clock simulado", "Netlist": "Netlist", "Constraint pins": "Pinos nas restrições", "Engine": "Motor",
  "registers": "registros", "signals": "sinais", "Web Worker": "Web Worker", "main thread": "thread principal",
  "Window": "Janela", "Freeze": "Congelar", "Resume": "Continuar", "Clear": "Limpar", "Port": "Porta", "Dir.": "Dir.", "Width": "Largura", "Value": "Valor", "Transitions": "Transições",
  "Sampled every clock cycle while this view is open.": "Amostrado a cada ciclo de clock enquanto esta vista está aberta.",
  "Main components and connectors": "Componentes principais e conectores", "Passive and support parts": "Componentes passivos e de apoio", "Silkscreen": "Serigrafia",
  "Nets with live logic levels": "Redes com o nível lógico simulado", "Highlight parts used by the project": "Realçar os componentes usados pelo projeto", "Acrylic cover (3D)": "Tampa de acrílico (3D)",
  "Board components": "Componentes da placa", "All": "Todos", "Main": "Principais", "Passives": "Passivos", "Used by the project only": "Só os usados pelo projeto", "Search name, designator or type": "Buscar por nome, designação ou tipo",
  "Component": "Componente", "Type": "Tipo", "FPGA pins": "Pinos na FPGA", "Used": "Usados", "Docs": "Documentação", "datasheet": "datasheet", "bottom": "verso",
  "Datasheet": "Datasheet", "Drag to rotate": "Arraste para girar", "Click for the component card and datasheet.": "Clique para abrir a ficha e o datasheet.", "Move over a component.": "Passe sobre um componente.",
  "Printed circuit board": "Placa de circuito impresso", "Board bottom": "Verso da placa", "Close": "Fechar", "In the project": "No projeto",
  "No pin of this part is used by the project.": "Nenhum pino deste componente é usado pelo projeto.", "and {n} more": "e mais {n}",
  "Connections to the FPGA": "Ligações com a FPGA", "Click a block to list its pins.": "Clique num bloco para ver os pinos.", "pins": "pinos", "used": "usados",
  "Signal": "Sinal", "Pin": "Pino", "Standard": "Padrão", "Shared with": "Compartilha", "Project port": "Porta do projeto",
  "Front": "Frente", "Back": "Trás", "Right": "Direita", "Left": "Esquerda", "Iso": "Iso", "Acrylic": "Acrílico", "Loading 3D view": "Carregando a vista 3D",
  "The 3D library could not be loaded.": "Não foi possível carregar a biblioteca 3D.", "Drag to orbit · wheel to zoom · click switches and buttons": "Arraste para girar · roda para aproximar · clique nas chaves e botões",
  "Save project": "Salvar projeto", "Circuit": "Circuito",
  "Simulator": "Simulador", "Import": "Importar", "Help": "Ajuda", "Language": "Idioma", "Theme": "Tema", "Export": "Exportar", "Capture": "Captura",
  "System": "Sistema", "Light": "Claro", "Dark": "Escuro",
  "PNG image of the focused view": "Imagem PNG da vista em foco", "Board drawing (SVG)": "Desenho da placa (SVG)", "Component list (CSV)": "Lista de componentes (CSV)", "Pin table (CSV)": "Tabela de pinos (CSV)", "Workspace layout (JSON)": "Layout dos painéis (JSON)",
  "Save PNG": "Salvar PNG", "Record video": "Gravar vídeo", "Stop recording": "Parar gravação", "Exit": "Sair",
  "Open a project": "Abrir um projeto", "Simulate synthesised FPGA designs on a virtual board, cycle by cycle, in the browser.": "Simule projetos de FPGA sintetizados numa placa virtual, ciclo a ciclo, no navegador.",
  "Drop a project package here": "Solte um pacote de projeto aqui", "or click to choose a .sbproj project or .json package, or a netlist (.v) with its constraints (.qsf, .xdc, .pcf)": "ou clique para escolher um projeto .sbproj ou pacote .json, ou uma netlist (.v) com as restrições (.qsf, .xdc, .pcf)",
  "Clock (Hz)": "Clock (Hz)", "Top entity (optional)": "Entidade de topo (opcional)", "from the constraints": "das restrições",
  "Could not load the project:": "Não foi possível carregar o projeto:", "Choose the netlist and its constraints file together.": "Selecione a netlist e o arquivo de restrições juntos.",
  "Create a package": "Gerar um pacote", "Synthesise the VHDL sources with GHDL and package the netlist, pins and clock:": "Sintetize as fontes VHDL com o GHDL e empacote a netlist, os pinos e o clock:",
  "Boards": "Placas", "Importers": "Importadores", "ready": "pronto", "planned": "planejado", "Format": "Formato", "Status": "Estado",
  "Loading board": "Carregando a placa", "Starting simulation": "Iniciando a simulação",
  "How it works": "Como funciona", "Keyboard": "Teclado", "Run or pause": "Executar ou pausar", "Limits": "Limites",
  "Imported": "Importado", "Model loaded": "Modelo carregado", "meshes": "malhas", "nodes": "nós", "size": "tamanho", "footprints": "pegadas", "nets": "redes", "tracks": "trilhas",
  "Open the imported board": "Abrir a placa importada", "Choose a file to import": "Escolha um arquivo para importar",
  "Show": "Mostrar", "in the focused pane": "no painel em foco", "Maximise": "Maximizar", "Restore": "Restaurar", "Pane view": "Vista do painel", "Views": "Vistas", "Open the official schematic (PDF)": "Abrir o esquemático oficial (PDF)", "Official schematic": "Esquemático oficial", "local file, not uploaded": "arquivo local, não enviado",
  "Drag to orbit · pinch to zoom · tap switches and buttons": "Arraste para girar · pinça para aproximar · toque nas chaves e botões", "Open the counter example": "Abrir o exemplo do contador", "New page": "Nova página", "Edit": "Editar", "Page": "Página", "Title": "Título", "Add block": "Adicionar bloco", "Delete page": "Excluir página", "Restore original": "Restaurar original", "Blocks (JSON)": "Blocos (JSON)", "Run scenario": "Executar cenário", "{ok} of {n} checks passed": "{ok} de {n} verificações corretas", "Export documentation (JSON)": "Exportar documentação (JSON)", "Import documentation (JSON)": "Importar documentação (JSON)", "No documentation yet. Create a page and add text, live signals, controls or test scenarios.": "Ainda não há documentação. Crie uma página e adicione texto, sinais ao vivo, controles ou cenários de teste.", "Add PDF": "Adicionar PDF", "Add a PDF page from a file on this device": "Adicionar uma página com um PDF deste dispositivo", "Open in a new tab": "Abrir em nova aba", "PDF files larger than 20 MB are not embedded; link them with an https URL instead.": "PDFs maiores que 20 MB não são incorporados; use um link https.", "The PDF is shown but too large to keep in browser storage.": "O PDF é exibido, mas é grande demais para ficar salvo no navegador.", "Each net links a peripheral pin to its FPGA pin. Yellow is 1, blue is 0, dashed grey has no driver. Layers apply to the top, bottom and 3D views.": "Cada rede liga o pino de um periférico ao pino da FPGA. Amarelo é 1, azul é 0, cinza tracejado é sem sinal. As camadas valem para a frente, o verso e o 3D.", "Open your copy of the official schematic to view it here. It stays on this device.": "Abra a sua cópia do esquemático oficial para vê-la aqui. Ela fica neste dispositivo.", "The graphics driver reset the 3D view. It comes back on its own.": "O driver gráfico reiniciou a vista 3D. Ela volta sozinha.", "3D needs WebGL, which this browser has turned off. Turn on hardware acceleration and reload.": "O 3D precisa de WebGL, que está desligado neste navegador. Ative a aceleração de hardware e recarregue.", "The 3D view could not start.": "Não foi possível iniciar a vista 3D.", "Tests": "Testes", "Real time": "Tempo real", "Fast": "Rápido", "Run all": "Executar todos", "Stop": "Parar", "Stopped": "Interrompido", "Export tests (JSON)": "Exportar testes (JSON)", "Import tests (JSON)": "Importar testes (JSON)", "Each scenario powers the board off and on, then replays its inputs and checks the outputs.": "Cada cenário religa a placa, aplica as entradas e confere as saídas.", "This project has no tests. Import a tests.json or add tests to the project package.": "Este projeto não tem testes. Importe um tests.json ou inclua testes no pacote do projeto.", "This PDF could not be read.": "Não foi possível ler este PDF.", "Double-click for equal sizes": "Clique duas vezes para tamanhos iguais", "Copied": "Copiado", "This browser cannot record video.": "Este navegador não grava vídeo.", "Saved": "Salvo", "Recording": "Gravando"
};

let lang: Lang = storage.get("lang") === "pt" ? "pt" : "en";
if (typeof document !== "undefined") document.documentElement.lang = lang === "pt" ? "pt-BR" : "en";
const listeners: (() => void)[] = [];

const dictionaries: Record<Lang, Record<string, string>> = { en: {}, pt: PT };

export function addTranslations(target: Lang, entries: Record<string, string>) {
  Object.assign(dictionaries[target] ??= {}, entries);
}

export const t = (s: string, vars?: Record<string, string | number>) => {
  let r = dictionaries[lang]?.[s] ?? s;
  for (const k in vars ?? {}) r = r.replace(`{${k}}`, String(vars![k]));
  return r;
};
export const getLang = () => lang;
export function setLang(l: Lang) {
  lang = l;
  storage.set("lang", l);
  document.documentElement.lang = l === "pt" ? "pt-BR" : "en";
  listeners.forEach((f) => f());
}
export const onLang = (f: () => void) => { listeners.push(f); };
