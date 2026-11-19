/** PDFs always use an inert origin and the PDF MIME type. */
export async function pdfBlob(file: Blob): Promise<Blob> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const header = new TextDecoder("ascii").decode(bytes.subarray(0, 8));
  const tail = new TextDecoder("ascii").decode(bytes.subarray(Math.max(0, bytes.length - 1024)));
  if (!/^%PDF-1\.[0-9]/.test(header) && !/^%PDF-2\.0/.test(header) || !/%%EOF\s*$/.test(tail)) throw new Error("Select a valid PDF document");
  return new Blob([bytes], { type: "application/pdf" });
}

export async function resourceDataUrl(src: string, kind: "image" | "pdf"): Promise<string> {
  if (src.startsWith("data:")) return src;
  try {
    const response = await fetch(src);
    if (!response.ok) throw new Error(String(response.status));
    let blob = await response.blob();
    if (blob.size > 32 * 1024 * 1024) throw new Error("resource exceeds 32 MiB");
    if (kind === "pdf") blob = await pdfBlob(blob);
    else if (!/^image\/(png|jpeg|gif|webp|svg\+xml)$/.test(blob.type)) throw new Error("unsupported image type");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:${blob.type};base64,${btoa(binary)}`;
  } catch (error) { throw new Error(`Cannot embed documentation resource ${src}: ${String(error)}`); }
}
