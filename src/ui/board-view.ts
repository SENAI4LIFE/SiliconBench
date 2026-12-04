import { cameraState, navigationKey } from "./camera.ts";
import { svg } from "./dom.ts";
import { t } from "./i18n.ts";
import type { CableDef, CableLink } from "../core/board.ts";

let cableIds = 0;

export type CableState = "configured" | "detected" | "inferred" | "absent";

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
      if (name.startsWith("on") || name === "style" || a.localName === "base") e.removeAttribute(a.name);
      else if (a.localName.toLowerCase() === "href" && !/^#[^\s#]*$/.test(a.value)) e.removeAttribute(a.name);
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
    const u = (mm: number) => mm / mmPerUnit, f = (n: number) => n.toFixed(1);
    const g = svg("g", { class: "sb-cables" }), defs = svg("defs", {}, g);
    let x0 = 0, y0 = 0, x1 = this.width, y1 = this.height;
    list.forEach((c, i) => {
      const [ax, ay] = c.at, len = Math.hypot(c.dir[0], c.dir[1]) || 1, dx = c.dir[0] / len, dy = c.dir[1] / len;
      const plugLen = u(c.kind === "dc" ? 12 : 14), plugW = u(c.kind === "dc" ? 9 : c.kind === "usb-b" ? 12 : 8), boot = u(6), wire = u(c.kind === "dc" ? 4.8 : 4);
      const color = c.color ?? "#1b1b1d", px = -dy, py = dx, side = i % 2 ? -1 : 1;
      const at = (along: number, across: number) => [ax + dx * along + px * across * side, ay + dy * along + py * across * side] as const;
      const corner = (along: number, across: number) => { const [x, y] = at(along, across * side); return `${f(x)} ${f(y)}`; };
      const cable = svg("g", { class: "sb-cable", "data-state": "configured", ...(c.link ? { "data-link": c.link } : {}), style: `--pull-x:${f(dx * u(9))}px;--pull-y:${f(dy * u(9))}px` }, g);
      const title = svg("title", {}, cable);
      const name = t(c.name ?? c.kind);
      cable.dataset.name = name;
      title.textContent = t("{cable}: connection not checked", { cable: name });
      const plug = svg("g", { class: "sb-cable-plug" }, cable);
      const s0 = plugLen + boot, [sx, sy] = at(s0, 0), [c1x, c1y] = at(s0 + u(8), 0), [c2x, c2y] = at(s0 + u(13), u(7)), [ex, ey] = at(s0 + u(21), u(9)), [fx, fy] = at(s0 + u(31), u(8));
      const d = `M${f(sx)} ${f(sy)} C ${f(c1x)} ${f(c1y)}, ${f(c2x)} ${f(c2y)}, ${f(ex)} ${f(ey)} S ${f(fx + dx * u(4))} ${f(fy + dy * u(4))}, ${f(fx)} ${f(fy)}`;
      const fade = `sb-cable-fade-${++cableIds}`, grad = svg("linearGradient", { id: fade, gradientUnits: "userSpaceOnUse", x1: f(sx), y1: f(sy), x2: f(fx), y2: f(fy) }, defs);
      svg("stop", { offset: "0.7", "stop-color": color, "stop-opacity": 1 }, grad);
      svg("stop", { offset: "1", "stop-color": color, "stop-opacity": 0 }, grad);
      svg("path", { class: "sb-cable-shadow", d, fill: "none", stroke: "#000", "stroke-opacity": 0.22, "stroke-width": f(wire * 1.25), "stroke-linecap": "round", transform: `translate(${f(u(0.8))} ${f(u(1))})` }, plug);
      svg("path", { class: "sb-cable-halo", d, fill: "none", "stroke-width": f(wire + u(2.4)), "stroke-linecap": "round" }, plug);
      svg("path", { class: "sb-cable-wire", d, fill: "none", stroke: `url(#${fade})`, "stroke-width": f(wire), "stroke-linecap": "round" }, plug);
      svg("path", { d: `M${corner(0, -plugW / 2)} L${corner(plugLen, -plugW / 2)} L${corner(plugLen, plugW / 2)} L${corner(0, plugW / 2)} Z`, fill: color, stroke: "#000", "stroke-width": 1 }, plug);
      svg("path", { d: `M${corner(plugLen, -plugW * 0.32)} L${corner(plugLen + boot, -plugW * 0.2)} L${corner(plugLen + boot, plugW * 0.2)} L${corner(plugLen, plugW * 0.32)} Z`, fill: color }, plug);
      const [lx, ly] = at(plugLen * 0.55, 0);
      svg("circle", { class: "sb-cable-led", cx: f(lx), cy: f(ly), r: f(u(1.6)) }, plug);
      for (const [qx, qy] of [at(0, plugW), at(0, -plugW), [ex, ey], [fx, fy], [fx + dx * u(9), fy + dy * u(9)]]) { x0 = Math.min(x0, qx - u(3)); y0 = Math.min(y0, qy - u(3)); x1 = Math.max(x1, qx + u(3)); y1 = Math.max(y1, qy + u(3)); }
    });
    this.root.appendChild(g);
    this.cables = g;
    this.svg.setAttribute("viewBox", `${x0.toFixed(1)} ${y0.toFixed(1)} ${(x1 - x0).toFixed(1)} ${(y1 - y0).toFixed(1)}`);
  }

  setCables(on: boolean) { if (this.cables) { if (on) this.cables.removeAttribute("display"); else this.cables.setAttribute("display", "none"); } }

  setCableState(link: CableLink, state: CableState) {
    for (const cable of this.cables?.querySelectorAll<SVGGElement>(".sb-cable") ?? []) {
      if (cable.dataset.link !== link) continue;
      cable.dataset.state = state;
      const label = state === "detected" ? "{cable}: detected" : state === "absent" ? "{cable}: not seen in scan" :
        state === "inferred" ? "{cable}: inferred" : "{cable}: connection not checked";
      const title = cable.querySelector("title");
      if (title) title.textContent = t(label, { cable: cable.dataset.name ?? link });
    }
  }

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
