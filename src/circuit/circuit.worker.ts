import { CircuitRuntime, type CircuitInputs } from "./runtime.ts";
import type { CircuitDoc } from "./model.ts";
import type { PartDef } from "./catalog.ts";
const runtime = new CircuitRuntime();
let configured = false, last = performance.now(), revision = 0;
let lastPacket = "";
function publish() {
  const packet = runtime.packet(), samples = runtime.takeSamples(), key = JSON.stringify(packet);
  if (samples.length) { lastPacket = key; self.postMessage({ revision, packet: { ...packet, samples } }); return; }
  if (key === lastPacket) return;
  lastPacket = key;
  self.postMessage({ revision, packet });
}
self.onmessage = (event: MessageEvent<{ type: string; on: boolean; doc: CircuitDoc; extra: PartDef[]; input: CircuitInputs; id: string; revision: number; data: Uint8Array }>) => {
  const message = event.data;
  try {
    if (message.type === "configure") { revision = message.revision; lastPacket = ""; configured = false; runtime.configure(message.doc, message.extra); configured = true; }
    else if (message.type === "input") runtime.update(message.input);
    else if (message.type === "reset") runtime.reset(message.id);
    else if (message.type === "serial") runtime.serial(message.id, message.data);
    else if (message.type === "profile") runtime.profile(message.id, message.on);
    if (configured) publish();
  } catch (error) { self.postMessage({ revision, error: String(error) }); }
};
const tick = () => {
  const now = performance.now(), elapsed = now - last; last = now;
  try { if (configured && runtime.advance(elapsed, 15)) publish(); }
  catch (error) { self.postMessage({ revision, error: String(error) }); }
  setTimeout(tick, Math.max(0, 16 - (performance.now() - now)));
};
tick();
