import { assertFileSize, boundedBytes, RESOURCE_BYTES, RESOURCE_TIMEOUT } from "../core/budgets.ts";
export async function pdfBlob(file: Blob): Promise<Blob> {
  assertFileSize(file, RESOURCE_BYTES);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const header = new TextDecoder("ascii").decode(bytes.subarray(0, 8));
  const tail = new TextDecoder("ascii").decode(bytes.subarray(Math.max(0, bytes.length - 1024)));
  if (!/^%PDF-1\.[0-9]/.test(header) && !/^%PDF-2\.0/.test(header) || !/%%EOF\s*$/.test(tail)) throw new Error("Select a valid PDF document");
  return new Blob([bytes], { type: "application/pdf" });
}

export async function resourceBlob(src: string, signal?: AbortSignal): Promise<Blob> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, RESOURCE_TIMEOUT);
  try {
    if (signal?.aborted) controller.abort();
    if (src.startsWith("data:") && src.length > Math.ceil(RESOURCE_BYTES * 4 / 3) + 128) throw new Error("Input exceeds the size limit");
    const response = await fetch(src, { signal: controller.signal });
    if (!response.ok || !response.body) throw new Error("Resource is unavailable");
    const length = Number(response.headers.get("content-length"));
    if (length > RESOURCE_BYTES) { await response.body.cancel(); throw new Error("Input exceeds the size limit"); }
    const bytes = await boundedBytes(response.body, RESOURCE_BYTES);
    return new Blob([bytes], { type: response.headers.get("content-type")?.split(";")[0] ?? "" });
  } finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); controller.abort(); }
}

export async function resourceDataUrl(src: string, kind: "image" | "pdf"): Promise<string> {
  try {
    let blob = await resourceBlob(src);
    if (kind === "pdf") blob = await pdfBlob(blob);
    else if (!/^image\/(png|jpeg|gif|webp|svg\+xml)$/.test(blob.type)) throw new Error("unsupported image type");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:${blob.type};base64,${btoa(binary)}`;
  } catch (error) { throw new Error(`Cannot embed documentation resource ${src.slice(0, 200)}: ${String(error)}`); }
}
