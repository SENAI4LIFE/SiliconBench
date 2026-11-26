import { pathOperators, pdfNumber, svgNumbers } from "./pdf-path.ts";

const vec = (...values: number[]) => values.map(pdfNumber).join(" ");
const opacity = (value: string) => value.endsWith("%") ? parseFloat(value) / 100 : Number(value);
type Paint = [r: number, g: number, b: number, alpha: number];

function paint(value: string, ids: Map<string, Element>): Paint | null {
  if (value === "none" || value === "transparent") return null;
  if (value.startsWith("url(")) {
    const id = value.match(/#([^'")]+)['"]?\)/)?.[1];
    const stops = id ? [...ids.get(id)?.children ?? []] : [];
    const stop = stops[Math.floor((stops.length - 1) / 2)];
    if (!stop) return null;
    const color = paint(stop.getAttribute("stop-color") ?? "#000", ids);
    if (color) color[3] *= opacity(stop.getAttribute("stop-opacity") ?? "1");
    return color;
  }
  if (value.startsWith("#")) {
    let hex = value.slice(1);
    if (hex.length <= 4) hex = [...hex].map(ch => ch + ch).join("");
    const channel = (i: number) => parseInt(hex.slice(i, i + 2), 16) / 255;
    return [channel(0), channel(2), channel(4), hex.length === 8 ? channel(6) : 1];
  }
  if (value.startsWith("rgb")) {
    const items = value.match(/[+-]?(?:\d*\.)?\d+%?/g) ?? [];
    const channel = (item = "0") => parseFloat(item) / (item.endsWith("%") ? 100 : 255);
    return [channel(items[0]), channel(items[1]), channel(items[2]), opacity(items[3] ?? "1")];
  }
  const named: Record<string, Paint> = { white: [1,1,1,1], red: [1,0,0,1], black: [0,0,0,1] };
  return named[value] ?? named.black;
}

function transforms(value: string): string[] {
  const result: string[] = [];
  for (const [, name, args] of value.matchAll(/([a-zA-Z]+)\s*\(([^)]*)\)/g)) {
    const n = svgNumbers(args), [a = 0, b = 0, c = 0] = n;
    const angle = a * Math.PI / 180;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    switch (name) {
      case "matrix": if (n.length === 6) result.push(`${vec(...n)} cm`); break;
      case "translate": result.push(`1 0 0 1 ${vec(a,b)} cm`); break;
      case "scale": result.push(`${vec(a,0,0,n[1] ?? a,0,0)} cm`); break;
      case "rotate": result.push(`${vec(cos,sin,-sin,cos,b-cos*b+sin*c,c-sin*b-cos*c)} cm`); break;
      case "skewX": result.push(`1 0 ${pdfNumber(Math.tan(angle))} 1 0 0 cm`); break;
      case "skewY": result.push(`1 ${pdfNumber(Math.tan(angle))} 0 1 0 0 cm`); break;
    }
  }
  return result;
}

function geometry(element: Element): string {
  const number = (name: string, fallback = 0) => parseFloat(element.getAttribute(name) ?? String(fallback));
  const x = number("x"), y = number("y");
  switch (element.localName) {
    case "path": return pathOperators(element.getAttribute("d") ?? "");
    case "line": return `${vec(number("x1"), number("y1"))} m\n${vec(number("x2"), number("y2"))} l`;
    case "polygon": case "polyline": {
      const p = svgNumbers(element.getAttribute("points") ?? "");
      const segments: string[] = [];
      for (let i = 0; i + 1 < p.length; i += 2) segments.push(`${vec(p[i], p[i+1])} ${i ? "l" : "m"}`);
      if (element.localName === "polygon") segments.push("h");
      return segments.join("\n");
    }
    case "rect": {
      const w = number("width"), h = number("height"), r = number("rx", number("ry")), s = number("ry", r);
      const rx = Math.min(w/2, r), ry = Math.min(h/2, s);
      if (!rx || !ry) return `${vec(x, y, w, h)} re`;
      return pathOperators(`M${x+rx} ${y} H${x+w-rx} a${rx} ${ry} 0 0 1 ${rx} ${ry} V${y+h-ry} a${rx} ${ry} 0 0 1 ${-rx} ${ry} H${x+rx} a${rx} ${ry} 0 0 1 ${-rx} ${-ry} V${y+ry} a${rx} ${ry} 0 0 1 ${rx} ${-ry} Z`);
    }
    case "circle": case "ellipse": {
      const cx = number("cx"), cy = number("cy"), rx = number("rx", number("r")), ry = number("ry", rx);
      if (!rx || !ry) return "";
      return pathOperators(`M${cx-rx} ${cy} a${rx} ${ry} 0 1 0 ${2*rx} 0 a${rx} ${ry} 0 1 0 ${-2*rx} 0 Z`);
    }
    default: return "";
  }
}

