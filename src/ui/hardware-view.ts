import type { CableLink } from "../core/board.ts";
import { partDef } from "../circuit/catalog.ts";
import { c5gDevices, HwBridge, joinBridge, type JtagCable } from "../hw/bridge.ts";
import { EspRom } from "../hw/esp-rom.ts";
import { md5 } from "../hw/md5.ts";
import { MicroPython, MP_FILE_LIMIT, type MpFile } from "../hw/micropython.ts";
import { Cancelled, usbBridgeName, webSerial, WebSerialBytePort, type SerialOptions } from "../hw/port.ts";
import { hexDump, Stk500, toIntelHex, usedLength, vectorTable } from "../hw/stk500.ts";
import { STM32_FLASH, Stm32Boot } from "../hw/stm32.ts";
import { fpgaTarget, mcuTarget, type HwTarget, type Protocol } from "../hw/targets.ts";
import { encodeUf2, FAMILIES, inspectUf2, parseInfoUf2 } from "../hw/uf2.ts";
import { parseHex } from "../mcu/avr.ts";
import { download, esc } from "./dom.ts";
import { t } from "./i18n.ts";
import { hardwareDiagnostic } from "./hardware-translations.ts";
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
const VIEWER_BUILD = typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__;
const MONITOR_LIMIT = 64 * 1024;
const FILE_LIMIT = 16 * 1024 * 1024;
let nextView = 0;
const FORM_INPUTS = "[data-hw-baud], [data-hw-url], [data-hw-off], [data-hw-len], [data-mon-in], [data-mon-eol], [data-shell-in]";
const BAUDS = [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600];

const readFile = (accept: string, limit = FILE_LIMIT) => new Promise<{ name: string; data: Uint8Array } | null>((ok, fail) => {
  const input = document.createElement("input");
  input.type = "file"; input.accept = accept;
  input.oncancel = () => ok(null);
  input.onchange = () => {
    const f = input.files?.[0];
    if (!f) ok(null);
    else if (f.size > limit) fail(new Error(t("The file exceeds the limit of {size}.", { size: kb(limit) })));
    else if (f.size === 0) fail(new Error(t("The selected file is empty.")));
    else f.arrayBuffer().then((b) => ok({ name: f.name, data: new Uint8Array(b) }), fail);
  };
  input.click();
});

