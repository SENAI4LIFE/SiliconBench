import type * as THREE_NS from "three";
import type { Block3DShape, Confidence } from "../core/board.ts";

type Three = typeof import("./three-runtime.ts");
export type Facing = "x+" | "x-" | "z+" | "z-";

export const CONFIDENCE_COLORS: Record<Confidence, string> = { measured: "#4aa3df", region: "#e0a526", decorative: "#8f9aa6" };

/** Builds a part body spanning x in ±w/2, z in ±d/2 and y from 0 to h, in scene units. */
export function partShape(THREE: Three, shape: Block3DShape, w: number, h: number, d: number, body: THREE_NS.Material, facing: Facing = "z+"): THREE_NS.Group {
  const g = new THREE.Group();
  const dark = new THREE.MeshStandardMaterial({ color: 0x1b1d20, roughness: 0.7 });
  const light = new THREE.MeshStandardMaterial({ color: 0xe6e6e2, roughness: 0.55 });
  const metal = new THREE.MeshStandardMaterial({ color: 0xc4c9cf, metalness: 0.8, roughness: 0.3 });
  const box = (bw: number, bh: number, bd: number, m: THREE_NS.Material, x = 0, y = 0, z = 0) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(Math.max(bw, 1e-4), Math.max(bh, 1e-4), Math.max(bd, 1e-4)), m);
    mesh.position.set(x, y + bh / 2, z);
    g.add(mesh);
    return mesh;
  };
  const along = w >= d, L = along ? w : d, T = along ? d : w;
  const slab = (pos: number, len: number, across: number, offset: number, bh: number, m: THREE_NS.Material, y = 0) =>
    along ? box(len, bh, across, m, pos, y, offset) : box(across, bh, len, m, offset, y, pos);
  switch (shape) {
    case "cylinder": {
      const r = Math.min(w, d) / 2;
      const can = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 32), body);
      can.position.y = h / 2;
      g.add(can);
      const top = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.82, r * 0.82, Math.min(h * 0.02, r * 0.1), 32), dark);
      top.position.y = h;
      g.add(top);
      break;
    }
    case "slot-dimm":
    case "slot-pcie": {
      const wall = T * 0.3, pcie = shape === "slot-pcie";
      slab(0, L, T, 0, h * 0.3, body);
      for (const s of [-1, 1]) slab(0, L * (pcie ? 0.97 : 0.9), wall, s * (T / 2 - wall / 2), h, body);
      slab(-L / 2 + L * (pcie ? 0.13 : 0.43), L * 0.012, T - 2 * wall, 0, h * 0.85, body);
      if (pcie) slab(L / 2 - L * 0.015, L * 0.03, T, 0, h * 1.1, light);
      else for (const s of [-1, 1]) slab(s * (L / 2 - L * 0.025), L * 0.05, T, 0, h, light);
      break;
    }
    case "socket-lga": {
      const rim = Math.min(w, d) * 0.1;
      box(w - 2 * rim, h * 0.15, d - 2 * rim, dark);
      for (const s of [-1, 1]) { box(w, h * 0.5, rim, body, 0, 0, s * (d / 2 - rim / 2)); box(rim, h * 0.5, d - 2 * rim, body, s * (w / 2 - rim / 2)); }
      const plate = rim * 0.8, y = h * 0.82;
      for (const s of [-1, 1]) { box(w * 0.9, h * 0.06, plate, metal, 0, y, s * (d * 0.45 - plate / 2)); box(plate, h * 0.06, d * 0.9 - 2 * plate, metal, s * (w * 0.45 - plate / 2), y); }
      const lever = new THREE.Mesh(new THREE.CylinderGeometry(rim * 0.12, rim * 0.12, d * 0.9, 12), metal);
      lever.rotation.x = Math.PI / 2;
      lever.position.set(w / 2 - rim * 0.2, h * 0.55, 0);
      g.add(lever);
      break;
    }
    case "connector-stacked": {
      const face = facing[0] === "x" ? w : d, across = facing[0] === "x" ? d : w, sign = facing[1] === "+" ? 1 : -1;
      for (const [y, part] of [[0, 0.52], [h * 0.52, 0.48]] as const) {
        const m = box(w, h * part - h * 0.02, d, body, 0, y);
        m.castShadow = true;
        const open = facing[0] === "x" ? box(face * 0.04, h * part * 0.55, across * 0.75, dark, sign * (face / 2 + face * 0.01), y + h * part * 0.2) : box(across * 0.75, h * part * 0.55, face * 0.04, dark, 0, y + h * part * 0.2, sign * (face / 2 + face * 0.01));
        open.castShadow = false;
      }
      break;
    }
    default: box(w, h, d, body);
  }
  return g;
}

export function facingEdge(center: [number, number], yaw: number, bounds: [number, number, number, number]): Facing {
  const [x0, y0, x1, y1] = bounds, c = Math.cos(yaw), s = Math.sin(yaw);
  const options: [Facing, number, number][] = [["x+", c, s], ["x-", -c, -s], ["z+", -s, c], ["z-", s, -c]];
  const reach = ([, dx, dy]: [Facing, number, number]) => Math.min(dx > 1e-6 ? (x1 - center[0]) / dx : dx < -1e-6 ? (x0 - center[0]) / dx : Infinity, dy > 1e-6 ? (y1 - center[1]) / dy : dy < -1e-6 ? (y0 - center[1]) / dy : Infinity);
  return options.sort((a, b) => reach(a) - reach(b))[0][0];
}
