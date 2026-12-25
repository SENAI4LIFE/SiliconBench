import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("the desktop app has the package version and is published by the licence holder", () => {
  const app = JSON.parse(read("src-tauri/tauri.conf.json"));
  assert.equal(app.version, JSON.parse(read("package.json")).version);
  assert.equal(app.bundle.publisher, /^Copyright \(c\) \d+ (.+)$/m.exec(read("LICENSE"))?.[1]);
});
