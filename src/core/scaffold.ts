import { BOARD_FORMAT, BOARD_FORMAT_VERSION, inputCount, type BoardDef, type BoardPackage, type ComponentDef, type InputDef, type OutputDef } from "./board.ts";

export interface ScaffoldSpec {
  id: string;
  name: string;
  vendor: string;
  widthMm: number;
  heightMm: number;
  clock: { pin: string; name: string };
  device?: { family: string; part: string };
  inputs: InputDef[];
  outputs: OutputDef[];
}

const UNITS_PER_MM = 10;
const MARGIN = 40;
const CATEGORIES: BoardDef["categories"] = {
  fpga: { label: "FPGA", icon: "M6 6h12v12H6zM9 9h6v6H9zM9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4" },
  chip: { label: "Integrated circuit", icon: "M7 7h10v10H7zM9 3v4M12 3v4M15 3v4M9 17v4M12 17v4M15 17v4M3 9h4M3 12h4M3 15h4M17 9h4M17 12h4M17 15h4" },
  switch: { label: "Switch", icon: "M4 8h16v8H4zM8 10v4" },
  button: { label: "Push button", icon: "M6 14h12v5H6zM9 9h6v5H9z" },
  led: { label: "LED", icon: "M8 13a4 4 0 0 1 8 0v4H8zM10 17v4M14 17v4" },
  display: { label: "7-segment display", icon: "M8 4h8v16H8zM10 7h4M10 12h4M10 17h4" }
};

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const state = (o: Record<string, string | null>) => esc(JSON.stringify(o));
const n1 = (v: number) => Math.round(v * 10) / 10;

interface Row { height: number; width: number; draw(x: number, y: number): void }

