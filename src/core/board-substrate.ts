import { pcbBounds, type PcbDocument, type PcbPoint } from "./pcb.ts";

export interface BoardSubstrate {
  thicknessMm: number;
  contours: PcbPoint[][];
  drills: { at: PcbPoint; end?: PcbPoint; diameter: number; depth?: [number, number] }[];
}

export function pcbSubstrate(doc: PcbDocument, x: number, y: number, scale: number): BoardSubstrate {
  const map = ([px, py]: PcbPoint): PcbPoint => [(px - x) * scale, (py - y) * scale];
  const [bx, by, w, h] = pcbBounds(doc);
  const contours = doc.outline.filter(ring => ring.length >= 3 && area(ring) > 0);
  const copper = doc.layers.filter(layer => layer.kind === "copper").sort((a, b) => a.order - b.order);
  const layersById = new Map(copper.map((layer, i) => [layer.id, Number(layer.attributes?.FileFunction?.match(/Copper,L(\d+)/i)?.[1] ?? i + 1)]));
  const last = Math.max(2, ...layersById.values()), seen = new Set<string>();
  const drills: BoardSubstrate["drills"] = [];
  const add = (at: PcbPoint, diameter: number, end?: PcbPoint, layers?: string[], span?: [number, number]) => {
    if (!diameter) return;
    const key = JSON.stringify([at, diameter, end]);
    if (seen.has(key)) return;
    seen.add(key);
    const numbers = span ?? (copper.length > 1 ? layers?.flatMap(layer => layersById.get(layer) ?? []) : undefined);
    const from = numbers?.length ? Math.max(0, (Math.min(...numbers) - 1) / (last - 1)) : 0;
    const to = numbers?.length ? Math.min(1, (Math.max(...numbers) - 1) / (last - 1)) : 1;
    const depth: [number, number] | undefined = to > from && (from > 0 || to < 1) ? [from, to] : undefined;
    drills.push({ at: map(at), ...(end ? { end: map(end) } : {}), diameter: diameter * scale, ...(depth ? { depth } : {}) });
  };
  for (const drill of doc.drills) add(drill.at, drill.diameter, drill.end, drill.layers, drill.span);
  for (const via of doc.vias) add(via.at, via.drill, undefined, via.layers);
  return {
    thicknessMm: doc.thickness,
    contours: (contours.length ? contours : [[[bx, by], [bx + w, by], [bx + w, by + h], [bx, by + h]]] as PcbPoint[][]).map(ring => ring.map(map)),
    drills
  };
}

const area = (ring: PcbPoint[]) => Math.abs(ring.reduce((sum, [x, y], i) => {
  const [nx, ny] = ring[(i + 1) % ring.length];
  return sum + x * ny - y * nx;
}, 0));

function contains(ring: PcbPoint[], [x, y]: PcbPoint): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[j];
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

export function substrateRegions(substrate: BoardSubstrate, face?: 0 | 1) {
  const contours = substrate.contours.map(points => ({ points, area: area(points), parent: -1, depth: 0 })).sort((a, b) => b.area - a.area);
  contours.forEach((ring, i) => {
    for (let j = i - 1; j >= 0; j--) if (contains(contours[j].points, ring.points[0])) { ring.parent = j; break; }
    ring.depth = ring.parent < 0 ? 0 : contours[ring.parent].depth + 1;
  });
  const regions = contours.flatMap((ring, i) => {
    if (ring.depth % 2) return [];
    const cutouts = contours.filter(candidate => candidate.parent === i).map(candidate => candidate.points);
    return [{ outline: ring.points, cutouts, holes: [...cutouts] }];
  });
  const innermostFirst = [...regions].reverse();
  for (const drill of substrate.drills) {
    const { at, depth } = drill;
    if (depth && (face === undefined || depth[face] !== face)) continue;
    const region = innermostFirst.find(region => contains(region.outline, at) && !region.cutouts.some(hole => contains(hole, at)));
    region?.holes.push(drillContour(drill));
  }
  return regions;
}

export function drillContour({ at, end, diameter }: BoardSubstrate["drills"][number]): PcbPoint[] {
  const radius = diameter / 2, target = end ?? at;
  const angle = Math.atan2(target[1] - at[1], target[0] - at[0]);
  const arc = (center: PcbPoint, from: number) => Array.from({ length: end ? 17 : 16 }, (_, i): PcbPoint => {
    const a = from + Math.PI * i / 16;
    return [center[0] + radius * Math.cos(a), center[1] + radius * Math.sin(a)];
  });
  return [...arc(target, angle - Math.PI / 2), ...arc(at, angle + Math.PI / 2)];
}

const path = (ring: PcbPoint[]) => `M${ring.map(p => p.map(v => +v.toFixed(5)).join(" ")).join("L")}Z`;

export function blindDrillPath(substrate: BoardSubstrate, face: 0 | 1): string {
  return substrate.drills.filter(drill => drill.depth?.[face] === face).map(drillContour).map(path).join("");
}

export function substratePath(substrate: BoardSubstrate): string {
  return substrateRegions(substrate).flatMap(({ outline, holes }) => [outline, ...holes])
    .map(path).join("");
}
