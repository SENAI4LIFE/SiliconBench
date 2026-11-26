import type * as THREE_NS from "three";
import type { ComponentDef } from "../core/board.ts";
import { orbitFitDistance } from "./camera.ts";
import { animateOrbit, viewCube, type Orbit } from "./viewcube.ts";

type Three = typeof import("./three-runtime.ts");

export const GPIO_HEADER_PITCH_MM = 2.54;

export function gpioHeaderContacts(): [number, number][] {
  return Array.from({ length: 40 }, (_, i) => [(Math.floor(i / 2) - 9.5) * GPIO_HEADER_PITCH_MM, (i % 2 - .5) * GPIO_HEADER_PITCH_MM]);
}

export function componentModel(THREE: Three, c: ComponentDef, color?: number): THREE_NS.Group {
  const g = new THREE.Group();
  const mat = (color: number, metal = false) => new THREE.MeshStandardMaterial({ color, metalness: metal ? 0.7 : 0.1, roughness: metal ? 0.3 : 0.6 });
  const box = (w: number, h: number, d: number, color: number, metal = false, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color, metal)); m.position.set(x, y, z); g.add(m); return m; };
  const cyl = (r: number, h: number, color: number, metal = false, x = 0, y = 0, z = 0, lying = false) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 28), mat(color, metal)); if (lying) m.rotation.x = Math.PI / 2; m.position.set(x, y, z); g.add(m); return m; };
  const leads = (n: number, sides: string, w: number, d: number, y: number) => {
    for (let i = 0; i < n; i++) {
      const p = -w / 2 + ((i + 0.5) * w) / n;
      if (sides.includes("x")) { box(0.04, 0.03, 0.18, 0xd0d4d8, true, p, y, d / 2 + 0.07); box(0.04, 0.03, 0.18, 0xd0d4d8, true, p, y, -d / 2 - 0.07); }
      if (sides.includes("z")) { box(0.18, 0.03, 0.04, 0xd0d4d8, true, w / 2 + 0.07, y, p); box(0.18, 0.03, 0.04, 0xd0d4d8, true, -w / 2 - 0.07, y, p); }
    }
  };
  const header = (n: number, depth: number) => { box(n * 0.13, 0.45, depth, 0x141414); for (let i = 0; i < n; i++) box(0.04, 0.6, 0.04, 0xd6b25a, true, -n * 0.065 + 0.065 + i * 0.13, 0.08, 0); };
  const chip2 = (body: number, w = 1.2, h = 0.4, d = 0.6) => { box(w, h, d, body); box(0.18, h + 0.02, d + 0.02, 0xd9dcdf, true, -w / 2 + 0.05, 0, 0); box(0.18, h + 0.02, d + 0.02, 0xd9dcdf, true, w / 2 - 0.05, 0, 0); };
  const shape = c.shape ?? "";
  switch (shape) {
    case "fpga": box(2, 0.12, 2, 0x1a1a1c); box(1.8, 0.04, 1.8, 0x1f6fe0, false, 0, 0.08); break;
    case "tsop": box(1.8, 0.12, 0.9, 0x1b1b1d); leads(22, "x", 1.6, 0.9, -0.03); break;
    case "soic": box(0.9, 0.12, 0.9, 0x1b1b1d); leads(8, "z", 0.8, 0.9, -0.03); break;
    case "qfp": box(1, 0.1, 1, 0x1b1b1d); leads(12, "xz", 0.9, 1, -0.03); break;
    case "bga": box(1.1, 0.12, 1.3, 0x1b1b1d); break;
    case "usb-b": box(1.2, 1, 1.6, 0xc3c8cd, true); box(0.7, 0.4, 0.05, 0x2a2a2a, false, 0, 0, 0.8); break;
    case "hdmi": box(1.4, 0.5, 1.1, 0xc3c8cd, true); box(1, 0.25, 0.05, 0x1d1d1d, false, 0, 0, 0.56); break;
    case "audio-jacks": [0xf2c6d8, 0xacd9f0, 0xe8f0a6].forEach((col, i) => { box(0.6, 0.6, 1.4, col, false, (i - 1) * 0.75); cyl(0.16, 0.1, 0x222222, false, (i - 1) * 0.75, 0, 0.72, true); }); break;
    case "audio-jack": box(0.6, 0.6, 1.4, color ?? 0x222222); cyl(0.16, 0.1, 0x222222, false, 0, 0, 0.72, true); break;
    case "header-2x20":
      box(50.8, 6.75, 5.08, 0x141414);
      for (const [x, z] of gpioHeaderContacts()) box(.64, 9, .64, 0xd6b25a, true, x, 1.125, z);
      break;
    case "header-hsmc": header(30, 0.3); break;
    case "header-1x10": header(10, 0.3); break;
    case "slide-switches": for (let i = 0; i < 10; i++) { box(0.36, 0.4, 0.7, 0xc3c8cd, true, (i - 4.5) * 0.42); box(0.2, 0.2, 0.22, 0x1a1a1a, false, (i - 4.5) * 0.42, 0.28, -0.12); } break;
    case "push-buttons": case "push-button": { const n = shape === "push-buttons" ? 4 : 1; for (let i = 0; i < n; i++) { const x = (i - (n - 1) / 2) * 0.95; box(0.8, 0.35, 0.8, 0xc3c8cd, true, x); cyl(0.24, 0.3, 0x111111, false, x, 0.3, 0); } break; }
    case "seven-segment": box(2.2, 0.5, 0.9, 0xc9ccd0); for (let i = 0; i < 4; i++) box(0.42, 0.02, 0.7, 0x8c1a12, false, (i - 1.5) * 0.52, 0.26, 0); break;
    case "led-row-red": case "led-row-green": for (let i = 0; i < 6; i++) { box(0.16, 0.12, 0.3, 0xf2f2ee, false, (i - 2.5) * 0.4); box(0.1, 0.02, 0.2, shape === "led-row-red" ? 0xff3020 : 0x3cff6e, false, (i - 2.5) * 0.4, 0.07, 0); } break;
    case "dip-switches": for (let k = 0; k < 2; k++) { box(1.1, 0.25, 0.6, 0x111214, false, (k - 0.5) * 1.3); for (let i = 0; i < 8; i++) box(0.08, 0.1, 0.22, 0xf2f2f2, false, (k - 0.5) * 1.3 + (i - 3.5) * 0.12, 0.15, -0.1); } break;
    case "oscillator": box(0.9, 0.3, 0.7, 0xc3c8cd, true); break;
    case "sd-socket": box(1.2, 0.15, 1.1, 0xc3c8cd, true); break;
    case "power-switch": box(0.8, 0.6, 0.8, 0xe6e8ea); cyl(0.3, 0.4, 0xe3261b, false, 0, 0.45, 0); break;
    case "dc-jack": box(1, 1, 1.2, 0x121212); cyl(0.3, 0.1, 0x2a2a2a, false, 0, 0, 0.61, true); break;
    default: {
      const n = c.name.toLowerCase();
      if (c.category === "led") { box(0.5, 0.25, 0.3, 0xf2f2ee); box(0.25, 0.02, 0.15, 0xe8d27a, false, 0, 0.14, 0); }
      else if (c.category === "clock") box(0.9, 0.3, 0.5, 0xc3c8cd, true);
      else if (/tantalum/.test(n)) chip2(0xc98a3d, 1.2, 0.5, 0.7);
      else if (/capacitor/.test(n)) chip2(0xc9a77c, 1.2, 0.5, 0.6);
      else if (/power inductor/.test(n)) box(1.2, 0.7, 1.2, 0x232323);
      else if (/inductor/.test(n)) chip2(0x3b3d40, 1.2, 0.35);
      else if (/resistor network/.test(n)) { box(1, 0.3, 0.7, 0x1c1c1c); for (let i = 0; i < 4; i++) { box(0.12, 0.1, 0.18, 0xcfd3d8, true, -0.35 + i * 0.23, -0.1, 0.42); box(0.12, 0.1, 0.18, 0xcfd3d8, true, -0.35 + i * 0.23, -0.1, -0.42); } }
      else if (/resistor|diode/.test(n)) chip2(0x1c1c1c, 1.2, 0.35);
      else if (/test point/.test(n)) cyl(0.4, 0.05, 0xd6b25a, true);
      else if (c.category === "connector" || c.category === "jumper") { box(0.5, 0.5, 0.9, 0x151515); box(0.12, 0.7, 0.12, 0xd6b25a, true, 0, 0.1, 0.2); box(0.12, 0.7, 0.12, 0xd6b25a, true, 0, 0.1, -0.2); }
      else { box(1, 0.15, 1, 0x1b1b1d); leads(8, "xz", 0.9, 1, -0.04); }
    }
  }
  return g;
}

