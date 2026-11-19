import { CircuitRuntime, type CircuitInputs } from "./runtime.ts";
import type { CircuitDoc } from "./model.ts";
import type { PartDef } from "./catalog.ts";
const runtime = new CircuitRuntime();
let configured = false, last = performance.now(), revision = 0;
self.onmessage = (event: MessageEvent<{ type: string; doc: CircuitDoc; extra: PartDef[]; input: CircuitInputs; id: string; revision: number }>) => {
  const message = event.data;
  try {
    if (message.type === "configure") { revision = message.revision; configured = false; runtime.configure(message.doc, message.extra); configured = true; }
    else if (message.type === "input") runtime.update(message.input);
    else if (message.type === "reset") runtime.reset(message.id);
    if (configured) self.postMessage({ revision, packet: runtime.packet() });
  } catch (error) { self.postMessage({ revision, error: String(error) }); }
};
const tick = () => {
  const now = performance.now(), elapsed = now - last; last = now;
  try { if (configured && runtime.mcus.size) { runtime.advance(elapsed, 15); self.postMessage({ revision, packet: runtime.packet() }); } }
  catch (error) { self.postMessage({ revision, error: String(error) }); }
  setTimeout(tick, Math.max(0, 16 - (performance.now() - now)));
};
tick();
