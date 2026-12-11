import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { spawn as spawnKiller } from "node:child_process";
import { createServer } from "node:http";
import { join as joinPath } from "node:path";

export const MAX_FRAME = 4 * 1024 * 1024;
const LOCAL_ORIGIN = /^(https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?|tauri:\/\/localhost|https?:\/\/tauri\.localhost)$/;
const KEY = /^[A-Za-z0-9+/]{22}==$/;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function packet(op, data) {
  let head;
  if (data.length < 126) head = Buffer.from([0x80 | op, data.length]);
  else {
    head = Buffer.alloc(data.length < 65536 ? 4 : 10);
    head[0] = 0x80 | op;
    head[1] = head.length === 4 ? 126 : 127;
    if (head.length === 4) head.writeUInt16BE(data.length, 2);
    else head.writeBigUInt64BE(BigInt(data.length), 2);
  }
  return Buffer.concat([head, data]);
}

function serveConnection(sock, initial, session) {
  let buf = Buffer.alloc(0), start = 0, end = 0, closing = false;
  let parts = [], partBytes = 0, fragmented = false;
  const sendPacket = (op, data) => {
    if (sock.destroyed) return false;
    if (sock.writableLength + data.length > 2 * MAX_FRAME || data.length > MAX_FRAME) {
      sock.destroy();
      return false;
    }
    return sock.write(packet(op, data));
  };
  const finish = (data) => {
    if (closing || sock.destroyed) return;
    closing = true;
    sendPacket(8, data);
    sock.end();
    const timer = setTimeout(() => sock.destroy(), 1000);
    timer.unref();
  };
  const close = (code) => {
    const body = Buffer.alloc(2);
    body.writeUInt16BE(code);
    finish(body);
  };

  const conn = {
    sock,
    close: () => close(1008),
    onMessage: () => {},
    isBlocked: () => false,
    send(o) { return !closing && sendPacket(1, Buffer.from(JSON.stringify(o))); },
    parse() {
      while (end - start >= 2 && !closing && !sock.destroyed && !conn.isBlocked()) {
        const first = buf[start], second = buf[start + 1], op = first & 15, fin = !!(first & 128);
        const control = op >= 8, marker = second & 127;
        if ((first & 0x70) || !(second & 128) || ![0, 1, 2, 8, 9, 10].includes(op) ||
            (control && (!fin || marker > 125)) || (!control && (op === 0) !== fragmented)) {
          return close(1002);
        }
        if (op === 2) return close(1003);
        let length = marker, header = 2;
        if (marker === 126) {
          if (end - start < 4) return;
          length = buf.readUInt16BE(start + 2);
          header = 4;
          if (length < 126) return close(1002);
        } else if (marker === 127) {
          if (end - start < 10) return;
          const size = buf.readBigUInt64BE(start + 2);
          if (size >> 63n || size < 65536n) return close(1002);
          if (size > BigInt(MAX_FRAME)) return close(1009);
          length = Number(size);
          header = 10;
        }
        if (!control && (partBytes + length > MAX_FRAME || parts.length >= 1024)) return close(1009);
        const mask = start + header, payload = mask + 4;
        if (end < payload + length) return;
        const data = Buffer.allocUnsafe(length);
        for (let i = 0; i < length; i++) data[i] = buf[payload + i] ^ buf[mask + i % 4];
        start = payload + length;
        if (op === 8) {
          if (length === 1) return close(1002);
          if (length >= 2) {
            const code = data.readUInt16BE();
            if ((code < 1000 || code >= 5000) || [1004, 1005, 1006].includes(code) || (code >= 1015 && code < 3000)) return close(1002);
            try { utf8.decode(data.subarray(2)); } catch { return close(1007); }
          }
          return finish(data);
        }
        if (op === 9) { sendPacket(10, data); continue; }
        if (op === 10) continue;

        fragmented = !fin;
        if (!fin) {
          parts.push(data);
          partBytes += length;
          continue;
        }
        const whole = parts.length ? Buffer.concat([...parts, data], partBytes + length) : data;
        parts = [];
        partBytes = 0;
        let text;
        try { text = utf8.decode(whole); } catch { return close(1007); }
        let message;
        try { message = JSON.parse(text); } catch { return close(1008); }
        if (!message || typeof message !== "object" || Array.isArray(message)) return close(1008);
        try { Promise.resolve(conn.onMessage(message)).catch(() => close(1011)); } catch { return close(1011); }
      }
      if (start === end) start = end = 0;
    }
  };
  const stop = session(conn) ?? (() => {});
  sock.once("close", stop);
  sock.once("end", () => sock.destroy());
  const append = (data) => {
    if (closing || sock.destroyed) return;
    const needed = (end - start) + data.length;
    if (needed > MAX_FRAME + 65536) return close(1009);
    if (end + data.length > buf.length) {
      const next = needed > buf.length ? Buffer.allocUnsafe(Math.min(MAX_FRAME + 65536, Math.max(4096, 2 * buf.length, needed))) : buf;
      buf.copy(next, 0, start, end);
      end -= start;
      start = 0;
      buf = next;
    }
    data.copy(buf, end);
    end += data.length;
    conn.parse();
  };
  sock.on("data", append);
  append(initial);
}

