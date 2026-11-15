import { createRunner } from "./runner.ts";
import type { Command } from "./protocol.ts";

const scope = self as unknown as { postMessage(m: unknown): void; onmessage: ((e: MessageEvent<Command>) => void) | null };
const runner = createRunner((r) => scope.postMessage(r));
scope.onmessage = (e) => runner.send(e.data);
