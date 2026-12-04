import test from "node:test";
import assert from "node:assert/strict";
import { buildViewer, isCircuitOnly } from "../../src/ui/viewer-export.ts";

const template = `<html><head><title>x</title></head><body><script type="application/gzip+base64" id="siliconbench-data"></script><script id="siliconbench-app">APP</script></body></html>`;
async function unpack(html: string) {
  const data = /id="siliconbench-data">([^<]+)</.exec(html)?.[1] ?? "";
  const bin = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  return JSON.parse(await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream("gzip"))).text());
}

test("a circuit without the FPGA board template is circuit-only; FPGA projects are not", () => {
  const circuit = (types: string[]) => ({ name: "p", board: "c5g", circuit: { format: "siliconbench-circuit", version: 3, parts: types.map((type, i) => ({ id: `p${i}`, type, x: 0, y: 0 })), wires: [], joints: [] } });
  assert.equal(isCircuitOnly(circuit(["arduino-uno-r3", "breadboard-half", "led"]) as never), true);
  assert.equal(isCircuitOnly(circuit(["fpga-board", "breadboard-half"]) as never), false);
  // No circuit, or an empty one, is an FPGA board project.
  assert.equal(isCircuitOnly({ name: "p", board: "c5g" } as never), false);
  assert.equal(isCircuitOnly(circuit([]) as never), false);
});

test("exported viewers carry the author's arrangement and, for circuit-only projects, only circuit views", async () => {
  const layout = { layout: "2v", views: ["circuit", "tests", "notes", "circuit"], focus: 1, maximised: 0 };
  const json = await unpack(await buildViewer(template, { def: { id: "b" } } as never, { name: "p" } as never, { views: ["circuit", "notes", "tests"], layout: layout as never }));
  assert.deepEqual(json.options.views, ["circuit", "notes", "tests"]);
  assert.deepEqual(json.options.layout, layout);
  // Without these options the viewer keeps its defaults (nothing extra is embedded).
  const plain = await unpack(await buildViewer(template, { def: { id: "b" } } as never, { name: "p" } as never));
  assert.equal(plain.options.views, undefined);
  assert.equal(plain.options.layout, undefined);
});
