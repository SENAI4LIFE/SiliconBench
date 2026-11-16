import type { Importer, Model3D } from "./types.ts";

type Vec3 = [number, number, number];
type Mat4 = number[];

interface GltfNode { mesh?: number; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }
interface Gltf {
  asset?: { version?: string };
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: GltfNode[];
  meshes?: { primitives: { attributes: Record<string, number> }[] }[];
  accessors?: { min?: number[]; max?: number[] }[];
}

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;

const identity = (): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const multiply = (a: Mat4, b: Mat4): Mat4 => {
  const r = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let row = 0; row < 4; row++) for (let k = 0; k < 4; k++) r[c * 4 + row] += a[k * 4 + row] * b[c * 4 + k];
  return r;
};
const compose = (n: GltfNode): Mat4 => {
  if (n.matrix) return n.matrix.slice();
  const [tx, ty, tz] = n.translation ?? [0, 0, 0];
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = n.scale ?? [1, 1, 1];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1
  ];
};
const apply = (m: Mat4, [x, y, z]: Vec3): Vec3 => [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];

export function readGltfJson(data: ArrayBuffer): { json: Gltf; binary: boolean } {
  const view = new DataView(data);
  if (data.byteLength >= 12 && view.getUint32(0, true) === GLB_MAGIC) {
    const version = view.getUint32(4, true);
    if (version !== 2) throw new Error(`Unsupported GLB version ${version}`);
    const length = view.getUint32(12, true), type = view.getUint32(16, true);
    if (type !== CHUNK_JSON || 20 + length > data.byteLength) throw new Error("GLB has no JSON chunk");
    return { json: JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, length))), binary: true };
  }
  let json: Gltf;
  try { json = JSON.parse(new TextDecoder().decode(data)) as Gltf; } catch { throw new Error("Not a glTF 2.0 file: it is neither a GLB container nor glTF JSON"); }
  if (!json.asset || !String(json.asset.version ?? "").startsWith("2")) throw new Error("Not a glTF 2.0 file");
  return { json, binary: false };
}

export function summariseGltf(data: ArrayBuffer): Model3D {
  const { json, binary } = readGltfJson(data);
  if (!json || typeof json !== "object") throw new Error("Not a glTF 2.0 file");
  const list = <T>(v: T[] | undefined): T[] => (Array.isArray(v) ? v : []);
  const nodes = list(json.nodes), meshes = list(json.meshes), accessors = list(json.accessors);
  const seen = new Set<number>();
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let found = false;
  const visit = (i: number, parent: Mat4, depth: number) => {
    const n = nodes[i];
    if (!n || typeof n !== "object" || depth > 64 || seen.has(i)) return;
    seen.add(i);
    const m = multiply(parent, compose(n));
    if (n.mesh !== undefined) for (const prim of list(meshes[n.mesh]?.primitives)) {
      const acc = accessors[prim?.attributes?.POSITION];
      if (!Array.isArray(acc?.min) || !Array.isArray(acc.max)) continue;
      const [a, b] = [acc.min, acc.max];
      for (let c = 0; c < 8; c++) {
        const p = apply(m, [c & 1 ? b[0] : a[0], c & 2 ? b[1] : a[1], c & 4 ? b[2] : a[2]]);
        for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
        found = true;
      }
    }
    for (const c of list(n.children)) visit(c, m, depth + 1);
  };
  const scene = list(json.scenes)[json.scene ?? 0];
  const children = new Set(nodes.flatMap((n) => list(n?.children)));
  const roots = Array.isArray(scene?.nodes) ? scene.nodes : nodes.map((_, i) => i).filter((i) => !children.has(i));
  for (const r of roots) visit(r, identity(), 0);
  return { format: binary ? "glb" : "gltf", data, meshes: meshes.length, nodes: nodes.length, bbox: found && [...min, ...max].every(Number.isFinite) ? { min, max } : null };
}

export const gltfImporter: Importer = {
  id: "gltf",
  label: "glTF / GLB",
  extensions: [".glb", ".gltf"],
  status: "ready",
  notes: "glTF 2.0 models, binary or JSON with embedded buffers. Rendered with three.js; external .bin files are not resolved.",
  async import(file) {
    return { kind: "model3d", model: summariseGltf(file.data) };
  }
};
