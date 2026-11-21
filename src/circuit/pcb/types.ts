export const PCB_MODULE_BYTES = 200_000;
/** Coordinates use 0.1-inch grid units, viewed from the top of the PCB. */
export interface BoardCadText {
  at: [number,number]; text: string; size: number; rotation: number;
  side: "top" | "bottom"; hidden?: boolean; anchor?: "start" | "middle" | "end";
  part?: string; role?: "reference" | "value";
}
export type BoardFillPath = [strokeWidth: number, path: string, filled?: true];
export interface BoardCopperFills {
  top: BoardFillPath[];
  bottom: BoardFillPath[];
  inner: Record<string, BoardFillPath[]>;
  transform?: [scale: number, x: number, y: number];
  gzip?: string;
}
export interface BoardPcb {
  source: { file: string; url: string; creator: string; copyright: string[]; licence: string; licenceUrl: string; revision: string; changes: string };
  transform: string;
  outline: [number, number][];
  cutouts: [number, number][][];
  tracks: { top: [number, string][]; bottom: [number, string][]; inner: Record<string, [number, string][]> };
  fills: BoardCopperFills;
  vias: [number, number, number][];
  /** Drill radii in the same order as vias. Inner copper is retained but hidden in the top view. */
  viaDrills: number[];
  /** x, y, width, height, rotation, shape, copper layer, drill diameter, corner radius. */
  pads: [number, number, number, number, number, "rect" | "circle" | "oblong", "top" | "bottom" | "both", number, number][];
  /** Local copper polygon overrides for Eagle octagonal pads. */
  padShapes: Record<number, string>;
  parts: { ref: string; value: string; package: string; x: number; y: number; w: number; h: number; rot: number; side: "top" | "bottom" }[];
  silk: { top: string; bottom: string };
  texts?: BoardCadText[];
  holes: [number, number, number][];
  /** Stable simulator pin ID to the corresponding physical pad index. */
  pinPads: Record<string, number>;
}
