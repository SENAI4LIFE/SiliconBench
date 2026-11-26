import type { CableLink } from "../core/board.ts";
import { partDef } from "../circuit/catalog.ts";
import { findDevice, HwBridge, joinBridge, validBridgeUrl, type JtagCable } from "../hw/bridge.ts";
import { EspRom } from "../hw/esp-rom.ts";
import { md5 } from "../hw/md5.ts";
import { MicroPython, type MpFile } from "../hw/micropython.ts";
import { Cancelled, usbBridgeName, webSerial, WebSerialBytePort, type SerialOptions } from "../hw/port.ts";
import { hexDump, Stk500, toIntelHex, usedLength, vectorTable } from "../hw/stk500.ts";
import { STM32_FLASH, Stm32Boot } from "../hw/stm32.ts";
import { fpgaTarget, mcuTarget, type HwTarget, type Protocol } from "../hw/targets.ts";
import { encodeUf2, familyName, FAMILIES, inspectUf2, parseInfoUf2 } from "../hw/uf2.ts";
import { parseHex } from "../mcu/avr.ts";
import { diagnostic } from "./diagnostics.ts";
import { download, esc, storage } from "./dom.ts";
import { t } from "./i18n.ts";
import "./hardware-translations.ts";
import { icon } from "./icons.ts";
import { drawPlot } from "./instruments/canvas.ts";
import { SerialPlot } from "./instruments/serial.ts";
import type { CableState } from "./board-view.ts";
import type { Workbench } from "./workbench.ts";

type Tab = "board" | "program" | "memory" | "files" | "shell" | "monitor" | "jtag" | "cables" | "report";
const TABS: [Tab, string, (p: Protocol[]) => boolean][] = [
  ["board", "Board", () => true],
  ["program", "Program", (p) => p.some((x) => ["stk500", "esp-rom", "uf2", "stm32", "quartus", "ice40"].includes(x))],
  ["memory", "Read back", (p) => p.some((x) => ["stk500", "esp-rom", "stm32"].includes(x))],
  ["files", "Files", (p) => p.includes("micropython")],
  ["shell", "Shell", (p) => p.includes("micropython")],
  ["monitor", "Serial monitor", (p) => p.includes("serial")],
  ["jtag", "JTAG chain", (p) => p.includes("quartus") || p.includes("ice40")],
  ["cables", "Connected cables", (p) => p.includes("quartus")],
  ["report", "Compilation report", (p) => p.includes("quartus")]
];
const MONITOR_LIMIT = 64 * 1024;
const FILE_LIMIT = 16 * 1024 * 1024;
const BAUDS = [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600];

const readFile = (accept: string) => new Promise<{ name: string; data: Uint8Array } | null>((ok, fail) => {
  const input = document.createElement("input");
  input.type = "file"; input.accept = accept;
  input.oncancel = () => ok(null);
  input.onchange = () => {
    const f = input.files?.[0];
    if (!f) ok(null);
    else if (f.size > FILE_LIMIT) fail(new Error(t("The file is larger than 16 MB")));
    else f.arrayBuffer().then((b) => ok({ name: f.name, data: new Uint8Array(b) }), fail);
  };
  input.click();
});