const winAnsi = "\u20ac \u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152 \u017d  \u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153 \u017e\u0178";
const glyph = (char: string) => {
  const code = char.charCodeAt(0);
  const special = winAnsi.indexOf(char);
  return code >= 32 && (code < 127 || code >= 160 && code <= 255) ? code : special < 0 ? 63 : 128 + special;
};

function drawText(element: Element, params: (name: string, fallback?: string) => string): string {
  const value = (element.textContent ?? "").trim().replace(/\s+/g, " ");
  const size = parseFloat(params("font-size", "16"));
  if (!value || size <= 0) return "";
  const runs: { font: string; text: string }[] = [];
  const bold = params("font-weight") === "bold" || Number(params("font-weight")) >= 600;
  let width = 0;
  for (const char of value) {
    const symbolic = char === "\u03a9" || char === "\u2212";
    const font = symbolic ? "F3" : bold ? "F2" : "F1";
    if (runs.at(-1)?.font !== font) runs.push({ font, text: "" });
    const code = char === "\u03a9" ? 87 : char === "\u2212" ? 45 : glyph(char);
    runs[runs.length - 1].text += `\\${code.toString(8).padStart(3, "0")}`;
    width += size * (/[Ilifjt.,:;'| ]/.test(char) ? .28 : /[WM@%]/.test(char) ? .83 : /[A-Z]/.test(char) ? .67 : .55);
  }
  const anchor = params("text-anchor"), shift = anchor === "middle" ? width / 2 : anchor === "end" ? width : 0;
  const x = parseFloat(element.getAttribute("x") ?? "0"), y = parseFloat(element.getAttribute("y") ?? "0");
  return [
    "BT", `1 0 0 -1 ${vec(x - shift, y)} Tm`,
    ...runs.map(run => `/${run.font} ${pdfNumber(size)} Tf (${run.text}) Tj`),
    "ET"
  ].join("\n");
}

const inherited = ["fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity", "stroke-linecap", "stroke-linejoin", "stroke-dasharray", "font-size", "font-weight", "text-anchor", "visibility"];

export const POINTS_PER_MM = 72 / 25.4;

export function pdfPage(width: number, height: number, physicalMmPerUnit?: number) {
  if (physicalMmPerUnit !== undefined) {
    const points = physicalMmPerUnit * POINTS_PER_MM;
    const userUnit = Math.max(1, Math.ceil(Math.max(width, height) * points / 14400));
    return { scale: points / userUnit, width: width * points / userUnit, height: height * points / userUnit, userUnit };
  }
  const landscape = width > height;
  const w = (landscape ? 297 : 210) * POINTS_PER_MM, h = (landscape ? 210 : 297) * POINTS_PER_MM;
  const margin = 10 * POINTS_PER_MM;
  return { scale: Math.min((w - 2 * margin) / width, (h - 2 * margin) / height), width: w, height: h, userUnit: 1 };
}

export function svgToPdf(svg: Element, physicalMmPerUnit?: number): Uint8Array<ArrayBuffer> {
  const box = svgNumbers(svg.getAttribute("viewBox") ?? "");
  if (box.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0) throw new Error("Invalid SVG export bounds");
  const [x, y, width, height] = box;
  const page = pdfPage(width, height, physicalMmPerUnit), { scale } = page;
  const left = (page.width - width * scale) / 2, bottom = (page.height - height * scale) / 2;
  const ids = new Map<string, Element>();
  for (const element of svg.querySelectorAll("[id]")) if (!ids.has(element.id)) ids.set(element.id, element);
  const states = new Map<string, string>();
  const output = ["q", `${vec(scale,0,0,-scale,left-x*scale,bottom+(height+y)*scale)} cm`];
  function draw(element: Element, previous: Record<string, string>, parentOpacity: number) {
    if (["defs", "title", "desc", "style"].includes(element.localName) || element.getAttribute("display") === "none") return;
    const alpha = parentOpacity * opacity(element.getAttribute("opacity") ?? "1");
    if (!(alpha > 0)) return;
    const style = { ...previous };
    for (const name of inherited) {
      const attr = element.getAttribute(name);
      if (attr !== null && attr !== "inherit") style[name] = attr;
    }
    if (style.visibility === "hidden") return;
    const tf = transforms(element.getAttribute("transform") ?? "");
    if (tf.length) output.push("q", ...tf);
    const path = geometry(element);
    const isText = element.localName === "text";
    if (path || isText) {
      const fill = paint(style.fill ?? "#000", ids);
      const stroke = isText ? null : paint(style.stroke ?? "none", ids);
      if (fill || stroke) {
        output.push("q");
        const fa = alpha * (fill?.[3] ?? 1) * opacity(style["fill-opacity"] ?? "1");
        const sa = alpha * (stroke?.[3] ?? 1) * opacity(style["stroke-opacity"] ?? "1");
        if (fa !== 1 || sa !== 1) {
          const key = `/ca ${pdfNumber(fa)} /CA ${pdfNumber(sa)}`;
          if (!states.has(key)) states.set(key, `GS${states.size + 1}`);
          output.push(`/${states.get(key)} gs`);
        }
        if (fill) output.push(`${vec(...fill.slice(0, 3))} rg`);
        if (stroke) {
          output.push(`${vec(...stroke.slice(0, 3))} RG`, `${pdfNumber(parseFloat(style["stroke-width"] ?? "1"))} w`);
          const cap = ["butt", "round", "square"].indexOf(style["stroke-linecap"] ?? "butt");
          const join = ["miter", "round", "bevel"].indexOf(style["stroke-linejoin"] ?? "miter");
          output.push(`${Math.max(0, cap)} J`, `${Math.max(0, join)} j`);
          const dash = svgNumbers(style["stroke-dasharray"] ?? "");
          if (dash.some(value => value > 0)) output.push(`[${vec(...dash)}] 0 d`);
        }
        if (isText) output.push(drawText(element, (name, fallback = "") => style[name] ?? fallback));
        else output.push(path, fill ? (stroke ? "B" : "f") + (style["fill-rule"] === "evenodd" ? "*" : "") : "S");
        output.push("Q");
      }
    } else for (const child of element.children) draw(child, style, alpha);
    if (tf.length) output.push("Q");
  }
  draw(svg, {}, 1);
  output.push("Q");
  return pdfDocument(page.width, page.height, output.join("\n") + "\n", states, page.userUnit);
}

function pdfDocument(width: number, height: number, content: string, states: Map<string, string>, userUnit: number): Uint8Array<ArrayBuffer> {
  const graphics = [...states].map(([params, name]) => `/${name} << /Type /ExtGState ${params} >>`).join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${vec(width, height)}]${userUnit > 1 ? ` /UserUnit ${userUnit}` : ""} /Resources << /Font << /F1 5 0 R /F2 6 0 R /F3 7 0 R >> /ExtGState << ${graphics} >> >> /Contents 4 0 R >>`,
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Symbol >>"
  ];
  let file = userUnit > 1 ? "%PDF-1.6\n" : "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, i) => {
    offsets.push(file.length);
    file += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const start = file.length;
  file += `xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets.slice(1).map(n => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return new TextEncoder().encode(file);
}
