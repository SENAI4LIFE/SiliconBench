import { t } from "./i18n.ts";

export type Orbit = [theta: number, phi: number];

const FACES: [string, string, number, number][] = [
  ["front", "Front", 0, Math.PI / 2 - 0.001], ["back", "Back", Math.PI, Math.PI / 2 - 0.001], ["right", "Right", Math.PI / 2, Math.PI / 2 - 0.001],
  ["left", "Left", -Math.PI / 2, Math.PI / 2 - 0.001], ["top", "Top", 0, 0.08], ["bottom", "Bottom", 0, Math.PI - 0.08]
];
export const ISO: Orbit = [Math.PI / 4, 0.96];

export function animateOrbit(from: Orbit, to: Orbit, apply: (o: Orbit) => void) {
  const [t0, f0] = from, start = performance.now();
  const dt = Math.atan2(Math.sin(to[0] - t0), Math.cos(to[0] - t0));
  const step = (now: number) => {
    const k = Math.min(1, (now - start) / 350), e = 1 - Math.pow(1 - k, 3);
    apply([t0 + dt * e, f0 + (to[1] - f0) * e]);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

export function viewCube(host: HTMLElement, choose: (o: Orbit) => void, current: () => Orbit) {
  const el = document.createElement("div");
  el.className = "sb-cube";
  el.innerHTML = `<div class="sb-cube-inner">${FACES.map(([id, name]) => `<button class="sb-cube-face ${id}" data-face="${id}" title="${t(name)}">${t(name)}</button>`).join("")}</div>
    <svg class="sb-cube-axes" viewBox="-42 -42 84 84"><line data-axis="x" stroke="#e5484d"/><line data-axis="y" stroke="#30a46c"/><line data-axis="z" stroke="#3e63dd"/><text data-axis="x" fill="#e5484d">X</text><text data-axis="y" fill="#30a46c">Y</text><text data-axis="z" fill="#3e63dd">Z</text></svg>
    <button class="sb-btn sb-cube-iso" data-iso title="${t("Iso")}">ISO</button>`;
  host.appendChild(el);
  const inner = el.firstElementChild as HTMLElement;
  el.addEventListener("pointerdown", (e) => e.stopPropagation());
  el.querySelectorAll<HTMLElement>("[data-face]").forEach((b) => b.addEventListener("click", () => { const f = FACES.find((x) => x[0] === b.dataset.face)!; choose([f[2], f[3]]); }));
  el.querySelector<HTMLElement>("[data-iso]")!.addEventListener("click", () => choose(ISO));
  const axes = [...el.querySelectorAll<SVGElement>("[data-axis]")];
  return {
    update([theta, phi]: Orbit) {
      inner.style.transform = `rotateX(${phi - Math.PI / 2}rad) rotateY(${-theta}rad)`;
      const project = (x: number, y: number, z: number) => {
        const ct = Math.cos(theta), st = Math.sin(theta), cp = Math.cos(phi), sp = Math.sin(phi);
        const xr = x * ct - z * st, zr = x * st + z * ct;
        return [xr * 30, -(y * sp - zr * cp) * 30] as const;
      };
      const ends = { x: project(1, 0, 0), y: project(0, 1, 0), z: project(0, 0, 1) };
      for (const a of axes) {
        const [x, y] = ends[a.dataset.axis as "x" | "y" | "z"];
        if (a.tagName === "line") { a.setAttribute("x1", "0"); a.setAttribute("y1", "0"); a.setAttribute("x2", String(x * 0.9)); a.setAttribute("y2", String(y * 0.9)); }
        else { a.setAttribute("x", String(x * 1.15 - 3)); a.setAttribute("y", String(y * 1.15 + 3)); }
      }
    },
    current
  };
}
