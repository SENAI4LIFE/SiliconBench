import { readGltfJson } from "./gltf.ts";

export const GLTF_LIMITS = { bytes: 64 * 1024 * 1024, vertices: 2_000_000, primitives: 10000, dimension: 4096, pixels: 16_777_216, nodes: 10000 };
const fail = () => { throw new Error("glTF exceeds decoded allocation limits or uses unsupported extensions or resources"); };
const integer = (n: number, max: number) => Number.isSafeInteger(n) && n >= 0 && n <= max;

export function imageDimensions(bytes: Uint8Array): [number, number] {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 24 && v.getUint32(0) === 0x89504e47 && v.getUint32(4) === 0x0d0a1a0a && v.getUint32(12) === 0x49484452) return [v.getUint32(16), v.getUint32(20)];
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 4 <= bytes.length) {
      if (bytes[i++] !== 0xff) break;
      while (bytes[i] === 0xff) i++;
      const marker = bytes[i++];
      if (marker === 0xd9 || marker === 0xda) break;
      const n = v.getUint16(i);
      if (n < 2 || i + n > bytes.length) break;
      if ([0xc0, 0xc1, 0xc2].includes(marker) && n >= 7) return [v.getUint16(i + 5), v.getUint16(i + 3)];
      i += n;
    }
  }
  return fail();
}

/** Validate every allocation source before passing untrusted input to Three.js. */
export function validateGltfAllocations(data: ArrayBuffer): void {
  if (data.byteLength > GLTF_LIMITS.bytes) fail();
  // glTF is a schema-based interchange document; validate collections before use.
  const { json: parsed, binary } = readGltfJson(data);
  const json = parsed as unknown as Record<string, any>;
  const list = (key: string): any[] => { const v = json[key]; if (v === undefined) return []; if (!Array.isArray(v) || v.length > 10000) return fail(); return v; };
  if (!Array.isArray(json.extensionsUsed ?? []) || (json.extensionsUsed ?? []).some((name: string) => !["KHR_materials_unlit", "KHR_texture_transform"].includes(name))) fail();
  const accessors = list("accessors"), meshes = list("meshes"), nodes = list("nodes"), views = list("bufferViews"), buffers = list("buffers");
  let decoded = 0, vertices = 0, primitives = 0, pixels = 0;
  for (const a of accessors) {
    const components = ({ SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 12, MAT4: 16 } as Record<string, number>)[a.type];
    const size = ({ 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 } as Record<number, number>)[a.componentType];
    if (!components || !size || !integer(a.count, GLTF_LIMITS.vertices)) fail();
    decoded += a.count * components * Math.max(4, size) * (a.sparse ? 3 : 1);
    if (decoded > GLTF_LIMITS.bytes) fail();
  }
  const meshCosts = meshes.map(m => {
    if (!Array.isArray(m.primitives)) return fail();
    let count = 0;
    for (const p of m.primitives) {
      if (++primitives > GLTF_LIMITS.primitives || !p.attributes || typeof p.attributes !== "object") fail();
      const position = accessors[p.attributes.POSITION];
      if (!position || position.type !== "VEC3") fail();
      count += position.count;
      for (const id of Object.values(p.attributes)) if (!accessors[id as number]) fail();
      if (p.indices !== undefined && !accessors[p.indices]) fail();
      if (p.targets) { if (!Array.isArray(p.targets) || p.targets.length > 32) fail(); decoded += count * 12 * p.targets.length; }
    }
    return count;
  });
  const parents = new Set<number>(), visiting = new Set<number>(), visited = new Set<number>(), depths = new Map<number, number>();
  const visit = (id: number, depth: number): number => {
    if (!integer(id, nodes.length - 1) || depth > 64 || visiting.has(id)) fail();
    if (visited.has(id)) return depths.get(id)!;
    visiting.add(id);
    const node = nodes[id];
    if (node.mesh !== undefined) { if (!integer(node.mesh, meshes.length - 1)) fail(); vertices += meshCosts[node.mesh]; }
    if (vertices > GLTF_LIMITS.vertices) fail();
    if (node.children !== undefined && !Array.isArray(node.children)) fail();
    let height = 1;
    for (const child of node.children ?? []) { if (parents.has(child)) fail(); parents.add(child); height = Math.max(height, 1 + visit(child, depth + 1)); }
    if (height > 64) fail();
    visiting.delete(id); visited.add(id); depths.set(id, height); return height;
  };
  for (let i = 0; i < nodes.length; i++) visit(i, 0);
  let sceneNodes = 0, sceneVertices = 0;
  const countScene = (id: number, depth: number) => {
    if (!integer(id, nodes.length - 1) || depth > 64 || ++sceneNodes > GLTF_LIMITS.nodes) fail();
    if (nodes[id].mesh !== undefined) sceneVertices += meshCosts[nodes[id].mesh];
    if (sceneVertices > GLTF_LIMITS.vertices) fail();
    for (const child of nodes[id].children ?? []) countScene(child, depth + 1);
  };
  const scenes = list("scenes"); if (scenes.length > 16) fail();
  for (const scene of scenes) { if (!Array.isArray(scene.nodes ?? [])) fail(); for (const id of scene.nodes ?? []) countScene(id, 0); }
  const embedded = (uri: string): Uint8Array => {
    if (typeof uri !== "string" || !/^data:[^,]*;base64,/.test(uri)) return fail();
    const raw = uri.slice(uri.indexOf(",") + 1);
    if (raw.length > GLTF_LIMITS.bytes * 4 / 3 + 4) return fail();
    return Uint8Array.from(atob(raw), c => c.charCodeAt(0));
  };
  let bin: Uint8Array | undefined;
  if (binary) { const v = new DataView(data); const offset = 20 + v.getUint32(12, true); if (offset + 8 <= data.byteLength && v.getUint32(offset + 4, true) === 0x004e4942) bin = new Uint8Array(data, offset + 8, v.getUint32(offset, true)); }
  let bufferBytes = 0;
  const decodedBuffers = buffers.map((b, i) => {
    if (!integer(b.byteLength, GLTF_LIMITS.bytes)) return fail();
    bufferBytes += b.byteLength; if (bufferBytes > GLTF_LIMITS.bytes) fail();
    const bytes = b.uri === undefined && i === 0 ? bin : embedded(b.uri);
    if (!bytes || bytes.byteLength < b.byteLength) return fail();
    return bytes;
  });
  for (const view of views) if (!integer(view.byteLength, GLTF_LIMITS.bytes) || !integer(view.byteOffset ?? 0, GLTF_LIMITS.bytes) || !decodedBuffers[view.buffer] || (view.byteOffset ?? 0) + view.byteLength > decodedBuffers[view.buffer].length) fail();
  for (const image of list("images")) {
    const view = views[image.bufferView];
    const bytes = image.uri !== undefined ? embedded(image.uri) : view ? decodedBuffers[view.buffer].subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength) : fail();
    const [width, height] = imageDimensions(bytes);
    pixels += width * height;
    if (!integer(width, GLTF_LIMITS.dimension) || !integer(height, GLTF_LIMITS.dimension) || !width || !height || pixels > GLTF_LIMITS.pixels) fail();
  }
  if (decoded + pixels * 4 > GLTF_LIMITS.bytes) fail();
}
