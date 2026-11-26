import { cameraState, navigationKey } from "./camera.ts";
import { svg } from "./dom.ts";
import type { CableDef } from "../core/board.ts";

export interface Touch {
  id: string;
  index: number;
  el: SVGGraphicsElement;
  rect: [number, number, number, number];
}

interface Dynamic {
  el: Element;
  on: Record<string, string | null>;
  off: Record<string, string | null>;
}

const SAFE_TAGS = new Set(["svg", "g", "defs", "title", "desc", "linearGradient", "radialGradient", "stop", "pattern", "clipPath", "mask", "symbol", "use", "rect", "circle", "ellipse", "line", "polyline", "polygon", "path", "text", "tspan",
  "filter", "feDropShadow", "feGaussianBlur", "feMerge", "feMergeNode", "feOffset", "feBlend", "feColorMatrix", "feComposite", "feFlood"]);
const DYNAMIC_ATTRS = new Set(["fill", "fill-opacity", "stroke", "stroke-width", "stroke-dasharray", "stroke-opacity", "opacity", "filter", "display", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "width", "height", "points", "d", "transform"]);
const safeValue = (v: string) => !/javascript:|data:|url\(\s*['"]?(?!#)/i.test(v) && !/[<>]/.test(v);

export const CSS_PX_PER_MM = 96 / 25.4;
export const realPixels = (units: number, mmPerUnit: number, calibration = 1) => units * mmPerUnit * CSS_PX_PER_MM * calibration;

let artSequence = 0;

export function sanitizeSvg(text: string): SVGSVGElement {
  if (text.length > 16 * 1024 * 1024) throw new Error("Board artwork exceeds the size limit");
  let depth = 0, nodes = 0;
  for (const [tag] of text.replace(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>/g, "").matchAll(/<[^>]*>/g)) {
    if (tag.startsWith("</")) depth--;
    else if (!tag.startsWith("<!")) { if (++nodes > 100_000) throw new Error("Board artwork exceeds the node limit"); if (!tag.endsWith("/>")) depth++; }
    if (depth > 64) throw new Error("Board artwork exceeds the depth limit");
  }
  const doc = new DOMParser().parseFromString(text, "image/svg+xml");
  const root = doc.documentElement;
  if (root.nodeName !== "svg" || doc.querySelector("parsererror")) throw new Error("Board art is not valid SVG");
  const walk = (e: Element) => {
    for (const c of [...e.children]) { if (!SAFE_TAGS.has(c.localName)) c.remove(); else walk(c); }
    for (const a of [...e.attributes]) {
      const name = a.name.toLowerCase();
      if (name.startsWith("on") || name === "style") e.removeAttribute(a.name);
      else if ((name === "href" || name === "xlink:href") && !a.value.startsWith("#")) e.removeAttribute(a.name);
      else if (name !== "data-on" && name !== "data-off" && !safeValue(a.value)) e.removeAttribute(a.name);
    }
  };
  walk(root);
  const prefix = `sb-art-${++artSequence}-`, ids = new Map<string, string>();
  for (const el of [root, ...root.querySelectorAll("[id]")]) if (el.id) { ids.set(el.id, prefix + el.id); el.setAttribute("data-sb-original-id", el.id); el.id = prefix + el.id; }
  for (const el of [root, ...root.querySelectorAll("*")]) for (const attr of [...el.attributes]) {
    let value = attr.value.replace(/url\(\s*(['"]?)#([^)'"\s]+)\1\s*\)/g, (_, quote, id) => `url(${quote}#${ids.get(id) ?? prefix + id}${quote})`);
    if ((attr.localName === "href") && value.startsWith("#")) value = "#" + (ids.get(value.slice(1)) ?? prefix + value.slice(1));
    if (attr.name === "data-on" || attr.name === "data-off") value = value.replace(/url\(#([^)]*)\)/g, (_, id) => `url(#${ids.get(id) ?? id})`);
    if (value !== attr.value) el.setAttribute(attr.name, value);
  }
  return document.importNode(root, true) as unknown as SVGSVGElement;
}

const cleanState = (raw: string | null): Record<string, string | null> => {
  const out: Record<string, string | null> = {};
  let parsed: unknown;
  try { parsed = JSON.parse(raw ?? "{}"); } catch { return out; }
  if (!parsed || typeof parsed !== "object") return out;
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) if (DYNAMIC_ATTRS.has(k) && (v === null || (typeof v === "string" && safeValue(v)))) out[k] = v as string | null;
  return out;
};

export class BoardView {
  readonly svg: SVGSVGElement;
  readonly root: SVGGElement;
  readonly side: "front" | "back";
  readonly touches: Touch[] = [];
  readonly width: number;
  readonly height: number;
  private readonly dynamic = new Map<string, Dynamic[]>();
  private readonly state = new Map<string, boolean>();

  constructor(art: string, side: "front" | "back", label: string) {
    this.side = side;
    this.svg = sanitizeSvg(art);
    this.svg.classList.add("sb-board");
    if (side === "back") this.svg.classList.add("sb-mirrored");
    this.svg.setAttribute("role", "img");
    this.svg.setAttribute("aria-label", label);
    this.svg.removeAttribute("width");
    this.svg.removeAttribute("height");
    const vb = (this.svg.getAttribute("viewBox") ?? "0 0 1000 1000").split(/\s+/).map(Number);
    this.width = vb[2];
    this.height = vb[3];
    this.root = (this.svg.querySelector(`[data-sb-original-id="art-${side}"]`) ?? this.svg) as SVGGElement;
    for (const el of this.svg.querySelectorAll("[data-io]")) {
      const key = el.getAttribute("data-io")!;
      const d: Dynamic = { el, on: cleanState(el.getAttribute("data-on")), off: cleanState(el.getAttribute("data-off")) };
      (this.dynamic.get(key) ?? this.dynamic.set(key, []).get(key)!).push(d);
    }
    for (const el of this.svg.querySelectorAll<SVGGraphicsElement>("[data-touch]")) {
      const [id, index] = el.getAttribute("data-touch")!.split(":");
      const n = (a: string) => Number(el.getAttribute(a) ?? 0);
      this.touches.push({ id, index: Number(index), el, rect: [n("x"), n("y"), n("width"), n("height")] });
    }
  }

  setIo(key: string, on: boolean) {
    if (this.state.get(key) === on) return;
    this.state.set(key, on);
    for (const d of this.dynamic.get(key) ?? []) {
      const attrs = on ? d.on : d.off;
      for (const a in attrs) { const v = attrs[a]; if (v === null) d.el.removeAttribute(a); else d.el.setAttribute(a, v); }
    }
  }

  hasIo(key: string) { return this.dynamic.has(key); }

  toBoard(clientX: number, clientY: number): { x: number; y: number } {
    const pt = this.svg.createSVGPoint();
    pt.x = clientX; pt.y = clientY;
    const m = this.svg.getScreenCTM();
    if (!m) return { x: -1, y: -1 };
    const p = pt.matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  }

  private real = false;
  private setView?: (x: number, y: number, width: number) => void;
  private base: [number, number, number, number] | null = null;
  private cables: SVGGElement | null = null;

  addCables(list: CableDef[], mmPerUnit: number) {
    if (!list.length || this.side !== "front") return;
    const u = (mm: number) => mm / mmPerUnit;
    const g = svg("g", { class: "sb-cables", "pointer-events": "none" });
    let x0 = 0, y0 = 0, x1 = this.width, y1 = this.height;
    for (const c of list) {
      const [ax, ay] = c.at, len = Math.hypot(c.dir[0], c.dir[1]) || 1, dx = c.dir[0] / len, dy = c.dir[1] / len;
      const plugLen = u(c.kind === "dc" ? 12 : 14), plugW = u(c.kind === "dc" ? 9 : c.kind === "usb-b" ? 12 : 8), boot = u(6);
      const color = c.color ?? "#1b1b1d", px = -dy, py = dx;
      const corner = (along: number, across: number) => `${(ax + dx * along + px * across).toFixed(1)} ${(ay + dy * along + py * across).toFixed(1)}`;
      svg("path", { d: `M${corner(0, -plugW / 2)} L${corner(plugLen, -plugW / 2)} L${corner(plugLen, plugW / 2)} L${corner(0, plugW / 2)} Z`, fill: color, stroke: "#000", "stroke-width": 1 }, g);
      svg("path", { d: `M${corner(plugLen, -plugW * 0.32)} L${corner(plugLen + boot, -plugW * 0.2)} L${corner(plugLen + boot, plugW * 0.2)} L${corner(plugLen, plugW * 0.32)} Z`, fill: color }, g);
      const sx = ax + dx * (plugLen + boot), sy = ay + dy * (plugLen + boot), ex = sx + dx * u(9) + px * u(5), ey = sy + dy * u(9) + py * u(5);
      svg("path", { d: `M${sx.toFixed(1)} ${sy.toFixed(1)} C ${(sx + dx * u(6)).toFixed(1)} ${(sy + dy * u(6)).toFixed(1)}, ${(ex - px * u(3)).toFixed(1)} ${(ey - py * u(3)).toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`, fill: "none", stroke: color, "stroke-width": u(c.kind === "dc" ? 4.8 : 4), "stroke-linecap": "round" }, g);
      for (const [qx, qy] of [[ax + px * plugW, ay + py * plugW], [ax - px * plugW, ay - py * plugW], [ex + 18, ey + 18], [ex - 18, ey - 18]]) { x0 = Math.min(x0, qx); y0 = Math.min(y0, qy); x1 = Math.max(x1, qx); y1 = Math.max(y1, qy); }
    }
    this.root.appendChild(g);
    this.cables = g;
    this.svg.setAttribute("viewBox", `${x0.toFixed(1)} ${y0.toFixed(1)} ${(x1 - x0).toFixed(1)} ${(y1 - y0).toFixed(1)}`);
  }

  setCables(on: boolean) { if (this.cables) { if (on) this.cables.removeAttribute("display"); else this.cables.setAttribute("display", "none"); } }

  viewBox(): [number, number, number, number] {
    return (this.svg.getAttribute("viewBox") ?? "0 0 1 1").trim().split(/[ ,]+/).map(Number) as [number, number, number, number];
  }

  enablePanZoom(blocked: () => boolean, fit: () => void) {
    const svgEl = this.svg;
    const vb = () => this.viewBox();
    this.base = vb();
    const [bx, by, bw, bh] = this.base;
    const set = (x: number, y: number, w: number) => {
      const z = Math.min(1, Math.max(0.12, w / bw)), nw = bw * z, nh = bh * z;
      const nx = Math.min(bx + bw - nw, Math.max(bx, x)), ny = Math.min(by + bh - nh, Math.max(by, y));
      svgEl.setAttribute("viewBox", `${nx} ${ny} ${nw} ${nh}`);
      svgEl.classList.toggle("sb-zoomed", z < 0.999);
    };
    this.setView = set;
    svgEl.setAttribute("tabindex", "0");
    const zoomAt = (clientX: number, clientY: number, factor: number) => {
      const [x, y, w, hh] = vb(), p = this.toBoard(clientX, clientY);
      const nw = Math.min(bw, Math.max(bw * 0.12, w * factor)), k = nw / w;
      set(p.x - (p.x - x) * k, p.y - (p.y - y) * k, nw);
      void hh;
    };
    svgEl.addEventListener("wheel", (e) => { if (this.real || e.ctrlKey || e.metaKey || e.altKey) return; e.preventDefault(); zoomAt(e.clientX, e.clientY, e.deltaY > 0 ? 1.15 : 0.87); }, { passive: false });
    svgEl.addEventListener("keydown", e => {
      if (e.target !== svgEl) return;
      const key = navigationKey(e);
      if (key === "0") fit();
      else if ((key === "+" || key === "-") && !this.real) {
        const box = svgEl.getBoundingClientRect();
        zoomAt(box.left + box.width / 2, box.top + box.height / 2, key === "+" ? .8 : 1.25);
      } else return;
      e.preventDefault();
      e.stopPropagation();
    });
    svgEl.addEventListener("dblclick", (e) => { if ((e.target as Element).closest(".touch")) return; fit(); });
    const pts = new Map<number, { x: number; y: number }>();
    let pinch: { d: number; w: number } | null = null, pan: { x: number; y: number; vb: [number, number, number, number] } | null = null;
    svgEl.addEventListener("pointerdown", (e) => {
      if (this.real || (e.target as Element).closest(".touch") || blocked()) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), w: vb()[2] }; pan = null; }
      else if (pts.size === 1 && svgEl.classList.contains("sb-zoomed")) { pan = { x: e.clientX, y: e.clientY, vb: vb() }; try { svgEl.setPointerCapture(e.pointerId); } catch { /* capture unsupported */ } }
    });
    svgEl.addEventListener("pointermove", (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && pts.size === 2) {
        const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
        if (d > 0) { const [x, y, w] = vb(); const nw = Math.min(bw, Math.max(bw * 0.12, pinch.w * (pinch.d / d))); const p = this.toBoard((a.x + b.x) / 2, (a.y + b.y) / 2); set(p.x - (p.x - x) * (nw / w), p.y - (p.y - y) * (nw / w), nw); }
      } else if (pan) {
        const r = svgEl.getBoundingClientRect(), s = Math.max(pan.vb[2] / r.width, pan.vb[3] / r.height);
        const dx = (e.clientX - pan.x) * s * (this.side === "back" ? -1 : 1), dy = (e.clientY - pan.y) * s;
        set(pan.vb[0] - dx, pan.vb[1] - dy, pan.vb[2]);
      }
    });
    const end = (e: PointerEvent) => { pts.delete(e.pointerId); if (pts.size < 2) pinch = null; if (!pts.size) pan = null; };
    svgEl.addEventListener("pointerup", end);
    svgEl.addEventListener("pointercancel", end);
  }

  resetZoom() { if (this.base) { this.svg.setAttribute("viewBox", this.base.join(" ")); this.svg.classList.remove("sb-zoomed"); } }

  setRealSize(on: boolean, mmPerUnit: number, calibration: number) {
    this.real = on;
    this.resetZoom();
    const [, , width, height] = this.viewBox();
    this.svg.style.width = on ? `${realPixels(width, mmPerUnit, calibration)}px` : "";
    this.svg.style.height = on ? `${realPixels(height, mmPerUnit, calibration)}px` : "";
  }

  centerOn([x, y, width, height]: [number, number, number, number]) {
    if (this.real) {
      const frame = this.svg.parentElement;
      const matrix = this.svg.getScreenCTM();
      if (frame && matrix) {
        const center = new DOMPoint(x + width / 2, y + height / 2).matrixTransform(matrix);
        const box = frame.getBoundingClientRect();
        frame.scrollBy(center.x - box.left - box.width / 2, center.y - box.top - box.height / 2);
      }
      return;
    }
    const [, , w, h] = this.viewBox();
    const span = Math.max(w, width * 1.2, height * w / h * 1.2);
    this.setView?.(x + (width - span) / 2, y + (height - span * h / w) / 2, span);
  }

  navState() {
    const [x, y, w, h] = this.viewBox();
    return { x: x + w / 2, y: y + h / 2, k: w };
  }

  restoreNav(value: unknown) {
    if (!cameraState(value, 1e7) || !this.base) return;
    this.setView?.(value.x - value.k / 2, value.y - value.k * this.base[3] / this.base[2] / 2, value.k);
  }

  setLayer(cls: string, visible: boolean) {
    for (const e of this.svg.querySelectorAll(`.${cls}`)) { if (visible) e.removeAttribute("display"); else e.setAttribute("display", "none"); }
  }

  overlay(cls: string): SVGGElement {
    return svg("g", { class: cls }, this.root);
  }

  highlight(rect: [number, number, number, number]) {
    this.svg.querySelectorAll(".sb-highlight").forEach((e) => e.remove());
    const [x, y, w, h] = rect;
    const r = svg("rect", { x: x - 4, y: y - 4, width: w + 8, height: h + 8, rx: 6, class: "sb-highlight" }, this.root);
    setTimeout(() => r.remove(), 4000);
  }

  serialize(): string {
    const copy = this.svg.cloneNode(true) as SVGSVGElement;
    copy.removeAttribute("class");
    copy.removeAttribute("style");
    const [x, , width, height] = this.viewBox();
    copy.setAttribute("width", String(width));
    copy.setAttribute("height", String(height));
    copy.removeAttribute("tabindex");
    if (this.side === "back") {
      const orientation = svg("g", { transform: `translate(${2 * x + width} 0) scale(-1 1)` });
      orientation.append(...copy.children);
      copy.append(orientation);
    }
    copy.querySelectorAll(".touch, .sb-highlight").forEach((e) => e.remove());
    return new XMLSerializer().serializeToString(copy);
  }
}
