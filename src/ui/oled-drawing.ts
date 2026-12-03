import type { PartDef } from "../circuit/catalog.ts";
import type { PartInst } from "../circuit/model.ts";

/**
 * OLED module drawings, front and back, in millimetres converted to grid units (2.54 mm). Outlines, mounting holes,
 * glass and active areas follow the module and panel drawings cited in the part notes; where a vendor drawing gives
 * no figure (hole positions, glass offset, back-side parts) the value is typical of the common modules and marked
 * approximate in the part note. The active area is drawn at the panel's pixel pitch with the dark gap between pixels.
 */
interface ModuleSpec {
  board: [number, number]; pcb: string; holes: [number, number][]; hole: number; headerY: number;
  glass: [number, number, number, number]; active: [number, number, number, number]; px: [number, number]; fill: number;
  label: string; back: [string, number, number, number, number][];
}
const U = 2.54;
// [label, x, y, w, h] in mm from the board's top-left corner, as seen from the back (mirrored left to right when drawn).
const SPECS: Record<string, ModuleSpec> = {
  "oled-ssd1306": { board: [27.3, 27.8], pcb: "#1d4f91", holes: [[2, 2], [25.3, 2], [2, 25.8], [25.3, 25.8]], hole: 2, headerY: 1.6,
    glass: [0.3, 4.6, 26.7, 19.26], active: [2.78, 6.2, 21.74, 10.86], px: [128, 64], fill: 0.88, label: "SSD1306 128×64 I2C",
    back: [["U1 662K", 9.6, 7.5, 2.9, 1.6], ["R 4K7", 15.2, 7.6, 1.6, 0.8], ["R 4K7", 15.2, 9.1, 1.6, 0.8], ["C 105", 6.2, 7.6, 1.6, 0.8], ["C 105", 6.2, 9.2, 1.6, 0.8],
      ["C 106", 19.5, 11.5, 2.0, 1.25], ["C 106", 19.5, 13.6, 2.0, 1.25], ["0x78 | 0x7A", 9.5, 12.0, 6.0, 1.4], ["FPC 30P", 4.4, 21.0, 18.5, 1.6]] },
  "oled-ssd1306-spi": { board: [27.3, 27.8], pcb: "#1d4f91", holes: [[2, 2], [25.3, 2], [2, 25.8], [25.3, 25.8]], hole: 2, headerY: 1.6,
    glass: [0.3, 4.6, 26.7, 19.26], active: [2.78, 6.2, 21.74, 10.86], px: [128, 64], fill: 0.88, label: "SSD1306 128×64 SPI",
    back: [["U1 662K", 9.6, 7.5, 2.9, 1.6], ["R 10K", 15.2, 7.6, 1.6, 0.8], ["C 104", 15.2, 9.1, 1.6, 0.8], ["C 105", 6.2, 7.6, 1.6, 0.8], ["C 105", 6.2, 9.2, 1.6, 0.8],
      ["C 106", 19.5, 11.5, 2.0, 1.25], ["C 106", 19.5, 13.6, 2.0, 1.25], ["BS SPI/I2C", 9.5, 12.0, 6.0, 1.4], ["FPC 30P", 4.4, 21.0, 18.5, 1.6]] },
  "oled-ssd1331": { board: [30.0, 28.0], pcb: "#161616", holes: [[2.5, 2.5], [27.5, 2.5], [2.5, 25.5], [27.5, 25.5]], hole: 2.5, headerY: 1.6,
    glass: [3.6, 5.4, 22.8, 18.4], active: [4.93, 7.0, 20.14, 13.42], px: [96, 64], fill: 0.86, label: "SSD1331 96×64 RGB",
    back: [["BOOST 13 V", 6.0, 8.0, 5.0, 3.0], ["L 10µH", 12.5, 8.0, 3.0, 3.0], ["D SS14", 17.0, 8.3, 3.5, 2.0], ["U LDO 3V3", 21.5, 8.2, 2.9, 1.6],
      ["C 106", 6.0, 13.0, 2.0, 1.25], ["C 106", 9.0, 13.0, 2.0, 1.25], ["C 475", 12.0, 13.0, 2.0, 1.25], ["R IREF", 15.5, 13.2, 1.6, 0.8], ["FPC 24P", 6.0, 20.5, 18.0, 1.6]] },
  "oled-ssd1351": { board: [38.0, 44.0], pcb: "#161616", holes: [[2.5, 2.5], [35.5, 2.5], [2.5, 41.5], [35.5, 41.5]], hole: 3, headerY: 1.6,
    glass: [3.1, 6.0, 31.8, 33.8], active: [5.56, 7.6, 26.88, 26.88], px: [128, 128], fill: 0.86, label: "SSD1351 128×128 RGB 1.5\"",
    back: [["BOOST 13 V", 7.0, 10.0, 5.0, 3.0], ["L 10µH", 14.0, 10.0, 3.5, 3.5], ["D SS14", 19.5, 10.4, 3.5, 2.0], ["U LDO 3V3", 25.0, 10.3, 2.9, 1.6],
      ["C 106", 7.0, 16.0, 2.0, 1.25], ["C 106", 10.0, 16.0, 2.0, 1.25], ["C 475", 13.0, 16.0, 2.0, 1.25], ["R IREF", 17.0, 16.2, 1.6, 0.8], ["FPC 30P", 8.0, 34.5, 22.0, 1.6]] },
};
export const OLED_MODULES = Object.keys(SPECS);
export const PANEL_COLOURS: Record<string, [string, string]> = { White: ["#eaf4ff", "#eaf4ff"], Blue: ["#38b6ff", "#38b6ff"], "Yellow/Blue": ["#ffd23f", "#38b6ff"] };

