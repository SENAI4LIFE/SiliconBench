import { normalizeProject, PROJECT_FORMAT, PROJECT_FORMAT_VERSION, type ProjectPackage } from "../core/project.ts";
import { GENERIC, isVhdl, SOURCE_LIMITS, synthesize, synthesizeVhdl, validateSources, validateTop, VHDL_STANDARDS, type SourceFile, type VhdlOptions } from "../core/synth.ts";
import { diagnostic } from "./diagnostics.ts";
import { $, esc, h } from "./dom.ts";
import { bridgeAddress } from "./bridge-address.ts";
import { GHDL_BRIDGE_START, ghdlBridge } from "./ghdl-link.ts";
import { t } from "./i18n.ts";
import { loadYosys } from "./yosys-loader.ts";

interface EditorOptions {
  boards: { id: string; name: string }[];
  project?: ProjectPackage;
  board?: string;
  clockHz?: number;
  top?: string;
  open(project: ProjectPackage): Promise<boolean>;
}

export function editHdl(options: EditorOptions): void {
  const original = options.project;
  const dialog = h("dialog", { class: "sb-hdl-editor", "aria-labelledby": "sb-hdl-title" });
  dialog.innerHTML = `<form>
    <h2 id="sb-hdl-title">${t(original ? "Edit HDL" : "Write Verilog")}</h2>
    <fieldset data-fields>
      <div class="sb-form">
        <label>${t("Board")}<select class="sb-select" data-board>${options.boards.map(b => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join("")}</select></label>
        <label>${t("Top entity")}<input class="sb-input" data-top required maxlength="128"></label>
        <label>${t("Clock (Hz)")}<input class="sb-input" data-clock type="number" min="1" max="1000000000" step="any" required></label>
      </div>
      <h3>${t("Source files")}</h3>
      <p class="sb-note">${t("Up to 32 .v/.sv or .vhd/.vhdl files, 1 MiB per file and 4 MiB total. File order is compilation order.")}</p>
      <div data-sources></div>
      <div class="sb-group"><button type="button" class="sb-btn" data-add>${t("Add source")}</button>
        <label class="sb-btn">${t("Upload sources")}<input class="sb-visually-hidden" type="file" accept=".v,.sv,.vhd,.vhdl" multiple data-upload></label></div>
      <section data-vhdl hidden>
        <h3>${t("VHDL with GHDL")}</h3>
        <p class="sb-note">${t("VHDL is synthesised by GHDL on this computer through a local bridge. Start it with: node tools/bridges/ghdl-bridge.mjs, then paste the address it prints.")}</p>
        <div class="sb-form">
          <label>${t("GHDL bridge address")}<input class="sb-input" data-ghdl-url placeholder="ws://127.0.0.1:8767/?token=…" spellcheck="false" autocomplete="off"></label>
          <label>${t("VHDL standard")}<select class="sb-select" data-std>${VHDL_STANDARDS.map(v => `<option value="${v}">${{ "08": "VHDL-2008", "93c": "VHDL-1993", "87": "VHDL-1987" }[v]}</option>`).join("")}</select></label>
          <label>${t("Generics (NAME=VALUE, comma separated)")}<input class="sb-input" data-generics spellcheck="false" placeholder="CLK_HZ=1000"></label>
        </div>
      </section>
      <h3>${t("Constraints file")}</h3>
      <label>${t("File name")}<input class="sb-input" data-constraints-name required></label>
      <label>${t("Constraints (.qsf, .xdc, .pcf)")}<textarea class="sb-input" data-constraints rows="6" spellcheck="false"></textarea></label>
      <label class="sb-btn">${t("Upload constraints")}<input class="sb-visually-hidden" type="file" accept=".qsf,.xdc,.pcf" data-upload-constraints></label>
    </fieldset>
    <p data-progress role="status" aria-live="polite" hidden></p><progress data-meter aria-label="${t("Yosys download progress")}" hidden></progress>
    <div class="sb-error" data-error role="alert" hidden></div>
    <details data-log-panel hidden><summary>${t("Synthesis log")}</summary><pre data-log></pre></details>
    <div class="sb-group"><button class="sb-btn sb-primary" type="submit" data-compile>${t("Compile and simulate")}</button>
      <button class="sb-btn" type="button" data-close>${t("Cancel")}</button></div>
  </form>`;
  document.body.appendChild(dialog);
  const field = <T extends Element = HTMLElement>(selector: string) => $<T>(dialog, selector);
  field<HTMLSelectElement>("[data-board]").value = original?.board ?? options.board ?? options.boards[0]?.id ?? "";
  field<HTMLInputElement>("[data-top]").value = original?.top ?? options.top ?? "top";
  field<HTMLInputElement>("[data-clock]").value = String(original?.clockHz ?? options.clockHz ?? 1000);
  field<HTMLInputElement>("[data-constraints-name]").value = original?.constraints?.name ?? "pins.qsf";
  field<HTMLTextAreaElement>("[data-constraints]").value = original?.constraints?.text ?? "";
  field<HTMLSelectElement>("[data-std]").value = original?.vhdl?.std ?? "08";
  field<HTMLInputElement>("[data-generics]").value = original?.vhdl?.generics.join(", ") ?? "";
  field<HTMLInputElement>("[data-ghdl-url]").value = bridgeAddress.get("ghdl-bridge") ?? "";
  const refreshLanguage = () => { field("[data-vhdl]").hidden = !sources().some(f => isVhdl(f.name)); };
  const vhdlOptions = (): VhdlOptions => {
    const generics = field<HTMLInputElement>("[data-generics]").value.split(",").map(g => g.trim()).filter(Boolean);
    if (!generics.every(g => GENERIC.test(g))) throw new Error("Generics must be NAME=VALUE pairs");
    return { std: field<HTMLSelectElement>("[data-std]").value as VhdlOptions["std"], generics };
  };
  const report = (error: unknown) => { const el = field("[data-error]"); el.textContent = diagnostic(error); el.hidden = false; };
  let busy = false;
  let compilation: AbortController | undefined;
  const setBusy = (value: boolean) => {
    busy = value;
    field<HTMLFieldSetElement>("[data-fields]").disabled = value;
    field<HTMLButtonElement>("[data-compile]").disabled = value;
  };
  const sources = () => [...dialog.querySelectorAll<HTMLElement>("[data-source]")].map(row => ({
    name: $<HTMLInputElement>(row, "input").value, text: $<HTMLTextAreaElement>(row, "textarea").value
  }));
  const add = (source: SourceFile) => {
    const row = h("section", { "data-source": "" });
    row.innerHTML = `<div class="sb-group"><label>${t("File name")}<input class="sb-input" required maxlength="128"></label><button type="button" class="sb-btn">${t("Remove source")}</button></div>
      <label>${t("HDL source")}<textarea class="sb-input" rows="10" spellcheck="false"></textarea></label>`;
    $<HTMLInputElement>(row, "input").value = source.name;
    $<HTMLTextAreaElement>(row, "textarea").value = source.text;
    const labelSource = () => {
      const name = $<HTMLInputElement>(row, "input").value || t("Unnamed source");
      row.setAttribute("role", "group");
      row.setAttribute("aria-label", t("Source file: {name}", { name }));
      $<HTMLInputElement>(row, "input").setAttribute("aria-label", t("File name: {name}", { name }));
      $<HTMLTextAreaElement>(row, "textarea").setAttribute("aria-label", t("HDL source: {name}", { name }));
      $<HTMLButtonElement>(row, "button").setAttribute("aria-label", t("Remove source: {name}", { name }));
    };
    $<HTMLInputElement>(row, "input").oninput = () => { labelSource(); refreshLanguage(); };
    labelSource();
    $<HTMLButtonElement>(row, "button").onclick = () => { row.remove(); refreshLanguage(); };
    field("[data-sources]").appendChild(row);
    refreshLanguage();
  };
  (original?.sources ?? [{ name: "top.v", text: "" }]).forEach(add);
  field("[data-add]").onclick = () => {
    const current = sources();
    if (current.length >= SOURCE_LIMITS.count) { report(new Error("Sources must contain between 1 and 32 HDL files")); return; }
    const ext = current.some(f => isVhdl(f.name)) ? "vhd" : "v";
    let i = 1; while (current.some(f => f.name.toLowerCase() === `source${i}.${ext}`)) i++;
    add({ name: `source${i}.${ext}`, text: "" });
  };
  field<HTMLInputElement>("[data-upload]").onchange = async event => {
    const input = event.target as HTMLInputElement, files = [...input.files ?? []];
    if (!files.length) return;
    setBusy(true);
    try {
      if (files.some(f => f.size > SOURCE_LIMITS.fileBytes)) throw new Error("Uploaded sources must each fit within 1 MiB");
      if (files.length > SOURCE_LIMITS.count) throw new Error("Sources must contain between 1 and 32 HDL files");
      const incoming = await Promise.all(files.map(async f => ({ name: f.name, text: await f.text() })));
      validateSources(incoming);
      const merged = sources();
      for (const file of incoming) {
        const index = merged.findIndex(f => f.name.toLowerCase() === file.name.toLowerCase());
        if (index < 0) merged.push(file); else merged[index] = file;
      }
      validateSources(merged);
      field("[data-sources]").replaceChildren(); merged.forEach(add);
    } catch (error) { report(error); }
    finally { input.value = ""; setBusy(false); }
  };
  field<HTMLInputElement>("[data-upload-constraints]").onchange = async event => {
    const input = event.target as HTMLInputElement, file = input.files?.[0];
    if (!file) return;
    setBusy(true);
    try {
      if (file.size > SOURCE_LIMITS.fileBytes) throw new Error("Constraints must fit within 1 MiB and use a .qsf, .xdc or .pcf filename");
      if (!/\.(qsf|xdc|pcf)$/i.test(file.name)) throw new Error("Constraints must fit within 1 MiB and use a .qsf, .xdc or .pcf filename");
      field<HTMLInputElement>("[data-constraints-name]").value = file.name;
      field<HTMLTextAreaElement>("[data-constraints]").value = await file.text();
    } catch (error) { report(error); }
    finally { input.value = ""; setBusy(false); }
  };
  const close = () => {
    if (compilation) { compilation.abort(); return; }
    dialog.close();
  };
  field("[data-close]").onclick = close;
  dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
  dialog.addEventListener("close", () => { compilation?.abort(); dialog.remove(); }, { once: true });
  field<HTMLFormElement>("form").onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    field("[data-error]").hidden = true;
    field("[data-log-panel]").hidden = true;
    try {
      const checked = validateSources(sources()), top = field<HTMLInputElement>("[data-top]").value.trim();
      const vhdl = checked.some(f => isVhdl(f.name)) ? vhdlOptions() : undefined;
      if (!vhdl) validateTop(top);
      const bridgeUrl = field<HTMLInputElement>("[data-ghdl-url]").value.trim();
      if (vhdl && !bridgeUrl) throw new Error(GHDL_BRIDGE_START);
      const constraints = { name: field<HTMLInputElement>("[data-constraints-name]").value, text: field<HTMLTextAreaElement>("[data-constraints]").value };
      if (!/\.(qsf|xdc|pcf)$/i.test(constraints.name) || new TextEncoder().encode(constraints.text).length > SOURCE_LIMITS.fileBytes)
        throw new Error("Constraints must fit within 1 MiB and use a .qsf, .xdc or .pcf filename");
      const clockHz = Number(field<HTMLInputElement>("[data-clock]").value);
      if (!Number.isFinite(clockHz) || clockHz < 1 || clockHz > 1e9) throw new Error("Clock must be between 1 and 1000000000 Hz");
      setBusy(true);
      compilation = new AbortController();
      const signal = compilation.signal;
      const progress = field("[data-progress]"), meter = field<HTMLProgressElement>("[data-meter]");
      progress.hidden = false;
      let result: { netlist: string; log: string };
      if (vhdl) {
        bridgeAddress.set("ghdl-bridge", bridgeUrl);
        progress.textContent = t("Synthesising VHDL with GHDL");
        result = await synthesizeVhdl(checked, top, vhdl, ghdlBridge(bridgeUrl, { signal }));
      } else {
        const backend = await loadYosys(value => {
          if (value.phase === "download") {
            progress.textContent = t("Downloading Yosys: {done} / {total} MB", { done: ((value.done ?? 0) / 1e6).toFixed(1), total: ((value.total ?? 0) / 1e6).toFixed(1) });
            meter.hidden = false; meter.max = value.total ?? 1; meter.value = value.done ?? 0;
          } else {
            meter.hidden = true; progress.textContent = t(value.phase === "loading" ? "Loading Yosys" : "Synthesising Verilog");
          }
        }, { signal });
        result = await synthesize(checked, top, backend);
      }
      signal.throwIfAborted();
      field("[data-log]").textContent = result.log; field("[data-log-panel]").hidden = false;
      const project = normalizeProject({ ...original, format: PROJECT_FORMAT, formatVersion: PROJECT_FORMAT_VERSION,
        name: original?.name ?? top, board: field<HTMLSelectElement>("[data-board]").value,
        clockHz, top, netlist: result.netlist, sources: checked, constraints, vhdl });
      progress.textContent = t("Starting simulation");
      if (await options.open(project)) dialog.close();
      else report(new Error("Could not load the compiled project; check the project error"));
    } catch (error) { report(error); }
    finally {
      compilation = undefined;
      setBusy(false);
      field("[data-progress]").hidden = true; field("[data-meter]").hidden = true;
    }
  };
  dialog.showModal();
}