export function scaffoldBoard(spec: ScaffoldSpec): BoardPackage {
  if (!(spec.widthMm >= 20 && spec.widthMm <= 600 && spec.heightMm >= 20 && spec.heightMm <= 600)) throw new Error("widthMm and heightMm must be between 20 and 600");
  if (!spec.inputs.length && !spec.outputs.length) throw new Error("A board needs at least one input or output");
  const width = Math.round(spec.widthMm * UNITS_PER_MM), height = Math.round(spec.heightMm * UNITS_PER_MM);
  const usable = width - 2 * MARGIN;
  const art: string[] = [], components: ComponentDef[] = [], pads: Record<string, [number, number]> = {};
  const label = (x: number, y: number, text: string, size = 14) => art.push(`<text x="${n1(x)}" y="${n1(y)}" font-family="sans-serif" font-size="${size}" fill="#e8ecef" text-anchor="middle" class="layer-silk">${esc(text)}</text>`);
  const rows: Row[] = [];
  const inputs = spec.inputs.map((i) => (i.pins && i.active === undefined ? { ...i, active: 1 as const } : i));

  for (const o of spec.outputs.filter((q) => q.kind === "segments")) {
    const groups = o.groups ?? [];
    const pitch = Math.min(90, usable / Math.max(1, groups.length)), scale = pitch / 90;
    if (pitch < 30) throw new Error(`${o.id}: ${groups.length} digits do not fit in ${spec.widthMm} mm; widen the board or split the display`);
    rows.push({ height: 150 * scale + 30, width: pitch * groups.length, draw: (x0, y0) => {
      components.push({ id: o.id, name: o.label, category: "display", rect: [n1(x0), n1(y0), n1(pitch * groups.length), n1(150 * scale)], description: `${groups.length}-digit 7-segment display, lit at level ${o.active}.` });
      groups.forEach((g, h) => {
        const x = x0 + (groups.length - 1 - h) * pitch, s = scale;
        art.push(`<g transform="translate(${n1(x + 8 * s)} ${n1(y0 + 8 * s)}) scale(${n1(s * 100) / 100})" class="layer-main"><rect x="-8" y="-8" width="90" height="150" rx="6" fill="#141414"/>`);
        const seg = ["12,4 62,4 56,12 18,12", "64,8 64,62 56,56 56,16", "64,70 64,126 56,118 56,78", "12,130 62,130 56,122 18,122", "10,70 10,126 18,118 18,78", "10,8 10,62 18,56 18,16", "14,66 20,60 54,60 60,66 54,72 20,72"];
        g.forEach((pin, k) => {
          const shape = k < 7 ? `<polygon points="${seg[k]}"` : `<circle cx="72" cy="128" r="5"`;
          art.push(`${shape} fill="#3a3d40" class="dyn" data-io="${o.id}:${h}:${k}" data-on="${state({ fill: "#ff2b1c" })}" data-off="${state({ fill: "#3a3d40" })}"/>`);
          pads[pin] = [n1(x + (12 + k * 8) * s), n1(y0 + 150 * s + 6)];
        });
        art.push("</g>");
        label(x + pitch / 2 - 4 * s, y0 + 150 * s + 24, `${o.label}${h}`, 12);
      });
    } });
  }

  const strip = (count: number, max: number) => Math.min(max, usable / Math.max(1, count));
  for (const o of spec.outputs.filter((q) => q.kind === "led")) {
    const pins = o.pins ?? [], pitch = strip(pins.length, 44);
    if (pitch < 10) throw new Error(`${o.id}: ${pins.length} LEDs do not fit in ${spec.widthMm} mm; widen the board or split the bank`);
    rows.push({ height: 62, width: pitch * pins.length, draw: (x0, y0) => {
      components.push({ id: o.id, name: o.label, category: "led", rect: [n1(x0), n1(y0), n1(pitch * pins.length), 30], description: `${pins.length} LEDs, lit at level ${o.active}.` });
      pins.forEach((pin, k) => {
        const cx = x0 + (pins.length - 1 - k) * pitch + pitch / 2, r = Math.min(10, pitch * 0.32);
        art.push(`<circle cx="${n1(cx)}" cy="${n1(y0 + 15)}" r="${n1(r)}" fill="#5a1f1f" stroke="#111" class="dyn layer-main" data-io="${o.id}:${k}:0" data-on="${state({ fill: "#ff3b30" })}" data-off="${state({ fill: "#5a1f1f" })}"/>`);
        label(cx, y0 + 46, `${o.label}${k}`, Math.min(12, pitch * 0.3));
        pads[pin] = [n1(cx), n1(y0 + 30)];
      });
    } });
  }

  for (const i of inputs) {
    const count = inputCount(i), toggle = i.mode === "toggle", pitch = strip(count, toggle ? 46 : 80);
    if (pitch < 16) throw new Error(`${i.id}: ${count} ${toggle ? "switches" : "buttons"} do not fit in ${spec.widthMm} mm; widen the board or split the bank`);
    rows.push({ height: toggle ? 104 : 84, width: pitch * count, draw: (x0, y0) => {
      components.push({ id: i.id, name: i.label, category: toggle ? "switch" : "button", rect: [n1(x0), n1(y0), n1(pitch * count), toggle ? 74 : 54], description: `${count} ${toggle ? "slide switches" : "push buttons"}${i.pins ? `, active at level ${i.active ?? 1}` : ""}.` });
      for (let k = 0; k < count; k++) {
        const cx = x0 + (count - 1 - k) * pitch + pitch / 2, w = Math.min(toggle ? 26 : 44, pitch * 0.7);
        if (toggle) {
          art.push(`<rect x="${n1(cx - w / 2)}" y="${n1(y0)}" width="${n1(w)}" height="74" rx="3" fill="#d9dcdf" stroke="#111" class="layer-main"/>`);
          art.push(`<rect x="${n1(cx - w / 2 + 3)}" y="${n1(y0 + 40)}" width="${n1(w - 6)}" height="30" rx="2" fill="#1a1a1a" class="dyn" data-io="${i.id}:${k}:0" data-on="${state({ y: String(n1(y0 + 4)) })}" data-off="${state({ y: String(n1(y0 + 40)) })}"/>`);
          art.push(`<rect x="${n1(cx - pitch / 2)}" y="${n1(y0 - 4)}" width="${n1(pitch)}" height="82" fill="transparent" class="touch" data-touch="${i.id}:${k}"/>`);
        } else {
          art.push(`<rect x="${n1(cx - w / 2)}" y="${n1(y0)}" width="${n1(w)}" height="54" rx="5" fill="#c9cdd1" stroke="#111" class="layer-main"/>`);
          art.push(`<circle cx="${n1(cx)}" cy="${n1(y0 + 27)}" r="${n1(w * 0.32)}" fill="#22262a" class="dyn" data-io="${i.id}:${k}:0" data-on="${state({ fill: "#4b9bff" })}" data-off="${state({ fill: "#22262a" })}"/>`);
          art.push(`<rect x="${n1(cx - pitch / 2)}" y="${n1(y0 - 4)}" width="${n1(pitch)}" height="62" fill="transparent" class="touch" data-touch="${i.id}:${k}"/>`);
        }
        label(cx, y0 + (toggle ? 92 : 72), i.labels?.[k] ?? `${i.label}${count > 1 ? k : ""}`, Math.min(12, pitch * 0.28));
        if (i.pins?.[k]) pads[i.pins[k]] = [n1(cx), n1(y0 - 2)];
      }
    } });
  }

  const chip = Math.min(160, usable * 0.4), needed = rows.reduce((s, r) => s + r.height, 0) + chip + 3 * MARGIN;
  if (needed > height) throw new Error(`The parts need ${Math.ceil(needed / UNITS_PER_MM)} mm of height; heightMm is ${spec.heightMm}`);
  const gap = (height - needed) / (rows.length + 1);
  const cx = width / 2, chipY = MARGIN + 20;
  art.push(`<rect x="${n1(cx - chip / 2)}" y="${chipY}" width="${n1(chip)}" height="${n1(chip)}" rx="4" fill="#1b1b1d" stroke="#000" class="layer-main"/>`);
  label(cx, chipY + chip / 2 + 5, spec.device?.part ?? "FPGA", Math.min(16, chip / 9));
  components.push({ id: "fpga", name: spec.device?.part ?? "FPGA", category: "fpga", rect: [n1(cx - chip / 2), chipY, n1(chip), n1(chip)], description: spec.device ? `${spec.device.family} FPGA.` : "FPGA." });
  pads[spec.clock.pin] = [n1(cx), n1(chipY + chip)];
  let y = chipY + chip + MARGIN + gap;
  for (const r of rows) { r.draw((width - r.width) / 2, y); y += r.height + gap; }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"><rect x="10" y="10" width="${width - 20}" height="${height - 20}" rx="18" fill="#1d5c3a" stroke="#0e2f1d" stroke-width="3"/>`
    + `<text x="${MARGIN}" y="${MARGIN + 6}" font-family="sans-serif" font-size="18" fill="#e8ecef" class="layer-silk">${esc(spec.name)}</text>`
    + `<circle cx="${width - MARGIN}" cy="${MARGIN}" r="7" fill="#2a5133" class="dyn layer-main" data-io="power:0:0" data-on="${state({ fill: "#39ff6a" })}" data-off="${state({ fill: "#2a5133" })}"/>`
    + art.join("") + "</svg>";

  const def: BoardDef = {
    format: BOARD_FORMAT,
    formatVersion: BOARD_FORMAT_VERSION,
    id: spec.id,
    version: "0.1.0",
    name: spec.name,
    vendor: spec.vendor,
    ...(spec.device ? { device: spec.device } : {}),
    units: { width, height, mmPerUnit: 1 / UNITS_PER_MM },
    pcb: [10, 10, width - 20, height - 20],
    art: { front: "front.svg" },
    clock: spec.clock,
    inputs,
    outputs: spec.outputs,
    categories: CATEGORIES,
    components,
    pads,
    licence: { data: "Pin assignments supplied by the board author.", art: "Generated placeholder art." }
  };
  return { def, front: svg };
}
