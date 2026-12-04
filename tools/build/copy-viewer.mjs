// Copies the empty single-file viewer template into dist so the app can export HTML viewers.
import { copyFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const template = join(root, "dist-viewer", "template.html");
if (!existsSync(template)) { console.error("Run the single-file template build first"); process.exit(1); }
copyFileSync(template, join(root, "dist", "viewer.html"));
console.log("Copied the HTML viewer template to dist/viewer.html");
