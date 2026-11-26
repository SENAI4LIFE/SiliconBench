export interface Frame { width: number; height: number }
export interface Camera { x: number; y: number; k: number }
export type Bounds = [left: number, top: number, right: number, bottom: number];

export function fitCamera([left, top, right, bottom]: Bounds, { width, height }: Frame, padding = 16, max = 6): Camera {
  const k = Math.min(Math.max(1, width - 2 * padding) / Math.max(1, right - left),
    Math.max(1, height - 2 * padding) / Math.max(1, bottom - top), max);
  return { k, x: (width - (left + right) * k) / 2, y: (height - (top + bottom) * k) / 2 };
}

export function recenterCamera(camera: Camera, previous: Frame, next: Frame): Camera {
  return { ...camera, x: camera.x + (next.width - previous.width) / 2, y: camera.y + (next.height - previous.height) / 2 };
}

export function zoomScale(current: number, factor: number, fitted: number, max = 8): number {
  return Math.max(Math.min(current, fitted / 4), Math.min(max, current * factor));
}

export function tooltipOffset(pointer: number, size: number, frame: number, gap = 12): number {
  const start = pointer + gap + size <= frame - 4 ? pointer + gap : pointer - gap - size;
  return Math.max(4, Math.min(frame - size - 4, start));
}

export function orbitFitDistance(radius: number, verticalFov: number, aspect: number): number {
  const halfVertical = verticalFov * Math.PI / 360;
  const halfHorizontal = Math.atan(Math.tan(halfVertical) * aspect);
  return radius / Math.sin(Math.min(halfHorizontal, halfVertical)) * 1.08;
}

export function navigationKey(event: KeyboardEvent): string | undefined {
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey && event.key !== "+") return;
  return event.key === "=" ? "+" : event.key;
}

export type FramedCamera = Camera & { frame?: Frame };

export function adaptedScale(camera: FramedCamera, frame: Frame): number {
  const source = camera.frame;
  if (!source || !Number.isFinite(source.width) || !Number.isFinite(source.height) ||
      source.width < 1 || source.height < 1 || !frame.width || !frame.height) return camera.k;
  return camera.k * Math.min(frame.width / source.width, frame.height / source.height);
}

export function cameraState(value: unknown, max = 5000): value is Camera {
  if (!value || typeof value !== "object") return false;
  const { x, y, k } = value as Camera;
  return [x, y, k].every(Number.isFinite) && Math.abs(x) <= 1e7 && Math.abs(y) <= 1e7 && k >= 1e-6 && k <= max;
}
