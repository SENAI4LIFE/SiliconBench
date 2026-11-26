import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:net";

export const MAX_FRAME = 4 * 1024 * 1024;
export const ORIGIN = /^(https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?|tauri:\/\/localhost|https?:\/\/tauri\.localhost|https:\/\/[\w-]+\.github\.io)$/;

export function frame(text) {
  const data = Buffer.from(text);
  const head = data.length < 126 ? Buffer.from([0x81, data.length]) : data.length < 65536 ? Buffer.from([0x81, 126, data.length >> 8, data.length & 255]) : Buffer.concat([Buffer.from([0x81, 127, 0, 0, 0, 0]), Buffer.from([(data.length >>> 24) & 255, (data.length >>> 16) & 255, (data.length >>> 8) & 255, data.length & 255])]);
  return Buffer.concat([head, data]);
}

/** A loopback WebSocket server that only accepts its random token and local or file origins. */
export function serveLocal({ port, maxSessions = 2, session, ready }) {
  const token = randomBytes(9).toString("base64url");
  const sessions = new Set();
  const connection = (sock, initial) => {
    let buf = initial, parts = [], partBytes = 0, partText = false;
    const conn = {
      sock,
      onMessage: () => {},
      isBlocked: () => false,
      send(o) { return !sock.destroyed && sock.write(frame(JSON.stringify(o))); },
      close() { if (!sock.destroyed) sock.end(Buffer.from([0x88, 0])); },
      parse() {
        while (buf.length >= 2 && !conn.isBlocked() && !sock.destroyed) {
          const fin = buf[0] & 128, op = buf[0] & 15, masked = buf[1] & 128;
          let len = buf[1] & 127, off = 2;
          if (!masked || (op >= 8 && !fin) || (op === 0 && !parts.length) || ((op === 1 || op === 2) && parts.length)) { conn.close(); return; }
          if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
          else if (len === 127) { if (buf.length < 10) return; const big = buf.readBigUInt64BE(2); if (big > BigInt(MAX_FRAME)) { sock.destroy(); return; } len = Number(big); off = 10; }
          if (len > MAX_FRAME) { sock.destroy(); return; }
          if (buf.length < off + 4 + len) return;
          const mask = buf.subarray(off, off + 4), data = Buffer.from(buf.subarray(off + 4, off + 4 + len));
          for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
          buf = buf.subarray(off + 4 + len);
          if (op === 8) { conn.close(); return; }
          if (op === 9) { if (data.length < 126) sock.write(Buffer.concat([Buffer.from([0x8a, data.length]), data])); continue; }
          if (op === 0 || op === 1 || op === 2) {
            // Browsers split large messages into continuation frames.
            partBytes += data.length;
            if (partBytes > MAX_FRAME) { sock.destroy(); return; }
            if (op !== 0) partText = op === 1;
            parts.push(data);
            if (!fin) continue;
            const whole = Buffer.concat(parts);
            parts = []; partBytes = 0;
            if (!partText) continue;
            let m; try { m = JSON.parse(whole.toString()); } catch { continue; } if (m && typeof m === "object") conn.onMessage(m);
          }
        }
      }
    };
    const end = session(conn) ?? (() => {});
    const stop = () => { if (sessions.delete(stop)) end(); };
    sessions.add(stop);
    sock.on("data", (d) => { buf = Buffer.concat([buf, d]); if (buf.length > MAX_FRAME + 16) { sock.destroy(); return; } conn.parse(); });
    sock.on("close", stop);
    sock.on("error", stop);
    conn.parse();
  };
  const server = createServer((sock) => {
    let head = Buffer.alloc(0);
    sock.setTimeout(10000, () => { if (!head.length || head.indexOf("\r\n\r\n") < 0) sock.destroy(); });
    const onHead = (d) => {
      head = Buffer.concat([head, d]);
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) { if (head.length > 8192) sock.destroy(); return; }
      sock.off("data", onHead);
      sock.setTimeout(0);
      const req = head.subarray(0, end).toString("latin1"), rest = head.subarray(end + 4);
      const path = /^GET (\S+) HTTP\/1\.1\r\n/.exec(req)?.[1] ?? "";
      const key = /\r\nSec-WebSocket-Key: *([A-Za-z0-9+/=]{16,64})\r?$/im.exec(req)?.[1];
      const origin = /\r\nOrigin: *(\S+)/i.exec(req)?.[1] ?? "";
      let given = null;
      try { given = new URL(path, "http://localhost").searchParams.get("token"); } catch { given = null; }
      if (!key || given !== token || !(origin === "" || origin === "null" || ORIGIN.test(origin))) { sock.end("HTTP/1.1 403 Forbidden\r\n\r\n"); return; }
      if (sessions.size >= maxSessions) { sock.end("HTTP/1.1 503 Service Unavailable\r\n\r\n"); return; }
      const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
      sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      connection(sock, rest);
    };
    sock.on("data", onHead);
    sock.on("error", () => sock.destroy());
  });
  server.listen(port, "127.0.0.1", () => ready?.(server.address().port, token));
  return { token, server, closeAll() { [...sessions].forEach((s) => s()); server.close(); } };
}

/** Ends child processes on Ctrl+C, a closed terminal window (SIGHUP, also on Windows) and Ctrl+Break. */
export function stopOnSignals(beforeExit, children) {
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    beforeExit();
    const done = () => { if (!children.size) process.exit(0); };
    children.forEach((c) => c.once("close", done));
    setTimeout(() => { children.forEach((c) => c.kill("SIGKILL")); setTimeout(() => process.exit(0), 300); }, 2500).unref();
    done();
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.on(signal, shutdown);
  return shutdown;
}