function fromBase64(value: string): Uint8Array {
  const decoded = atob(value), data = new Uint8Array(decoded.length);
  for (let i = 0; i < data.length; i++) data[i] = decoded.charCodeAt(i);
  return data;
}
const sha256 = async (data: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource))].map((b) => b.toString(16).padStart(2, "0")).join("");
const kb = (n: number) => n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`;
const hex32 = (n: number) => "0x" + (n >>> 0).toString(16).padStart(8, "0");

export class HardwareView {
  private readonly root: HTMLElement;
  private readonly uid = "sb-hw-" + ++nextView;
  private disposed = false;
  private cancelled = false;
  private connecting = false;
  private pendingWrite: Promise<void> | null = null;
  private renderedTarget = "";
  private renderedTab: Tab | null = null;
  private errorMessage = "";
  private progressState = { done: 0, total: 0, label: "" };
  private readonly bench: Workbench;
  private target: HwTarget | null = null;
  private tab: Tab = "board";
  private port: WebSerialBytePort | null = null;
  private autoEspReset = true;
  private portOptions: SerialOptions = { baudRate: 115200 };
  private readonly bridge = new HwBridge();
  private active: { cancel(): void } | null = null;
  private uf2: { name: string; data: Uint8Array; target: number; workaround: boolean } | null = null;
  private busy = false;
  private monitoring = false;
  private pump: Promise<void> | null = null;
  private monitorText = "";
  private monitorBytes = 0;
  private readonly plot = new SerialPlot();
  private decoder = new TextDecoder();
  private info: [string, string][] = [];
  private memory: { base: number; data: Uint8Array; note: string } | null = null;
  private jtag: JtagCable[] | null = null;
  private files: { path: string; list: MpFile[] } | null = null;
  private open: { path: string; text: string | null; bytes?: Uint8Array } | null = null;
  private shellLog = "";
  private log = "";
  private links: Partial<Record<CableLink, CableState>> = {};

  constructor(root: HTMLElement, bench: Workbench) {
    this.root = root;
    this.bench = bench;
    try { localStorage.removeItem("siliconbench:hw-bridge"); } catch { }
    this.bridge.onClose = () => { this.clearJtag(); this.render(); };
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

  shown() {
    if (this.busy || this.connecting) return;
    const targets = this.targets();
    if (this.target && !targets.some((target) => target.key === this.target?.key)) void this.changeTarget(targets[0]?.key ?? "");
    else this.render();
  }

  dispose() {
    this.disposed = true;
    this.cancelled = true;
    this.active?.cancel();
    void this.disconnectPort().catch(() => {});
    this.bridge.close();
  }

  private clearJtag() {
    this.jtag = null;
    this.setLink("jtag", "configured");
  }

  private checkTask() {
    if (this.cancelled || this.disposed || !this.targets().some((target) => target.key === this.target?.key)) throw new Cancelled();
  }

  private async disconnectPort() {
    const port = this.port;
    this.port = null;
    await this.stopMonitor();
    await port?.close();
  }

  private setLink(link: CableLink, state: CableState) { this.links[link] = state; this.bench.setCableState(link, state); }

  private render() {
    if (this.disposed) return;
    const focused = this.root.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const focusAttrs = focused?.getAttributeNames().filter((name) => name.startsWith("data-")) ?? [];
    const list = this.targets();
    this.target = list.find((x) => x.key === this.target?.key) ?? list[0] ?? null;
    const keep = this.renderedTarget === (this.target?.key ?? "") && this.renderedTab === this.tab;
    const values = new Map<string, string>();
    if (keep) this.root.querySelectorAll<HTMLInputElement | HTMLSelectElement>(FORM_INPUTS).forEach((input) => {
      const key = input.getAttributeNames().find((name) => name.startsWith("data-"));
      if (key && (key !== "data-hw-baud" || !this.port)) values.set(key, input.value);
    });
    this.renderedTarget = this.target?.key ?? "";
    const locked = this.busy || this.connecting ? " disabled" : "";
    const tg = this.target, tabs = tg ? TABS.filter(([id, , ok]) => {
      if ((id === "memory" || id === "program") && tg.protocols.includes("esp-rom")) return tg.espFlash;
      return ok(tg.protocols);
    }) : [];
    if (!tabs.some(([id]) => id === this.tab)) this.tab = "board";
    this.renderedTab = this.tab;
    const serial = !!webSerial(), needsSerial = tg?.protocols.some((p) => p !== "quartus" && p !== "ice40");
    const needsBridge = tg?.protocols.some((p) => p === "quartus" || p === "ice40");
    this.root.innerHTML = `<div class="sb-hw">
      <div class="sb-nb-bar"><h3 class="sb-tests-title">${icon("usb")}${t("Physical board")}</h3>
        <div class="sb-nb-tools">
          ${list.length > 1 ? `<label class="sb-hw-field">${t("Board")} <select data-hw-target${locked}>${list.map((x) => `<option value="${esc(x.key)}"${x.key === tg?.key ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>` : ""}
        </div></div>
      ${!tg ? `<p class="sb-note">${t("This project has no supported physical board.")}</p>` : `
      <p class="sb-note">${esc(tg.name)} · ${tg.protocols.filter((p) => p !== "serial").map((p) => esc(t(protocolName(p)))).join(" · ")}</p>
      <div class="sb-hw-links">
        ${needsSerial ? `<div class="sb-hw-link"><b>${t("Serial port")}</b>
          ${serial ? `<select data-hw-baud${this.port ? " disabled" : locked} aria-label="${t("Baud rate")}">${[...new Set([...(tg.bauds ?? []), ...BAUDS])].map((b) => `<option${b === (this.port ? this.portOptions.baudRate : tg.baud) ? " selected" : ""}>${b}</option>`).join("")}</select>
            ${this.port ? `<span class="sb-hw-ok">${esc(usbBridgeName(this.port.info.usbVendorId, this.port.info.usbProductId) || t("Connected"))}</span><button class="sb-btn" data-hw="disconnect"${locked}>${t("Disconnect")}</button>` : `<button class="sb-btn sb-primary" data-hw="connect"${locked}>${icon("usb")}<span>${t("Connect port")}</span></button>`}`
            : `<span class="sb-note">${t("Web Serial requires Chrome or Edge. Use the browser for serial access from the desktop app.")}</span>`}</div>` : ""}
        ${needsBridge ? `<div class="sb-hw-link"><b>${t("Local bridge")}</b>
          ${this.bridge.connected ? `<span class="sb-hw-ok">${t("Connected")}</span><button class="sb-btn" data-hw="bridge-off"${locked}>${t("Disconnect")}</button>`
            : `<input data-hw-url placeholder="ws://127.0.0.1:8766/?token=…" type="password" autocomplete="off"${locked} aria-label="${t("Bridge address")}" spellcheck="false"><button class="sb-btn sb-primary" data-hw="bridge"${locked}>${t("Connect bridge")}</button>
            <button class="sb-btn" data-hw="bridge-save">${icon("download")}<span>${t("Save bridge script")}</span></button>
            <span class="sb-note">${t("Run node siliconbench-hw-bridge.mjs and paste its address. Use --origin null for file exports or --origin with the exact hosted origin.")}</span>`}</div>` : ""}
      </div>
      ${tg.protocols.includes("esp-rom") ? `<label class="sb-hw-field"><input type="checkbox" data-esp-reset${this.autoEspReset ? " checked" : ""}${locked}> ${t("Automatically enter the ESP bootloader")}</label>` : ""}
      <div class="sb-seg sb-hw-tabs" role="tablist" aria-label="${t("Physical board")}">${tabs.map(([id, name]) => `<button class="sb-btn${id === this.tab ? " sb-primary" : ""}" role="tab" id="${this.uid}-${id}" data-hw-tab="${id}" aria-controls="${this.uid}-panel" tabindex="${id === this.tab ? 0 : -1}" aria-selected="${id === this.tab}" aria-disabled="${this.busy || this.connecting}">${t(id === "jtag" && tg.protocols.includes("ice40") ? "SPI flash" : name)}</button>`).join("")}</div>
      <div class="sb-hw-progress" data-hw-progress hidden><progress max="1" aria-label="${t("Operation progress")}"></progress><span role="status"></span><button class="sb-btn sb-ghost" data-hw="cancel"${this.cancelled || !this.active ? " disabled" : ""}>${t("Cancel")}</button></div>
      <div class="sb-error" data-hw-err role="alert" hidden></div>
      <section class="sb-hw-panel" id="${this.uid}-panel" role="tabpanel" data-hw-panel aria-labelledby="${this.uid}-${this.tab}" tabindex="0">${this.panel(tg)}</section>
      <details class="sb-hw-limits"><summary>${t("What this connection cannot do")}</summary><ul>${tg.limits.map((l) => `<li>${esc(t(l))}</li>`).join("")}</ul></details>
      <pre class="sb-hw-log" aria-label="${t("Programmer output")}"${this.log ? "" : " hidden"}>${esc(this.log)}</pre>`}
    </div>`;
    for (const [key, value] of values) {
      const input = this.root.querySelector<HTMLInputElement | HTMLSelectElement>("[" + key + "]");
      if (input) input.value = value;
    }
    this.wire();
    this.error(this.errorMessage);
    const { done, total, label } = this.progressState;
    this.progress(done, total, label);
    if (focused && focusAttrs.length) {
      const match = [...this.root.querySelectorAll<HTMLElement>("[" + focusAttrs[0] + "]")].find((el) =>
        focusAttrs.every((name) => el.getAttribute(name) === focused.getAttribute(name)) && !el.matches(":disabled"));
      (match ?? this.root.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'))?.focus({ preventScroll: true });
    }
    if (this.tab === "monitor") this.paintMonitor();
  }

  private panel(tg: HwTarget): string {
    const p = tg.protocols, viewer = VIEWER_BUILD || this.bench.viewer, run = (id: string, label: string, primary = false, disabled = false) => `<button class="sb-btn${primary ? " sb-primary" : ""}" data-run="${id}"${disabled || this.busy || this.connecting ? " disabled" : ""}>${t(label)}</button>`;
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
        </div>${this.memory ? this.memoryView(p) : `<p class="sb-note">${t("Read the board's flash through its bootloader.")}</p>`}`;
      case "files": return `<div class="sb-hw-actions">${run("mp-ls", "List files", true, !this.port)}${this.files && !viewer ? `${run("mp-upload", "Upload file", false, !this.port)}${run("mp-new", "New file", false, !this.port)}` : ""}</div>
        ${this.files ? `<p class="sb-note"><code>${esc(this.files.path)}</code></p><ul class="sb-hw-files">${this.files.path !== "/" ? `<li><button class="sb-btn sb-ghost" data-mp-dir="..">..</button></li>` : ""}${this.files.list.map((f) => `<li><button class="sb-btn sb-ghost" data-mp-${f.dir ? "dir" : "file"}="${esc(f.name)}">${icon(f.dir ? "folder" : "doc")}<span>${esc(f.name)}</span></button><span class="sb-note">${f.dir ? "" : kb(f.size)}</span>${!viewer && !f.dir ? `<button class="sb-btn sb-ghost sb-icon-only" data-mp-rm="${esc(f.name)}" aria-label="${t("Delete")}" title="${t("Delete")}">${icon("trash")}</button>` : ""}</li>`).join("")}</ul>` : ""}
        ${this.open ? `<div class="sb-hw-editor"><b>${esc(this.open.path)}</b>${this.open.text === null ? `<p class="sb-note">${t("Binary file. Save a copy to open it on your computer.")}</p>` : `<textarea data-mp-text aria-label="${t("File contents")}" spellcheck="false"${viewer || this.busy ? " readonly" : ""}>${esc(this.open.text)}</textarea>`}<div class="sb-hw-actions">${viewer || this.open.text === null ? "" : run("mp-save", "Save to board", true, !this.port)}${viewer || this.open.text === null ? "" : run("mp-run", "Run", false, !this.port)}<button class="sb-btn" data-hw="mp-download">${t("Save to computer")}</button></div></div>` : ""}`;
      case "shell": return viewer ? `<p class="sb-note">${t("The project viewer does not run MicroPython commands.")}</p>` : `<pre class="sb-hw-console" data-shell aria-live="polite">${esc(this.shellLog || t("MicroPython runs each line on the board through the raw REPL."))}</pre>
        <div class="sb-hw-actions"><input data-shell-in placeholder=">>> " aria-label="${t("MicroPython command")}" spellcheck="false"${this.port ? "" : " disabled"}>${run("mp-exec", "Run", true, !this.port)}${run("mp-stop", "Send interrupt", false, !this.port)}${run("mp-reset", "Soft reset", false, !this.port)}</div>`;
      case "monitor": return `<div class="sb-hw-actions">${this.monitoring ? `<button class="sb-btn" data-hw="mon-stop">${t("Pause")}</button>` : `<button class="sb-btn sb-primary" data-hw="mon-start"${this.port && !this.busy ? "" : " disabled"}>${t("Start monitor")}</button>`}
          <button class="sb-btn" data-hw="mon-clear">${t("Clear")}</button>${p.includes("stk500") || (p.includes("esp-rom") && this.autoEspReset) ? run("mon-reset", "Reset board", false, !this.port) : ""}</div>
        <pre class="sb-hw-console" data-monitor aria-live="off"></pre>
        ${viewer ? "" : `<div class="sb-hw-actions"><input data-mon-in placeholder="${t("Send to serial (Enter)")}" aria-label="${t("Send to serial (Enter)")}"${this.monitoring && !this.busy ? "" : " disabled"}><select data-mon-eol aria-label="${t("Line ending")}"><option value="lf">LF</option><option value="crlf">CR LF</option><option value="none">${t("None")}</option></select></div>`}
        <canvas role="img" class="sb-hw-plot" data-plot aria-label="${t("Serial plotter")}" height="150"></canvas>`;
      case "jtag": return `<div class="sb-hw-actions">${p.includes("quartus") ? run("jtag-scan", "Scan JTAG chain", true, !this.bridge.connected) : run("ice-test", "Read SPI flash ID", true, !this.bridge.connected)}</div>
        ${!p.includes("quartus") ? `<p class="sb-note">${t("iCEBreaker uses SPI. The flash ID appears in the programmer output.")}</p>` : this.jtag ? (this.jtag.length ? this.jtag.map((c) => `<section class="sb-panel"><h3>${esc(c.index)}) ${esc(c.name)}</h3><table class="sb-hw-table"><thead><tr><th>#</th><th>IDCODE</th><th>${t("Device")}</th></tr></thead><tbody>${c.devices.map((d, i) => `<tr><td>${i + 1}</td><td><code>${esc(d.idcode)}</code></td><td>${esc(d.name)}</td></tr>`).join("") || `<tr><td colspan="3">${t("No devices answered on this cable.")}</td></tr>`}</tbody></table></section>`).join("") : `<p class="sb-note">${t("No JTAG cable found. Check the USB cable and that the board is powered.")}</p>`) : `<p class="sb-note">${t("Scan with jtagconfig to list devices.")}</p>`}`;
      case "cables": return this.cablesPanel();
      case "report": return this.reportPanel();
    }
  }

  private boardRows(tg: HwTarget): [string, string][] {
    const rows: [string, string][] = [];
    const def = this.bench.board?.def;
    if (tg.key === "fpga" && def?.device) rows.push(["Device", `${def.device.family} ${def.device.part}`]);
    if (this.port && tg.protocols.includes("serial")) rows.push(["USB serial", usbBridgeName(this.port.info.usbVendorId, this.port.info.usbProductId) || t("unknown")]);
    if (this.bridge.tools) for (const [k, v] of Object.entries(this.bridge.tools)) if ((tg.protocols.includes("quartus") && /jtag|quartus/.test(k)) || (tg.protocols.includes("ice40") && /ice|FPGA/.test(k))) rows.push([k, v ?? t("not found")]);
    return [...rows, ...this.info];
  }

  private programPanel(tg: HwTarget, run: (id: string, label: string, primary?: boolean, disabled?: boolean) => string): string {
    const p = tg.protocols, viewer = VIEWER_BUILD || this.bench.viewer, partId = tg.key.startsWith("part:") ? tg.key.slice(5) : "";
    const hex = partId ? this.bench.circuit?.doc.firmware?.[partId] : undefined, bit = this.bench.project.bitstream;
    if (p.includes("quartus") && this.bench.board?.def.id !== "c5g") return `<p class="sb-note">${t("Quartus programming is supported for the C5G. JTAG scanning is available for this board.")}</p>`;
    if (p.includes("quartus")) return `${bit ? `<dl class="sb-hw-info"><dt>${t("Project bitstream")}</dt><dd>${esc(bit.name)} · ${kb(bit.base64.length * 3 / 4 - (bit.base64.endsWith("==") ? 2 : bit.base64.endsWith("=") ? 1 : 0))}</dd><dt>SHA-256</dt><dd><code>${esc(bit.sha256)}</code></dd></dl>` : `<p class="sb-note">${t("This project carries no .sof bitstream.")}</p>`}
      <div class="sb-hw-actions">${bit ? run("sof-project", "Program FPGA with the project's .sof", true, !this.bridge.connected) : ""}${viewer ? "" : run("sof-file", "Program FPGA with a .sof file", !bit, !this.bridge.connected)}</div>
      <p class="sb-note">${t("Quartus loads the .sof over JTAG into volatile FPGA memory.")}</p>`;
    if (p.includes("ice40")) return viewer ? `<p class="sb-note">${t("The project viewer does not program iCE40 boards.")}</p>` : `<div class="sb-hw-actions">${run("ice-flash", "Write bitstream to SPI flash", true, !this.bridge.connected)}${run("ice-sram", "Load bitstream into SRAM", false, !this.bridge.connected)}</div><p class="sb-note">${t("Choose the .bin that icepack produced. SPI flash keeps the design after power-off; SRAM does not.")}</p>`;
    const rows: string[] = [];
    if (p.includes("stk500")) rows.push(hex ? run("avr-project", "Upload the project's sketch", true, !this.port) : `<span class="sb-note">${t("This part has no sketch in the project.")}</span>`, viewer ? "" : run("avr-file", "Upload a .hex file", !hex, !this.port));
    if (p.includes("esp-rom") && !viewer) rows.push(run("esp-write", "Write a .bin to flash", true, !this.port), `<label class="sb-hw-field">${t("Offset")} <input data-hw-off value="0x0" size="10"></label>`);
    if (p.includes("uf2") && !viewer) rows.push(run("uf2-write", tg.family === FAMILIES.RP2040 ? "Prepare a .uf2 or .bin for BOOTSEL" : "Prepare a .uf2 for BOOTSEL", true) + ("showDirectoryPicker" in window ? run("uf2-copy", "Copy the prepared UF2 to BOOTSEL", false, !this.uf2) : "") + (this.uf2 ? run("uf2-save", "Save the prepared UF2", false) : ""));
    if (p.includes("stm32") && !viewer) rows.push(run("stm-write", "Erase and write a .bin", true, !this.port));
    const notes = [!viewer && tg.espFlash ? t("Use the offset from the firmware build. A classic ESP32 image merged from address 0 starts at 0x0. The ROM MD5 verifies the written region.") : "",
      !viewer && p.includes("uf2") ? t("Hold BOOTSEL while plugging in the board. Choose its drive or save the prepared UF2 and copy it manually.") : "",
      p.includes("stk500") ? t("Every page is read back and compared after writing.") : ""].filter(Boolean);
    return `<div class="sb-hw-actions">${rows.join("")}</div>${notes.map((n) => `<p class="sb-note">${esc(n)}</p>`).join("")}${viewer && !rows.some((r) => r.includes("data-run")) ? `<p class="sb-note">${t("The viewer uploads project firmware only.")}</p>` : ""}`;
  }

  private memoryView(p: Protocol[]): string {
    const m = this.memory!;
    const vectors = p.includes("stk500") && m.base === 0 ? `<table class="sb-hw-table"><thead><tr><th>${t("Vector")}</th><th>${t("Address")}</th><th>${t("Instruction")}</th></tr></thead><tbody>${vectorTable(m.data).map((v) => `<tr><td>${v.name}</td><td><code>0x${v.address.toString(16).padStart(4, "0")}</code></td><td><code>${esc(v.text)}</code></td></tr>`).join("")}</tbody></table>` : "";
    return `<p class="sb-note">${esc(m.note)}</p>${vectors}<pre class="sb-hw-dump">${esc(hexDump(m.data, m.base, 16384))}</pre>`;
  }

  private cablesPanel(): string {
    const cables = this.bench.board?.def.model3d?.cables ?? [];
    const descriptions: Record<CableLink, string> = {
      jtag: this.links.jtag === "detected" ? "Detected by jtagconfig." : "No confirmed match from the JTAG scan.",
      uart: "The USB adapter ID cannot identify the attached board.",
      power: "A JTAG response does not identify the power source."
    };
    return `<p class="sb-note">${t("Cable status is based on the most recent successful scan.")}</p>
      <ul class="sb-hw-cables">${cables.filter((c) => c.link).map((c) => `<li><b>${esc(t(c.name ?? c.kind))}</b><span class="sb-note">${t(descriptions[c.link!])}</span></li>`).join("")}</ul>
      ${this.jtag === null ? `<p class="sb-note">${t("Connect the bridge and scan the JTAG chain to check the cable.")}</p>` : ""}`;
  }

  private reportPanel(): string {
    const reports = this.bench.project.bitstream?.reports ?? [];
    if (!reports.length) return `<p class="sb-note">${t("This project carries no Quartus compilation summaries.")}</p>`;
    return reports.map((r) => `<section class="sb-panel"><h3>${esc(["Flow", "Analysis & Synthesis", "Fitter", "Timing Analyzer"].includes(r.name) ? t(r.name) : r.name)}</h3><pre class="sb-hw-dump">${esc(r.text)}</pre></section>`).join("");
  }

  private wire() {
    const r = this.root;
    r.querySelector<HTMLSelectElement>("[data-hw-target]")?.addEventListener("change", (e) => {
      void this.changeTarget((e.target as HTMLSelectElement).value);
    });
    r.querySelector<HTMLInputElement>("[data-esp-reset]")?.addEventListener("change", (e) => {
      this.autoEspReset = (e.target as HTMLInputElement).checked;
      this.render();
    });
    const tabs = [...r.querySelectorAll<HTMLButtonElement>("[data-hw-tab]")];
    tabs.forEach((button, index) => {
      const select = (tab: HTMLButtonElement) => {
        if (this.busy || this.connecting) return;
        this.tab = tab.dataset.hwTab as Tab;
        this.render();
        document.getElementById(this.uid + "-" + this.tab)?.focus();
      };
      button.onclick = () => select(button);
      button.onkeydown = (e) => {
        const next = { ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length,
          Home: 0, End: tabs.length - 1 }[e.key];
        if (next === undefined) return;
        e.preventDefault();
        select(tabs[next]);
      };
    });
    r.querySelectorAll<HTMLElement>("[data-hw]").forEach((b) => { b.onclick = () => void this.action(b.dataset.hw!); });
    r.querySelectorAll<HTMLElement>("[data-run]").forEach((b) => { b.onclick = () => void this.task(b.dataset.run!); });
    r.querySelectorAll<HTMLElement>("[data-mp-dir]").forEach((b) => { b.onclick = () => { const n = b.dataset.mpDir!, cur = this.files?.path ?? "/"; void this.task("mp-ls", n === ".." ? cur.replace(/\/[^/]+\/?$/, "") || "/" : `${cur.replace(/\/$/, "")}/${n}`); }; });
    r.querySelectorAll<HTMLElement>("[data-mp-file]").forEach((b) => { b.onclick = () => void this.task("mp-open", `${(this.files?.path ?? "/").replace(/\/$/, "")}/${b.dataset.mpFile}`); });
    r.querySelectorAll<HTMLElement>("[data-mp-rm]").forEach((b) => { b.onclick = () => { const path = `${(this.files?.path ?? "/").replace(/\/$/, "")}/${b.dataset.mpRm}`; if (confirm(t("Delete {file} from the board? This cannot be undone.", { file: path }))) void this.task("mp-rm", path); }; });
    r.querySelector<HTMLTextAreaElement>("[data-mp-text]")?.addEventListener("input", (e) => { if (this.open) this.open.text = (e.target as HTMLTextAreaElement).value; });
    const shell = r.querySelector<HTMLInputElement>("[data-shell-in]");
    shell?.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); void this.task("mp-exec"); } });
    const mon = r.querySelector<HTMLInputElement>("[data-mon-in]");
    mon?.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing || !this.port || !this.monitoring || this.busy || this.pendingWrite) return;
      e.preventDefault();
      const selected = r.querySelector<HTMLSelectElement>("[data-mon-eol]")?.value;
      const eol = selected === "crlf" ? "\r\n" : selected === "none" ? "" : "\n";
      const port = this.port;
      this.pendingWrite = port.write(new TextEncoder().encode(mon.value + eol))
        .catch((e) => this.error(hardwareDiagnostic(e))).finally(() => { this.pendingWrite = null; });
      mon.value = "";
    });
  }

  private async changeTarget(key: string) {
    if (this.busy || this.connecting || key === this.target?.key) return;
    this.connecting = true;
    try { await this.disconnectPort(); }
    catch (e) { this.error(hardwareDiagnostic(e)); }
    finally {
      this.target = this.targets().find((x) => x.key === key) ?? null;
      this.info = [];
      this.memory = this.files = this.open = this.uf2 = null;
      this.monitorText = this.shellLog = this.log = "";
      this.resetMonitorData();
      this.connecting = false;
      this.render();
    }
  }

  private error(message: string) {
    this.errorMessage = message;
    const el = this.root.querySelector<HTMLElement>("[data-hw-err]");
    if (el) { el.hidden = !message; el.textContent = message; }
  }

  private progress(done: number, total: number, label = "") {
    this.progressState = { done, total, label };
    const el = this.root.querySelector<HTMLElement>("[data-hw-progress]");
    if (!el) return;
    el.hidden = total <= 0;
    const bar = el.querySelector("progress")!;
    if (done < 0) bar.removeAttribute("value");
    else bar.value = total ? Math.min(done / total, 1) : 0;
    const cancel = el.querySelector("button")!;
    cancel.disabled = this.cancelled || !this.active;
    el.querySelector("span")!.textContent = label || (total ? `${Math.round((done / total) * 100)} %` : "");
  }

  private baud(): number { return Number(this.root.querySelector<HTMLSelectElement>("[data-hw-baud]")?.value) || this.target?.baud || 115200; }

  private async action(id: string) {
    if (id === "cancel") {
      this.cancelled = true;
      this.active?.cancel();
      const button = this.root.querySelector<HTMLButtonElement>('[data-hw="cancel"]');
      if (button) button.disabled = true;
      return;
    }
    if (this.busy || this.connecting || this.disposed) return;
    this.error("");
    const connection = ["connect", "disconnect", "bridge", "bridge-off"].includes(id);
    try {
      if (connection) {
        this.connecting = true;
        this.render();
      }
      if (id === "connect") {
        this.portOptions = { baudRate: this.baud() };
        const port = await WebSerialBytePort.request(this.portOptions);
        if (this.disposed || port.error) {
          await port.close();
          if (port.error) throw port.error;
        } else {
          this.port = port;
          this.autoEspReset = port.info.usbVendorId !== 0x303a;
          port.onFailure = (error) => {
            if (!this.busy && this.port === port) void this.dropPort(port, error);
          };
          this.resetMonitorData();
        }
      } else if (id === "disconnect") {
        await this.disconnectPort();
        this.info = [];
        this.memory = this.files = this.open = null;
      } else if (id === "bridge") {
        const url = this.root.querySelector<HTMLInputElement>("[data-hw-url]")?.value.trim() ?? "";
        await this.bridge.connect(url);
      } else if (id === "bridge-off") {
        this.bridge.close();
        this.clearJtag();
      } else if (id === "bridge-save") download("siliconbench-hw-bridge.mjs", await bridgeScript(), "text/javascript");
      else if (id === "mon-start") { this.startMonitor(); this.render(); }
      else if (id === "mon-stop") { await this.stopMonitor(); this.render(); }
      else if (id === "mon-clear") { this.monitorText = ""; this.resetMonitorData(); this.paintMonitor(); }
      else if (id === "save-bin" && this.memory) download("flash-" + hex32(this.memory.base) + ".bin", new Blob([this.memory.data as BlobPart]));
      else if (id === "save-hex" && this.memory) download("flash.hex", toIntelHex(this.memory.data), "text/plain");
      else if (id === "mp-download" && this.open) download(this.open.path.split("/").pop() || "file.py",
        this.open.bytes && this.open.text === null ? new Blob([this.open.bytes as BlobPart]) : this.open.text ?? "", "text/plain");
    } catch (e) {
      if (!["NotFoundError", "AbortError"].includes((e as Error)?.name)) this.error(hardwareDiagnostic(e));
    } finally {
      if (connection) {
        this.connecting = false;
        this.render();
      }
    }
  }

  private resetMonitorData() {
    this.decoder = new TextDecoder();
    this.monitorBytes = 0;
    this.plot.clear();
  }

  private startMonitor() {
    const port = this.port;
    if (!port || this.monitoring || this.disposed) return;
    this.monitoring = true;
    this.pump = (async () => {
      try {
        while (this.monitoring && this.port === port) {
          const chunk = await port.read(200);
          if (!chunk.length) continue;
          const text = this.decoder.decode(chunk, { stream: true });
          this.plot.update(text, this.monitorBytes, this.monitorBytes === 0);
          this.monitorBytes += text.length;
          this.monitorText = (this.monitorText + text).slice(-MONITOR_LIMIT);
          this.paintMonitor();
        }
      } catch (e) {
        this.monitoring = false;
        if (this.port === port) {
          await this.dropPort(port, e);
        }
      }
    })();
  }

  private async dropPort(port: WebSerialBytePort, error: unknown) {
    if (this.port !== port) return;
    this.port = null;
    this.monitoring = false;
    this.info = [];
    this.error(hardwareDiagnostic(error));
    this.render();
    await this.pendingWrite;
    await port.close().catch(() => {});
  }

  private async stopMonitor() {
    this.monitoring = false;
    await this.pump;
    this.pump = null;
    await this.pendingWrite;
  }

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
    this.checkTask();
    if (this.port !== port) throw new Error(t("The serial port disconnected"));
    const before = this.portOptions;
    const changed = opt.baudRate !== before.baudRate || (opt.parity ?? "none") !== (before.parity ?? "none");
    let failed = false;
    try {
      if (changed) await port.reopen(opt);
      this.checkTask();
      port.clearInput();
      return await run(port);
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      try {
        if (this.disposed) await port.close();
        else if (port.error) await this.dropPort(port, port.error);
        else if (changed) await port.reopen(before);
        port.clearInput();
        this.decoder = new TextDecoder();
        if (resume && this.port === port && !this.cancelled) this.startMonitor();
      } catch (error) {
        if (this.port === port) this.port = null;
        await port.close().catch(() => {});
        if (!failed) throw error;
      }
    }
  }

  private job(job: { cancel(): void }) {
    this.active = job;
    this.progress(-1, 1, t("Working…"));
  }

  private async task(id: string, arg = "") {
    if (this.busy || this.connecting || this.disposed || !this.target) return;
    const tg = this.target;
    if ((VIEWER_BUILD || this.bench.viewer) && ["avr-file", "esp-write", "stm-write", "uf2-write", "uf2-copy", "uf2-save", "sof-file", "ice-flash", "ice-sram", "mp-exec", "mp-stop", "mp-reset", "mp-run", "mp-new", "mp-save", "mp-upload", "mp-rm"].includes(id)) return;
    this.busy = true;
    this.cancelled = false;
    this.error("");
    this.log = "";
    if (id.startsWith("avr-") || id.startsWith("esp-") || id.startsWith("stm-") || id === "mp-info" || id === "uf2-info") this.info = [];
    if (["avr-read", "esp-read", "stm-read"].includes(id)) this.memory = null;
    this.render();
    this.progress(-1, 1, t("Working…"));
    const bar = (d: number, n: number) => this.progress(d, n);
    try {
      if (id.startsWith("avr-")) {
        const image = id === "avr-project" ? parseHex(this.bench.circuit!.doc.firmware![tg.key.slice(5)]) : !VIEWER_BUILD && id === "avr-file" ? await this.pickHex() : null;
        if ((id === "avr-project" || id === "avr-file") && !image) return;
        await this.withPort({ baudRate: this.portOptions.baudRate }, async (port) => {
          const avr = new Stk500(port);
          this.job(avr);
          await avr.reset();
          await avr.sync();
          const info = await avr.identify();
          this.info = [["Chip", info.chip], ["Signature", info.signature], ["Reported bootloader version", info.bootloader], ["Upload limit", kb(info.appLimit)]];
          if (id === "avr-id") await avr.leave();
          if (id === "avr-read") {
            const data = await avr.read(0, 0x8000, bar);
            this.memory = { base: 0, data, note: this.compareSketch(tg, data) };
          }
          if (image) this.log = t("Uploaded and verified {n} bytes.", { n: await avr.write(image, info.appLimit, bar) });
        });
      } else if (id.startsWith("esp-")) {
        const off = id === "esp-id" ? 0 : this.number("[data-hw-off]", 0), len = id === "esp-read" ? this.number("[data-hw-len]", 0x1000) : 0;
        if (len > 1 << 20) throw new Error(t("Read at most 1 MB at a time."));
        const file = !VIEWER_BUILD && id === "esp-write" ? await readFile(".bin") : null;
        if (id === "esp-write" && !file) return;
        if (!VIEWER_BUILD && file && !confirm(t("Erase the affected ESP32 flash sectors and write {file} at {off}?", { file: file.name, off: hex32(off) }))) return;
        await this.withPort({ baudRate: 115200 }, async (port) => {
          const esp = new EspRom(port);
          this.job(esp);
          if (this.autoEspReset) await esp.resetIntoBootloader();
          try {
            await esp.sync();
            const info = await esp.identify();
            this.info = [["Chip", info.chip || t("unknown")], ["MAC", info.mac || "—"], ["Flash", info.flashId === undefined ? "—" :
              (info.flashSize ? kb(info.flashSize) + " · " : "") + info.flashMaker + " · ID " + hex32(info.flashId)]];
            if (id !== "esp-id" && esp.chip !== "ESP32") throw new Error(t("Flash reading and writing are offered for the classic ESP32 only. Use esptool for this chip."));
            if (id === "esp-read") this.memory = { base: off, data: await esp.readFlash(off, len, bar), note: t("Flash") + " " + hex32(off) + " – " + hex32(off + len - 1) };
            if (!VIEWER_BUILD && file) {
              await esp.writeFlash(off, file.data, bar);
              this.progress(-1, 1, t("Verifying flash…"));
              const remote = await esp.md5(off, file.data.length), local = md5(file.data);
              if (remote !== local) throw new Error(t("The board's MD5 ({remote}) differs from the file ({local}).", { remote, local }));
              this.log = t("Wrote {file} at {off}; MD5 {md5} matches.", { file: file.name, off: hex32(off), md5: local });
            }
          } catch (error) {
            if (this.autoEspReset && !this.cancelled && !this.disposed) await esp.hardReset().catch(() => {});
            throw error;
          }
          if (this.autoEspReset && !this.disposed) await esp.hardReset();
        });
      } else if (id.startsWith("stm-")) {
        const len = id === "stm-read" ? this.number("[data-hw-len]", 0x10000) : 0;
        const file = !VIEWER_BUILD && id === "stm-write" ? await readFile(".bin", 64 * 1024) : null;
        if (id === "stm-write" && !file) return;
        if (!VIEWER_BUILD && file && !confirm(t("Erase the whole STM32 flash and write {file}?", { file: file.name }))) return;
        await this.withPort({ baudRate: 115200, parity: "even" }, async (port) => {
          const stm = new Stm32Boot(port);
          this.job(stm);
          await stm.init();
          const info = await stm.identify();
          this.info = [["Product", t(info.product)], ["Bootloader", info.version], ["Commands", info.commands.map((c) => "0x" + c.toString(16).padStart(2, "0")).join(" ")]];
          if (id === "stm-read") {
            stm.checkFlash(info, len);
            this.memory = { base: STM32_FLASH, data: await stm.read(STM32_FLASH, len, bar), note: t("Flash") + " " + hex32(STM32_FLASH) };
          }
          if (!VIEWER_BUILD && file) {
            stm.checkFlash(info, file.data.length, true);
            await stm.read(STM32_FLASH, 4);
            this.progress(-1, 1, t("Erasing flash…"));
            await stm.eraseAll();
            const size = file.data.length;
            await stm.write(STM32_FLASH, file.data, (done) => bar(done, size * 2));
            const back = await stm.read(STM32_FLASH, size, (done) => bar(size + done, size * 2));
            if (back.some((b, i) => b !== file.data[i])) throw new Error(t("Verification failed after writing."));
            this.log = t("Wrote and verified {n} bytes.", { n: size }) + " " + t("Set BOOT0 to 0 and reset to start the firmware.");
          }
        });
      } else if (id.startsWith("mp-")) await this.micropython(id, arg, bar);
      else if (id === "uf2-info") this.info = Object.entries((await this.bootDrive("read", tg.family!)).info);
      else if (!VIEWER_BUILD && id === "uf2-write") await this.prepareUf2(tg);
      else if (!VIEWER_BUILD && (id === "uf2-copy" || id === "uf2-save")) await this.writeUf2(id === "uf2-save");
      else if (id === "mon-reset") await this.withPort(this.portOptions, async (port) => {
        if (tg.protocols.includes("esp-rom")) await new EspRom(port).hardReset();
        else await new Stk500(port).reset();
      });
      else await this.bridgeTask(id);
    } catch (e) {
      const missing = (e as { missing?: unknown })?.missing;
      if (typeof missing === "string") this.error(t("{tool} was not found. Check the bridge's programmer setup.", { tool: missing }));
      else if (!(e instanceof Cancelled) && (e as Error)?.name !== "AbortError" && !this.cancelled) this.error(hardwareDiagnostic(e));
    } finally {
      if (this.cancelled && !this.disposed) this.error(t("Cancelled. Check the board before retrying."));
      this.active = null;
      this.busy = false;
      this.progress(0, 0);
      this.shown();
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
    if (VIEWER_BUILD) return null;
    const f = await readFile(".hex,.ihex");
    return f ? parseHex(new TextDecoder().decode(f.data)) : null;
  }

  private compareSketch(tg: HwTarget, flash: Uint8Array): string {
    const hex = this.bench.circuit?.doc.firmware?.[tg.key.slice(5)];
    if (!hex) return t("Read 32 KB of flash. The project has no sketch for this part to compare with.");
    const image = parseHex(hex), n = usedLength(image);
    if (!n) return t("The project sketch has no program bytes to compare.");
    for (let i = 0; i < n; i++) if (image[i] !== flash[i]) return t("The board's flash differs from the project's sketch from address 0x{a}.", { a: i.toString(16) });
    return t("The board's flash matches the project's sketch ({n} bytes).", { n });
  }

  private async micropython(id: string, arg: string, progress: (done: number, total: number) => void) {
    const dir = this.files?.path ?? "/";
    const pathInDir = (name: string) => dir.replace(/\/$/, "") + "/" + name;
    if (!VIEWER_BUILD && id === "mp-new") {
      const name = prompt(t("File name"), "main.py")?.trim();
      if (!name) return;
      if (!/^[\w.-]{1,64}$/.test(name) || name === "." || name === "..") throw new Error(t("Use a file name of up to 64 letters, digits, dots, hyphens or underscores."));
      if (this.files?.list.some((f) => f.name === name)) throw new Error(t("A file or folder already has that name."));
      this.open = { path: pathInDir(name), text: "" };
      return;
    }
    const file = !VIEWER_BUILD && id === "mp-upload" ? await readFile("*/*", MP_FILE_LIMIT) : null;
    if (id === "mp-upload" && !file) return;
    if (!VIEWER_BUILD && file && this.files?.list.some((f) => f.name === file.name) &&
        !confirm(t("Replace {file} on the board?", { file: file.name }))) return;
    const input = this.root.querySelector<HTMLInputElement>("[data-shell-in]");
    const code = input?.value ?? "";
    const opened = this.open;
    await this.withPort({ baudRate: 115200 }, async (port) => {
      const mp = new MicroPython(port);
      this.job(mp);
      const refresh = async (path = dir) => { this.files = { path, list: await mp.list(path) }; };
      const append = (output: string) => { this.shellLog = (this.shellLog + "\n" + output).slice(-MONITOR_LIMIT); };
      let failed = false;
      try {
        if (id === "mp-info") {
          const i = await mp.info();
          this.info = [["Firmware", i.implementation + " · " + i.release], ["Machine", i.machine], ["Unique ID", i.uniqueId || "—"],
            ["CPU clock", (i.freqHz / 1e6).toFixed(0) + " MHz"], ["Heap free", kb(i.memFree)], ["Heap used", kb(i.memAlloc)],
            ["File system", t("{free} free of {total}", { free: kb(i.fsFree), total: kb(i.fsTotal) })]];
        } else if (id === "mp-ls") await refresh(arg || dir);
        else if (id === "mp-open") {
          const bytes = await mp.read(arg);
          let text: string | null = null;
          try {
            const decoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
            if (!decoded.includes("\0")) text = decoded;
          } catch { }
          this.open = { path: arg, text, bytes };
        } else if (!VIEWER_BUILD && id === "mp-save" && opened?.text != null) {
          await mp.write(opened.path, new TextEncoder().encode(opened.text), progress);
          this.log = t("Saved {file} to the board.", { file: opened.path });
          await refresh();
        } else if (!VIEWER_BUILD && id === "mp-run" && opened?.text != null) {
          this.tab = "shell";
          append("# " + opened.path + "\n" + await mp.exec(opened.text, 60_000));
        } else if (!VIEWER_BUILD && id === "mp-rm") {
          await mp.remove(arg);
          if (this.open?.path === arg) this.open = null;
          await refresh();
        } else if (!VIEWER_BUILD && file) {
          await mp.write(pathInDir(file.name), file.data, progress);
          this.log = t("Saved {file} to the board.", { file: file.name });
          await refresh();
        } else if (!VIEWER_BUILD && id === "mp-exec" && code.trim()) {
          if (input) input.value = "";
          append(">>> " + code);
          append(await mp.exec(code, 60_000));
        } else if (!VIEWER_BUILD && id === "mp-stop") {
          await mp.interrupt();
          append(t("Interrupt sent to the board."));
        } else if (!VIEWER_BUILD && id === "mp-reset") {
          await mp.softReset();
          append(t("MicroPython reported a soft reboot."));
        }
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        try { await mp.exit(); }
        catch (error) { if (!failed) throw error; }
      }
    });
  }

  private async bootDrive(mode: "read" | "readwrite", target: number) {
    const browser = window as Window & { showDirectoryPicker?: (o: { mode: string }) => Promise<FileSystemDirectoryHandle> };
    if (!browser.showDirectoryPicker) throw new Error(t("This browser cannot open folders. Copy the UF2 to the drive yourself."));
    const dir = await browser.showDirectoryPicker({ mode });
    this.checkTask();
    const handle = await dir.getFileHandle("INFO_UF2.TXT").catch(() => {
      throw new Error(t("The selected folder has no INFO_UF2.TXT."));
    });
    const file = await handle.getFile();
    if (file.size > 4096) throw new Error(t("Invalid BOOTSEL drive information."));
    const info = parseInfoUf2(await file.text());
    const expected = target === FAMILIES.RP2040 ? "RPI-RP2" : "RP2350";
    if (info["Board-ID"] !== expected || !Object.keys(info).some((line) => /^UF2 Bootloader v[\d.]+$/.test(line))) {
      throw new Error(t("The selected folder does not report the expected BOOTSEL board ID ({id}).", { id: expected }));
    }
    return { dir, info };
  }

  private async prepareUf2(tg: HwTarget) {
    if (VIEWER_BUILD) return;
    this.uf2 = null;
    const target = tg.family!;
    const rp2040 = target === FAMILIES.RP2040;
    const file = await readFile(rp2040 ? ".uf2,.bin" : ".uf2");
    if (!file) return;
    this.checkTask();
    const isUf2 = /\.uf2$/i.test(file.name);
    if (!isUf2 && !(rp2040 && /\.bin$/i.test(file.name))) throw new Error(t("Choose a UF2 built for the selected board."));
    const data = isUf2 ? file.data : encodeUf2(file.data, target);
    const summary = inspectUf2(data, target);
    const name = (isUf2 ? file.name : file.name.replace(/\.bin$/i, ".uf2")).replace(/[^\w.-]/g, "_");
    this.uf2 = { name, data, target, workaround: summary.workaround };
    this.log = t("Prepared {file} for BOOTSEL.", { file: name });
  }

  private async writeUf2(save: boolean) {
    if (VIEWER_BUILD) return;
    const prepared = this.uf2;
    if (!prepared) return;
    if (save) {
      if (prepared.workaround && !confirm(t("This UF2 includes the RP2350 A2 E10 workaround, which can erase a flash sector containing user data. Continue?"))) return;
      download(prepared.name, new Blob([prepared.data as BlobPart]));
      this.log = t("The UF2 was saved; copy it to the RPI-RP2 or RP2350 drive.");
      return;
    }
    const { dir } = await this.bootDrive("readwrite", prepared.target);
    const warning = prepared.workaround ? t("This UF2 includes the RP2350 A2 E10 workaround, which can erase a flash sector containing user data. Continue?")
      : t("Copy {file} to the selected BOOTSEL drive?", { file: prepared.name });
    if (!confirm(warning)) return;
    this.checkTask();
    const writer = await (await dir.getFileHandle(prepared.name, { create: true })).createWritable();
    try {
      await writer.write(prepared.data as BufferSource);
      await writer.close();
    } catch (error) {
      await writer.abort().catch(() => {});
      throw error;
    }
    this.log = t("File copied to the BOOTSEL drive. Firmware boot was not verified.");
  }

  private async bridgeTask(id: string) {
    const append = (text: string) => {
      this.log = (this.log + text).slice(-MONITOR_LIMIT);
      const el = this.root.querySelector<HTMLElement>(".sb-hw-log");
      if (el) { el.hidden = false; el.textContent = this.log; }
    };
    const run = async (...args: Parameters<HwBridge["run"]>) => {
      this.checkTask();
      const result = await this.bridge.run(...args);
      this.log = result.command + "\n" + result.output.slice(-MONITOR_LIMIT);
      this.checkTask();
      if (result.code !== 0) throw new Error(t("Programmer process failed ({code}). See its output.", { code: result.code ?? t("terminated") }));
      return result;
    };
    const scan = async () => {
      this.clearJtag();
      const result = await run("jtag-scan", {}, undefined, append);
      if (!result.cables) throw new Error(t("The hardware bridge returned no JTAG scan data."));
      this.jtag = result.cables;
      const matches = c5gDevices(this.jtag);
      if (this.bench.board?.def.id === "c5g") {
        if (matches.length === 1) this.setLink("jtag", "detected");
        else if (!this.jtag.some((c) => /^USB-Blaster(?:II)?\b/i.test(c.name))) this.setLink("jtag", "absent");
      }
      return matches;
    };
    if (id === "jtag-scan") {
      this.job({ cancel: () => this.bridge.cancel() });
      await scan();
      return;
    }
    if (id === "sof-project" || id === "sof-file") {
      if (this.bench.board?.def.id !== "c5g") return;
      const bit = this.bench.project.bitstream;
      let data: Uint8Array, name: string;
      if (id === "sof-project") {
        if (!bit) return;
        data = fromBase64(bit.base64);
        name = bit.name;
        if (!crypto.subtle) throw new Error(t("SHA-256 verification requires a secure browser context."));
        if (await sha256(data) !== bit.sha256) throw new Error(t("The embedded .sof does not match its SHA-256; it was not sent."));
      } else {
        if (VIEWER_BUILD) return;
        const file = await readFile(".sof", 24 * 1024 * 1024);
        if (!file) return;
        if (!/\.sof$/i.test(file.name)) throw new Error(t("Choose a Quartus .sof file."));
        ({ data, name } = file);
      }
      this.job({ cancel: () => this.bridge.cancel() });
      const matches = await scan();
      if (matches.length !== 1) throw new Error(t("Connect exactly one C5G-compatible JTAG device before programming."));
      const { cable, device } = matches[0];
      if (!confirm(t("Program {cable}, device {device}, with {file}? Continue only if you trust this bitstream.", { cable: cable.name, device, file: name }))) return;
      await run("quartus-program", { cable: cable.name, device }, data, append);
      this.log = t("Quartus reported successful JTAG programming of {file}.", { file: name }) + "\n" + this.log;
      return;
    }
    const installed = this.bridge.tools;
    if (id === "ice-test") {
      this.job({ cancel: () => this.bridge.cancel() });
      await run(installed?.iceprog ? "iceprog-test" : "ofl-detect", {}, undefined, append);
    } else if (!VIEWER_BUILD && (id === "ice-flash" || id === "ice-sram")) {
      const file = await readFile(".bin");
      if (!file) return;
      if (!/\.bin$/i.test(file.name)) throw new Error(t("Choose a .bin bitstream for iCEBreaker."));
      const target = id === "ice-sram" ? "sram" : "flash";
      if (!confirm(t("Load {file} into {memory} on the connected iCEBreaker?", { file: file.name, memory: t(target === "sram" ? "SRAM" : "SPI flash") }))) return;
      this.job({ cancel: () => this.bridge.cancel() });
      await run(installed?.iceprog ? "iceprog-program" : "ofl-program", { target }, file.data, append);
      this.log = t("The programmer finished. Confirm that the design is running on the board.") + "\n" + this.log;
    }
  }

}

async function bridgeScript(): Promise<string> {
  const [ws, bridge] = await Promise.all([import("../../tools/bridges/local-ws.mjs?raw"), import("../../tools/bridges/hw-bridge.mjs?raw")]);
  return joinBridge(ws.default, bridge.default);
}

function protocolName(p: Protocol): string {
  return ({ stk500: "STK500 (Optiboot)", "esp-rom": "Espressif ROM bootloader", micropython: "MicroPython REPL", uf2: "UF2 (BOOTSEL)", stm32: "STM32 bootloader (AN3155)", quartus: "Quartus Programmer (JTAG)", ice40: "iceprog / openFPGALoader", serial: "Serial" } as Record<Protocol, string>)[p];
}
