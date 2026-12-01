// Elevation profile drawn on a canvas: distance along the bottom, height up
// the side, with a cursor that follows the pointer.

import { indexAtDistance } from './gpx.js';

const MARGIN = { top: 6, right: 10, bottom: 20, left: 46 };

/** A "nice" tick step (1, 2 or 5 times a power of ten) for about `count` ticks. */
export function niceStep(range, count) {
  if (!(range > 0)) return 1;
  const raw = range / count;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / pow;
  const nice = unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10;
  return nice * pow;
}

export class ElevationProfile {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{onHover: (index: number|null) => void}} options
   */
  constructor(canvas, { onHover }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onHover = onHover;
    this.points = null;
    this.cursor = null;

    canvas.addEventListener('pointermove', (e) => this.#pointer(e));
    canvas.addEventListener('pointerdown', (e) => this.#pointer(e));
    canvas.addEventListener('pointerleave', () => this.onHover(null));

    new ResizeObserver(() => this.draw()).observe(canvas);
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.draw());
  }

  setData(points) {
    this.points = points;
    this.cursor = null;
    if (points) {
      let min = Infinity;
      let max = -Infinity;
      for (const p of points) {
        if (p.ele < min) min = p.ele;
        if (p.ele > max) max = p.ele;
      }
      // Keep a flat ride from looking like a wall: show at least 100 m of range.
      const pad = Math.max((max - min) * 0.08, (100 - (max - min)) / 2, 5);
      this.eleMin = min - pad;
      this.eleMax = max + pad;
      this.total = points[points.length - 1].d;
    }
    this.draw();
  }

  setCursor(index) {
    if (this.cursor === index) return;
    this.cursor = index;
    this.draw();
  }

  #plot() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    return {
      w,
      h,
      x0: MARGIN.left,
      x1: w - MARGIN.right,
      y0: MARGIN.top,
      y1: h - MARGIN.bottom,
    };
  }

  #pointer(e) {
    if (!this.points || !(this.total > 0)) return;
    const rect = this.canvas.getBoundingClientRect();
    const { x0, x1 } = this.#plot();
    const t = Math.min(1, Math.max(0, (e.clientX - rect.left - x0) / (x1 - x0)));
    this.onHover(indexAtDistance(this.points, t * this.total));
  }

  draw() {
    const { ctx, canvas, points } = this;
    const { w, h, x0, x1, y0, y1 } = this.#plot();
    if (w === 0 || h === 0) return;

    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!points || !(this.total > 0)) return;

    const css = getComputedStyle(document.documentElement);
    const colour = (name) => css.getPropertyValue(name).trim();
    const x = (d) => x0 + (d / this.total) * (x1 - x0);
    const y = (ele) => y1 - ((ele - this.eleMin) / (this.eleMax - this.eleMin)) * (y1 - y0);

    ctx.font = '11px system-ui, sans-serif';
    ctx.lineWidth = 1;

    // Height grid lines and labels.
    const eleStep = niceStep(this.eleMax - this.eleMin, 4);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let e = Math.ceil(this.eleMin / eleStep) * eleStep; e <= this.eleMax; e += eleStep) {
      const py = Math.round(y(e)) + 0.5;
      ctx.strokeStyle = colour('--grid');
      ctx.beginPath();
      ctx.moveTo(x0, py);
      ctx.lineTo(x1, py);
      ctx.stroke();
      ctx.fillStyle = colour('--muted');
      ctx.fillText(`${Math.round(e)} m`, x0 - 6, py);
    }

    // Distance labels.
    const km = this.total / 1000;
    const kmStep = niceStep(km, Math.max(2, Math.floor((x1 - x0) / 90)));
    ctx.textBaseline = 'top';
    for (let k = 0; k <= km + 1e-9; k += kmStep) {
      const px = x(k * 1000);
      ctx.textAlign = px < x0 + 14 ? 'left' : px > x1 - 14 ? 'right' : 'center';
      ctx.fillStyle = colour('--muted');
      const label = Number.isInteger(kmStep) ? `${Math.round(k)}` : k.toFixed(1);
      ctx.fillText(k === 0 ? '0 km' : label, px, y1 + 5);
    }

    // The profile itself, one filled shape per separate line.
    ctx.lineJoin = 'round';
    let start = 0;
    for (let i = 1; i <= points.length; i++) {
      if (i < points.length && points[i].line === points[start].line) continue;
      ctx.beginPath();
      ctx.moveTo(x(points[start].d), y(points[start].ele));
      for (let j = start + 1; j < i; j++) ctx.lineTo(x(points[j].d), y(points[j].ele));
      ctx.strokeStyle = colour('--profile-line');
      ctx.lineWidth = 1.75;
      ctx.stroke();
      ctx.lineTo(x(points[i - 1].d), y1);
      ctx.lineTo(x(points[start].d), y1);
      ctx.closePath();
      ctx.fillStyle = colour('--profile-fill');
      ctx.fill();
      start = i;
    }

    // Cursor.
    if (this.cursor !== null && points[this.cursor]) {
      const p = points[this.cursor];
      const px = Math.round(x(p.d)) + 0.5;
      ctx.strokeStyle = colour('--text');
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px, y0);
      ctx.lineTo(px, y1);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(px, y(p.ele), 4, 0, Math.PI * 2);
      ctx.fillStyle = colour('--profile-line');
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }
}
