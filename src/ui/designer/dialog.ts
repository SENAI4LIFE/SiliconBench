import type { PartDef, PinType } from "../../circuit/catalog.ts";
import { CUSTOM_ERROR, readCustomParts } from "../../circuit/parts/custom.ts";
import { esc } from "../dom.ts";
import { t } from "../i18n.ts";
import { dimensionBounds, fromMM, generatePart, parsePinTable, SMD_SIZES, toMM, type Generator, type Unit } from "./generators.ts";
import "../part-translations.ts";

const generators: Generator[] = ["DIP", "SOIC", "QFP", "QFN", "Header", "Connector", "Through-hole passive", "SMD passive"];
const pinTypes: PinType[] = ["input", "output", "bidirectional", "power", "ground", "passive"];

export function designerPinLabels(part: PartDef, pitch: number, fourSided: boolean) {
  const ph = part.physical!, xs = ph.pins.map(p => p.x), ys = ph.pins.map(p => p.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const font = Math.min(1.4, pitch * .58);
  const labels = ph.pins.map((p, i) => {
    const [w, h] = p.pad ?? ph.pad, text = part.pins[i].number ?? p.id;
    if (fourSided && p.x === minX) return { x: p.x - w / 2 - font * .3, y: p.y + font * .32, angle: 0, anchor: "end", text };
    if (fourSided && p.x === maxX) return { x: p.x + w / 2 + font * .3, y: p.y + font * .32, angle: 0, anchor: "start", text };
    const top = maxY === minY || p.y <= (minY + maxY) / 2;
    return { x: p.x, y: p.y + (top ? -1 : 1) * (h / 2 + font * .3), angle: top ? -90 : 90, anchor: "start", text };
  });
  return { labels, font, length: labels.reduce((max, label) => Math.max(max, label.text.length * font), 0) };
}

export function designPart(parent: HTMLElement, type: string, save: (part: PartDef) => void) {
  const dialog = document.createElement("dialog"); dialog.className = "cv-designer";
  dialog.setAttribute("aria-labelledby", "cv-design-title");
  const field = (key: string, name: string, value: string | number, numeric = false) => `<label>${esc(t(name))}<input class="sb-input" data-d="${key}" ${numeric ? `type="number" min="${key==="count"?1:key==="toe"||key==="heel"?0:.001}" max="${key==="count"?128:500}" step="${key==="count"?1:"any"}"` : 'maxlength="80"'} value="${esc(String(value))}"></label>`;
  const select = (key: string, name: string, options: string[]) => `<label>${esc(t(name))}<select class="sb-select" data-d="${key}">${options.map(o => `<option value="${esc(o)}">${esc(t(o))}</option>`).join("")}</select></label>`;
  dialog.innerHTML = `<style>
    .cv-designer{width:min(1050px,94vw);max-height:92dvh;overflow:auto;overflow-wrap:anywhere;background:var(--sb-surface);color:var(--sb-text);border:1px solid var(--sb-border-strong);border-radius:var(--sb-radius-l);padding:clamp(12px,3vw,22px)}.cv-designer::backdrop{background:#0009}
    .cv-designer form{display:grid;gap:14px}.cv-designer h2,.cv-designer p{margin:0}.cv-design-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(145px,100%),1fr));gap:10px}.cv-designer label{display:flex;flex-direction:column;gap:4px;min-width:0;font-size:13px}.cv-designer :is(input,select,textarea){min-width:0;max-width:100%}.cv-designer textarea{min-height:85px;font-family:monospace}.cv-design-preview-wrap{min-width:0;max-height:clamp(130px,32dvh,270px);overflow:auto;overscroll-behavior:contain;border:1px solid var(--sb-border-strong);border-radius:6px;background:var(--sb-canvas)}.cv-design-preview{display:block;width:var(--design-zoom,100%);max-width:none;height:auto;min-height:130px}.cv-design-pins{min-width:0;max-width:100%;max-height:230px;overflow:auto;overscroll-behavior:contain}.cv-design-pins table{width:100%;min-width:360px;table-layout:fixed;border-collapse:collapse}.cv-design-pins :is(input,select){width:100%}.cv-design-actions{display:flex;flex-wrap:wrap;gap:10px;justify-content:flex-end}.cv-design-pins td{padding:3px}.cv-design-error{color:var(--sb-danger);min-height:1.4em}
    </style><form><h2 id="cv-design-title">${t("Design part")}</h2><div class="cv-design-fields">
    ${field("name", "Part name", t("Custom part"))}${select("unit", "Units", ["mm", "mil", "inch"])}${select("generator", "Generator", generators)}
    ${field("count", "Pin count / pins per side (QFP/QFN)", 8, true)}${select("rows", "Rows", ["1", "2"])}${select("dipSpacing", "DIP row spacing", ["300 mil", "600 mil"])}
    ${field("pitch", "Pitch", 2.54, true)}${field("spacing", "Row / lead-centre span X", 7.62, true)}${field("spacingY", "Opposing lead-centre span Y", 7.62, true)}${field("toe", "Toe allowance", 0, true)}${field("heel", "Heel allowance", 0, true)}${select("smd", "SMD size", Object.keys(SMD_SIZES))}
    ${field("width", "Body width", 10, true)}${field("height", "Body height", 7.62, true)}${field("padWidth", "Pad width", 1.5, true)}${field("padHeight", "Pad height", 1.5, true)}
    <label>${t("Colour")}<input data-d="color" type="color" value="#28566b"></label>${field("label", "Label", "")}</div>
    <div class="sb-links"><button type="button" class="sb-btn" data-design-zoom="out">${t("Zoom out")}</button><button type="button" class="sb-btn" data-design-zoom="in">${t("Zoom in")}</button><button type="button" class="sb-btn" data-design-zoom="fit">${t("Fit to view")}</button></div>
    <div class="cv-design-preview-wrap" tabindex="0" role="region" aria-label="${t("Part preview with dimensions")}"><svg class="cv-design-preview" data-preview role="img" aria-label="${t("Part preview with dimensions")}"></svg></div>
    <p class="sb-note">${t("Dimensions use the selected unit; saved geometry uses millimetres. Pin coordinates and pad sizes remain exact, including off-grid SMD pads.")}</p>
    <div class="cv-design-pins" data-pins tabindex="0" role="region" aria-label="${t("Pins")}"></div>
    <label>${t("Paste pin table (number,name,type; CSV or TSV)")}<textarea class="sb-input" data-d="csv" maxlength="20000"></textarea></label><button class="sb-btn" type="button" data-paste>${t("Apply pin table")}</button>
    <label>${t("Truth table (input bits,output bits; one row per combination)")}<textarea class="sb-input" data-d="truth" maxlength="12000"></textarea></label>
    <p class="sb-note">${t("Input and output bit order follows the pin table. Leave blank for placement only. Combinational logic only; all binary input combinations are required. Power and ground pins, when both present, must be connected.")}</p>
    <p class="cv-design-error" data-error role="status"></p><div class="cv-design-actions"><button class="sb-btn" type="button" data-cancel>${t("Cancel")}</button><button class="sb-btn sb-primary" type="submit" data-save>${t("Save part")}</button></div></form>`;
  parent.append(dialog);
  const input = (key: string) => dialog.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`[data-d="${key}"]`)!;
  const value = (key: string) => input(key).value;
  let unit: Unit = "mm", candidate: PartDef | undefined, valid: PartDef | undefined;
  let zoom = 1;
  dialog.querySelectorAll<HTMLButtonElement>("[data-design-zoom]").forEach(button => {
    button.onclick = () => {
      const action = button.dataset.designZoom;
      zoom = action === "fit" ? 1 : Math.max(1, Math.min(24, zoom * (action === "in" ? 1.5 : 1 / 1.5)));
      dialog.style.setProperty("--design-zoom", `${zoom * 100}%`);
    };
  });
  const length = (key: string) => toMM(Number(value(key)), unit);
  const setLength = (key: string, mm: number) => input(key).value = String(Number(fromMM(mm, unit).toPrecision(14)));
  const error = (message = "") => { dialog.querySelector<HTMLElement>("[data-error]")!.textContent = message ? t(message) : ""; (dialog.querySelector("[data-save]") as HTMLButtonElement).disabled = !!message; };
  function pinEditor() {
    if(!candidate)return;
    const part=candidate;
    dialog.querySelector("[data-pins]")!.innerHTML = `<table><thead><tr>${["Pin", "Number", "Name", "Pin type"].map(n => `<th>${t(n)}</th>`).join("")}</tr></thead><tbody>${part.pins.map((p, i) => `<tr><td>${esc(p.id)}</td><td><input class="sb-input" data-number="${i}" aria-label="${esc(t("Number"))} ${esc(p.id)}" maxlength="16" value="${esc(p.number!)}"></td><td><input class="sb-input" data-name="${i}" aria-label="${esc(t("Name"))} ${esc(p.id)}" maxlength="40" value="${esc(p.label!)}"></td><td><select class="sb-select" data-kind="${i}" aria-label="${esc(t("Pin type"))} ${esc(p.id)}">${pinTypes.map(kind => `<option value="${kind}"${p.kind === kind ? " selected" : ""}>${t(kind)}</option>`).join("")}</select></td></tr>`).join("")}</tbody></table>`;
    dialog.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-number],[data-name],[data-kind]").forEach(el => el.oninput = () => { const index = Number(el.dataset.number ?? el.dataset.name ?? el.dataset.kind); if (el.dataset.number !== undefined) part.pins[index].number = el.value; if (el.dataset.name !== undefined) part.pins[index].label = el.value; if (el.dataset.kind !== undefined) part.pins[index].kind = el.value as PinType; validate(); });
  }
  function preview(part: PartDef) {
    const ph = part.physical!, [ox, oy] = ph.origin ?? [0, 0], maxX = Math.max(ox + ph.body[0], ...ph.pins.map(p => p.x + (p.pad??ph.pad)[0] / 2)), maxY = Math.max(oy + ph.body[1], ...ph.pins.map(p => p.y + (p.pad??ph.pad)[1] / 2));
    const lanes = designerPinLabels(part, length("pitch"), ["QFP", "QFN"].includes(value("generator")));
    const margin = Math.max(3, lanes.length + 2, Math.max(maxX, maxY) * .05), grid = toMM(unit === "mil" ? 100 : unit === "inch" ? .1 : 1, unit), font = Math.max(.5, Math.min(margin / 3, Math.max(maxX, maxY) / 32));
    const svg = dialog.querySelector<SVGSVGElement>("[data-preview]")!; svg.setAttribute("viewBox", `${-margin} ${-margin} ${maxX + margin * 2} ${maxY + margin * 2}`);
    const dim = (n: number) => `${Number(fromMM(n, unit).toPrecision(7))} ${t(unit)}`;
    svg.innerHTML = `<defs><pattern id="designer-grid" width="${grid}" height="${grid}" patternUnits="userSpaceOnUse"><path d="M${grid} 0H0V${grid}" fill="none" stroke="#566576" stroke-width=".04"/></pattern></defs><rect x="${-margin}" y="${-margin}" width="${maxX + margin * 2}" height="${maxY + margin * 2}" fill="url(#designer-grid)"/><rect x="${ox}" y="${oy}" width="${ph.body[0]}" height="${ph.body[1]}" fill="${ph.color ?? "#28566b"}" opacity=".8" stroke="#abc" stroke-width=".1"/>${ph.pins.map(p => `<rect x="${p.x - (p.pad??ph.pad)[0] / 2}" y="${p.y - (p.pad??ph.pad)[1] / 2}" width="${(p.pad??ph.pad)[0]}" height="${(p.pad??ph.pad)[1]}" fill="#dfb566" stroke="#fff" stroke-width=".08"/> `).join("")}<g fill="var(--sb-text)" font-size="${lanes.font}" dominant-baseline="central">${lanes.labels.map(pin => `<text transform="translate(${pin.x} ${pin.y}) rotate(${pin.angle})" text-anchor="${pin.anchor}">${esc(pin.text)}</text>`).join("")}</g><g fill="var(--sb-text)" font-size="${font}" text-anchor="middle"><text x="${ox + ph.body[0] / 2}" y="${-margin * .55}">${esc(dim(ph.body[0]))}</text><text x="${maxX / 2}" y="${maxY + margin * .7}">${esc(`${t("Grid")}: ${dim(grid)} · ${t("Pitch")}: ${dim(length("pitch"))} · ${t("Pad width")}: ${dim(ph.pad[0])} × ${dim(ph.pad[1])}`)}</text><text transform="translate(${-margin * .55} ${oy + ph.body[1] / 2}) rotate(-90)">${esc(dim(ph.body[1]))}</text><text x="${ox + ph.body[0] / 2}" y="${oy + ph.body[1] / 2}">${esc(ph.label || part.name)}</text></g>`;
  }
  function validate() {
    if(!candidate){valid=undefined;error("Invalid generator parameters");return;}
    try {
      candidate.name = value("name"); candidate.physical!.color = value("color"); candidate.physical!.label = value("label");
      const truth = value("truth").trim();
      delete candidate.truthTable;
      if (truth) candidate.truthTable = { inputs: candidate.pins.filter(p => p.kind === "input").map(p => p.id), outputs: candidate.pins.filter(p => p.kind === "output").map(p => p.id), rows: truth.split(/\r?\n/).filter(r => r.trim()).map(line => { const [a, b, ...rest] = line.trim().split(/[,\t; ]+/); return { in: rest.length ? "invalid" : a, out: b }; }) };
      valid = readCustomParts([candidate])[0]; error(); preview(valid);
    } catch { valid = undefined; error(CUSTOM_ERROR); }
  }
  function regenerate() {
    const previous=candidate;candidate=undefined;valid=undefined;
    try {
      const generator = value("generator") as Generator, count = Number(value("count"));
      const generated = generatePart({ type, name: value("name"), generator, pins: ["QFP", "QFN"].includes(generator) ? count * 4 : count, rows: Number(value("rows")) as 1 | 2, pitch: length("pitch"), spacing: generator === "DIP" ? value("dipSpacing") === "300 mil" ? 7.62 : 15.24 : length("spacing"), spacingY:length("spacingY"),toe:length("toe"),heel:length("heel"),body: [length("width"), length("height")], pad: [length("padWidth"), length("padHeight")] });
      for (const p of generated.pins) { const old = previous?.pins.find(q => q.id === p.id); if (old) { p.label = old.label; p.number = old.number; p.kind = old.kind; } }
      candidate = generated; pinEditor(); validate();
    } catch(e) { candidate=undefined;valid=undefined;dialog.querySelector("[data-pins]")!.innerHTML="";error((e as Error).message==="Copper pads overlap"?"Copper pads overlap":"Invalid generator parameters"); }
  }
  input("unit").onchange = () => {
    const keys = ["pitch", "spacing", "spacingY", "toe", "heel", "width", "height", "padWidth", "padHeight"], mm = keys.map(length);
    unit = value("unit") as Unit; keys.forEach((key, i) => {setLength(key,mm[i]);const el=input(key) as HTMLInputElement,[lo,hi]=dimensionBounds(unit);el.min=String(key==="toe"||key==="heel"?0:lo);el.max=String(hi);}); regenerate();
  };
  input("generator").onchange = () => {
    const generator = value("generator"), smd = generator === "SMD passive";
    if (generator === "SOIC") { setLength("width", Number(value("count")) / 2 * 1.27 + .5); setLength("height", 3.9); setLength("pitch", 1.27); setLength("spacing", 6); setLength("padWidth", .6); setLength("padHeight", 1.5); }
    else if (["QFP", "QFN"].includes(generator)) { setLength("pitch", .5); setLength("padWidth", .3); setLength("padHeight", .8);setLength("spacing",length("width")+1);setLength("spacingY",length("height")+1); }
    else if (["DIP", "Header", "Connector"].includes(generator)) { setLength("width", generator === "DIP" ? Number(value("count")) / 2 * 2.54 : Number(value("count")) / Number(value("rows")) * 2.54); setLength("height", generator === "DIP" ? 6.35 : Number(value("rows")) * 2.54); setLength("pitch", 2.54); setLength("padWidth", 1.5); setLength("padHeight", 1.5); }
    if (smd) applySmd(); else regenerate();
  };
  function applySmd() { const [w, h] = SMD_SIZES[value("smd")]; setLength("width", w); setLength("height", h); setLength("spacing", w); setLength("padWidth", w * .4); setLength("padHeight", h); regenerate(); }
  input("smd").onchange = applySmd;
  for (const key of ["count", "rows", "dipSpacing", "pitch", "spacing", "spacingY", "toe", "heel", "width", "height", "padWidth", "padHeight"]) input(key).oninput = regenerate;
  for (const key of ["name", "color", "label", "truth"]) input(key).oninput = validate;
  dialog.querySelector<HTMLButtonElement>("[data-paste]")!.onclick = () => {
    try { const table = parsePinTable(value("csv")); if (!candidate || table.length !== candidate.pins.length) throw new Error(); table.forEach((row, i) => { Object.assign(candidate!.pins[i], { number: row.number, label: row.name, kind: row.kind }); }); pinEditor(); validate(); } catch { error("Invalid pin table"); }
  };
  const close = () => { dialog.close(); dialog.remove(); };
  dialog.querySelector<HTMLButtonElement>("[data-cancel]")!.onclick = close;
  dialog.addEventListener("cancel", () => dialog.remove());
  dialog.querySelector("form")!.onsubmit = e => { e.preventDefault(); regenerate(); if (valid) { try { save(valid); close(); } catch { error(CUSTOM_ERROR); } } };
  dialog.addEventListener("keydown", e => e.stopPropagation()); regenerate(); dialog.showModal(); input("name").focus();
}