const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const sha256 = async (data: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource))].map((b) => b.toString(16).padStart(2, "0")).join("");
const kb = (n: number) => n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`;
const hex32 = (n: number) => "0x" + (n >>> 0).toString(16).padStart(8, "0");

/** Connects to the real board through its own protocols and shows what each protocol can report. */
export class HardwareView {
  private readonly root: HTMLElement;
  private readonly bench: Workbench;
  private target: HwTarget | null = null;
  private tab: Tab = "board";
  private port: WebSerialBytePort | null = null;
  private portOptions: SerialOptions = { baudRate: 115200 };
  private readonly bridge = new HwBridge();
  private active: { cancel(): void } | null = null;
  private busy = false;
  private monitoring = false;
  private pump: Promise<void> | null = null;
  private monitorText = "";
  private monitorBytes = 0;
  private readonly plot = new SerialPlot();
  private readonly decoder = new TextDecoder();
  private info: [string, string][] = [];
  private memory: { base: number; data: Uint8Array; note: string } | null = null;
  private jtag: JtagCable[] | null = null;
  private files: { path: string; list: MpFile[] } | null = null;
  private open: { path: string; text: string } | null = null;
  private shellLog = "";
  private log = "";
  private links: Partial<Record<CableLink, CableState>> = {};

  constructor(root: HTMLElement, bench: Workbench) {
    this.root = root;
    this.bench = bench;
    this.bridge.onClose = () => { this.jtag = null; this.setLink("jtag", "configured"); this.setLink("power", "configured"); this.render(); };
    this.render();
  }

  targets(): HwTarget[] {
    const out: HwTarget[] = [];
    const def = this.bench.board?.def;
    if (def) { const f = fpgaTarget(def); if (f) out.push(f); }
    const doc = this.bench.circuit?.doc;
    for (const p of doc?.parts ?? []) { const d = partDef(p.type, doc?.customParts ?? []); const m = d && mcuTarget(p.id, p.type, d.name); if (m) out.push(m); }
    return out;
  }

  shown() { const keys = this.targets().map((x) => x.key); if (!this.target || !keys.includes(this.target.key)) this.target = null; this.render(); }

  dispose() { this.active?.cancel(); this.monitoring = false; void this.port?.close(); this.bridge.close(); }

  private setLink(link: CableLink, state: CableState) { this.links[link] = state; this.bench.setCableState(link, state); }

  private render() {
    const list = this.targets();
    this.target = list.find((x) => x.key === this.target?.key) ?? list[0] ?? null;
    const tg = this.target, tabs = tg ? TABS.filter(([, , ok]) => ok(tg.protocols)) : [];
    if (!tabs.some(([id]) => id === this.tab)) this.tab = "board";
    const serial = !!webSerial(), needsSerial = tg?.protocols.some((p) => p !== "quartus" && p !== "ice40");
    const needsBridge = tg?.protocols.some((p) => p === "quartus" || p === "ice40");
    this.root.innerHTML = `<div class="sb-hw">
      <div class="sb-nb-bar"><h3 class="sb-tests-title">${icon("usb")}${t("Physical board")}</h3>
        <div class="sb-nb-tools">
          ${list.length > 1 ? `<label class="sb-hw-field">${t("Board")} <select data-hw-target>${list.map((x) => `<option value="${esc(x.key)}"${x.key === tg?.key ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>` : ""}
        </div></div>
      ${!tg ? `<p class="sb-note">${t("No board in this project has a supported programming protocol. Place an Arduino, ESP32, Raspberry Pi Pico, STM32 Blue Pill or iCEBreaker in the circuit, or open an Intel FPGA board.")}</p>` : `
      <p class="sb-note">${esc(tg.name)} · ${tg.protocols.filter((p) => p !== "serial").map((p) => esc(protocolName(p))).join(" · ")}</p>
      <div class="sb-hw-links">
        ${needsSerial ? `<div class="sb-hw-link"><b>${t("Serial port")}</b>
          ${serial ? `<select data-hw-baud aria-label="${t("Baud rate")}">${[...new Set([...(tg.bauds ?? []), ...BAUDS])].map((b) => `<option${b === (this.port ? this.portOptions.baudRate : tg.baud) ? " selected" : ""}>${b}</option>`).join("")}</select>
            ${this.port ? `<span class="sb-hw-ok">${esc(usbBridgeName(this.port.info.usbVendorId, this.port.info.usbProductId) || t("Connected"))}</span><button class="sb-btn" data-hw="disconnect">${t("Disconnect")}</button>` : `<button class="sb-btn sb-primary" data-hw="connect">${icon("usb")}<span>${t("Connect port")}</span></button>`}`
            : `<span class="sb-note">${t("This browser has no Web Serial. Open the page in a current Chrome or Edge; the desktop app's WebView cannot show the port chooser.")}</span>`}</div>` : ""}
        ${needsBridge ? `<div class="sb-hw-link"><b>${t("Local bridge")}</b>
          ${this.bridge.connected ? `<span class="sb-hw-ok">${t("Connected")}</span><button class="sb-btn" data-hw="bridge-off">${t("Disconnect")}</button>`
            : `<input data-hw-url placeholder="ws://127.0.0.1:8766/?token=…" value="${esc(storage.get("hw-bridge") ?? "")}" aria-label="${t("Bridge address")}" spellcheck="false"><button class="sb-btn sb-primary" data-hw="bridge">${t("Connect bridge")}</button>
            <button class="sb-btn" data-hw="bridge-save">${icon("download")}<span>${t("Save bridge script")}</span></button>
            <span class="sb-note">${t("Run it on this computer with Node.js: node siliconbench-hw-bridge.mjs. It prints the address to paste here.")}</span>`}</div>` : ""}
      </div>
      <div class="sb-seg sb-hw-tabs" role="tablist">${tabs.map(([id, name]) => `<button class="sb-btn" role="tab" data-hw-tab="${id}" aria-pressed="${id === this.tab}" aria-selected="${id === this.tab}">${t(name)}</button>`).join("")}</div>
      <div class="sb-hw-progress" data-hw-progress hidden><progress max="1" value="0"></progress><span></span><button class="sb-btn sb-ghost" data-hw="cancel">${t("Cancel")}</button></div>
      <div class="sb-error" data-hw-err hidden></div>
      <section class="sb-hw-panel" role="tabpanel">${this.panel(tg)}</section>
      <details class="sb-hw-limits"><summary>${t("What this connection cannot do")}</summary><ul>${tg.limits.map((l) => `<li>${esc(t(l))}</li>`).join("")}</ul></details>
      ${this.log ? `<pre class="sb-hw-log" aria-label="${t("Programmer output")}">${esc(this.log)}</pre>` : ""}`}
    </div>`;
    this.wire();
    if (this.tab === "monitor") this.paintMonitor();
  }

  private panel(tg: HwTarget): string {
    const p = tg.protocols, viewer = this.bench.viewer, run = (id: string, label: string, primary = false, disabled = false) => `<button class="sb-btn${primary ? " sb-primary" : ""}" data-run="${id}"${disabled || this.busy ? " disabled" : ""}>${t(label)}</button>`;
    const table = (rows: [string, string][]) => rows.length ? `<dl class="sb-hw-info">${rows.map(([a, b]) => `<dt>${esc(t(a))}</dt><dd>${esc(b)}</dd>`).join("")}</dl>` : "";
    switch (this.tab) {
      case "board": return `<div class="sb-hw-actions">
          ${p.includes("stk500") ? run("avr-id", "Identify bootloader", true, !this.port) : ""}
          ${p.includes("esp-rom") ? run("esp-id", "Read chip information", true, !this.port) : ""}
          ${p.includes("stm32") ? run("stm-id", "Identify bootloader", true, !this.port) : ""}
          ${p.includes("micropython") ? run("mp-info", "MicroPython board info", !p.includes("esp-rom"), !this.port) : ""}
          ${p.includes("uf2") ? run("uf2-info", "Read BOOTSEL drive info", false, !("showDirectoryPicker" in window)) : ""}
          ${p.includes("quartus") ? run("jtag-scan", "Detect cable and FPGA", true, !this.bridge.connected) : ""}
          ${p.includes("ice40") ? run("ice-test", "Read SPI flash ID", true, !this.bridge.connected) : ""}
        </div>${table(this.boardRows(tg))}`;
      case "program": return this.programPanel(tg, run);
      case "memory": return `<div class="sb-hw-actions">
          ${p.includes("stk500") ? run("avr-read", "Read flash (32 KB)", true, !this.port) : ""}
          ${p.includes("esp-rom") ? `${run("esp-read", "Read flash region", true, !this.port)}<label class="sb-hw-field">${t("Offset")} <input data-hw-off value="0x1000" size="10"></label><label class="sb-hw-field">${t("Length")} <input data-hw-len value="0x1000" size="10"></label>` : ""}
          ${p.includes("stm32") ? `${run("stm-read", "Read flash", true, !this.port)}<label class="sb-hw-field">${t("Length")} <input data-hw-len value="0x10000" size="10"></label>` : ""}
          ${this.memory ? `<button class="sb-btn" data-hw="save-bin">${t("Save .bin")}</button>${p.includes("stk500") ? `<button class="sb-btn" data-hw="save-hex">${t("Save .hex")}</button>` : ""}` : ""}
        </div>${this.memory ? this.memoryView(p) : `<p class="sb-note">${t("Reads the board's memory through its bootloader and shows it as a hex dump.")}</p>`}`;
      case "files": return `<div class="sb-hw-actions">${run("mp-ls", "List files", true, !this.port)}${this.files && !viewer ? `${run("mp-upload", "Upload file", false, !this.port)}${run("mp-new", "New file", false, !this.port)}` : ""}</div>
        ${this.files ? `<p class="sb-note"><code>${esc(this.files.path)}</code></p><ul class="sb-hw-files">${this.files.path !== "/" ? `<li><button class="sb-btn sb-ghost" data-mp-dir="..">..</button></li>` : ""}${this.files.list.map((f) => `<li><button class="sb-btn sb-ghost" data-mp-${f.dir ? "dir" : "file"}="${esc(f.name)}">${icon(f.dir ? "folder" : "doc")}<span>${esc(f.name)}</span></button><span class="sb-note">${f.dir ? "" : kb(f.size)}</span>${!viewer && !f.dir ? `<button class="sb-btn sb-ghost sb-icon-only" data-mp-rm="${esc(f.name)}" title="${t("Delete")}">${icon("trash")}</button>` : ""}</li>`).join("")}</ul>` : ""}
        ${this.open ? `<div class="sb-hw-editor"><b>${esc(this.open.path)}</b><textarea data-mp-text spellcheck="false"${viewer ? " readonly" : ""}>${esc(this.open.text)}</textarea><div class="sb-hw-actions">${viewer ? "" : run("mp-save", "Save to board", true, !this.port)}${run("mp-run", "Run", false, !this.port)}<button class="sb-btn" data-hw="mp-download">${t("Save to computer")}</button></div></div>` : ""}`;
      case "shell": return `<pre class="sb-hw-console" data-shell aria-live="polite">${esc(this.shellLog || t("MicroPython runs each line on the board through the raw REPL."))}</pre>
        <div class="sb-hw-actions"><input data-shell-in placeholder=">>> " aria-label="${t("MicroPython command")}" spellcheck="false"${this.port ? "" : " disabled"}>${run("mp-exec", "Run", true, !this.port)}${run("mp-stop", "Stop", false, !this.port)}${run("mp-reset", "Soft reset", false, !this.port)}</div>`;
      case "monitor": return `<div class="sb-hw-actions">${this.monitoring ? `<button class="sb-btn" data-hw="mon-stop">${t("Pause")}</button>` : `<button class="sb-btn sb-primary" data-hw="mon-start"${this.port && !this.busy ? "" : " disabled"}>${t("Start monitor")}</button>`}
          <button class="sb-btn" data-hw="mon-clear">${t("Clear")}</button>${p.includes("stk500") || p.includes("esp-rom") ? run("mon-reset", "Reset board", false, !this.port) : ""}</div>
        <pre class="sb-hw-console" data-monitor aria-live="off"></pre>
        <div class="sb-hw-actions"><input data-mon-in placeholder="${t("Send to serial (Enter)")}" aria-label="${t("Send to serial (Enter)")}"${this.monitoring ? "" : " disabled"}><select data-mon-eol aria-label="${t("Line ending")}"><option value="\n">LF</option><option value="\r\n">CR LF</option><option value="">${t("None")}</option></select></div>
        <canvas class="sb-hw-plot" data-plot aria-label="${t("Serial plotter")}" height="150"></canvas>`;
      case "jtag": return `<div class="sb-hw-actions">${p.includes("quartus") ? run("jtag-scan", "Scan JTAG chain", true, !this.bridge.connected) : `${run("ofl-detect", "Detect FPGA", true, !this.bridge.connected)}${run("ice-test", "Read SPI flash ID", false, !this.bridge.connected)}`}</div>
        ${this.jtag ? (this.jtag.length ? this.jtag.map((c) => `<section class="sb-panel"><h3>${esc(c.index)}) ${esc(c.name)}</h3><table class="sb-hw-table"><thead><tr><th>#</th><th>IDCODE</th><th>${t("Device")}</th></tr></thead><tbody>${c.devices.map((d, i) => `<tr><td>${i + 1}</td><td><code>${esc(d.idcode)}</code></td><td>${esc(d.name)}</td></tr>`).join("") || `<tr><td colspan="3">${t("No devices answered on this cable.")}</td></tr>`}</tbody></table></section>`).join("") : `<p class="sb-note">${t("No JTAG cable found. Check the USB cable and that the board is powered.")}</p>`) : `<p class="sb-note">${t("Lists the cables and the devices on each JTAG chain, as jtagconfig reports them.")}</p>`}`;
      case "cables": return this.cablesPanel();
      case "report": return this.reportPanel();
    }
  }

  private boardRows(tg: HwTarget): [string, string][] {
    const rows: [string, string][] = [];
    const def = this.bench.board?.def;
    if (tg.key === "fpga" && def?.device) rows.push(["Device", `${def.device.family} ${def.device.part}`]);
    if (this.port) rows.push(["USB serial", usbBridgeName(this.port.info.usbVendorId, this.port.info.usbProductId) || t("unknown")]);
    if (this.bridge.tools) for (const [k, v] of Object.entries(this.bridge.tools)) if ((tg.protocols.includes("quartus") && /jtag|quartus/.test(k)) || (tg.protocols.includes("ice40") && /ice|FPGA/.test(k))) rows.push([k, v ?? t("not found")]);
    return [...rows, ...this.info];
  }

  private programPanel(tg: HwTarget, run: (id: string, label: string, primary?: boolean, disabled?: boolean) => string): string {
    const p = tg.protocols, viewer = this.bench.viewer, partId = tg.key.startsWith("part:") ? tg.key.slice(5) : "";
    const hex = partId ? this.bench.circuit?.doc.firmware?.[partId] : undefined, bit = this.bench.project.bitstream;
    if (p.includes("quartus")) return `${bit ? `<dl class="sb-hw-info"><dt>${t("Project bitstream")}</dt><dd>${esc(bit.name)} · ${kb(Math.floor(bit.base64.length * 3 / 4))}</dd><dt>SHA-256</dt><dd><code>${esc(bit.sha256)}</code></dd></dl>` : `<p class="sb-note">${t("This project carries no .sof bitstream.")}</p>`}
      <div class="sb-hw-actions">${bit ? run("sof-project", "Program FPGA with the project's .sof", true, !this.bridge.connected) : ""}${viewer ? "" : run("sof-file", "Program FPGA with a .sof file", !bit, !this.bridge.connected)}</div>
      <p class="sb-note">${t("The bridge runs quartus_pgm in JTAG mode on the FPGA that the chain scan found. The configuration lasts until the board is powered off.")}</p>`;
    if (p.includes("ice40")) return viewer ? `<p class="sb-note">${t("The project viewer does not program iCE40 boards.")}</p>` : `<div class="sb-hw-actions">${run("ice-flash", "Write bitstream to SPI flash", true, !this.bridge.connected)}${run("ice-sram", "Load bitstream into SRAM", false, !this.bridge.connected)}</div><p class="sb-note">${t("Choose the .bin that icepack produced. SPI flash keeps the design after power-off; SRAM does not.")}</p>`;
    const rows: string[] = [];
    if (p.includes("stk500")) rows.push(hex ? run("avr-project", "Upload the project's sketch", true, !this.port) : `<span class="sb-note">${t("This part has no sketch in the project.")}</span>`, viewer ? "" : run("avr-file", "Upload a .hex file", !hex, !this.port));
    if (p.includes("esp-rom") && !viewer) rows.push(run("esp-write", "Write a .bin to flash", true, !this.port), `<label class="sb-hw-field">${t("Offset")} <input data-hw-off value="0x0" size="10"></label>`);
    if (p.includes("uf2") && !viewer) rows.push(run("uf2-write", "Copy a .uf2 or .bin to the BOOTSEL drive", true));
    if (p.includes("stm32") && !viewer) rows.push(run("stm-write", "Erase and write a .bin", true, !this.port));
    const notes = [p.includes("esp-rom") ? t("A merged image goes at 0x0; an application alone goes at 0x10000. The board's MD5 of the written region is compared with the file.") : "",
      p.includes("uf2") ? t("Hold BOOTSEL while plugging the board in, then choose its drive. A .bin is wrapped as UF2 for {family}.", { family: familyName(tg.family ?? 0) }) : "",
      p.includes("stk500") ? t("Every page is read back and compared after writing.") : ""].filter(Boolean);
    return `<div class="sb-hw-actions">${rows.join("")}</div>${notes.map((n) => `<p class="sb-note">${esc(n)}</p>`).join("")}${viewer && !rows.some((r) => r.includes("data-run")) ? `<p class="sb-note">${t("The project viewer can upload only the project's own build.")}</p>` : ""}`;
  }

  private memoryView(p: Protocol[]): string {
    const m = this.memory!;
    const vectors = p.includes("stk500") && m.base === 0 ? `<table class="sb-hw-table"><thead><tr><th>${t("Vector")}</th><th>${t("Address")}</th><th>${t("Instruction")}</th></tr></thead><tbody>${vectorTable(m.data).map((v) => `<tr><td>${v.name}</td><td><code>0x${v.address.toString(16).padStart(4, "0")}</code></td><td><code>${esc(v.text)}</code></td></tr>`).join("")}</tbody></table>` : "";
    return `<p class="sb-note">${esc(m.note)}</p>${vectors}<pre class="sb-hw-dump">${esc(hexDump(m.data, m.base, 16384))}</pre>`;
  }

  private cablesPanel(): string {
    const cables = this.bench.board?.def.model3d?.cables ?? [];
    const basis: Record<CableLink, string> = {
      jtag: t("Seen by jtagconfig through the bridge."), uart: t("Seen as the board's USB-serial bridge in the open serial port."),
      power: t("Inferred: the FPGA answers on JTAG only when the board is powered. A browser cannot measure the supply.")
    };
    const connected = cables.filter((c) => c.link && (this.links[c.link] === "detected" || this.links[c.link] === "inferred"));
    const checked = this.bridge.connected || !!this.port;
    return `<p class="sb-note">${t("Only the cables that the connection to the real board found are listed. The Top view shows the others pulled out.")}</p>
      ${!checked ? `<p class="sb-note">${t("Connect the bridge or a serial port, then scan the JTAG chain, to see which cables are connected.")}</p>`
        : connected.length ? `<ul class="sb-hw-cables">${connected.map((c) => `<li><span class="sb-hw-dot" data-state="${this.links[c.link!]}" style="--cable:${esc(c.color ?? "#1b1b1d")}"></span><b>${esc(c.name ?? c.kind)}</b><span class="sb-note">${esc(basis[c.link!])}</span></li>`).join("")}</ul>`
        : `<p class="sb-note">${t("No cable was found connected yet.")}</p>`}`;
  }

  private reportPanel(): string {
    const reports = this.bench.project.bitstream?.reports ?? [];
    if (!reports.length) return `<p class="sb-note">${t("This project carries no Quartus compilation summaries.")}</p>`;
    return reports.map((r) => `<section class="sb-panel"><h3>${esc(r.name)}</h3><pre class="sb-hw-dump">${esc(r.text)}</pre></section>`).join("");
  }

  private wire() {
    const r = this.root;
    r.querySelector<HTMLSelectElement>("[data-hw-target]")?.addEventListener("change", (e) => { this.target = this.targets().find((x) => x.key === (e.target as HTMLSelectElement).value) ?? null; this.info = []; this.memory = null; this.files = null; this.open = null; this.render(); });
    r.querySelectorAll<HTMLElement>("[data-hw-tab]").forEach((b) => { b.onclick = () => { this.tab = b.dataset.hwTab as Tab; this.render(); }; });
    r.querySelectorAll<HTMLElement>("[data-hw]").forEach((b) => { b.onclick = () => void this.action(b.dataset.hw!); });
    r.querySelectorAll<HTMLElement>("[data-run]").forEach((b) => { b.onclick = () => void this.task(b.dataset.run!); });
    r.querySelectorAll<HTMLElement>("[data-mp-dir]").forEach((b) => { b.onclick = () => { const n = b.dataset.mpDir!, cur = this.files?.path ?? "/"; void this.task("mp-ls", n === ".." ? cur.replace(/\/[^/]+\/?$/, "") || "/" : `${cur.replace(/\/$/, "")}/${n}`); }; });
    r.querySelectorAll<HTMLElement>("[data-mp-file]").forEach((b) => { b.onclick = () => void this.task("mp-open", `${(this.files?.path ?? "/").replace(/\/$/, "")}/${b.dataset.mpFile}`); });
    r.querySelectorAll<HTMLElement>("[data-mp-rm]").forEach((b) => { b.onclick = () => { const path = `${(this.files?.path ?? "/").replace(/\/$/, "")}/${b.dataset.mpRm}`; if (confirm(t("Delete {file} from the board? This cannot be undone.", { file: path }))) void this.task("mp-rm", path); }; });
    r.querySelector<HTMLTextAreaElement>("[data-mp-text]")?.addEventListener("input", (e) => { if (this.open) this.open.text = (e.target as HTMLTextAreaElement).value; });
    const shell = r.querySelector<HTMLInputElement>("[data-shell-in]");
    shell?.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); void this.task("mp-exec"); } });
    const mon = r.querySelector<HTMLInputElement>("[data-mon-in]");
    mon?.addEventListener("keydown", (e) => { if (e.key === "Enter" && this.port && this.monitoring) { e.preventDefault(); const eol = r.querySelector<HTMLSelectElement>("[data-mon-eol]")?.value ?? "\n"; void this.port.write(new TextEncoder().encode(mon.value + eol)); mon.value = ""; } });
  }

  private error(message: string) {
    const el = this.root.querySelector<HTMLElement>("[data-hw-err]");
    if (el) { el.hidden = !message; el.textContent = message; }
  }

  private progress(done: number, total: number, label = "") {
    const el = this.root.querySelector<HTMLElement>("[data-hw-progress]");
    if (!el) return;
    el.hidden = total <= 0;
    const bar = el.querySelector("progress")!;
    bar.value = total ? done / total : 0;
    el.querySelector("span")!.textContent = label || (total ? `${Math.round((done / total) * 100)} %` : "");
  }

  private baud(): number { return Number(this.root.querySelector<HTMLSelectElement>("[data-hw-baud]")?.value) || this.target?.baud || 115200; }

  private async action(id: string) {
    this.error("");
    try {
      if (id === "connect") {
        this.portOptions = { baudRate: this.baud() };
        this.port = await WebSerialBytePort.request(this.portOptions);
        const name = usbBridgeName(this.port.info.usbVendorId, this.port.info.usbProductId);
        if (this.target?.key === "fpga") this.setLink("uart", /FT232R/.test(name) ? "detected" : "configured");
        this.render();
      } else if (id === "disconnect") { await this.stopMonitor(); await this.port?.close(); this.port = null; this.setLink("uart", "configured"); this.render(); }
      else if (id === "bridge") {
        const url = this.root.querySelector<HTMLInputElement>("[data-hw-url]")?.value.trim() ?? "";
        if (!validBridgeUrl(url)) throw new Error(t("Use the ws://127.0.0.1 address with the token that the bridge prints."));
        await this.bridge.connect(url);
        storage.set("hw-bridge", url);
        this.render();
      } else if (id === "bridge-off") { this.bridge.close(); this.bridge.onClose?.(); }
      else if (id === "bridge-save") download("siliconbench-hw-bridge.mjs", await bridgeScript(), "text/javascript");
      else if (id === "cancel") { this.active?.cancel(); this.bridge.cancel(); }
      else if (id === "mon-start") this.startMonitor();
      else if (id === "mon-stop") { await this.stopMonitor(); this.render(); }
      else if (id === "mon-clear") { this.monitorText = ""; this.plot.clear(); this.paintMonitor(); }
      else if (id === "save-bin" && this.memory) download(`flash-${hex32(this.memory.base)}.bin`, new Blob([this.memory.data as BlobPart]));
      else if (id === "save-hex" && this.memory) download("flash.hex", toIntelHex(this.memory.data), "text/plain");
      else if (id === "mp-download" && this.open) download(this.open.path.split("/").pop() || "file.py", this.open.text, "text/plain");
    } catch (e) { if ((e as Error)?.name !== "NotFoundError") this.error(diagnostic(e)); }
  }

  private startMonitor() {
    const port = this.port;
    if (!port || this.monitoring) return;
    this.monitoring = true;
    this.pump = (async () => {
      while (this.monitoring && this.port === port) {
        const chunk = await port.read(200);
        if (!chunk.length) { if (port.error) { this.monitoring = false; this.error(port.error); } continue; }
        const text = this.decoder.decode(chunk, { stream: true });
        this.plot.update(text, this.monitorBytes, this.monitorBytes === 0);
        this.monitorBytes += text.length;
        this.monitorText = (this.monitorText + text).slice(-MONITOR_LIMIT);
        this.paintMonitor();
      }
    })();
    this.render();
  }

  private async stopMonitor() { this.monitoring = false; await this.pump; this.pump = null; }

  private paintMonitor() {
    const out = this.root.querySelector<HTMLElement>("[data-monitor]");
    if (!out) return;
    const follow = out.scrollTop + out.clientHeight >= out.scrollHeight - 8;
    out.textContent = this.monitorText;
    if (follow) out.scrollTop = out.scrollHeight;
    const canvas = this.root.querySelector<HTMLCanvasElement>("[data-plot]");
    if (canvas) { canvas.hidden = !this.plot.names.length; if (this.plot.names.length) drawPlot(canvas, this.plot); }
  }

  private async withPort<T>(opt: SerialOptions, run: (port: WebSerialBytePort) => Promise<T>): Promise<T> {
    const port = this.port;
    if (!port) throw new Error(t("Connect the serial port first."));
    const resume = this.monitoring;
    await this.stopMonitor();
    const before = this.portOptions;
    if (opt.baudRate !== before.baudRate || (opt.parity ?? "none") !== (before.parity ?? "none")) { await port.reopen(opt); this.portOptions = opt; }
    try { return await run(port); }
    finally {
      if (this.portOptions !== before) { await port.reopen(before).catch(() => {}); this.portOptions = before; }
      if (resume) this.startMonitor();
    }
  }

  private async task(id: string, arg = "") {
    if (this.busy) return;
    const tg = this.target!;
    this.busy = true; this.error("");
    this.root.querySelectorAll<HTMLButtonElement>("[data-run]").forEach((b) => { b.disabled = true; });
    const bar = (d: number, n: number) => this.progress(d, n);
    try {
      if (id === "avr-id" || id === "avr-read" || id === "avr-project" || id === "avr-file") {
        const image = id === "avr-project" ? parseHex(this.bench.circuit!.doc.firmware![tg.key.slice(5)]) : id === "avr-file" ? await this.pickHex() : null;
        if ((id === "avr-project" || id === "avr-file") && !image) return;
        const baud = this.baud();
        await this.withPort({ baudRate: baud }, async (port) => {
          const avr = new Stk500(port); this.active = avr;
          await avr.reset(); await avr.sync();
          const info = await avr.identify(baud);
          this.info = [["Chip", info.chip], ["Signature", info.signature], ["Bootloader", info.bootloader], ["Space for sketches", `${info.appLimit} B`]];
          if (id === "avr-read") { const data = await avr.read(0, 0x8000, bar); this.memory = { base: 0, data, note: this.compareSketch(tg, data) }; }
          if (image) { const used = await avr.write(image, info.appLimit, bar); this.log = t("Uploaded and verified {n} bytes.", { n: used }); }
        });
      } else if (id === "esp-id" || id === "esp-read" || id === "esp-write") {
        const file = id === "esp-write" ? await readFile(".bin") : null;
        if (id === "esp-write" && !file) return;
        const off = this.number("[data-hw-off]", 0), len = this.number("[data-hw-len]", 0x1000);
        await this.withPort({ baudRate: 115200 }, async (port) => {
          const esp = new EspRom(port); this.active = esp;
          await esp.resetIntoBootloader(); await esp.sync();
          const info = await esp.identify();
          this.info = [["Chip", info.chip], ["MAC", info.mac || "—"], ["Flash", info.flashSize ? `${kb(info.flashSize)} · ${info.flashMaker} · ID ${hex32(info.flashId ?? 0)}` : "—"]];
          if (id !== "esp-id" && esp.chip !== "ESP32") throw new Error(t("Flash reading and writing are offered for the classic ESP32 only. Use esptool for this chip."));
          if (id === "esp-read") { if (len > 1 << 20) throw new Error(t("Read at most 1 MB at a time.")); this.memory = { base: off, data: await esp.readFlash(off, len, bar), note: `${t("Flash")} ${hex32(off)} – ${hex32(off + len)}` }; }
          if (file) {
            await esp.writeFlash(off, file.data, bar);
            const remote = await esp.md5(off, file.data.length), local = md5(file.data);
            if (remote !== local) throw new Error(t("The board's MD5 ({remote}) differs from the file ({local}).", { remote, local }));
            this.log = t("Wrote {file} at {off}; MD5 {md5} matches.", { file: file.name, off: hex32(off), md5: local });
            await esp.hardReset();
          }
        });
      } else if (id === "stm-id" || id === "stm-read" || id === "stm-write") {
        const file = id === "stm-write" ? await readFile(".bin") : null;
        if (id === "stm-write" && !file) return;
        if (file && !confirm(t("Erase the whole STM32 flash and write {file}?", { file: file.name }))) return;
        await this.withPort({ baudRate: 115200, parity: "even" }, async (port) => {
          const stm = new Stm32Boot(port); this.active = stm;
          await stm.init();
          const info = await stm.identify();
          this.info = [["Product", info.product], ["Bootloader", info.version], ["Commands", info.commands.map((c) => "0x" + c.toString(16).padStart(2, "0")).join(" ")]];
          if (id === "stm-read") { const len = this.number("[data-hw-len]", 0x10000); this.memory = { base: STM32_FLASH, data: await stm.read(STM32_FLASH, len, bar), note: `${t("Flash")} ${hex32(STM32_FLASH)}` }; }
          if (file) {
            await stm.eraseAll();
            await stm.write(STM32_FLASH, file.data, bar);
            const back = await stm.read(STM32_FLASH, file.data.length);
            if (back.some((b, i) => b !== file.data[i])) throw new Error(t("Verification failed after writing."));
            this.log = t("Wrote and verified {n} bytes.", { n: file.data.length });
            await stm.go();
          }
        });
      } else if (id.startsWith("mp-")) await this.micropython(id, arg);
      else if (id === "uf2-info") {
        const dir = await this.bootDrive();
        if (dir) this.info = Object.entries(parseInfoUf2(await (await (await dir.getFileHandle("INFO_UF2.TXT")).getFile()).text()));
      } else if (id === "uf2-write") await this.writeUf2(tg);
      else if (id === "mon-reset") await this.withPort(this.portOptions, async (port) => { await port.signals({ dtr: false, rts: true }); await new Promise((ok) => setTimeout(ok, 100)); await port.signals({ dtr: true, rts: false }); await port.signals({ dtr: false }); });
      else await this.bridgeTask(id);
    } catch (e) {
      const missing = (e as { missing?: unknown })?.missing;
      if (typeof missing === "string") this.error(t("{tool} was not found on this computer. Install it (the Intel Quartus Programmer for jtagconfig and quartus_pgm), or start the bridge with --quartus <folder>.", { tool: missing }));
      else if (!(e instanceof Cancelled)) this.error(diagnostic(e));
    } finally {
      this.active = null; this.busy = false; this.progress(0, 0);
      const err = this.root.querySelector<HTMLElement>("[data-hw-err]")?.textContent ?? "";
      this.render();
      if (err) this.error(err);
    }
  }

  private number(sel: string, fallback: number): number {
    const raw = this.root.querySelector<HTMLInputElement>(sel)?.value.trim() ?? "";
    if (!raw) return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n > 0x1000000) throw new Error(t("Enter a whole number, for example 0x10000."));
    return n;
  }

  private async pickHex(): Promise<Uint8Array | null> {
    const f = await readFile(".hex,.ihex");
    return f ? parseHex(new TextDecoder().decode(f.data)) : null;
  }

  private compareSketch(tg: HwTarget, flash: Uint8Array): string {
    const hex = this.bench.circuit?.doc.firmware?.[tg.key.slice(5)];
    if (!hex) return t("Read 32 KB of flash. The project has no sketch for this part to compare with.");
    const image = parseHex(hex), n = usedLength(image);
    for (let i = 0; i < n; i++) if (image[i] !== flash[i]) return t("The board's flash differs from the project's sketch from address 0x{a}.", { a: i.toString(16) });
    return t("The board's flash matches the project's sketch ({n} bytes).", { n });
  }

  private async micropython(id: string, arg: string) {
    await this.withPort({ baudRate: 115200 }, async (port) => {
      const mp = new MicroPython(port); this.active = mp;
      try {
        if (id === "mp-info") {
          const i = await mp.info();
          this.info = [["Firmware", `${i.implementation} · ${i.release}`], ["Machine", i.machine], ["Unique ID", i.uniqueId || "—"], ["CPU clock", `${(i.freqHz / 1e6).toFixed(0)} MHz`], ["Heap free", kb(i.memFree)], ["Heap used", kb(i.memAlloc)], ["File system", `${kb(i.fsFree)} ${t("free of")} ${kb(i.fsTotal)}`]];
        } else if (id === "mp-ls") { const path = arg || this.files?.path || "/"; this.files = { path, list: await mp.list(path) }; }
        else if (id === "mp-open") { const data = await mp.read(arg); this.open = { path: arg, text: new TextDecoder().decode(data) }; }
        else if (id === "mp-save" && this.open) { await mp.write(this.open.path, new TextEncoder().encode(this.open.text)); this.log = t("Saved {file} to the board.", { file: this.open.path }); this.files = { path: this.files?.path ?? "/", list: await mp.list(this.files?.path ?? "/") }; }
        else if (id === "mp-run" && this.open) { this.tab = "shell"; this.shellLog = (this.shellLog + `\n# ${this.open.path}\n` + await mp.exec(this.open.text, 60_000)).slice(-MONITOR_LIMIT); }
        else if (id === "mp-rm") { await mp.remove(arg); this.files = { path: this.files?.path ?? "/", list: await mp.list(this.files?.path ?? "/") }; }
        else if (id === "mp-new") { const name = prompt(t("File name"), "main.py")?.trim(); if (name && /^[\w.-]{1,64}$/.test(name)) { this.open = { path: `${(this.files?.path ?? "/").replace(/\/$/, "")}/${name}`, text: "" }; } }
        else if (id === "mp-upload") { const f = await readFile("*/*"); if (f) { const path = `${(this.files?.path ?? "/").replace(/\/$/, "")}/${f.name.replace(/[^\w.-]/g, "_")}`; await mp.write(path, f.data); this.files = { path: this.files?.path ?? "/", list: await mp.list(this.files?.path ?? "/") }; } }
        else if (id === "mp-exec") {
          const input = this.root.querySelector<HTMLInputElement>("[data-shell-in]"), code = input?.value ?? "";
          if (!code.trim()) return;
          let out: string;
          try { out = await mp.exec(code); } catch (e) { out = String((e as Error).message); }
          this.shellLog = (this.shellLog + `\n>>> ${code}\n${out}`).slice(-MONITOR_LIMIT);
        } else if (id === "mp-stop") { await mp.interrupt(); this.shellLog += `\n${t("Interrupted.")}`; }
        else if (id === "mp-reset") { this.shellLog = (this.shellLog + "\n" + await mp.softReset()).slice(-MONITOR_LIMIT); }
      } finally { await mp.exit().catch(() => {}); }
    });
  }

  private async bootDrive(): Promise<FileSystemDirectoryHandle | null> {
    const pick = (window as unknown as { showDirectoryPicker?: (o: object) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
    if (!pick) throw new Error(t("This browser cannot open folders. Copy the UF2 to the drive yourself."));
    const dir = await pick({ mode: "readwrite" });
    try { await dir.getFileHandle("INFO_UF2.TXT"); }
    catch { throw new Error(t("This folder has no INFO_UF2.TXT, so it is not a BOOTSEL drive.")); }
    return dir;
  }

  private async writeUf2(tg: HwTarget) {
    const f = await readFile(".uf2,.bin");
    if (!f) return;
    const isUf2 = /\.uf2$/i.test(f.name), data = isUf2 ? f.data : encodeUf2(f.data, tg.family ?? FAMILIES.RP2040);
    const sum = inspectUf2(data), rp2040 = tg.family === FAMILIES.RP2040;
    if (rp2040 ? !sum.families.includes("RP2040") : sum.families.includes("RP2040") && !sum.families.some((n) => n.startsWith("RP2350"))) throw new Error(t("This UF2 is for {got}, not for this board's {want}.", { got: sum.families.join(", ") || "?", want: familyName(tg.family ?? 0) }));
    const name = isUf2 ? f.name.replace(/[^\w.-]/g, "_") : f.name.replace(/\.bin$/i, ".uf2").replace(/[^\w.-]/g, "_");
    let dir: FileSystemDirectoryHandle | null = null;
    try { dir = await this.bootDrive(); } catch (e) { download(name, new Blob([data as BlobPart])); this.log = `${diagnostic(e)} ${t("The UF2 was saved; copy it to the RPI-RP2 or RP2350 drive.")}`; return; }
    if (!dir) return;
    const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
    await w.write(data as BufferSource); await w.close();
    this.log = t("Copied {file} ({blocks} blocks, {families}). The board reboots into the new firmware when the copy completes.", { file: name, blocks: sum.blocks, families: sum.families.join(", ") });
  }

  private async bridgeTask(id: string) {
    const log = (s: string) => { this.log = (this.log + s).slice(-MONITOR_LIMIT); const el = this.root.querySelector(".sb-hw-log"); if (el) el.textContent = this.log; };
    this.log = "";
    this.active = { cancel: () => this.bridge.cancel() };
    if (id === "jtag-scan") {
      const r = await this.bridge.run("jtag-scan", {}, undefined, log);
      this.jtag = r.cables ?? [];
      const fpga = findDevice(this.jtag, /5CG|Cyclone ?V/i);
      this.setLink("jtag", this.jtag.some((c) => /USB-Blaster/i.test(c.name)) ? "detected" : "absent");
      this.setLink("power", fpga ? "inferred" : "configured");
      this.info = [["JTAG cables", String(this.jtag.length)], ...(fpga ? [["FPGA", `${fpga.cable.devices[fpga.device - 1].name} (${fpga.cable.devices[fpga.device - 1].idcode}) · ${t("device")} ${fpga.device}`] as [string, string]] : [])];
      if (r.code !== 0) throw new Error(t("jtagconfig ended with code {code}.", { code: String(r.code) }));
      return;
    }
    if (id === "sof-project" || id === "sof-file") {
      const bit = this.bench.project.bitstream;
      let data: Uint8Array, name: string;
      if (id === "sof-project" && bit) {
        data = fromBase64(bit.base64); name = bit.name;
        if (await sha256(data) !== bit.sha256) throw new Error(t("The embedded .sof does not match its SHA-256; it was not sent."));
      } else { const f = await readFile(".sof"); if (!f) return; data = f.data; name = f.name; }
      if (!this.jtag) { const r = await this.bridge.run("jtag-scan", {}, undefined, log); this.jtag = r.cables ?? []; }
      const fpga = findDevice(this.jtag, /5CG|Cyclone ?V/i);
      if (!fpga) throw new Error(t("No Cyclone V answered on the JTAG chain. Scan the chain and check power and the USB-Blaster cable."));
      const r = await this.bridge.run("quartus-program", { cable: fpga.cable.name, device: fpga.device }, data, log);
      if (r.code !== 0) throw new Error(t("quartus_pgm ended with code {code}; see the output below.", { code: String(r.code) }));
      this.log = `${t("Configured the FPGA with {file}.", { file: name })}\n${r.command}\n${r.output}`;
      return;
    }
    if (id === "ice-test" || id === "ofl-detect") {
      const r = await this.bridge.run(id === "ice-test" ? "iceprog-test" : "ofl-detect", {}, undefined, log);
      this.log = `${r.command}\n${r.output}`;
      if (r.code !== 0) throw new Error(t("The tool ended with code {code}.", { code: String(r.code) }));
      return;
    }
    if (id === "ice-flash" || id === "ice-sram") {
      const f = await readFile(".bin");
      if (!f) return;
      const tools = this.bridge.tools, action = tools?.iceprog ? "iceprog-program" : "ofl-program";
      const r = await this.bridge.run(action, { target: id === "ice-sram" ? "sram" : "flash" }, f.data, log);
      if (r.code !== 0) throw new Error(t("The tool ended with code {code}.", { code: String(r.code) }));
      this.log = `${r.command}\n${r.output}`;
    }
  }
}

async function bridgeScript(): Promise<string> {
  const [ws, bridge] = await Promise.all([import("../../tools/local-ws.mjs?raw"), import("../../tools/hw-bridge.mjs?raw")]);
  return joinBridge(ws.default, bridge.default);
}

function protocolName(p: Protocol): string {
  return ({ stk500: "STK500 (Optiboot)", "esp-rom": "Espressif ROM bootloader", micropython: "MicroPython REPL", uf2: "UF2 (BOOTSEL)", stm32: "STM32 bootloader (AN3155)", quartus: "Quartus Programmer (JTAG)", ice40: "iceprog / openFPGALoader", serial: "Serial" } as Record<Protocol, string>)[p];
}
