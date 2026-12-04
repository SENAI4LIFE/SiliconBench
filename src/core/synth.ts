export interface SourceFile { name: string; text: string }

export interface SynthBackend {
  run(args: string[], files: Record<string, string>): Promise<Record<string, string>>;
}

export const SOURCE_LIMITS = { count: 32, fileBytes: 1024 * 1024, totalBytes: 4 * 1024 * 1024 };

/** Keep filenames safe both for the virtual filesystem and the Yosys command parser. */
export function validateSources(raw: unknown): SourceFile[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > SOURCE_LIMITS.count)
    throw new Error("Sources must contain between 1 and 32 HDL files");
  const names = new Set<string>();
  let total = 0;
  return Array.from(raw, (file: unknown) => {
    if (!file || typeof file !== "object" || !("name" in file) || !("text" in file) || typeof file.name !== "string" || typeof file.text !== "string")
      throw new Error("Each source needs a name and text");
    const { name, text } = file;
    if (name.length > 128 || !/^[A-Za-z_][A-Za-z0-9_.-]*\.(v|sv|vhd|vhdl)$/i.test(name) || name.includes(".."))
      throw new Error(`Invalid source filename: ${name}`);
    if (name.toLowerCase() === "out.v") throw new Error("The source filename out.v is reserved for synthesis output");
    if (names.has(name.toLowerCase())) throw new Error(`Duplicate source filename: ${name}`);
    names.add(name.toLowerCase());
    const bytes = new TextEncoder().encode(text).length;
    if (bytes > SOURCE_LIMITS.fileBytes) throw new Error(`Source exceeds 1 MiB: ${name}`);
    total += bytes;
    if (total > SOURCE_LIMITS.totalBytes) throw new Error("Sources exceed 4 MiB in total");
    return { name, text };
  }).map((file, _i, all) => {
    if (all.some(f => isVhdl(f.name) !== isVhdl(file.name))) throw new Error("Sources must be all Verilog or all VHDL");
    return file;
  });
}

export const isVhdl = (name: string) => /\.vhdl?$/i.test(name);

/** GHDL options for VHDL sources. Standards follow tools/cli/package_project.py. */
export interface VhdlOptions { std: "87" | "93c" | "08"; generics: string[] }
export interface VhdlBackend {
  run(request: { files: SourceFile[]; top: string } & VhdlOptions): Promise<{ netlist: string; log: string }>;
}
export const VHDL_STANDARDS = ["08", "93c", "87"] as const;
export const GENERIC = /^[A-Za-z][A-Za-z0-9_]{0,63}=[A-Za-z0-9_.'"+-]{1,64}$/;

export function validateVhdlOptions(raw: unknown): VhdlOptions {
  const o = raw as Partial<VhdlOptions> | null;
  if (!o || typeof o !== "object" || !VHDL_STANDARDS.includes(o.std as VhdlOptions["std"])) throw new Error("VHDL standard must be 08, 93c or 87");
  if (!Array.isArray(o.generics) || o.generics.length > 32 || !o.generics.every(g => typeof g === "string" && GENERIC.test(g)))
    throw new Error("Generics must be NAME=VALUE pairs");
  return { std: o.std!, generics: [...o.generics] };
}

/** Synthesise VHDL with GHDL (ghdl --synth --out=verilog) through a backend such as the local bridge. */
export async function synthesizeVhdl(sources: SourceFile[], top: string, options: VhdlOptions, backend: VhdlBackend): Promise<{ netlist: string; log: string }> {
  const files = validateSources(sources);
  if (!files.every(f => isVhdl(f.name))) throw new Error("GHDL synthesis needs .vhd or .vhdl sources");
  if (!/^[A-Za-z][A-Za-z0-9_]{0,127}$/.test(top)) throw new Error("Top entity must be a VHDL identifier of at most 128 characters");
  const checked = validateVhdlOptions(options);
  let result: { netlist: string; log: string };
  try { result = await backend.run({ files, top, ...checked }); }
  catch (error) { throw new Error(`GHDL synthesis failed: ${error instanceof Error ? error.message : String(error)}`); }
  if (typeof result?.netlist !== "string" || !/\bmodule\b/.test(result.netlist)) throw new Error(`GHDL did not produce a Verilog netlist: ${result?.log ?? ""}`);
  return { netlist: result.netlist, log: typeof result.log === "string" ? result.log : "" };
}

export function validateTop(top: string): void {
  if (typeof top !== "string" || !/^[A-Za-z_][A-Za-z0-9_$]{0,127}$/.test(top))
    throw new Error("Top entity must be a Verilog identifier of at most 128 characters");
}

export async function synthesize(sources: SourceFile[], top: string, backend: SynthBackend): Promise<{ netlist: string; log: string }> {
  const checked = validateSources(sources);
  if (checked.some(f => isVhdl(f.name))) throw new Error("VHDL sources are synthesised by GHDL, not Yosys");
  validateTop(top);
  let output: Record<string, string>;
  try {
    output = await backend.run(["-q", "-l", "synth.log", "-p",
      `read_verilog -sv ${checked.map(f => f.name).join(" ")}; hierarchy -top ${top}; proc; flatten; opt -full; memory; opt; write_verilog -noattr out.v`],
    Object.fromEntries(checked.map(f => [f.name, f.text])));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const stderr = error && typeof error === "object" && "stderr" in error && typeof error.stderr === "string" ? error.stderr : "";
    throw new Error(`Yosys synthesis failed: ${reason}${stderr && !reason.includes(stderr) ? "\n" + stderr : ""}`);
  }
  const log = output["synth.log"] ?? "";
  const netlist = output["out.v"];
  if (typeof netlist !== "string" || !netlist.trim()) throw new Error(`Yosys did not produce out.v: ${log}`);
  const cell = /(?:^|[;\n])\s*\\(\$[^\s]+)\s+(?:#\s*\(|(?:\\[^\s]+|[A-Za-z_$][\w$]*)\s*\()/m.exec(netlist.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ""));
  if (cell) throw new Error(`Model limit: Yosys cell ${cell[1]} is not supported`);
  return { netlist, log };
}
