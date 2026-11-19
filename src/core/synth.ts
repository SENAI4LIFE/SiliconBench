export interface SourceFile { name: string; text: string }

export interface SynthBackend {
  run(args: string[], files: Record<string, string>): Promise<Record<string, string>>;
}

export const SOURCE_LIMITS = { count: 32, fileBytes: 1024 * 1024, totalBytes: 4 * 1024 * 1024 };

/** Keep filenames safe both for the virtual filesystem and the Yosys command parser. */
export function validateSources(raw: unknown): SourceFile[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > SOURCE_LIMITS.count)
    throw new Error("Sources must contain between 1 and 32 Verilog files");
  const names = new Set<string>();
  let total = 0;
  return Array.from(raw, (file: unknown) => {
    if (!file || typeof file !== "object" || !("name" in file) || !("text" in file) || typeof file.name !== "string" || typeof file.text !== "string")
      throw new Error("Each source needs a name and text");
    const { name, text } = file;
    if (name.length > 128 || !/^[A-Za-z_][A-Za-z0-9_.-]*\.(v|sv)$/i.test(name) || name.includes(".."))
      throw new Error(`Invalid source filename: ${name}`);
    if (name.toLowerCase() === "out.v") throw new Error("The source filename out.v is reserved for synthesis output");
    if (names.has(name.toLowerCase())) throw new Error(`Duplicate source filename: ${name}`);
    names.add(name.toLowerCase());
    const bytes = new TextEncoder().encode(text).length;
    if (bytes > SOURCE_LIMITS.fileBytes) throw new Error(`Source exceeds 1 MiB: ${name}`);
    total += bytes;
    if (total > SOURCE_LIMITS.totalBytes) throw new Error("Sources exceed 4 MiB in total");
    return { name, text };
  });
}

export function validateTop(top: string): void {
  if (typeof top !== "string" || !/^[A-Za-z_][A-Za-z0-9_$]{0,127}$/.test(top))
    throw new Error("Top entity must be a Verilog identifier of at most 128 characters");
}

export async function synthesize(sources: SourceFile[], top: string, backend: SynthBackend): Promise<{ netlist: string; log: string }> {
  const checked = validateSources(sources);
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
