const numberSource = "[+-]?(?:\\d*\\.\\d+|\\d+\\.?\\d*)(?:e[+-]?\\d+)?";
export const svgNumbers = (value: string) => Array.from(value.matchAll(new RegExp(numberSource, "gi")), match => Number(match[0]));
export const pdfNumber = (value: number) => Number.isFinite(value) ? value.toFixed(5).replace(/\.?0+$/, "") : "0";
const format = (numbers: number[]) => numbers.map(pdfNumber).join(" ");
type Point = [number, number];
const commands = ["M", "L", "H", "V", "C", "S", "Q", "T", "A", "Z"];

function arc(start: Point, end: Point, rx: number, ry: number, angle: number, large: boolean, sweep: boolean): string[] {
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  if (start[0] === end[0] && start[1] === end[1]) return [];
  if (!rx || !ry) return [`${format(end)} l`];
  const rotation = angle * Math.PI / 180, cos = Math.cos(rotation), sin = Math.sin(rotation);
  const dx = (start[0] - end[0]) / 2, dy = (start[1] - end[1]) / 2;
  const px = cos * dx + sin * dy, py = -sin * dx + cos * dy;
  const scale = Math.max(1, Math.hypot(px / rx, py / ry));
  rx *= scale;
  ry *= scale;
  const distance = (px / rx) ** 2 + (py / ry) ** 2;
  const factor = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (1 - distance) / distance));
  const cx = factor * rx * py / ry, cy = -factor * ry * px / rx;
  const center = [(start[0] + end[0]) / 2 + cos * cx - sin * cy, (start[1] + end[1]) / 2 + sin * cx + cos * cy];
  let a = Math.atan2((py - cy) / ry, (px - cx) / rx);
  let delta = Math.atan2((-py - cy) / ry, (-px - cx) / rx) - a;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  const count = Math.ceil(Math.abs(delta) / (Math.PI / 2));
  const step = delta / count;
  const k = 4 / 3 * Math.tan(step / 4);
  const point = (x: number, y: number): Point => [center[0] + rx * x * cos - ry * y * sin, center[1] + rx * x * sin + ry * y * cos];
  const result: string[] = [];
  for (let i = 0; i < count; i++) {
    const b = a + step, x = Math.cos(a), y = Math.sin(a), u = Math.cos(b), v = Math.sin(b);
    result.push(`${format([...point(x-k*y, y+k*x), ...point(u+k*v, v-k*u), ...(i === count - 1 ? end : point(u, v))])} c`);
    a = b;
  }
  return result;
}

export function pathOperators(data: string): string {
  const pattern = new RegExp(numberSource, "iy"), separators = /[\s,]*/y;
  let index = 0, command = "", cursor: Point = [0, 0], start = cursor;
  let cubic: Point | undefined, quadratic: Point | undefined;
  const skip = () => { separators.lastIndex = index; separators.exec(data); index = separators.lastIndex; };
  const read = (flag = false): number => {
    skip();
    pattern.lastIndex = index;
    const value = flag ? (/^[01]$/.test(data[index] ?? "") ? data[index] : undefined) : pattern.exec(data)?.[0];
    if (value === undefined || !Number.isFinite(Number(value))) throw new Error("Invalid SVG path");
    index += value.length;
    return Number(value);
  };
  const output: string[] = [];
  for (;;) {
    skip();
    if (index === data.length) return output.join("\n");
    if (/[a-z]/i.test(data[index])) command = data[index++];
    const upper = command.toUpperCase();
    if (!commands.includes(upper)) throw new Error("Invalid SVG path");
    const relative = command !== upper, [x, y] = cursor;
    const point = (): Point => [read() + (relative ? x : 0), read() + (relative ? y : 0)];
    const reflect = (prev?: Point): Point => prev ? [2*x-prev[0], 2*y-prev[1]] : cursor;
    let nextCubic: Point | undefined, nextQuadratic: Point | undefined;
    if (upper === "Z") {
      output.push("h"); cursor = start; command = "";
    } else if (upper === "M") {
      cursor = start = point();
      output.push(`${format(cursor)} m`);
      command = relative ? "l" : "L";
    } else if (upper === "L" || upper === "H" || upper === "V") {
      cursor = upper === "L" ? point() : upper === "H" ? [read() + (relative ? x : 0), y] : [x, read() + (relative ? y : 0)];
      output.push(`${format(cursor)} l`);
    } else if (upper === "C" || upper === "S") {
      const first = upper === "C" ? point() : reflect(cubic);
      nextCubic = point(); cursor = point();
      output.push(`${format([...first, ...nextCubic, ...cursor])} c`);
    } else if (upper === "Q" || upper === "T") {
      const control = nextQuadratic = upper === "Q" ? point() : reflect(quadratic);
      cursor = point();
      const first = [x + (control[0] - x)*2/3, y + (control[1] - y)*2/3];
      const second = [cursor[0] + (control[0] - cursor[0])*2/3, cursor[1] + (control[1] - cursor[1])*2/3];
      output.push(`${format([...first, ...second, ...cursor])} c`);
    } else {
      const rx = read(), ry = read(), angle = read(), large = !!read(true), sweep = !!read(true);
      cursor = point();
      for (const operator of arc([x, y], cursor, rx, ry, angle, large, sweep)) output.push(operator);
    }
    cubic = nextCubic;
    quadratic = nextQuadratic;
  }
}
