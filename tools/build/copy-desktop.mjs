// Copies the built desktop app and its installer to release/.
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const release = join(root, "src-tauri", "target", "release");
const out = join(root, "release");
const win = process.platform === "win32";
const app = join(release, win ? "siliconbench.exe" : "siliconbench");
if (!existsSync(app)) { console.error("Build the desktop app first: npm run desktop:build"); process.exit(1); }
mkdirSync(out, { recursive: true });
copyFileSync(app, join(out, win ? "SiliconBench.exe" : "SiliconBench"));
const nsis = join(release, "bundle", "nsis");
for (const f of existsSync(nsis) ? readdirSync(nsis).filter((n) => n.endsWith("-setup.exe")) : []) copyFileSync(join(nsis, f), join(out, f));
console.log("Copied the desktop app to", out);
