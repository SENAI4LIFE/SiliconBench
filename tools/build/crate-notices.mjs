// Writes the licences of the Rust crates linked into the desktop app to dist/crate-notices.txt.
// Tauri runs it before a build, and the Help page shows the file after THIRD-PARTY-NOTICES.txt.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const run = (command, ...args) => execFileSync(command, args, { encoding: "utf8", maxBuffer: 2 ** 28 });
const target = process.env.TAURI_ENV_TARGET_TRIPLE ?? /^host: (.+)$/m.exec(run("rustc", "-vV"))[1];
const { packages, resolve } = JSON.parse(run("cargo", "metadata", "--format-version", "1", "--locked", "--filter-platform", target, "--manifest-path", join(root, "src-tauri", "Cargo.toml")));
const crates = new Map(packages.map(p => [p.id, p])), nodes = new Map(resolve.nodes.map(n => [n.id, n]));

// Build scripts, development dependencies and procedural macros stay on the build machine.
const linked = new Set([resolve.root]);
for (const id of linked) for (const { pkg, dep_kinds } of nodes.get(id).deps) {
  if (dep_kinds.some(d => d.kind === null) && !crates.get(pkg).targets.some(t => t.kind.includes("proc-macro"))) linked.add(pkg);
}
linked.delete(resolve.root);

const texts = new Map();
for (const crate of [...linked].map(id => crates.get(id)).sort((a, b) => a.name < b.name ? -1 : 1)) {
  const folder = dirname(crate.manifest_path);
  let files = readdirSync(folder, { withFileTypes: true }).filter(f => f.isFile() && /^(licen[cs]e|copying|copyright|notice|unlicense)/i.test(f.name)).map(f => f.name);
  // Of the licences a crate offers as alternatives, the app uses MIT.
  if (!/\bAND\b/.test(crate.license) && files.some(f => /mit/i.test(f))) files = files.filter(f => /mit|notice/i.test(f));
  const text = files.map(f => readFileSync(join(folder, f), "utf8").replace(/\r\n?/g, "\n").trim()).join("\n\n");
  const line = [`${crate.name} ${crate.version}`, crate.license, ...(text ? [] : crate.authors), crate.repository].filter(Boolean).join(", ");
  texts.set(text, [...texts.get(text) ?? [], line]);
}
const unwritten = texts.get("") ?? [];
texts.delete("");
const sections = [...texts].map(([text, lines]) => `${lines.join("\n")}\n\n${text}`);
if (unwritten.length) sections.push(`These crates name their licence and authors but include no licence text:\n\n${unwritten.join("\n")}`);
const out = `RUST LIBRARIES OF THE DESKTOP APP\n\nThe Rust standard library, MIT OR Apache-2.0, https://github.com/rust-lang/rust\n\n\n${sections.join("\n\n\n")}\n`;
writeFileSync(join(root, "dist", "crate-notices.txt"), out);
console.log(`crate-notices.txt: ${linked.size} crates for ${target}; ${Buffer.byteLength(out)} bytes`);
