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
  const bar = (axis: string) => `<div class="sb-cube-axis ${axis}"><i></i><i></i></div>`;
  el.innerHTML = `<div class="sb-cube-inner">${FACES.map(([id, name]) => `<button class="sb-cube-face ${id}" data-face="${id}" title="${t(name)}">${t(name)}</button>`).join("")}${bar("x")}${bar("y")}${bar("z")}</div>
    <svg class="sb-cube-axes"><text data-axis="x" fill="#e5484d">X</text><text data-axis="y" fill="#30a46c">Y</text><text data-axis="z" fill="#3e63dd">Z</text></svg>
    <button class="sb-btn sb-cube-iso" data-iso title="${t("Iso")}">ISO</button>`;
  host.appendChild(el);
  const inner = el.firstElementChild as HTMLElement;
  el.addEventListener("pointerdown", (e) => e.stopPropagation());
  el.querySelectorAll<HTMLElement>("[data-face]").forEach((b) => b.addEventListener("click", () => { const f = FACES.find((x) => x[0] === b.dataset.face)!; choose([f[2], f[3]]); }));
  el.querySelector<HTMLElement>("[data-iso]")!.addEventListener("click", () => choose(ISO));
  const svg = el.querySelector<SVGSVGElement>(".sb-cube-axes")!, labels = [...svg.querySelectorAll<SVGTextElement>("[data-axis]")];
  return {
    update([theta, phi]: Orbit) {
      inner.style.transform = `rotateX(${phi - Math.PI / 2}rad) rotateY(${-theta}rad)`;
      const size = el.clientWidth, half = inner.clientWidth / 2, d = parseFloat(getComputedStyle(el).perspective) || 280;
      svg.setAttribute("viewBox", `${-size / 2} ${-size / 2} ${size} ${size}`);
      const ax = phi - Math.PI / 2, ay = -theta;
      const project = (x: number, y: number, z: number) => {
        const x1 = x * Math.cos(ay) + z * Math.sin(ay), z1 = -x * Math.sin(ay) + z * Math.cos(ay), y1 = -y;
        const y2 = y1 * Math.cos(ax) - z1 * Math.sin(ax), z2 = y1 * Math.sin(ax) + z1 * Math.cos(ax), k = half * d / (d - half * z2);
        return [x1 * k, y2 * k] as const;
      };
      const front = project(-1, -1, 1), axes = { x: [front, project(1.5, -1, 1)], y: [front, project(-1, 1.5, 1)], z: [project(-1, -1, -1), project(-1, -1, 1.5)] };
      for (const a of labels) {
        const [[ox, oy], [x, y]] = axes[a.dataset.axis as "x" | "y" | "z"], len = Math.hypot(x - ox, y - oy) || 1;
        a.setAttribute("x", String(x + (x - ox) / len * 7 - 3)); a.setAttribute("y", String(y + (y - oy) / len * 7 + 3));
      }
    },
    current
  };
}