export function miniViewer(THREE: Three, host: HTMLElement, c: ComponentDef) {
  const r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  r.setPixelRatio(Math.min(2, devicePixelRatio || 1));
  r.outputColorSpace = THREE.SRGBColorSpace;
  host.appendChild(r.domElement);
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xeaf2ff, 0x1a2233, 2.6));
  const sun = new THREE.DirectionalLight(0xffffff, 2.6);
  sun.position.set(3, 6, 4);
  scene.add(sun);
  const cam = new THREE.PerspectiveCamera(35, 1.6, 0.1, 10000);
  const obj = componentModel(THREE, c);
  const bounds = new THREE.Box3().setFromObject(obj), size = bounds.getSize(new THREE.Vector3()).length();
  obj.position.sub(bounds.getCenter(new THREE.Vector3()));
  scene.add(obj);
  let orbit: Orbit = [0.6, 1.0], zoom = 1, auto = true, alive = true;
  let drag: { x: number; y: number; orbit: Orbit } | null = null;
  const cube = viewCube(host, (o) => { auto = false; animateOrbit(orbit, o, (x) => { orbit = x; }); }, () => orbit);
  const draw = () => {
    if (!alive || !host.isConnected) { alive = false; r.dispose(); return; }
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h || document.hidden || host.getClientRects().length === 0) { requestAnimationFrame(draw); return; }
    if (r.domElement.width !== Math.round(w * r.getPixelRatio()) || r.domElement.height !== Math.round(h * r.getPixelRatio())) { r.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); }
    if (auto && !matchMedia("(prefers-reduced-motion: reduce)").matches) orbit = [orbit[0] + 0.008, orbit[1]];
    const [th, ph] = orbit, radius = orbitFitDistance(size / 2, cam.fov, cam.aspect) * zoom;
    cam.position.set(radius * Math.sin(ph) * Math.sin(th), radius * Math.cos(ph), radius * Math.sin(ph) * Math.cos(th));
    cam.up.set(0, 1, 0);
    if (ph < 0.1 || ph > Math.PI - 0.1) cam.up.set(0, 0, ph < 0.1 ? -1 : 1);
    cam.lookAt(0, 0, 0);
    cube.update(orbit);
    r.render(scene, cam);
    requestAnimationFrame(draw);
  };
  r.domElement.addEventListener("pointerdown", (e) => { auto = false; drag = { x: e.clientX, y: e.clientY, orbit }; r.domElement.setPointerCapture(e.pointerId); });
  r.domElement.addEventListener("pointermove", (e) => { if (drag) orbit = [drag.orbit[0] - (e.clientX - drag.x) * 0.01, Math.min(Math.PI - 0.1, Math.max(0.1, drag.orbit[1] - (e.clientY - drag.y) * 0.01))]; });
  r.domElement.addEventListener("pointerup", () => { drag = null; });
  r.domElement.addEventListener("wheel", (e) => { e.preventDefault(); zoom = Math.min(4, Math.max(.35, zoom * (e.deltaY > 0 ? 1.1 : 0.9))); }, { passive: false });
  requestAnimationFrame(draw);
  return { close() { alive = false; } };
}
