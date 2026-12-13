import { pcbPackageImporter } from "./pcb-package.ts";
import { boardviewImporter } from "./boardview.ts";
import { eagleBrdImporter } from "./eagle-brd.ts";
import { gerberImporter } from "./gerber.ts";
import { gltfImporter } from "./gltf.ts";
import { kicadPcbImporter } from "./kicad-pcb.ts";
import { padsAscImporter } from "./pads-asc.ts";
import { NotImplementedImporter, type Importer } from "./types.ts";

const planned = (id: string, label: string, extensions: string[], notes: string): Importer => ({
  id, label, extensions, status: "planned", notes,
  async import(file) { throw new NotImplementedImporter(`${label} import is planned but not implemented yet (${file.name})`); }
});

const verilogImporter: Importer = {
  id: "verilog-netlist",
  label: "Verilog netlist (GHDL or Yosys)",
  extensions: [".v"],
  status: "ready",
  notes: "Synthesised structural Verilog, for example from ghdl --synth --out=verilog or yosys write_verilog.",
  async import(file) { return { kind: "netlist", format: "verilog", text: new TextDecoder().decode(file.data) }; }
};

export const importers: Importer[] = [
  pcbPackageImporter,
  kicadPcbImporter,
  boardviewImporter,
  eagleBrdImporter,
  padsAscImporter,
  gerberImporter,
  gltfImporter,
  verilogImporter,
  planned("kicad-sch", "KiCad schematic", [".kicad_sch"], "Symbols, nets and hierarchical sheets for the wiring window."),
  planned("step", "STEP / VRML models", [".step", ".stp", ".wrl"], "Converted to meshes with occt-import-js, loaded on demand."),
  planned("mesh", "STL / OBJ meshes", [".stl", ".obj"], "Plain meshes, for example Tinkercad exports (3D only, no circuit data)."),
  planned("yosys-json", "Yosys JSON netlist", [".json"], "write_json netlists, converted to the engine's structural form.")
];

export function importerFor(name: string): Importer | undefined {
  const lower = name.toLowerCase();
  if(/\.g\d+$/.test(lower))return gerberImporter;
  return importers.find((i) => i.status === "ready" && i.extensions.some((e) => lower.endsWith(e))) ?? importers.find((i) => i.extensions.some((e) => lower.endsWith(e)));
}

export * from "./types.ts";
