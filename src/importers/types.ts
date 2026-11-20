import type { BoardPackage } from "../core/board.ts";

export interface SourceFile {
  name: string;
  data: ArrayBuffer;
}

export interface Pad {
  number: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  shape: string;
  net?: string;
}

export interface Footprint {
  reference: string;
  value: string;
  library: string;
  x: number;
  y: number;
  rotation: number;
  side: "front" | "back";
  pads: Pad[];
  bbox: [x: number, y: number, w: number, h: number];
}

export interface Track {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
  layer: string;
  net?: string;
}

export interface BoardGeometry {
  units: "mm";
  thickness: number;
  outline: [number, number][][];
  bbox: [x: number, y: number, w: number, h: number];
  footprints: Footprint[];
  tracks: Track[];
  nets: string[];
  silk: { x: number; y: number; text: string; size: number; side: "front" | "back" }[];
}

export interface Model3D {
  format: "gltf" | "glb" | "stl" | "obj";
  data: ArrayBuffer;
  meshes: number;
  nodes: number;
  bbox: { min: [number, number, number]; max: [number, number, number] } | null;
}

export type ImportResult =
  | { kind: "pcb-document"; document: import("../core/pcb.ts").PcbDocument }
  | { kind: "board-geometry"; geometry: BoardGeometry }
  | { kind: "board-package"; board: BoardPackage }
  | { kind: "model3d"; model: Model3D }
  | { kind: "netlist"; format: "verilog" | "yosys-json"; text: string };

export interface Importer {
  id: string;
  label: string;
  extensions: string[];
  status: "ready" | "planned";
  notes?: string;
  import(file: SourceFile): Promise<ImportResult>;
  importFiles?(files: SourceFile[]): Promise<ImportResult>;
}

export class NotImplementedImporter extends Error {
  override name = "NotImplementedImporter";
}
