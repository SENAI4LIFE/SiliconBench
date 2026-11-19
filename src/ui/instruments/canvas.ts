import { plotRange, type SerialPlot } from "./serial.ts";

export const SERIES_COLORS = ["--sb-accent", "--sb-ok", "--sb-danger", "--sb-warn", "--sb-high", "--sb-low", "--sb-text", "--sb-text-3"];

export function drawPlot(canvas: HTMLCanvasElement, plot: SerialPlot) {
  const ctx = canvas.getContext("2d"); if (!ctx) return;
  const style = getComputedStyle(canvas), width = Math.max(160, canvas.clientWidth), height = 150, ratio = window.devicePixelRatio || 1;
  canvas.width = width * ratio; canvas.height = height * ratio; ctx.scale(ratio, ratio);
  const [lo, hi] = plotRange(plot.rows), scale = Math.max(Math.abs(lo), Math.abs(hi), 1);
  const y = (v: number) => 130 - ((v / scale - lo / scale) / (hi / scale - lo / scale)) * 110;
  ctx.fillStyle = style.getPropertyValue("--sb-text-2"); ctx.font = `11px ${style.getPropertyValue("--sb-mono")}`;
  ctx.fillText(hi.toPrecision(4), 4, 12); ctx.fillText(lo.toPrecision(4), 4, 146);
  plot.names.forEach((name, i) => {
    ctx.strokeStyle = style.getPropertyValue(SERIES_COLORS[i]); ctx.lineWidth = 1.8; ctx.beginPath();
    let joined = false;
    plot.rows.forEach((row, j) => {
      const value = row.get(name); if (value === undefined) { joined = false; return; }
      const x = 8 + j / Math.max(1, plot.rows.length - 1) * (width - 16), py = y(value);
      if (joined) ctx.lineTo(x, py); else { ctx.moveTo(x, py); ctx.fillStyle = ctx.strokeStyle; ctx.fillRect(x - 1, py - 1, 2, 2); }
      joined = true;
    });
    ctx.stroke();
  });
}
