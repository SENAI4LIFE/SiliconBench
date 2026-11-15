import { SVG_NS, svg } from "./dom.ts";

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

export function sanitizeSvg(text: string): SVGSVGElement {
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
    this.root = (this.svg.querySelector(`#art-${side}`) ?? this.svg) as SVGGElement;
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
    copy.setAttribute("xmlns", SVG_NS);
    copy.querySelectorAll(".touch, .sb-highlight").forEach((e) => e.remove());
    return new XMLSerializer().serializeToString(copy);
  }
}