const esc = (s: string) => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
const n = (v: number) => +v.toFixed(3);

export function drawOledModule(def: PartDef, inst: PartInst): string {
  const spec = SPECS[def.type]; if (!spec) return "";
  const xs = def.pins.map(p => p.x), cx = (Math.min(...xs) + Math.max(...xs)) / 2, y0 = def.pins[0].y;
  const ox = cx - spec.board[0] / 2 / U, oy = y0 - spec.headerY / U;
  const X = (mm: number) => n(ox + mm / U), Y = (mm: number) => n(oy + mm / U), L = (mm: number) => n(mm / U);
  const back = inst.props?.view === "Back";
  const [bw, bh] = spec.board;
  let s = `<rect x="${X(0)}" y="${Y(0)}" width="${L(bw)}" height="${L(bh)}" rx="${L(0.8)}" fill="${spec.pcb}" stroke="#aebdca" stroke-width=".06"/>`;
  s += spec.holes.map(([x, y]) => `<circle cx="${X(x)}" cy="${Y(y)}" r="${L(spec.hole / 2 + 0.6)}" fill="#c9a45a"/><circle cx="${X(x)}" cy="${Y(y)}" r="${L(spec.hole / 2)}" fill="#0d1117"/>`).join("");
  s += def.pins.map(pin => `<rect x="${n(pin.x - .3)}" y="${n(pin.y - .3)}" width=".6" height=".6" rx=".08" fill="#d9b36a"/><circle cx="${pin.x}" cy="${pin.y}" r=".17" fill="#3b2f1a"/>`
    + `<text x="${pin.x}" y="${n(pin.y + .78)}" font-size=".26" class="cv-silk" text-anchor="middle">${esc(pin.label ?? pin.id)}</text>`).join("");
  if (back) {
    const mx = (x: number, w: number) => bw - x - w;
    s += spec.back.map(([name, x, y, w, h]) => {
      const fpc = name.startsWith("FPC"), ic = /^(U|BOOST|L )/.test(name);
      const fill = fpc ? "#c9a45a" : ic ? "#1b1d22" : name.startsWith("C") ? "#b48a5a" : name.startsWith("D") ? "#2a2a2a" : "#111";
      return `<rect x="${X(mx(x, w))}" y="${Y(y)}" width="${L(w)}" height="${L(h)}" rx="${L(.15)}" fill="${fill}" stroke="#d7dde4" stroke-width=".02"/>`
        + `<text x="${X(mx(x, w) + w / 2)}" y="${n(Y(y + h) + .3)}" font-size=".22" class="cv-silk" text-anchor="middle">${esc(name)}</text>`;
    }).join("");
    return s + `<text x="${X(bw / 2)}" y="${Y(bh - 1.2)}" font-size=".34" class="cv-silk" text-anchor="middle">${esc(spec.label)} · back</text>`;
  }
  const [gx, gy, gw, gh] = spec.glass, [ax, ay, aw, ah] = spec.active, [pw, ph] = spec.px;
  const id = `oled-grid-${def.type}`, pitchX = aw / pw, pitchY = ah / ph, gap = 1 - spec.fill;
  s += `<rect x="${X(gx + gw / 2 - 4)}" y="${Y(gy + gh - .2)}" width="${L(8)}" height="${L(1.6)}" fill="#b98a3c" opacity=".9"/>`; // FPC tail folding to the back
  s += `<rect x="${X(gx)}" y="${Y(gy)}" width="${L(gw)}" height="${L(gh)}" rx="${L(.4)}" fill="#0a0c10" stroke="#59606b" stroke-width=".04"/>`;
  s += `<defs><pattern id="${id}" patternUnits="userSpaceOnUse" x="${X(ax)}" y="${Y(ay)}" width="${L(pitchX)}" height="${L(pitchY)}">`
    + `<path d="M0 0H${L(pitchX)}V${L(pitchY * gap)}H0ZM0 0H${L(pitchX * gap)}V${L(pitchY)}H0Z" fill="#05070a"/></pattern>`
    + `<filter id="${id}-glow" x="-5%" y="-5%" width="110%" height="110%"><feGaussianBlur stdDeviation=".05"/></filter></defs>`;
  const screen = `x="${X(ax)}" y="${Y(ay)}" width="${L(aw)}" height="${L(ah)}" preserveAspectRatio="none" style="image-rendering:pixelated"`;
  s += `<image data-oled-glow ${screen} href="data:," opacity=".55" filter="url(#${id}-glow)"/><image data-oled-screen ${screen} href="data:,"/>`;
  s += `<rect x="${X(ax)}" y="${Y(ay)}" width="${L(aw)}" height="${L(ah)}" fill="url(#${id})" pointer-events="none"/>`;
  s += `<path d="M${X(gx + .6)} ${Y(gy + .4)}h${L(gw * .45)}l${L(-3)} ${L(gh * .5)}h${L(-gw * .45 + 3)}z" fill="#fff" opacity=".035" pointer-events="none"/>`;
  return s + `<text x="${X(bw / 2)}" y="${Y(bh - 1.0)}" font-size=".32" class="cv-silk" text-anchor="middle">${esc(spec.label)}</text>`;
}

