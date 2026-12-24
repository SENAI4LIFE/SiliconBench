import type { PartDef } from "../circuit/catalog.ts";
import type { PartInst } from "../circuit/model.ts";
import { LCD_COLUMNS, LCD_ROWS } from "../circuit/parts/hd44780.ts";

export const LCD_MODULE = "lcd-16x2";
const U = 2.54;
/** Millimetres from the top-left corner. Board, viewing area, dot and character sizes follow the GDM1602K sheet; the pitches, holes, bezel and header are typical 1602 values. */
const BOARD = [80, 36], HOLE = 2.5, HEADER = [8, 2.5], BEZEL = [4.4, 5.9, 71.2, 24.2], GLASS = [7.75, 9.8, 64.5, 16.4];
const DOT = [0.56, 0.61], DOT_PITCH = [0.61, 0.66], CHAR_PITCH = [3.55, 5.94], CHAR = [3.0, 5.23];
const TEXT = [GLASS[0] + (GLASS[2] - (LCD_COLUMNS - 1) * CHAR_PITCH[0] - CHAR[0]) / 2, GLASS[1] + (GLASS[3] - (LCD_ROWS - 1) * CHAR_PITCH[1] - CHAR[1]) / 2];
interface Panel { lit: string; dark: string; ink: string; darkInk: string }
/** Blue panels show light dots that need the backlight; yellow-green panels show dark dots. */
const PANELS: Record<string, Panel> = {
  "Blue": { lit: "#1c4be0", dark: "#15245a", ink: "#eef5ff", darkInk: "#50659f" },
  "Yellow-green": { lit: "#a9cc1e", dark: "#75823f", ink: "#1d2a12", darkInk: "#1d2a12" }
};
const n = (v: number) => +v.toFixed(3);
const esc = (s: string) => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
const origin = (def: PartDef) => [def.pins[0].x - HEADER[0] / U, def.pins[0].y - HEADER[1] / U];

/** Module outline as [x, y, width, height] in grid units. */
export const lcdOutline = (def: PartDef): [number, number, number, number] => { const [x, y] = origin(def); return [x, y, BOARD[0] / U, BOARD[1] / U]; };

/** Dots as one path in millimetres from the module corner. */
export function lcdDots(dots: ArrayLike<number>): string {
  let d = "";
  for (let i = 0; i < dots.length; i++) for (let x = 0; x < 5; x++) if ((dots[i] >> (4 - x)) & 1) {
    const cell = i >> 3, column = cell % LCD_COLUMNS, row = Math.floor(cell / LCD_COLUMNS);
    d += `M${n(TEXT[0] + column * CHAR_PITCH[0] + x * DOT_PITCH[0])} ${n(TEXT[1] + row * CHAR_PITCH[1] + (i & 7) * DOT_PITCH[1])}h${DOT[0]}v${DOT[1]}h-${DOT[0]}z`;
  }
  return d;
}

export interface LcdLook { glass: string; ink: string; opacity: number; dots: string }
/** Frames are "lcd:contrast percent:backlight:base64 dots". Null is an unpowered module. */
export function lcdLook(frame: string | null, colour = "Blue"): LcdLook {
  const panel = PANELS[colour] ?? PANELS.Blue;
  if (!frame?.startsWith("lcd:")) return { glass: panel.dark, ink: panel.darkInk, opacity: 0, dots: "" };
  const [, contrast, light, data] = frame.split(":"), lit = light === "1";
  return { glass: lit ? panel.lit : panel.dark, ink: lit ? panel.ink : panel.darkInk, opacity: Number(contrast) / 100, dots: lcdDots(Uint8Array.from(atob(data), c => c.charCodeAt(0))) };
}

const painted = new WeakMap<Element, string>();
export function paintLcd(group: Element, frame: string | null, colour?: string) {
  const key = `${colour}|${frame}`;
  if (painted.get(group) === key) return;
  painted.set(group, key);
  const look = lcdLook(frame, colour);
  group.querySelector("[data-lcd-glass]")?.setAttribute("fill", look.glass);
  const dots = group.querySelector("[data-lcd-dots]");
  dots?.setAttribute("d", look.dots); dots?.setAttribute("fill", look.ink); dots?.setAttribute("opacity", String(look.opacity));
}

export function drawLcdModule(def: PartDef, inst: PartInst): string {
  const [ox, oy] = origin(def), look = lcdLook(null, inst.props?.colour);
  const rect = ([x, y, w, h]: number[], rest: string) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" ${rest}/>`;
  let s = `<g data-lcd="" transform="translate(${n(ox)} ${n(oy)}) scale(${1 / U})">` + rect([0, 0, ...BOARD], `rx="1" fill="#1f5f3a" stroke="#aebdca" stroke-width=".15"`);
  for (const x of [HOLE, BOARD[0] - HOLE]) for (const y of [HOLE, BOARD[1] - HOLE]) s += `<circle cx="${x}" cy="${y}" r="2" fill="#c9a45a"/><circle cx="${x}" cy="${y}" r="1.25" fill="#0d1117"/>`;
  s += rect(BEZEL, `rx=".6" fill="#16181c" stroke="#3a3f47" stroke-width=".2"`) + rect(GLASS, `rx=".4" data-lcd-glass="" fill="${look.glass}"`);
  for (let row = 0; row < LCD_ROWS; row++) for (let column = 0; column < LCD_COLUMNS; column++)
    s += rect([n(TEXT[0] + column * CHAR_PITCH[0]), n(TEXT[1] + row * CHAR_PITCH[1]), ...CHAR], `fill="#000" opacity=".07"`);
  s += `<path data-lcd-dots="" d="" fill="${look.ink}" opacity="0"/><text x="${BOARD[0] / 2}" y="33.6" font-size="1.6" class="cv-silk" text-anchor="middle">LCD 1602 · HD44780</text></g>`;
  return s + def.pins.map(pin => `<rect x="${n(pin.x - .3)}" y="${n(pin.y - .3)}" width=".6" height=".6" rx=".08" fill="#d9b36a"/><circle cx="${pin.x}" cy="${pin.y}" r=".17" fill="#3b2f1a"/>`
    + `<text x="${pin.x}" y="${n(pin.y + .72)}" font-size=".34" class="cv-silk" text-anchor="middle">${esc(pin.label ?? pin.id)}</text>`).join("");
}
