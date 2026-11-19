export function fitThumbnail(svg: SVGSVGElement) {
  const bounds = svg.getBBox();
  if (bounds.width > 0 && bounds.height > 0) svg.setAttribute("viewBox", `${bounds.x - 0.3} ${bounds.y - 0.3} ${bounds.width + 0.6} ${bounds.height + 0.6}`);
}

/** Rasterize local SVG artwork at twice the library's display resolution. */
export async function svgThumbnail(source: string): Promise<string> {
  const holder = document.createElement("div");
  holder.style.cssText = "position:fixed;left:-10000px;top:0;width:88px;height:60px;pointer-events:none";
  holder.innerHTML = source;
  document.body.append(holder);
  let serialized: string;
  try {
    const svg = holder.querySelector("svg")!;
    svg.setAttribute("width", "88"); svg.setAttribute("height", "60");
    fitThumbnail(svg);
    for (const node of [svg, ...svg.querySelectorAll<SVGElement>("*")]) {
      const style = getComputedStyle(node);
      for (const key of ["fill", "stroke", "stroke-width", "stroke-linejoin", "stroke-linecap", "opacity", "font-family", "font-weight", "paint-order"]) node.style.setProperty(key, style.getPropertyValue(key));
    }
    serialized = new XMLSerializer().serializeToString(svg);
  } finally { holder.remove(); }
  const url = URL.createObjectURL(new Blob([serialized], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error("Thumbnail unavailable")); image.src = url; });
    const canvas = document.createElement("canvas"); canvas.width = 88; canvas.height = 60;
    const context = canvas.getContext("2d"); if (!context) throw new Error("Thumbnail unavailable");
    context.drawImage(image, 0, 0, 88, 60);
    const png = canvas.toDataURL("image/png");
    if (!png.startsWith("data:image/png;")) throw new Error("Thumbnail unavailable");
    return png;
  } finally { URL.revokeObjectURL(url); }
}
