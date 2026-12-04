export const MAX_SERIAL_QUEUE = 64 * 1024;

interface Incoming { pause(): unknown; resume(): unknown; destroy(): unknown }
interface Serial {
  writableLength: number;
  write(data: Uint8Array): boolean;
  once(event: "drain", callback: () => void): unknown;
  off(event: "drain", callback: () => void): unknown;
}

export function serialSink(incoming: Incoming, serial: Serial, parse: () => void) {
  let blocked = false, disposed = false;
  const drain = () => {
    if (disposed) return;
    blocked = false;
    parse();
    if (!blocked) incoming.resume();
  };
  return {
    get blocked() { return blocked; },
    write(data: Uint8Array) {
      if (disposed) return;
      if (blocked || serial.writableLength + data.byteLength > MAX_SERIAL_QUEUE) { incoming.destroy(); return; }
      if (!serial.write(data)) { blocked = true; incoming.pause(); serial.once("drain", drain); }
    },
    dispose() { disposed = true; blocked = false; serial.off("drain", drain); incoming.resume(); }
  };
}