export function originArg(value = (() => { const i = process.argv.indexOf("--origin"); return i > 0 ? process.argv[i + 1] : undefined; })()) {
  if (value === undefined) return [];
  if (!/^https?:\/\/[^/?#\s]+$/.test(value)) throw new Error("--origin must be an exact HTTP(S) origin");
  return [value];
}

export function idleArg(value = (() => { const i = process.argv.indexOf("--idle-minutes"); return i > 0 ? process.argv[i + 1] : "10"; })()) {
  const minutes = Number(value);
  if (!Number.isFinite(minutes) || minutes < 0 || minutes > 1440) throw new Error("--idle-minutes must be between 0 and 1440");
  return minutes * 60_000;
}

export function serveLocal({ port, maxSessions = 2, extraOrigins = [], allowFile = true, allowNoOrigin = true, idleMs = 0, onIdle, session, ready }) {
  const token = randomBytes(24).toString("base64url");
  const secret = Buffer.from(token);
  const sockets = new Set(), sessions = new Set(), pending = new Map();
  let idle = null, stopped = false;
  const armIdle = () => {
    clearTimeout(idle);
    if (idleMs > 0 && !sessions.size && !stopped) idle = setTimeout(() => { if (!sessions.size) onIdle?.(); }, idleMs);
  };
  const server = createServer({ maxHeaderSize: 8192 }, (_req, res) => {
    res.writeHead(404, { Connection: "close" }).end();
  });
  server.maxConnections = maxSessions + 8;
  server.on("connection", (sock) => {
    sockets.add(sock);
    const timer = setTimeout(() => sock.destroy(), 10_000);
    sock.on("error", () => sock.destroy());
    sock.once("close", () => {
      clearTimeout(timer);
      sockets.delete(sock);
      if (sessions.delete(sock)) armIdle();
      pending.delete(sock);
    });
    pending.set(sock, timer);
  });
  server.on("upgrade", (req, sock, head) => {
    const { host = "", origin, upgrade, connection = "", "sec-websocket-key": key, "sec-websocket-version": version } = req.headers;
    const reject = (status) => sock.end("HTTP/1.1 " + status + "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    if (req.method !== "GET" || req.httpVersion !== "1.1" || upgrade?.toLowerCase() !== "websocket" ||
        !connection.toLowerCase().split(",").some((v) => v.trim() === "upgrade") ||
        version !== "13" || !KEY.test(key ?? "") || Buffer.from(key, "base64").toString("base64") !== key) {
      return reject("400 Bad Request");
    }
    const single = ["host", "origin", "sec-websocket-key", "sec-websocket-version"].every((name) => (req.headersDistinct[name]?.length ?? 0) <= 1);
    const localHost = /^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/.test(host);
    const permitted = origin === undefined ? allowNoOrigin : origin === "null" ? allowFile : LOCAL_ORIGIN.test(origin) || extraOrigins.includes(origin);
    const given = /^\/\?token=([A-Za-z0-9_-]{32})$/.exec(req.url)?.[1];
    if (!single || !localHost || !permitted || !given || !timingSafeEqual(secret, Buffer.from(given))) return reject("403 Forbidden");
    if (sessions.size >= maxSessions) return reject("503 Service Unavailable");
    sessions.add(sock);
    clearTimeout(idle);
    clearTimeout(pending.get(sock));
    pending.delete(sock);
    sock.setTimeout(10 * 60_000, () => sock.destroy());
    const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    sock.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
    try { serveConnection(sock, head, session); } catch { sock.destroy(); }
  });
  server.once("error", (error) => {
    console.error(error.code === "EADDRINUSE" ? `Port ${port} is already in use: stop the other program or pass another --port.` : `Could not start the bridge: ${error.message}`);
    process.exit(1);
  });
  server.listen(port, "127.0.0.1", () => { armIdle(); ready?.(server.address().port, token); });
  return { token, server, closeAll() {
    stopped = true;
    clearTimeout(idle);
    for (const sock of sockets) sock.destroy();
    server.close();
  } };
}

export function idleNotice(idleMs) {
  return idleMs ? `It closes after ${idleMs / 60_000} min without a connection; --idle-minutes 0 keeps it open.` : "It stays open until Ctrl+C.";
}

export function killTree(child, signal = "SIGTERM") {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const killer = spawnKiller(joinPath(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"), ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true });
    const fallback = () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); };
    killer.once("error", fallback);
    killer.once("close", (code) => { if (code !== 0) fallback(); });
  } else {
    try { process.kill(-child.pid, signal); } catch (e) { if (e.code !== "ESRCH") child.kill(signal); }
  }
}

export function stopOnSignals(beforeExit, children) {
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    beforeExit();
    const done = () => { if (!children.size) process.exitCode = 0; };
    for (const child of children) child.once("close", done);
    setTimeout(() => {
      for (const child of children) killTree(child, "SIGKILL");
      setTimeout(() => process.exit(0), 1000).unref();
    }, 5000).unref();
    done();
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.on(signal, shutdown);
  return shutdown;
}
