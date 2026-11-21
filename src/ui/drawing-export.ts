import { SVG_NS } from "./dom.ts";

const presentation = [
  "color", "display", "visibility", "opacity", "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity",
  "stroke-linecap", "stroke-linejoin", "stroke-dasharray", "paint-order", "font-family", "font-size", "font-weight", "text-anchor", "filter"
];

export function circuitArtwork(source: SVGSVGElement, title: string): string {
  const copy = source.cloneNode(true) as SVGSVGElement;
  const world = copy.querySelector<SVGGElement>(".cv-world")!;
  world.removeAttribute("transform");
  copy.querySelectorAll(".cv-overlay, .cv-wire-hit, .cv-wire-bend, .cv-dc-smoke").forEach(element => element.remove());
  copy.querySelectorAll(".cv-sel, .cv-net-dim, .cv-net-selected").forEach(element => element.classList.remove("cv-sel", "cv-net-dim", "cv-net-selected"));
  const staging = document.createElement("div");
  staging.style.cssText = "position:fixed;left:-10000px;top:0;width:1px;height:1px;pointer-events:none";
  staging.appendChild(copy);
  const parent = source.closest(".cv") ?? source.parentElement!;
  parent.appendChild(staging);
  try {
    const box = world.getBBox(), pad = 14;
    const x = Math.floor(box.x - pad), y = Math.floor(box.y - pad);
    const width = Math.max(80, Math.ceil(box.x + box.width + pad) - x);
    const height = Math.max(60, Math.ceil(box.y + box.height + pad) - y);
    const defs = [copy, ...copy.querySelectorAll("[id]")];
    const localIds = new Set(defs.map(element => element.id).filter(Boolean));
    const normalizeUrls = (value: string) => value.replace(/url\(\s*["']?[^"')]*#([^"')]+)["']?\s*\)/g,
      (url, id: string) => localIds.has(id) ? `url(#${id})` : url);
    const elements = copy.querySelectorAll<SVGElement>("g, path, rect, line, circle, ellipse, polygon, polyline, text");
    for (const element of elements) {
      const computed = getComputedStyle(element);
      const styles = presentation.map(name => [name, normalizeUrls(computed.getPropertyValue(name))]);
      for (const [name, value] of styles) if (value) element.setAttribute(name, value);
      element.removeAttribute("tabindex");
      element.removeAttribute("role");
    }
    elements.forEach(element => element.removeAttribute("style"));
    const background = document.createElementNS(SVG_NS, "rect");
    const color = getComputedStyle(source.parentElement!).backgroundColor;
    for (const [key, value] of Object.entries({ x, y, width, height, fill: color })) background.setAttribute(key, String(value));
    const label = document.createElementNS(SVG_NS, "title");
    label.textContent = title;
    copy.prepend(label, background);
    copy.setAttribute("viewBox", `${x} ${y} ${width} ${height}`);
    copy.setAttribute("width", String(width));
    copy.setAttribute("height", String(height));
    copy.setAttribute("role", "img");
    copy.setAttribute("aria-label", title);
    return new XMLSerializer().serializeToString(copy).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "");
  } finally {
    staging.remove();
  }
}

export async function rasterSvg(text: string, width: number, height: number, mirror = false, requestedScale = 2): Promise<HTMLCanvasElement> {
  const scale = Math.min(requestedScale, 4096 / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const image = new Image();
  const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml;charset=utf-8" }));
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("The drawing could not be rendered."));
      image.src = url;
    });
    const context = canvas.getContext("2d");
    if (!context) throw new Error("The drawing could not be rendered.");
    if (mirror) { context.translate(canvas.width, 0); context.scale(-1, 1); }
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const canvasPng = (canvas: HTMLCanvasElement) => new Promise<Blob>((resolve, reject) => {
  canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("The drawing could not be rendered.")), "image/png");
});

export function parseArtwork(text: string): Element {
  const parsed = new DOMParser().parseFromString(text, "image/svg+xml");
  if (parsed.documentElement.localName !== "svg" || parsed.querySelector("parsererror")) throw new Error("The drawing could not be rendered.");
  return parsed.documentElement;
}