const cache = new Map<string, string>();
/** Transport frame to a PNG data URL: packed monochrome rows (SSD1306) in the panel colour, or "rgb565:w:h:" words. */
export function oledImage(frame: string | null, colour = "White"): string {
  if (frame === null) return "data:,";
  const key = frame.length > 64 ? `${colour}|${frame}` : frame, hit = cache.get(key); if (hit) return hit;
  const rgb = frame.startsWith("rgb565:");
  const [w, h, data] = rgb ? (() => { const [, a, b, d] = frame.split(":"); return [+a, +b, d] as const; })() : [128, 64, frame] as const;
  const canvas = document.createElement("canvas"); canvas.width = w; canvas.height = h;
  const context = canvas.getContext("2d"); if (!context) return "data:,";
  const bytes = atob(data), image = context.createImageData(w, h), px = image.data;
  if (rgb) for (let i = 0; i < w * h; i++) {
    const v = bytes.charCodeAt(2 * i) | bytes.charCodeAt(2 * i + 1) << 8, r = v >> 11, g = (v >> 5) & 63, b = v & 31;
    px[4 * i] = r << 3 | r >> 2; px[4 * i + 1] = g << 2 | g >> 4; px[4 * i + 2] = b << 3 | b >> 2; px[4 * i + 3] = 255;
  } else {
    const [top, rest] = (PANEL_COLOURS[colour] ?? PANEL_COLOURS.White).map(c => [1, 3, 5].map(k => parseInt(c.slice(k, k + 2), 16)));
    for (let i = 0; i < 8192; i++) if ((bytes.charCodeAt(i >> 3) >> (7 - (i & 7))) & 1) px.set([...(i < 16 * 128 ? top : rest), 255], i * 4);
  }
  context.putImageData(image, 0, 0);
  const url = canvas.toDataURL("image/png");
  if (cache.size > 64) cache.clear();
  cache.set(key, url);
  return url;
}
