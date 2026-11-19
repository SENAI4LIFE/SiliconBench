import { storage } from "./dom.ts";

export type Lang = "en" | "pt";

const PT: Record<string, string> = {
  "Export VCD": "Exportar VCD",
  "Import reference VCD": "Importar VCD de referência",
  "Remove reference": "Remover referência",
  "VCD files": "Arquivos VCD", "Navigation": "Navegação", "Cursors": "Cursores",
  "Trigger": "Disparo",
  "Condition": "Condição",
  "Rising edge": "Borda de subida",
  "Falling edge": "Borda de descida",
  "Equals value": "Igual ao valor",
  "Trigger value": "Valor de disparo",
  "Pre-trigger fraction": "Fração anterior ao disparo",
  "Arm trigger": "Armar disparo",
  "Disarm trigger": "Desarmar disparo",
  "Zoom in": "Aproximar",
  "Zoom out": "Afastar",
  "Pan left": "Deslocar à esquerda",
  "Pan right": "Deslocar à direita",
  "Fit traces": "Ajustar ondas",
  "Follow capture": "Acompanhar captura",
  "Selected cursor": "Cursor selecionado",
  "Cursor A (s)": "Cursor A (s)",
  "Cursor B (s)": "Cursor B (s)",
  "Cursor A": "Cursor A",
  "Cursor B": "Cursor B",
  "Reference": "Referência",
  "Reference A": "Referência A",
  "Reference B": "Referência B",
  "Comparison": "Comparação",
  "No reference": "Sem referência",
  "No overlap": "Sem sobreposição",
  "Mismatch": "Diferença",
  "Match": "Igual",
  "Reference for {signal}": "Referência de {signal}",
  "Δt: {time}": "Δt: {time}",
  "Logic analyser waveforms": "Formas de onda do analisador lógico",
  "Wheel to zoom; Shift+wheel or drag to pan; pinch to zoom. Drag vertically to scroll signals. Arrows pan; +/− zoom; Shift+arrows move the selected cursor; Home fits.": "Use a roda para ampliar; Shift+roda ou arraste para deslocar; faça pinça para ampliar. Arraste na vertical para rolar os sinais. Setas deslocam; +/− ampliam; Shift+setas movem o cursor selecionado; Home ajusta as ondas.",
  "Trigger fired": "Disparo detectado",
  "Trigger armed": "Disparo armado",
  "Trigger disarmed": "Disparo desarmado",
  "Capture frozen": "Captura congelada",
  "Trace buffer filled; uncertain earlier samples were discarded.": "O buffer de sinais encheu; amostras anteriores incertas foram descartadas.",
  "Could not export VCD.": "Não foi possível exportar o VCD.",
  "VCD files must be at most 20 MB.": "Arquivos VCD devem ter no máximo 20 MB.",
  "Reference loaded; dashed waveforms show the reference.": "Referência carregada; ondas tracejadas mostram a referência.",
  "Could not read VCD. Check its timescale and signal declarations.": "Não foi possível ler o VCD. Confira a escala de tempo e as declarações dos sinais.",
  "Reference removed": "Referência removida",
  "Enter a decimal, 0x hexadecimal or 0b binary value that fits the port width.": "Informe um valor decimal, hexadecimal com 0x ou binário com 0b que caiba na largura da porta.",
  "Probe": "Sonda",
  "Circuit instruments": "Instrumentos do circuito",
  "Logic probe / multimeter": "Sonda lógica / multímetro",
  "Probe pin": "Pino da sonda",
  "Click a pin or wire, or select a pin here.": "Clique em um pino ou fio, ou selecione um pino aqui.",
  "Choose a pin": "Escolha um pino",
  "Logic level": "Nível lógico", "Nominal voltage": "Tensão nominal",
  "Drivers": "Fontes do sinal",
  "High (1)": "Alto (1)", "Low (0)": "Baixo (0)", "not modelled": "não modelado",
  "Supply": "Alimentação", "Output": "Saída", "Pull-up": "Pull-up",
  "No modelled drivers": "Nenhuma fonte de sinal modelada",
  "Serial plotter": "Gráfico serial", "Arduino board": "Placa Arduino",
  "Add an Arduino board": "Adicione uma placa Arduino",
  "Numbers separated by commas, spaces or tabs; optional name:value. Last 300 samples, up to 8 series. Autoscale.": "Números separados por vírgulas, espaços ou tabulações; nome:valor opcional. Últimas 300 amostras, até 8 séries. Escala automática.",
  "Pause plot": "Pausar gráfico", "Resume plot": "Retomar gráfico",
  "Waiting for numeric serial lines.": "Aguardando linhas seriais numéricas.",
  "Usage: npm run test:project -- project.json [--board-dir public/boards] [--junit out.xml] [--json out.json]": "Uso: npm run test:project -- projeto.json [--board-dir public/boards] [--junit saida.xml] [--json saida.json]",
  "Report paths must be distinct from each other and the input files.": "Os caminhos dos relatórios devem ser diferentes entre si e dos arquivos de entrada.",
  "Cannot read project JSON.": "Não foi possível ler o JSON do projeto.",
  "Board must be inside the board directory.": "A placa deve estar dentro do diretório de placas.",
  "Cannot read board JSON.": "Não foi possível ler o JSON da placa.",
  "Invalid board definition.": "Definição de placa inválida.",
  "Project has no test scenarios.": "O projeto não tem cenários de teste.",
  "Scenario could not be completed.": "Não foi possível concluir o cenário.",
  "Project tests could not be completed.": "Não foi possível concluir os testes do projeto.",
  "Project tests": "Testes do projeto",
  "Scenario has no complete checks.": "O cenário não tem verificações completas.",
  "Cannot write test reports.": "Não foi possível gravar os relatórios de teste.",
  "Project tests: {passed} passed, {failed} failed or incomplete, {errors} errors.": "Testes do projeto: {passed} aprovados, {failed} falhos ou incompletos, {errors} erros.",
  "Digital connectivity model: resistance values, currents and electrical ratings are ignored. Dividers, series LEDs and analog levels are not modelled.": "Modelo de conectividade digital: valores de resistência, correntes e limites elétricos são ignorados. Divisores, LEDs em série e níveis analógicos não são modelados.",
  "FPGA and MCU clocks are independent; cross-device pulses and feedback timing are not modelled. Speed applies to FPGA only.": "Os clocks do FPGA e dos microcontroladores são independentes; pulsos entre dispositivos e tempos de realimentação não são modelados. A velocidade se aplica apenas ao FPGA.",
  "Keyboard: choose a library part, then Enter on the canvas places it at the centre. Full keyboard wiring is not supported.": "Teclado: escolha um componente na biblioteca e pressione Enter na área de montagem para colocá-lo no centro. A ligação de fios pelo teclado não é suportada.",
  "Incompatible supply rails are joined (3.3 V / 5 V).": "Alimentações incompatíveis estão ligadas (3,3 V / 5 V).",
  "Not modelled: divider, diode network or unknown analog voltage. Do not rely on displayed states.": "Não modelado: divisor, rede de diodos ou tensão analógica desconhecida. Os estados exibidos não são confiáveis.",
  "MCU slowdown: {percent}% of 16 MHz; outstanding simulation time is retained.": "Microcontrolador lento: {percent}% de 16 MHz; o tempo de simulação pendente é mantido.",
  "Unsupported resistance value; colour bands are unavailable.": "Valor de resistência não suportado; faixas de cores indisponíveis.",
  "Circuit exceeds document limits": "O circuito excede os limites do documento",
  "Properties": "Propriedades",
  "Image export supports Top, Bottom, 3D and Logic analyser; SVG supports Top and Bottom.": "A exportação de imagem suporta Frente, Verso, 3D e Analisador lógico; SVG suporta Frente e Verso.",
  "{done} of {all} scenarios completed": "{done} de {all} cenários concluídos",
  "Unsuccessful test run": "Execução de testes sem sucesso",
  "Changes are shown but could not be saved. Export documentation before closing.": "As alterações são exibidas, mas não puderam ser salvas. Exporte a documentação antes de fechar.",
  "Tests isolate FPGA inputs from the circuit and suspend MCUs; connected-system tests are not supported.": "Os testes isolam as entradas do FPGA do circuito e suspendem os microcontroladores; testes do sistema conectado não são suportados.",
  "The bridge may lose startup serial output and leave QEMU running after UART attachment fails.": "A ponte pode perder a saída serial inicial e deixar o QEMU executando quando a conexão UART falha.",
  "ESP32 startup timed out. Check the local bridge and QEMU.": "O tempo de inicialização do ESP32 expirou. Verifique a ponte local e o QEMU.",
  "The bridge closed before firmware startup completed.": "A ponte fechou antes de concluir a inicialização do firmware.",
  "Use the ws://127.0.0.1 address that the bridge prints.": "Use o endereço ws://127.0.0.1 exibido pela ponte.",
  "Could not reach the bridge. Start it with: node tools/esp32-bridge.mjs": "Não foi possível acessar a ponte. Inicie com: node tools/esp32-bridge.mjs",
  "Bridge error": "Erro da ponte",
  "Bad HEX record structure": "Estrutura de registro HEX inválida",
  "HEX data after EOF": "Dados HEX após o fim do arquivo",
  "HEX file has no EOF": "O arquivo HEX não tem registro de fim",
  "Breadboard, 830 points": "Protoboard, 830 pontos", "Breadboard, 400 points": "Protoboard, 400 pontos",
  "Perfboard (pads)": "Placa perfurada (ilhas)", "Stripboard": "Placa de trilhas", "Resistor": "Resistor", "Push button": "Botão de pressão", "Slide switch": "Chave deslizante", "7-segment display": "Display de 7 segmentos",
  "Runs compiled sketches (.hex) in avr8js.": "Executa sketches compilados (.hex) no avr8js.",
  "Pinout and wiring only. The ATmega2560 is not emulated yet.": "Apenas pinagem e ligações. O ATmega2560 não é emulado.",
  "Pinout and wiring only. The RP2040 is not emulated yet.": "Apenas pinagem e ligações. O RP2040 não é emulado.",
  "Pinout and wiring only. The STM32 is not emulated yet.": "Apenas pinagem e ligações. O STM32 não é emulado.",
  "Pinout and wiring only. The iCE40 FPGA pins are not simulated in the circuit.": "Apenas pinagem e ligações. Os pinos do FPGA iCE40 não são simulados no circuito.",
  "Pinout and wiring only. This chip is not emulated.": "Apenas pinagem e ligações. Este chip não é emulado.",
  "Serial output through Espressif QEMU and the local bridge; GPIO is not emulated.": "Saída serial pelo QEMU da Espressif e pela ponte local; GPIO não é emulado.",
  "ATmega328P at 16 MHz. The L LED is on D13. Running a sketch needs a compiled .hex file.": "ATmega328P a 16 MHz. O LED L está no D13. Para executar um sketch, é necessário um arquivo .hex compilado.",
  "Pin numbers follow the Arduino documentation. The D13 LED is on the board. PCB geometry and header locations follow the official CAD layout.": "A numeração dos pinos segue a documentação Arduino. O LED D13 fica na placa. A geometria e os conectores seguem o desenho CAD oficial.",
  "Header order from the Arduino documentation; SDA/SCL beside AREF are the same signals as D20/D21. PCB geometry and header locations follow the official CAD layout.": "A ordem dos conectores segue a documentação Arduino; SDA/SCL ao lado de AREF são os mesmos sinais de D20/D21. A geometria e os conectores seguem o desenho CAD oficial.",
  "Pin numbers follow the Raspberry Pi Pico datasheet. The on-board LED is on GP25 (not on a header). Drawing positions are approximate.": "A numeração segue o datasheet do Raspberry Pi Pico. O LED da placa está em GP25 (fora do conector). As posições do desenho são aproximadas.",
  "Header pins are numbered from the same end, as on STM32-base. The LED is on PC13. Clones differ; check your board.": "Os pinos são numerados a partir da mesma extremidade, como no STM32-base. O LED está em PC13. Os clones variam; confira sua placa.",
  "Drawn from the published v1.0e PCB (internal title block V1.0d), with Micro-B USB and the detachable PMOD section. Pin IDs and FPGA mappings are retained.": "Desenhado a partir da placa v1.0e publicada (legenda interna V1.0d), com USB Micro-B e seção PMOD destacável. Os identificadores dos pinos e mapeamentos do FPGA são preservados.",
  "J1/J3 start at the antenna end; 0.9 in row spacing. v1.1 RGB LED is on GPIO38. GPIO35/36/37 are reserved on octal-memory variants. Component positions are approximate.": "J1/J3 começam na extremidade da antena; distância entre fileiras de 0,9 pol. O LED RGB da v1.1 está em GPIO38. GPIO35/36/37 são reservados nas variantes com memória octal. As posições são aproximadas.",
  "J3 is above J1 with antenna left; numbered from the antenna end, 0.9 in row spacing. Numeric markings denote GPIOs (guide IO0-IO10, IO18/IO19); TX=GPIO21, RX=GPIO20. RGB LED on GPIO8; GPIO2/8/9 are strapping pins. Component positions are approximate.": "J3 fica acima de J1 com a antena à esquerda; numeração a partir da antena, fileiras separadas por 0,9 pol. As marcações numéricas indicam GPIOs (guia IO0-IO10, IO18/IO19); TX=GPIO21, RX=GPIO20. LED RGB em GPIO8; GPIO2/8/9 configuram a inicialização. As posições são aproximadas.",
  "J1/J3 numbered from the antenna end; 0.9 in row spacing. Both pin 16 contacts are NC and are not connected. RGB LED on GPIO8. J5 is drawn with its factory shunt fitted. Component positions are approximate.": "J1/J3 são numerados a partir da antena; fileiras separadas por 0,9 pol. Ambos os contatos 16 são NC, sem ligação. LED RGB em GPIO8. J5 é desenhado com o jumper de fábrica. As posições são aproximadas.",
  "P1-P34 follow the guide's perimeter numbering; P34 faces P1 in the upper row with antenna left. 0.9 in row spacing. Numeric markings denote GPIOs (guide IO<n>, or I34-I39 for input-only pins). PCB UART markings differ from guide signals: P32 prints TX, guide RXD0=GPIO3; P33 prints RX, guide TXD0=GPIO1. Early boards have a single-core module. Component positions are approximate.": "P1-P34 seguem a numeração perimetral do guia; P34 fica diante de P1 na fileira superior, com a antena à esquerda. Fileiras separadas por 0,9 pol. As marcações indicam GPIOs (guia IO<n>, ou I34-I39 para pinos somente de entrada). A UART impressa difere do guia: P32 indica TX, guia RXD0=GPIO3; P33 indica RX, guia TXD0=GPIO1. Placas antigas têm módulo de núcleo único. As posições são aproximadas.",
  "J3 is above J2 with antenna left; numbered from the antenna end, 1.0 in row spacing. Numeric markings denote GPIOs (guide IO<n>); RX=GPIO44 (IO44), TX=GPIO43 (IO43), 5V=guide 5V0. J3 contacts follow table signal order, correcting the numbering typo against the linked schematic: IO34=15, IO33=16, IO26=17. RGB LED on GPIO18. Component positions are approximate.": "J3 fica acima de J2 com a antena à esquerda; numeração a partir da antena, fileiras separadas por 1 pol. As marcações indicam GPIOs (guia IO<n>); RX=GPIO44 (IO44), TX=GPIO43 (IO43), 5V=5V0 do guia. J3 segue a ordem de sinais da tabela, corrigindo o erro de numeração conforme o esquema: IO34=15, IO33=16, IO26=17. LED RGB em GPIO18. As posições são aproximadas.",
  "D0–D3, CMD and CLK are used by the SPI flash. GPIO0 is the Boot button. Running firmware needs the local ESP32 bridge.": "D0–D3, CMD e CLK são usados pela flash SPI. GPIO0 é o botão Boot. A execução de firmware requer a ponte ESP32 local.",
  "Rows a–e and f–j of each column are connected; the + and − rails run along each edge.": "Os furos a–e e f–j de cada coluna são ligados; as trilhas + e − percorrem as bordas.",
  "Holes are isolated pads. Parts connect only once soldered; join pads with wires or solder bridges.": "Os furos são ilhas isoladas. Os componentes só se conectam após a soldagem; una ilhas com fios ou pontes de solda.",
  "Each row is one copper strip. Parts connect to a hole only once it is soldered.": "Cada fileira é uma trilha de cobre. Os componentes só se conectam a um furo após a soldagem.",
  "Pins 1–2 and 3–4 are always joined; pressing joins the two pairs.": "Os pinos 1–2 e 3–4 são sempre ligados; pressionar une os dois pares.",
  "The common pin C joins pin 1 or pin 2.": "O pino comum C liga ao pino 1 ou ao pino 2.",
  "Your HDL design runs on this board. Its GPIO header pins follow the board pin tables and your constraints.": "Seu projeto HDL executa nesta placa. Os pinos do conector GPIO seguem as tabelas da placa e suas restrições.",
  "Official PCB design files": "Arquivos oficiais da placa", "Schematic (PDF)": "Esquema elétrico (PDF)", "Documentation": "Documentação", "Datasheet with schematic (PDF)": "Datasheet com esquema (PDF)", "Pinout (PDF)": "Pinagem (PDF)", "Design files (ZIP)": "Arquivos de projeto (ZIP)", "Board reference": "Referência da placa", "Schematic v1.0e (PDF)": "Esquema v1.0e (PDF)", "Pin constraints (icebreaker.pcf)": "Restrições de pinos (icebreaker.pcf)", "Official user guide": "Guia oficial do usuário", "User guide": "Guia do usuário", "Dimensions / PCB layout (PDF)": "Dimensões e desenho da placa (PDF)",
  "SiliconBench compiles the structural Verilog netlist of a synthesised design into JavaScript and runs it cycle by cycle in a Web Worker. Pins come from the constraints file (.qsf, .xdc or .pcf): each top-level port is tied to a switch, button, LED or display of the board by its pin name.": "O SiliconBench compila a netlist Verilog estrutural de um projeto sintetizado em JavaScript e a executa ciclo a ciclo em um Web Worker. Os pinos vêm do arquivo de restrições (.qsf, .xdc ou .pcf): cada porta do topo é ligada a uma chave, botão, LED ou display pelo nome do pino.",
  "1. Package a project": "1. Empacotar um projeto", "2. Clock": "2. Clock",
  "The tool reads the VHDL files, language version and top entity from the .qsf, synthesises with GHDL and writes a project package. With <code>--html</code> it also writes a single page that opens with the project loaded.": "A ferramenta lê os arquivos VHDL, a versão da linguagem e a entidade de topo do .qsf, sintetiza com GHDL e grava um pacote de projeto. Com <code>--html</code>, também grava uma página única que abre com o projeto carregado.",
  "A browser runs a few million cycles per second, well below a 50 MHz board clock. Synthesise with reduced timing generics and pass the same value to <code>--clock-hz</code>, so times on screen match the real board.": "O navegador executa alguns milhões de ciclos por segundo, bem abaixo do clock de 50 MHz de uma placa. Sintetize com parâmetros de tempo reduzidos e passe o mesmo valor a <code>--clock-hz</code> para que os tempos exibidos correspondam aos da placa.",
  "Board definitions bind keys to inputs (C5G: <kbd>0</kbd>–<kbd>9</kbd> switches, <kbd>Q</kbd> <kbd>W</kbd> <kbd>E</kbd> <kbd>R</kbd> buttons).": "As definições de placa associam teclas a entradas (C5G: <kbd>0</kbd>–<kbd>9</kbd> para chaves, <kbd>Q</kbd> <kbd>W</kbd> <kbd>E</kbd> <kbd>R</kbd> para botões).",
  "Synchronous logic with one rising-edge clock.": "Lógica síncrona com um clock de borda de subida.",
  "Simulated peripherals: switches, buttons, LEDs and 7-segment displays. Video, audio, memories and expansion headers are drawn but not simulated.": "Periféricos simulados: chaves, botões, LEDs e displays de 7 segmentos. Vídeo, áudio, memórias e conectores de expansão são desenhados, mas não simulados.",
  "X and Z values from synthesis remain undefined.": "Valores X e Z da síntese permanecem indefinidos.",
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
  "Save project": "Salvar projeto", "HTML viewer of the project (single file)": "Visualizador HTML do projeto (arquivo único)", "Circuit": "Circuito",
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
const renderedTranslations = new Map<string, { source: string; vars: Record<string, string | number> }>();

export function addTranslations(target: Lang, entries: Record<string, string>) {
  Object.assign(dictionaries[target] ??= {}, entries);
}

export const t = (s: string, vars?: Record<string, string | number>) => {
  let r = dictionaries[lang]?.[s] ?? s;
  for (const k in vars ?? {}) r = r.replace(`{${k}}`, String(vars![k]));
  if (vars) renderedTranslations.set(r, { source: s, vars: { ...vars } });
  return r;
};
export const getLang = () => lang;
export function setLang(l: Lang) {
  lang = l;
  storage.set("lang", l);
  if (typeof document !== "undefined") { document.documentElement.lang = l === "pt" ? "pt-BR" : "en"; translateDocument(document.body); }
  listeners.forEach((f) => f());
}
export const onLang = (f: () => void) => { listeners.push(f); };

/** Translate existing interface nodes in place, preserving active sessions and listeners. */
export function translateDocument(root: Element) {
  const reverse = new Map(Object.entries(dictionaries.pt).map(([en, pt]) => [pt, en]));
  const translate = (value: string) => {
    const trimmed = value.trim(), key = reverse.get(trimmed) ?? trimmed;
    const rendered = renderedTranslations.get(trimmed);
    if (rendered) return value.replace(trimmed, t(rendered.source, rendered.vars));
    const next = lang === "pt" ? dictionaries.pt[key] ?? trimmed : key;
    if (next !== trimmed) return value.replace(trimmed, next);
    let result = value;
    for (const [text, rendered] of [...renderedTranslations].sort((a, b) => b[0].length - a[0].length)) result = result.replaceAll(text, t(rendered.source, rendered.vars));
    for (const [en, pt] of Object.entries(dictionaries.pt).sort((a, b) => b[0].length - a[0].length)) {
      if (en.length > 30 && !en.includes("{")) result = result.replaceAll(lang === "pt" ? en : pt, lang === "pt" ? pt : en);
    }
    return result;
  };
  const walk = (node: Node) => {
    if (node.nodeType === 3 && node.nodeValue?.trim()) {
      const next = translate(node.nodeValue); if (next !== node.nodeValue) node.nodeValue = next;
    } else if (node.nodeType === 1) {
      const el = node as Element;
      if (["SCRIPT", "STYLE", "TEXTAREA", "PRE", "CODE"].includes(el.tagName)) return;
      const html = el.innerHTML;
      if (html && (dictionaries.pt[html] || reverse.has(html))) { const next = translate(html); if (next !== html) el.innerHTML = next; }
      for (const key of ["aria-label", "aria-description", "title", "placeholder"]) { const old = el.getAttribute(key); if (old) { const next = translate(old); if (next !== old) el.setAttribute(key, next); } }
      for (const child of [...node.childNodes]) walk(child);
    }
  };
  walk(root);
}
