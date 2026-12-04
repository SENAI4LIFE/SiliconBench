import CircuitWorker from "../circuit/circuit.worker.ts?worker&inline";
import type { CircuitDoc } from "../circuit/model.ts";
import type { PartDef } from "../circuit/catalog.ts";
import type { CircuitInputs, CircuitPacket } from "../circuit/runtime.ts";
export function createCircuitHost(receive: (packet: CircuitPacket) => void, fail: (error: string) => void) {
  const worker = new CircuitWorker();
  let revision = 0, closed = false;
  const failOnce = (error: string) => { if (closed) return; closed = true; worker.terminate(); fail(error); };
  worker.onmessage = event => { if (closed || event.data.revision !== revision) return; if (event.data.error) failOnce(event.data.error); else receive(event.data.packet); };
  worker.onerror = event => { event.preventDefault(); failOnce(event.message || "Circuit worker failed"); };
  return {
    configure(doc: CircuitDoc, extra: PartDef[]) { if (!closed) worker.postMessage({ type: "configure", doc, extra, revision: ++revision }); },
    update(input: CircuitInputs) { if (!closed) worker.postMessage({ type: "input", input }); },
    reset(id: string) { if (!closed) worker.postMessage({ type: "reset", id }); },
    profile(id: string, on: boolean) { if (!closed) worker.postMessage({ type: "profile", id, on }); },
    serial(id: string, data: Uint8Array) { if (!closed) worker.postMessage({ type: "serial", id, data }); },
    close() { closed = true; worker.terminate(); }
  };
}
