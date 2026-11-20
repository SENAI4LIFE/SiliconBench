import { inferCopperConnectivity } from "./geometry.ts";
import type {
  PcbDocument
}
from "../../core/pcb.ts";
self.onmessage = (event: MessageEvent<PcbDocument>) => {
  try {
    self.postMessage({
      groups: inferCopperConnectivity(event.data)
    });
  } catch(error) {
    self.postMessage({
      error: (error as Error).message
    });
  }
};
