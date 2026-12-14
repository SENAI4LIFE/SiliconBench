import { drillContour, substrateRegions, type BoardSubstrate } from "../core/board-substrate.ts";
import { navigationKey, orbitFitDistance } from "./camera.ts";
import type * as THREE_NS from "three";
import type { BoardDef } from "../core/board.ts";
import type { BoardView, Touch } from "./board-view.ts";
import { t } from "./i18n.ts";
import { animateOrbit, viewCube, type Orbit } from "./viewcube.ts";
import { componentModel, GPIO_HEADER_PITCH_MM } from "./models3d.ts";
import { CONFIDENCE_LEVELS, type ComponentDef, type Confidence } from "../core/board.ts";
import { CONFIDENCE_COLORS, facingEdge, partShape } from "./part-shapes3d.ts";
import { CONFIDENCE_LABELS } from "./pcb-view/translations.ts";

type Three = typeof import("./three-runtime.ts");
let threePromise: Promise<Three> | null = null;
export const loadThree = () => (threePromise ??= import("./three-runtime.ts"));

const E = 0.01;
const FINISH: Record<string, number> = { metal: 0xb7bdc4, black: 0x151515, white: 0xe3e5e8, grey: 0xc9ccd0, pink: 0xe8b3c8, blue: 0x9fd0ea, green: 0xdbe58f, red: 0xc8231a };

export interface BoardPoint { x: number; y: number; back: boolean }
export interface View3DOptions {
  magnifier: () => boolean;
  hover: (p: BoardPoint, e: PointerEvent) => void;
  leave: () => void;
  pick: (p: BoardPoint) => void;
  press: (touch: Touch, down: boolean) => void;
  toggle: (touch: Touch) => void;
  isToggle: (touch: Touch) => boolean;
  coverChange?: (visible: boolean) => void;
}

interface LayerTexture { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; texture: THREE_NS.CanvasTexture; base: HTMLImageElement | null; busy: boolean; dirty: boolean; last: number }

const loadImage = (text: string) => new Promise<HTMLImageElement>((ok, fail) => {
  const img = new Image(), url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
  img.onload = () => { ok(img); setTimeout(() => URL.revokeObjectURL(url), 0); };
  img.onerror = (e) => { URL.revokeObjectURL(url); fail(e); };
  img.src = url;
});

export function substrateGeometry(THREE: Three, substrate: BoardSubstrate, width: number, height: number, unit: number, scale = E) {
  const points = (ring: [number, number][]) => ring.map(([x, y]) => new THREE.Vector2((x - width / 2) * scale, (y - height / 2) * scale));
  const depth = substrate.thicknessMm / unit * scale;
  const shapes = (face?: 0 | 1) => substrateRegions(substrate, face).map(region => {
    const shape = new THREE.Shape(points(region.outline));
    shape.holes = region.holes.map(hole => new THREE.Path(points(hole)));
    return shape;
  });
  const sides = new THREE.ExtrudeGeometry(shapes(), { depth, bevelEnabled: false });
  sides.rotateX(Math.PI / 2);
  sides.translate(0, depth / 2, 0);
  const chunks: { vertices: ArrayLike<number>; material: number }[] = [];
  const add = (geometry: THREE_NS.BufferGeometry, material: number, first = 0, count = geometry.attributes.position.count) => {
    chunks.push({ vertices: (geometry.attributes.position.array as Float32Array).subarray(first * 3, (first + count) * 3), material });
  };
  for (const group of sides.groups) if (group.materialIndex === 1) add(sides, 0, group.start, group.count);
  sides.dispose();
  for (const face of [0, 1] as const) {
    const indexed = new THREE.ShapeGeometry(shapes(face));
    const surface = indexed.toNonIndexed();
    indexed.dispose();
    if (face === 0) {
      surface.scale(1, -1, 1);
      const vertices = surface.attributes.position;
      for (let i = 0; i < vertices.count; i += 3) {
        const x = vertices.getX(i + 1), y = vertices.getY(i + 1);
        vertices.setXYZ(i + 1, vertices.getX(i + 2), vertices.getY(i + 2), 0);
        vertices.setXYZ(i + 2, x, y, 0);
      }
    }
    surface.rotateX(face === 0 ? -Math.PI / 2 : Math.PI / 2);
    surface.translate(0, face === 0 ? depth / 2 : -depth / 2, 0);
    add(surface, face === 0 ? 2 : 3);
    surface.dispose();
  }
  const cavities: number[] = [];
  for (const drill of substrate.drills) {
    if (!drill.depth) continue;
    const ring = points(drillContour(drill));
    const [high, low] = drill.depth.map(fraction => (0.5 - fraction) * depth);
    const center = new THREE.Vector2((drill.at[0] + (drill.end?.[0] ?? drill.at[0])) / 2, (drill.at[1] + (drill.end?.[1] ?? drill.at[1])) / 2);
    center.set((center.x - width / 2) * scale, (center.y - height / 2) * scale);
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      cavities.push(a.x, high, a.y, b.x, low, b.y, b.x, high, b.y,
        a.x, high, a.y, a.x, low, a.y, b.x, low, b.y);
      if (drill.depth[0] > 0) cavities.push(center.x, high, center.y, a.x, high, a.y, b.x, high, b.y);
      if (drill.depth[1] < 1) cavities.push(center.x, low, center.y, b.x, low, b.y, a.x, low, a.y);
    }
  }
  if (cavities.length) chunks.push({ vertices: cavities, material: 0 });
  const position = new Float32Array(chunks.reduce((size, chunk) => size + chunk.vertices.length, 0));
  const geometry = new THREE.BufferGeometry();
  let offset = 0;
  for (const chunk of chunks) {
    position.set(chunk.vertices, offset);
    geometry.addGroup(offset / 3, chunk.vertices.length / 3, chunk.material);
    offset += chunk.vertices.length;
  }
  geometry.setAttribute("position", new THREE.BufferAttribute(position, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(position.length / 3 * 2), 2));
  geometry.computeVertexNormals();
  return geometry;
}

