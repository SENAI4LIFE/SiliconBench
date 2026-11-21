export const PACKAGE_BYTES = 64 * 1024 * 1024;
export const RESOURCE_BYTES = 32 * 1024 * 1024;
export const RESOURCE_TIMEOUT = 15_000;

export function assertFileSize(file: { size: number }, limit = PACKAGE_BYTES) {
  if (!Number.isFinite(file.size) || file.size < 0 || file.size > limit) throw new Error("Input exceeds the size limit");
}

export async function boundedBytes(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = stream.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error("Input exceeds the size limit");
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return bytes;
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  finally { reader.releaseLock(); }
}

export function assertDataBudget(value: unknown, limits = { bytes: PACKAGE_BYTES, nodes: 500_000, depth: 64, text: PACKAGE_BYTES }) {
  const pending = [{ value, depth: 0 }];
  let bytes = 0, nodes = 0;
  while (pending.length) {
    const { value: item, depth } = pending.pop()!;
    if (++nodes > limits.nodes || depth > limits.depth) throw new Error("Input exceeds the collection limit");
    if (typeof item === "string") {
      if (item.length > limits.text) throw new Error("Input exceeds the text limit");
      bytes += new TextEncoder().encode(item).length;
    } else if (item && typeof item === "object") {
      for (const [key, child] of Object.entries(item)) { bytes += new TextEncoder().encode(key).length; pending.push({ value: child, depth: depth + 1 }); }
    }
    if (bytes > limits.bytes) throw new Error("Input exceeds the size limit");
  }
}

export function compressionFeature(kind: "CompressionStream" | "DecompressionStream", format: CompressionFormat) {
  const Constructor = globalThis[kind];
  try { if (Constructor) return new Constructor(format); } catch { /* Older WebViews may support gzip but not raw deflate. */ }
  throw new Error("Compression support is unavailable. Update Safari/WKWebView to 16.4+ or WebKitGTK to 2.42+, or use a current Chrome/Firefox browser.");
}
