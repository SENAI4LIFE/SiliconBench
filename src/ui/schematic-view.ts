import { adaptedScale, cameraState, navigationKey, type FramedCamera } from "./camera.ts";
import { CIRCUIT_GRID } from "../circuit/model.ts";
import { $, esc } from "./dom.ts";
import { t } from "./i18n.ts";
import { icon } from "./icons.ts";

export class SchematicView {
  private readonly canvas: HTMLElement;
  private readonly layer: HTMLElement;
  private readonly observer: ResizeObserver;
  private camera = { x: 0, y: 0, scale: 1 };
  private frame = { width: 0, height: 0 };
  private paper = { width: 0, height: 0 };
  private automatic = true;
  private savedCamera?: FramedCamera;

  constructor(root: HTMLElement) {
    const button = (action: string, label: string, glyph: string) =>
      `<button class="sb-btn sb-icon-only" data-sch="${action}" title="${esc(t(label))}" aria-label="${esc(t(label))}">${icon(glyph)}</button>`;
    root.innerHTML = `<div class="cv-bar">${button("out", "Zoom out", "minus")}${button("in", "Zoom in", "plus")}${button("fit", "Fit to view", "maximize")}</div>
      <div class="sb-schematic-canvas" tabindex="0" role="region" aria-label="${esc(t("Schematic canvas"))}"><div class="sb-schematic-layer"></div></div>`;
    this.canvas = $(root, ".sb-schematic-canvas");
    this.layer = $(root, ".sb-schematic-layer");
    $(root, "[data-sch=in]").onclick = () => this.zoom(1.25);
    $(root, "[data-sch=out]").onclick = () => this.zoom(.8);
    $(root, "[data-sch=fit]").onclick = () => this.fit();
    this.canvas.addEventListener("wheel", event => {
      event.preventDefault();
      const box = this.canvas.getBoundingClientRect();
      this.zoom(Math.exp(-event.deltaY * .0015), event.clientX - box.left, event.clientY - box.top);
    }, { passive: false });
    this.canvas.addEventListener("keydown", event => {
      const key = navigationKey(event);
      if (!key) return;
      const deltas: Record<string, [number, number]> = { ArrowLeft: [32, 0], ArrowRight: [-32, 0], ArrowUp: [0, 32], ArrowDown: [0, -32] };
      const delta = deltas[key];
      if (delta) this.pan(...delta);
      else if (key === "+") this.zoom(1.25);
      else if (key === "-") this.zoom(.8);
      else if (key === "0") this.fit();
      else return;
      event.preventDefault();
      event.stopPropagation();
    });
    this.bindPan();
    this.observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (!width || !height || width === this.frame.width && height === this.frame.height) return;
      const dx = (width - this.frame.width) / 2, dy = (height - this.frame.height) / 2;
      this.frame = { width, height };
      if (this.savedCamera) {
        const saved = this.savedCamera, scale = Math.min(8, adaptedScale(saved, this.frame));
        this.camera = { scale, x: width / 2 - saved.x * scale, y: height / 2 - saved.y * scale };
        this.savedCamera = undefined;
        this.apply();
      } else if (this.automatic) this.fit(); else this.pan(dx, dy);
    });
    this.observer.observe(this.canvas);
  }

  private bindPan() {
    const pointers = new Map<number, [number, number]>();
    this.canvas.addEventListener("pointerdown", event => {
      if (event.button !== 0 && event.button !== 1 || pointers.size >= 2) return;
      this.canvas.setPointerCapture(event.pointerId);
      pointers.set(event.pointerId, [event.clientX, event.clientY]);
      this.canvas.classList.add("sb-dragging");
    });
    this.canvas.addEventListener("pointermove", event => {
      const before = pointers.get(event.pointerId);
      if (!before) return;
      const after: [number, number] = [event.clientX, event.clientY];
      const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
      pointers.set(event.pointerId, after);
      const dx = after[0] - before[0], dy = after[1] - before[1];
      if (!other) { this.pan(dx, dy); return; }
      const box = this.canvas.getBoundingClientRect();
      const distance = (point: [number, number]) => Math.hypot(point[0] - other[0], point[1] - other[1]);
      this.zoom(distance(after) / Math.max(1, distance(before)), (before[0] + other[0]) / 2 - box.left, (before[1] + other[1]) / 2 - box.top);
      this.pan(dx / 2, dy / 2);
    });
    const release = (event: PointerEvent) => {
      pointers.delete(event.pointerId);
      this.canvas.classList.toggle("sb-dragging", pointers.size > 0);
    };
    for (const event of ["pointerup", "pointercancel", "lostpointercapture"] as const) this.canvas.addEventListener(event, release);
  }

  paint(artwork: string, width: number, height: number) {
    this.paper = { width, height };
    this.layer.innerHTML = artwork;
    if (this.automatic) this.fit();
  }

  private fit() {
    this.automatic = true;
    const { width, height } = this.frame;
    if (!width || !height || !this.paper.width) return;
    const scale = Math.min(width / (this.paper.width + 32), height / (this.paper.height + 32), 3);
    this.camera = { scale, x: (width - this.paper.width * scale) / 2, y: (height - this.paper.height * scale) / 2 };
    this.apply();
  }

  private zoom(factor: number, x = this.frame.width / 2, y = this.frame.height / 2) {
    const { scale, x: left, y: top } = this.camera;
    const min = Math.min(.15, this.frame.width / (this.paper.width + 32), this.frame.height / (this.paper.height + 32));
    const next = Math.max(min, Math.min(8, scale * factor));
    this.automatic = false;
    this.camera = { scale: next, x: x - (x - left) * next / scale, y: y - (y - top) * next / scale };
    this.apply();
  }

  private pan(dx: number, dy: number) {
    this.automatic = false;
    this.camera.x += dx;
    this.camera.y += dy;
    this.apply();
  }

  private apply() {
    const { x, y, scale } = this.camera;
    this.layer.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    this.canvas.style.backgroundPosition = `${x}px ${y}px`;
    this.canvas.style.backgroundSize = `${CIRCUIT_GRID * scale}px ${CIRCUIT_GRID * scale}px`;
    this.canvas.classList.toggle("sb-schematic-grid", CIRCUIT_GRID * scale >= 6);
  }

  navState() {
    if (this.savedCamera) return this.savedCamera;
    if (this.automatic) return null;
    const { width, height } = this.frame, { x, y, scale: k } = this.camera;
    return { x: (width / 2 - x) / k, y: (height / 2 - y) / k, k, frame: this.frame };
  }

  restoreNav(value: unknown) {
    if (!cameraState(value)) return;
    this.automatic = false;
    this.savedCamera = value;
  }

  dispose() { this.observer.disconnect(); }
}