export class View3D {
  readonly canvas: HTMLCanvasElement;
  private visible = false;
  private frame = 0;
  private needsRender = true;
  private orbit: Orbit = [0, 0.85];
  private radius = 13;
  private zoom = 1;
  private refreshCamera!: () => void;
  private coverButton?: HTMLButtonElement;
  private readonly textures: [LayerTexture, BoardView][] = [];
  private readonly cover: THREE_NS.Group | null = null;
  private readonly blocks: THREE_NS.Object3D[] = [];
  private cables: THREE_NS.Group | null = null;
  private readonly parts: { object: THREE_NS.Object3D; confidence: Confidence; meshes: [THREE_NS.Mesh, THREE_NS.Material | THREE_NS.Material[]][] }[] = [];
  private readonly tintMaterials = new Map<Confidence, THREE_NS.Material>();
  private tint = true;
  private blocksOn = true;
  private readonly shownConfidence: Record<Confidence, boolean> = { measured: true, region: true, decorative: true };

  // Abort canvas listeners so three.js's shared textures cannot retain the workbench.
  private readonly events = new AbortController();
  constructor(THREE: Three, host: HTMLElement, def: BoardDef, front: BoardView, back: BoardView | null, opt: View3DOptions) {
    const W = def.units.width, H = def.units.height, MM = def.units.mmPerUnit;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });

    const nav = navigator as Navigator & { deviceMemory?: number };
    const lowEnd = matchMedia("(pointer: coarse)").matches || (nav.deviceMemory ?? 8) <= 4 || (nav.hardwareConcurrency ?? 8) <= 4;
    renderer.setPixelRatio(Math.min(lowEnd ? 1.5 : 2, devicePixelRatio || 1));
    renderer.shadowMap.enabled = !lowEnd || (nav.deviceMemory ?? 8) > 2;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.canvas = renderer.domElement;
    host.appendChild(this.canvas);
    const hint = document.createElement("div");
    hint.className = "sb-hint";
    hint.textContent = matchMedia("(pointer: coarse)").matches ? t("Drag to orbit · pinch to zoom · tap switches and buttons") : t("Drag to orbit · wheel to zoom · click switches and buttons");
    host.appendChild(hint);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(35, W / H, 0.1, 200);
    scene.add(new THREE.HemisphereLight(0xeaf2ff, 0x1a2233, 2.2));
    const sun = new THREE.DirectionalLight(0xffffff, 2.6);
    sun.position.set(-4, 12, 6);
    sun.castShadow = true;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.02;
    sun.shadow.mapSize.set(lowEnd ? 1024 : 2048, lowEnd ? 1024 : 2048);
    Object.assign(sun.shadow.camera, { left: -8, right: 8, top: 8, bottom: -8, near: 1, far: 40 });
    scene.add(sun);
    const under = new THREE.DirectionalLight(0xdfe8ff, 2.2);
    under.position.set(3, -10, -4);
    scene.add(under);

    const layer = (): LayerTexture => {
      const canvas = document.createElement("canvas");
      const longest = lowEnd ? 1280 : 2048, ratio = longest / Math.max(W, H);
      canvas.width = Math.max(1, Math.round(W * ratio)); canvas.height = Math.max(1, Math.round(H * ratio));
      const texture = new THREE.CanvasTexture(canvas);
      texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
      texture.colorSpace = THREE.SRGBColorSpace;
      return { canvas, ctx: canvas.getContext("2d")!, texture, base: null, busy: false, dirty: true, last: 0 };
    };
    const top = layer(), bottom = layer();
    this.textures.push([top, front]);
    if (back) this.textures.push([bottom, back]);
    const matTop = new THREE.MeshStandardMaterial({ map: top.texture, roughness: 0.55, metalness: 0.05 });
    const matBottom = new THREE.MeshStandardMaterial({ map: back ? bottom.texture : null, color: back ? 0xffffff : 0x163a66, roughness: 0.6, metalness: 0.05 });

    const thickness = ((def.substrate?.thicknessMm ?? 1.6) / MM) * E;
    const [px, py, pw, ph] = def.pcb;
    const body = def.substrate ? substrateGeometry(THREE, def.substrate, W, H, MM) : new THREE.BoxGeometry(pw * E, thickness, ph * E);
    if (!def.substrate) body.translate((px + pw / 2 - W / 2) * E, 0, (py + ph / 2 - H / 2) * E);
    {
      const pos = body.attributes.position, nor = body.attributes.normal, uv = body.attributes.uv;
      for (let i = 0; i < pos.count; i++) if (Math.abs(nor.getY(i)) > 0.9) {
        const u = (pos.getX(i) / E + W / 2) / W;
        uv.setXY(i, u, 1 - (pos.getZ(i) / E + H / 2) / H);
      }
      uv.needsUpdate = true;
    }
    const matSide = new THREE.MeshStandardMaterial({ color: 0x163a66, roughness: 0.7 });
    const pcb = new THREE.Mesh(body, [matSide, matSide, matTop, matBottom, matSide, matSide]);
    pcb.receiveShadow = true;
    pcb.castShadow = true;
    scene.add(pcb);

    const mapTop = (geo: THREE_NS.BoxGeometry, x: number, y: number, w: number, h: number) => {
      const pos = geo.attributes.position, nor = geo.attributes.normal, uv = geo.attributes.uv;
      for (let i = 0; i < pos.count; i++) {
        if (nor.getY(i) < 0.9) continue;
        const fx = (pos.getX(i) + (w * E) / 2) / (w * E), fz = (pos.getZ(i) + (h * E) / 2) / (h * E);
        uv.setXY(i, (x + fx * w) / W, 1 - (y + fz * h) / H);
      }
      uv.needsUpdate = true;
    };
    const MODELLED = new Set(["header-2x20", "header-1x10", "header-hsmc", "usb-b", "hdmi", "audio-jacks", "dc-jack", "power-switch", "sd-socket"]);
    const FACING = new Set(["usb-b", "hdmi", "audio-jacks", "dc-jack", "sd-socket"]);
    const LEADS: Record<string, string> = { qfp: "xz", tsop: "z", soic: "x" };
    const area = (r: number[]) => r[2] * r[3];
    const shared = (a: number[], c: number[]) => Math.max(0, Math.min(a[0] + a[2], c[0] + c[2]) - Math.max(a[0], c[0])) * Math.max(0, Math.min(a[1] + a[3], c[1] + c[3]) - Math.max(a[1], c[1]));
    const owner = (r: number[]): ComponentDef | undefined => def.components.filter((c) => c.shape && shared(r, c.rect) > 0.5 * area(r)).sort((a, c) => area(a.rect) - area(c.rect))[0];
    const matLead = new THREE.MeshStandardMaterial({ color: 0xcfd3d8, metalness: 0.85, roughness: 0.3 });
    for (const level of CONFIDENCE_LEVELS) this.tintMaterials.set(level, new THREE.MeshStandardMaterial({ color: CONFIDENCE_COLORS[level], roughness: 0.6, metalness: 0.05, ...(level === "region" ? { transparent: true, opacity: 0.72 } : {}) }));
    const edges: [number, number, number, number] = [def.pcb[0], def.pcb[1], def.pcb[0] + def.pcb[2], def.pcb[1] + def.pcb[3]];
    for (const b of def.model3d?.blocks ?? []) {
      if (b.rotation || b.side === "bottom" || b.zMm || b.shape || b.confidence) {
        const [x, y, w, h] = b.rect, alt = (b.heightMm / MM) * E, z = ((b.zMm ?? 0) / MM) * E, yaw = ((b.rotation ?? 0) * Math.PI) / 180, bottomSide = b.side === "bottom";
        const metal = b.finish === "metal";
        const side = new THREE.MeshStandardMaterial({ color: FINISH[b.finish] ?? FINISH.black, roughness: metal ? 0.35 : 0.6, metalness: metal ? 0.6 : 0.05 });
        let model: THREE_NS.Object3D;
        if (!b.shape || b.shape === "box") {
          const geo = new THREE.BoxGeometry(w * E, alt, h * E);
          const top = !bottomSide && !yaw && !z;
          if (top) mapTop(geo, x, y, w, h);
          model = new THREE.Mesh(geo, top ? [side, side, matTop, side, side, side] : side);
          model.position.y = alt / 2;
        } else model = partShape(THREE, b.shape, w * E, alt, h * E, side, b.shape === "connector-stacked" ? facingEdge([x + w / 2, y + h / 2], yaw, edges) : undefined);
        const holder = new THREE.Group();
        holder.add(model);
        holder.position.set((x + w / 2 - W / 2) * E, bottomSide ? -thickness / 2 - z : thickness / 2 + z, (y + h / 2 - H / 2) * E);
        holder.rotation.y = -yaw;
        if (bottomSide) holder.scale.y = -1;
        const meshes: [THREE_NS.Mesh, THREE_NS.Material | THREE_NS.Material[]][] = [];
        holder.traverse((o) => { const m = o as THREE_NS.Mesh; if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; meshes.push([m, m.material]); } });
        scene.add(holder);
        this.blocks.push(holder);
        this.parts.push({ object: holder, confidence: b.confidence ?? "measured", meshes });
        continue;
      }
      const [x, y, w, h] = b.rect, alt = (b.heightMm / MM) * E;
      const comp = owner(b.rect);
      const cx = (x + w / 2 - W / 2) * E, cz = (y + h / 2 - H / 2) * E;
      if (comp?.shape && MODELLED.has(comp.shape)) {
        const model = comp.shape === "audio-jacks" ? componentModel(THREE, { ...comp, shape: "audio-jack" }, FINISH[b.finish]) : componentModel(THREE, comp);
        let yaw = 0;
        if (FACING.has(comp.shape)) {
          const d = { top: y, bottom: H - (y + h), left: x, right: W - (x + w) };
          const edge = (Object.keys(d) as (keyof typeof d)[]).sort((a, c) => d[a] - d[c])[0];
          yaw = { top: Math.PI, bottom: 0, left: -Math.PI / 2, right: Math.PI / 2 }[edge];
        } else {
          const size = new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3());
          if ((size.x >= size.z) !== (w >= h)) yaw = Math.PI / 2;
        }
        model.rotation.y = yaw;
        const holder = new THREE.Group();
        holder.add(model);
        const box = new THREE.Box3().setFromObject(holder), size = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3());
        const physical = comp.shape === "header-2x20" ? E / MM : null;
        holder.scale.set(physical ?? (w * E) / (size.x || 1), physical ?? alt / (size.y || 1), physical ?? (h * E) / (size.z || 1));
        let sx = cx, sz = cz;
        if (comp.shape === "header-2x20" && comp.contactOrigin?.length === 2 && comp.contactOrigin.every(Number.isFinite)) {
          const [firstX, firstY] = comp.contactOrigin, pitch = GPIO_HEADER_PITCH_MM / MM;
          sx = (firstX + pitch * (w < h ? .5 : 9.5) - W / 2) * E;
          sz = (firstY + pitch * (w < h ? 9.5 : .5) - H / 2) * E;
        }
        holder.position.set(sx - mid.x * holder.scale.x, thickness / 2 + alt / 2 - mid.y * holder.scale.y, sz - mid.z * holder.scale.z);
        holder.traverse((o) => { if ((o as THREE_NS.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true; } });
        scene.add(holder);
        this.blocks.push(holder);
        continue;
      }
      const packageGroup = new THREE.Group();
      if (comp?.shape && LEADS[comp.shape]) {
        const sides = LEADS[comp.shape], pitch = 7, lead = 0.6 / MM * E, len = 1.2 / MM * E;
        if (sides.includes("x")) for (let px = x + 4; px <= x + w - 4; px += pitch) for (const zz of [y - 0.6, y + h + 0.6]) { const l = new THREE.Mesh(new THREE.BoxGeometry(lead, (0.25 / MM) * E, len), matLead); l.position.set((px - W / 2) * E, thickness / 2 + (0.15 / MM) * E, (zz - H / 2) * E); packageGroup.add(l); }
        if (sides.includes("z")) for (let pz = y + 4; pz <= y + h - 4; pz += pitch) for (const xx of [x - 0.6, x + w + 0.6]) { const l = new THREE.Mesh(new THREE.BoxGeometry(len, (0.25 / MM) * E, lead), matLead); l.position.set((xx - W / 2) * E, thickness / 2 + (0.15 / MM) * E, (pz - H / 2) * E); packageGroup.add(l); }
      }
      const geo = new THREE.BoxGeometry(w * E, alt, h * E);
      mapTop(geo, x, y, w, h);
      const metal = b.finish === "metal";
      const side = new THREE.MeshStandardMaterial({ color: FINISH[b.finish] ?? FINISH.black, roughness: metal ? 0.35 : 0.6, metalness: metal ? 0.6 : 0.05 });
      const m = new THREE.Mesh(geo, [side, side, matTop, side, side, side]);
      m.position.set(cx, thickness / 2 + alt / 2, cz);
      m.castShadow = true; m.receiveShadow = true;
      packageGroup.add(m);
      scene.add(packageGroup);
      this.blocks.push(packageGroup);
    }
    const matMetal = new THREE.MeshStandardMaterial({ color: 0xc9ced4, metalness: 0.8, roughness: 0.3 });
    const matBrass = new THREE.MeshStandardMaterial({ color: 0xc8a24e, metalness: 0.85, roughness: 0.35 });
    for (const [x, y] of def.model3d?.standoffs ?? []) {
      const head = new THREE.Mesh(new THREE.CylinderGeometry(15 * E, 15 * E, (2 / MM) * E, 24), matMetal);
      head.position.set((x - W / 2) * E, thickness / 2 + (1 / MM) * E, (y - H / 2) * E); head.castShadow = true; scene.add(head);
      const foot = new THREE.Mesh(new THREE.CylinderGeometry(9 * E, 9 * E, (10 / MM) * E, 6), matBrass);
      foot.position.set((x - W / 2) * E, -thickness / 2 - (5 / MM) * E, (y - H / 2) * E); foot.castShadow = true; scene.add(foot);
    }
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.ShadowMaterial({ opacity: 0.28 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -thickness / 2 - (10 / MM) * E;
    ground.receiveShadow = true;
    scene.add(ground);

    const cables = new THREE.Group();
    for (const c of def.model3d?.cables ?? []) {
      const mm = (v: number) => (v / MM) * E;
      const [dx, dz] = c.dir, len = Math.hypot(dx, dz) || 1, ux = dx / len, uz = dz / len;
      const x0 = (c.at[0] - W / 2) * E, z0 = (c.at[1] - H / 2) * E, y0 = thickness / 2 + mm(c.heightMm);
      const yaw = Math.atan2(ux, uz);
      const sleeve = new THREE.MeshStandardMaterial({ color: new THREE.Color(c.color ?? "#222"), roughness: 0.55, metalness: 0.05 });
      const plugLen = c.kind === "dc" ? mm(16) : mm(20);
      const plug = c.kind === "dc" ? new THREE.Mesh(new THREE.CylinderGeometry(mm(4.5), mm(4.5), plugLen, 24), sleeve) : new THREE.Mesh(new THREE.BoxGeometry(mm(c.kind === "usb-b" ? 12 : 8), mm(c.kind === "usb-b" ? 10.5 : 5), plugLen), sleeve);
      if (c.kind === "dc") plug.rotation.x = Math.PI / 2;
      const holder = new THREE.Group();
      holder.add(plug);
      plug.position.z = plugLen / 2;
      const boot = new THREE.Mesh(new THREE.CylinderGeometry(mm(2.6), mm(3.6), mm(10), 16), sleeve);
      boot.rotation.x = Math.PI / 2;
      boot.position.z = plugLen + mm(5);
      holder.add(boot);
      holder.position.set(x0, y0, z0);
      holder.rotation.y = yaw;
      cables.add(holder);
      const out = (d: number, h: number) => new THREE.Vector3(x0 + ux * d, h, z0 + uz * d);
      const radius = mm(c.kind === "dc" ? 2.4 : 2), start = plugLen + mm(10), floor = ground.position.y + radius;
      const curve = new THREE.CatmullRomCurve3([out(start, y0), out(start + mm(25), y0 - mm(1)), out(start + mm(60), (y0 + floor) / 2), out(start + mm(95), floor), out(start + mm(220), floor)]);
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 48, radius, 10), sleeve);
      tube.castShadow = true;
      plug.castShadow = true;
      boot.castShadow = true;
      cables.add(tube);
    }
    scene.add(cables);
    this.cables = cables;
    const lit = new THREE.Box3().setFromObject(cables).union(new THREE.Box3().setFromObject(pcb)), forward = sun.target.position.clone().sub(sun.position).normalize();
    const right = forward.clone().cross(new THREE.Vector3(0, 1, 0)).normalize(), up = right.clone().cross(forward);
    let reach = 8;
    for (const x of [lit.min.x, lit.max.x]) for (const y of [lit.min.y, lit.max.y]) for (const z of [lit.min.z, lit.max.z]) {
      const p = new THREE.Vector3(x, y, z).sub(sun.target.position);
      reach = Math.max(reach, Math.abs(p.dot(right)) + 0.5, Math.abs(p.dot(up)) + 0.5);
    }
    Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach });
    sun.shadow.camera.updateProjectionMatrix();
    const C = def.model3d?.cover;
    const matSteel = new THREE.MeshStandardMaterial({ color: 0xd9dde2, metalness: 0.9, roughness: 0.22, emissive: 0x2a2d31 });
    const matSlot = new THREE.MeshStandardMaterial({ color: 0x2b2e33, metalness: 0.6, roughness: 0.5 });
    const tools = document.createElement("div");
    tools.className = "sb-3d-tools";
    host.appendChild(tools);
    if (this.parts.length) {
      const legend = document.createElement("div");
      legend.className = "sb-3d-legend";
      const counts = Object.fromEntries(CONFIDENCE_LEVELS.map((c) => [c, this.parts.filter((p) => p.confidence === c).length])) as Record<Confidence, number>;
      legend.innerHTML = `<button class="sb-btn" data-tint aria-pressed="true">${t("Colour by confidence")}</button>${CONFIDENCE_LEVELS.filter((c) => counts[c]).map((c) => `<label><input type="checkbox" data-confidence="${c}" checked><span class="sb-swatch" style="background:${CONFIDENCE_COLORS[c]}"></span>${t(CONFIDENCE_LABELS[c])} · ${counts[c]}</label>`).join("")}`;
      legend.querySelector<HTMLButtonElement>("[data-tint]")!.onclick = (e) => { this.setTint(!this.tint); (e.currentTarget as HTMLElement).setAttribute("aria-pressed", String(this.tint)); };
      for (const input of legend.querySelectorAll<HTMLInputElement>("[data-confidence]")) input.onchange = () => { this.shownConfidence[input.dataset.confidence as Confidence] = input.checked; this.applyParts(); };
      host.appendChild(legend);
      this.setTint(true);
    }
    if (C) {
      const group = new THREE.Group();
      const th = (C.thicknessMm / MM) * E, alt = (C.heightMm / MM) * E;
      const [cx, cy, cw, ch] = C.rect;
      const outline = C.outline ?? [[cx, cy], [cx + cw, cy], [cx + cw, cy + ch], [cx, cy + ch]];
      const shape = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2((x - W / 2) * E, (y - H / 2) * E)));
      for (const [x, y] of C.standoffs) { const hole = new THREE.Path(); hole.absarc((x - W / 2) * E, (y - H / 2) * E, (C.holeRadius ?? 6) * E, 0, Math.PI * 2, true); shape.holes.push(hole); }
      const geo = new THREE.ExtrudeGeometry(shape, { depth: th, bevelEnabled: false, curveSegments: 16 });
      const plate = new THREE.Mesh(geo, new THREE.MeshPhysicalMaterial({ color: 0xe4f1ff, transparent: true, opacity: 0.18, roughness: 0.04, metalness: 0, clearcoat: 1, depthWrite: false, side: THREE.DoubleSide }));
      plate.rotation.x = Math.PI / 2;
      plate.position.y = thickness / 2 + alt + th;
      plate.renderOrder = 2;
      group.add(plate);
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30), new THREE.LineBasicMaterial({ color: 0xbfe0ff, transparent: true, opacity: 0.75 }));
      edges.rotation.copy(plate.rotation);
      edges.position.copy(plate.position);
      group.add(edges);
      for (const [x, y] of C.standoffs) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(9 * E, 9 * E, alt - (0.05 / MM) * E, 6), matBrass);
        post.position.set((x - W / 2) * E, thickness / 2 + alt / 2, (y - H / 2) * E);
        post.castShadow = true;
        group.add(post);
        const top = thickness / 2 + alt + th, head = (1.6 / MM) * E, rad = 14 * E;
        const washer = new THREE.Mesh(new THREE.CylinderGeometry(rad * 1.25, rad * 1.25, (0.4 / MM) * E, 32), matSteel);
        washer.position.set((x - W / 2) * E, top + (0.2 / MM) * E, (y - H / 2) * E);
        const dome = new THREE.Mesh(new THREE.SphereGeometry(rad, 32, 12, 0, Math.PI * 2, 0, Math.PI / 2), matSteel);
        dome.scale.y = head / rad;
        dome.position.set(washer.position.x, top + (0.4 / MM) * E, washer.position.z);
        const slotA = new THREE.Mesh(new THREE.BoxGeometry(rad * 1.3, head * 0.5, rad * 0.22), matSlot);
        slotA.position.set(dome.position.x, dome.position.y + head * 0.85, dome.position.z);
        const slotB = slotA.clone();
        slotB.rotation.y = Math.PI / 2;
        const shankR = (C.holeRadius ?? 6) * 0.8 * E, shankLen = th + (3 / MM) * E;
        const shank = new THREE.Mesh(new THREE.CylinderGeometry(shankR, shankR, shankLen, 20), matSteel);
        shank.position.set(washer.position.x, top - shankLen / 2, washer.position.z);
        const parts: THREE_NS.Mesh[] = [washer, dome, slotA, slotB, shank];
        for (let k = 1; k <= 5; k++) {
          const ring = new THREE.Mesh(new THREE.TorusGeometry(shankR, shankR * 0.12, 6, 20), matSlot);
          ring.rotation.x = Math.PI / 2;
          ring.position.set(washer.position.x, top - (shankLen * k) / 6, washer.position.z);
          parts.push(ring);
        }
        for (const m of parts) { m.castShadow = true; m.renderOrder = 1; group.add(m); }
      }
      scene.add(group);
      this.cover = group;
      const btn = document.createElement("button");
      btn.className = "sb-btn";
      btn.setAttribute("aria-pressed", "true");
      btn.title = C.note ?? "";
      btn.textContent = t("Acrylic");
      this.coverButton = btn;
      btn.onclick = () => { this.setCover(!group.visible); opt.coverChange?.(group.visible); };
      tools.appendChild(btn);
    }

    const position = () => {
      const [theta, phi] = this.orbit, r = this.radius;
      camera.position.set(r * Math.sin(phi) * Math.sin(theta), r * Math.cos(phi), r * Math.sin(phi) * Math.cos(theta));
      camera.up.set(0, 1, 0);
      if (phi < 0.1 || phi > Math.PI - 0.1) camera.up.set(0, 0, phi < 0.1 ? -1 : 1);
      camera.lookAt(0, 0, 0);
      cube.update(this.orbit);
      this.needsRender = true;
    };
    const cube = viewCube(host, (o) => animateOrbit(this.orbit, o, (x) => { this.orbit = x; position(); }), () => this.orbit);
    const fitDistance = () => orbitFitDistance(Math.hypot(W * E, H * E, thickness) / 2, camera.fov, camera.aspect);
    this.refreshCamera = () => { this.radius = fitDistance() * this.zoom; position(); };
    const zoomBy = (factor: number) => { this.zoom = Math.min(4, Math.max(.25, this.zoom * factor)); this.refreshCamera(); };
    const fit = () => { this.zoom = 1; this.refreshCamera(); };
    const fitButton = document.createElement("button");
    fitButton.className = "sb-btn";
    fitButton.textContent = t("Fit to view");
    fitButton.onclick = fit;
    tools.appendChild(fitButton);
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute("aria-label", t("3D"));
    this.canvas.addEventListener("keydown", event => {
      const key = navigationKey(event);
      if (key === "0") fit();
      else if (key === "+" || key === "-") zoomBy(key === "+" ? .8 : 1.25);
      else return;
      event.preventDefault(); event.stopPropagation();
    }, { signal: this.events.signal });
    const resize = () => {
      const r = host.getBoundingClientRect();
      if (!r.width || !r.height) return;
      renderer.setSize(r.width, r.height, false);
      camera.aspect = r.width / r.height;
      camera.updateProjectionMatrix();
      this.refreshCamera();
      this.needsRender = true;
    };
    const ro = new ResizeObserver(resize);
    ro.observe(host);
    this.observers.push(ro);
    position();

    const ray = new THREE.Raycaster();
    const pick = (e: PointerEvent): BoardPoint | null => {
      const r = this.canvas.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
      const hit = ray.intersectObjects([pcb, ...this.blocks.filter((b) => b.visible)], true)[0];
      if (!hit) return null;
      return { x: hit.point.x / E + W / 2, y: hit.point.z / E + H / 2, back: hit.object === pcb ? !!hit.face && hit.face.normal.y < -0.5 : hit.point.y < 0 };
    };
    const touchAt = (p: BoardPoint) => {
      const list = p.back ? back?.touches ?? [] : front.touches;
      return list.find((q) => p.x >= q.rect[0] && p.x <= q.rect[0] + q.rect[2] && p.y >= q.rect[1] && p.y <= q.rect[1] + q.rect[3]);
    };
    let drag: { x: number; y: number; orbit: Orbit; point: BoardPoint | null } | null = null;
    let held: Touch | null = null;
    const fingers = new Map<number, { x: number; y: number }>();
    let pinch: { d: number; r: number } | null = null;
    this.canvas.addEventListener("pointerdown", (e) => {
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (fingers.size === 2) { const [a, b] = [...fingers.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), r: this.radius }; drag = null; if (held) { opt.press(held, false); held = null; } return; }
      const p = pick(e);
      const tch = p && !opt.magnifier() ? touchAt(p) : undefined;
      this.canvas.setPointerCapture(e.pointerId);
      if (tch) {
        if (opt.isToggle(tch)) opt.toggle(tch); else { held = tch; opt.press(tch, true); }
        return;
      }
      drag = { x: e.clientX, y: e.clientY, orbit: this.orbit, point: p };
      this.canvas.style.cursor = "grabbing";
    }, { signal: this.events.signal });
    const release = (e: PointerEvent) => {
      fingers.delete(e.pointerId);
      if (fingers.size < 2) pinch = null;
      if (drag && opt.magnifier() && drag.point && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) opt.pick(drag.point);
      if (held) opt.press(held, false);
      held = null; drag = null; this.canvas.style.cursor = "";
    };
    this.canvas.addEventListener("pointerup", release, { signal: this.events.signal });
    this.canvas.addEventListener("pointercancel", release, { signal: this.events.signal });
    this.canvas.addEventListener("pointermove", (e) => {
      if (fingers.has(e.pointerId)) fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && fingers.size === 2) {
        const [a, b] = [...fingers.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
        if (d > 0) { this.zoom = Math.min(4, Math.max(.25, pinch.r / fitDistance() * (pinch.d / d))); this.refreshCamera(); }
        return;
      }
      if (drag) {
        this.orbit = [drag.orbit[0] - (e.clientX - drag.x) * 0.008, Math.min(Math.PI - 0.08, Math.max(0.08, drag.orbit[1] - (e.clientY - drag.y) * 0.006))];
        position();
        return;
      }
      const p = pick(e);
      if (opt.magnifier()) { if (p) opt.hover(p, e); else opt.leave(); }
      this.canvas.style.cursor = opt.magnifier() && p ? "zoom-in" : p && touchAt(p) ? "pointer" : "grab";
    }, { signal: this.events.signal });
    this.canvas.addEventListener("pointerleave", () => opt.leave(), { signal: this.events.signal });
    this.canvas.addEventListener("wheel", (e) => { e.preventDefault(); zoomBy(e.deltaY > 0 ? 1.08 : .92); }, { passive: false, signal: this.events.signal });

    for (const [tex, view] of this.textures) { const mo = new MutationObserver(() => { tex.dirty = true; }); this.observers.push(mo); mo.observe(view.svg, { subtree: true, attributes: true, attributeFilter: ["fill", "x", "y", "y1", "y2", "r", "filter", "stroke", "stroke-dasharray", "display"] }); }

    const draw = (now: number) => {
      this.frame = 0;
      if (!this.visible) return;
      for (const [tex, view] of this.textures) if (tex.dirty && !tex.busy && now - tex.last > 60) { tex.dirty = false; tex.last = now; void this.paint(tex, view); }
      if (this.needsRender) { this.needsRender = false; renderer.render(scene, camera); }
      this.frame = requestAnimationFrame(draw);
    };
    this.start = () => { if (!this.frame) this.frame = requestAnimationFrame(draw); };
    this.renderNow = () => renderer.render(scene, camera);
    this.disposeRenderer = () => { scene.traverse((o) => { const m = o as THREE_NS.Mesh; m.geometry?.dispose(); }); this.textures.forEach(([tex]) => tex.texture.dispose()); renderer.dispose(); renderer.forceContextLoss(); this.canvas.remove(); };
    const lost = document.createElement("div");
    lost.className = "sb-loading";
    lost.hidden = true;
    lost.textContent = t("The graphics driver reset the 3D view. It comes back on its own.");
    host.appendChild(lost);
    this.canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); lost.hidden = false; if (this.frame) cancelAnimationFrame(this.frame); this.frame = 0; }, { signal: this.events.signal });
    this.canvas.addEventListener("webglcontextrestored", () => { lost.hidden = true; this.invalidate(); this.needsRender = true; if (this.visible) this.start(); }, { signal: this.events.signal });
    resize();
  }

  private start: () => void;
  private disposeRenderer: () => void = () => {};
  private readonly observers: { disconnect(): void }[] = [];
  private renderNow: () => void;

  private async paint(tex: LayerTexture, view: BoardView) {
    tex.busy = true;
    try {
      const { width: cw, height: ch } = tex.canvas;
      if (!tex.base) {
        const copy = view.svg.cloneNode(true) as SVGSVGElement;
        copy.removeAttribute("class"); copy.removeAttribute("style");
        copy.setAttribute("width", String(cw)); copy.setAttribute("height", String(ch));
        copy.querySelectorAll(".touch, [data-io], .sb-highlight, .sb-cables").forEach((e) => e.remove());
        copy.setAttribute("viewBox", `0 0 ${view.width} ${view.height}`);
        tex.base = await loadImage(new XMLSerializer().serializeToString(copy));
      }
      const ser = new XMLSerializer();
      const defs = view.svg.querySelector("defs");
      let body = "";
      for (const e of view.svg.querySelectorAll<SVGGraphicsElement>("[data-io], .sb-live")) {
        if (e.closest('[display="none"]') || e.parentElement?.closest("[data-io], .sb-live")) continue;
        let m = view.svg.createSVGMatrix();
        for (let p = e.parentNode as SVGGraphicsElement | null; p && p !== (view.svg as unknown); p = p.parentNode as SVGGraphicsElement | null) {
          const list = p.transform?.baseVal;
          if (list && list.numberOfItems) m = list.consolidate()!.matrix.multiply(m);
        }
        let filter: string | null = null;
        for (let p = e.parentElement; p && p !== (view.svg as unknown); p = p.parentElement) if (p.getAttribute("filter")) { filter = p.getAttribute("filter"); break; }
        body += `<g transform="matrix(${m.a} ${m.b} ${m.c} ${m.d} ${m.e} ${m.f})"${filter ? ` filter="${filter}"` : ""}>${ser.serializeToString(e)}</g>`;
      }
      const dyn = await loadImage(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${view.width} ${view.height}" width="${cw}" height="${ch}">${defs ? ser.serializeToString(defs) : ""}${body}</svg>`);
      tex.ctx.clearRect(0, 0, cw, ch);
      tex.ctx.drawImage(tex.base, 0, 0, cw, ch);
      tex.ctx.drawImage(dyn, 0, 0, cw, ch);
      tex.texture.needsUpdate = true;
      this.needsRender = true;
    } catch {
      tex.dirty = true;
    } finally {
      tex.busy = false;
    }
  }

  invalidate() {
    for (const [tex] of this.textures) { tex.base = null; tex.dirty = true; }
  }

  setBlocks(visible: boolean) { this.blocksOn = visible; this.blocks.forEach((b) => { b.visible = visible; }); if (this.parts?.length) this.applyParts(); this.needsRender = true; }

  setTint(on: boolean) {
    this.tint = on;
    for (const p of this.parts) for (const [mesh, original] of p.meshes) mesh.material = on ? this.tintMaterials.get(p.confidence)! : original;
    this.needsRender = true;
  }

  private applyParts() {
    for (const p of this.parts) p.object.visible = this.blocksOn && this.shownConfidence[p.confidence];
    this.needsRender = true;
  }
  dispose() {
    this.show(false);
    this.events.abort();
    this.observers.forEach((o) => o.disconnect());
    this.disposeRenderer();
  }

  setPowered(on: boolean) { if (this.cables && this.cables.visible !== on) { this.cables.visible = on; this.needsRender = true; } }
  setCover(visible: boolean) {
    if (!this.cover) return;
    this.cover.visible = visible;
    this.coverButton?.setAttribute("aria-pressed", String(visible));
    this.needsRender = true;
  }

  navState() { return { orbit: [...this.orbit], zoom: this.zoom }; }

  restoreNav(value: unknown) {
    if (!value || typeof value !== "object") return;
    const { orbit, zoom } = value as ReturnType<View3D["navState"]>;
    if (!Array.isArray(orbit) || orbit.length !== 2 || !orbit.every(Number.isFinite) ||
      Math.abs(orbit[0]) > 1e6 || orbit[1] < 0 || orbit[1] > Math.PI || !(zoom >= .25 && zoom <= 4)) return;
    this.orbit = [orbit[0], orbit[1]];
    this.zoom = zoom;
    this.refreshCamera();
  }

  show(on: boolean) {
    this.visible = on;
    if (!on) { if (this.frame) cancelAnimationFrame(this.frame); this.frame = 0; return; }
    this.textures.forEach(([tex]) => { tex.dirty = true; });
    this.needsRender = true;
    this.start();
  }

  snapshot(): string {
    this.renderNow();
    return this.canvas.toDataURL("image/png");
  }
}
