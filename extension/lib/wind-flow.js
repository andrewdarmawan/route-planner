// The wind drawn as it moves, in the way of windy.com: a wash of colour for
// how strong it is, and streaks that flow with it. Both are drawn on two
// canvases over the map, not in the map: the map gives where each spot is on
// the screen, and the wind there comes from the forecast.
//
// While the map moves the canvases are hidden, and once it stops they are
// drawn again for the new view, as on Windy. The streaks wait for the map,
// so nothing is worked out for each frame of a pan.
//
// The view and the wind are given, so the same code serves the viewer's
// MapLibre map and Strava's map (where the content script only hears where
// the map is; see cameraView).

import { windColor } from '../viewer/wind.js';

/** Screen pixels between the points where the wind is looked up. */
const CELL = 10;
/** How far a streak moves each frame, in CSS pixels: a little even in a light air, so it reads as a streak, then more for each metre a second. */
const PIXELS_BASE = 0.35;
const PIXELS_PER_MS = 0.13;
/** About one streak for this many square CSS pixels of map. */
const AREA_PER_STREAK = 1000;
const MAX_STREAKS = 4500;
/** How long a streak lives, in frames, before it starts again somewhere else. */
const MIN_AGE = 40;
const MAX_AGE = 110;
/** How much of the trail is left after each frame: lower is shorter. */
const FADE = 0.955;
/** Below this, in m/s, the air is still enough that no streak is drawn. */
const STILL = 0.3;

const TILE_SIZE = 512;
const RADIANS = Math.PI / 180;

/**
 * Where a spot is on the screen of a flat (Web Mercator) map, from where the
 * map is: for Strava's map, which the content script cannot ask itself.
 * Pitch is not allowed for: callers leave the flow off when the map is tilted.
 *
 * @param {{lng: number, lat: number, zoom: number, bearing?: number, width: number, height: number}} camera
 * @returns {{width: number, height: number, project: (lng: number, lat: number) => [number, number], unproject: (x: number, y: number) => [number, number]}}
 */
export function cameraView({ lng, lat, zoom, bearing = 0, width, height }) {
  const world = TILE_SIZE * 2 ** zoom;
  const mx = (lon) => ((lon + 180) / 360) * world;
  const my = (la) => ((1 - Math.log(Math.tan(Math.PI / 4 + (la * RADIANS) / 2)) / Math.PI) / 2) * world;
  const cx = mx(lng);
  const cy = my(lat);
  const cos = Math.cos(bearing * RADIANS);
  const sin = Math.sin(bearing * RADIANS);
  return {
    width,
    height,
    project(lon, la) {
      const dx = mx(lon) - cx;
      const dy = my(la) - cy;
      return [width / 2 + dx * cos + dy * sin, height / 2 - dx * sin + dy * cos];
    },
    unproject(x, y) {
      const sx = x - width / 2;
      const sy = y - height / 2;
      const wx = cx + sx * cos - sy * sin;
      const wy = cy + sx * sin + sy * cos;
      const lon = (wx / world) * 360 - 180;
      const la = (2 * Math.atan(Math.exp(Math.PI * (1 - (2 * wy) / world))) - Math.PI / 2) / RADIANS;
      return [lon, la];
    },
  };
}

/**
 * The wind looked up on a grid of screen points: which way and how fast a
 * streak moves there, in CSS pixels a frame, and its speed in m/s.
 *
 * @param {ReturnType<typeof cameraView>} view
 * @param {(lat: number, lon: number) => {u: number, v: number, speed: number}|null} windAt east and north in m/s
 */
export function screenField(view, windAt) {
  const cols = Math.ceil(view.width / CELL) + 1;
  const rows = Math.ceil(view.height / CELL) + 1;
  const dx = new Float32Array(cols * rows);
  const dy = new Float32Array(cols * rows);
  const speed = new Float32Array(cols * rows).fill(NaN);
  let any = false;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = c * CELL;
      const y = r * CELL;
      const [lon, lat] = view.unproject(x, y);
      const wind = Number.isFinite(lat) && Number.isFinite(lon) ? windAt(lat, lon) : null;
      if (!wind) continue;
      const k = r * cols + c;
      speed[k] = wind.speed;
      any = true;
      if (!(wind.speed > 0)) continue;
      // A small step along the wind, projected, gives its way on the screen
      // whatever the map's bearing; then scaled to the speed.
      const step = 0.01;
      const [x2, y2] = view.project(lon + (step * wind.u) / wind.speed / Math.max(Math.cos(lat * RADIANS), 0.01), lat + (step * wind.v) / wind.speed);
      const len = Math.hypot(x2 - x, y2 - y);
      if (!(len > 0)) continue;
      const pace = PIXELS_BASE + wind.speed * PIXELS_PER_MS;
      dx[k] = ((x2 - x) / len) * pace;
      dy[k] = ((y2 - y) / len) * pace;
    }
  }
  return { cols, rows, cell: CELL, dx, dy, speed, any };
}

/** The field between its points; null outside it or where there is no forecast. */
function fieldAt(field, x, y) {
  const fx = x / field.cell;
  const fy = y / field.cell;
  const c = Math.floor(fx);
  const r = Math.floor(fy);
  if (c < 0 || r < 0 || c >= field.cols - 1 || r >= field.rows - 1) return null;
  const k = r * field.cols + c;
  const ks = [k, k + 1, k + field.cols, k + field.cols + 1];
  for (const i of ks) if (Number.isNaN(field.speed[i])) return null;
  const tx = fx - c;
  const ty = fy - r;
  const mix = (a) => (a[ks[0]] * (1 - tx) + a[ks[1]] * tx) * (1 - ty) + (a[ks[2]] * (1 - tx) + a[ks[3]] * tx) * ty;
  return { dx: mix(field.dx), dy: mix(field.dy), speed: mix(field.speed) };
}

/**
 * The two canvases over a map, and the streaks' animation.
 *
 * @param {HTMLElement} parent the map's container: the canvases fill it
 * @param {{before?: Element|null}} [options] put the canvases before this child (the map's controls), so those stay on top
 */
export function createWindFlow(parent, { before = null } = {}) {
  const make = (name) => {
    const canvas = document.createElement('canvas');
    canvas.className = `route-planner-wind-${name}`;
    Object.assign(canvas.style, {
      position: 'absolute',
      left: '0',
      top: '0',
      pointerEvents: 'none',
      opacity: '0',
    });
    canvas.setAttribute('aria-hidden', 'true');
    return canvas;
  };
  const wash = make('wash');
  const trails = make('streaks');
  const still = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  let field = null;
  let frame = 0;
  let width = 0;
  let height = 0;
  let ratio = 1;
  let xs = new Float32Array(0);
  let ys = new Float32Array(0);
  let ages = new Uint16Array(0);
  let shown = false;

  function attach() {
    if (wash.parentNode === parent) return;
    parent.insertBefore(wash, before && before.parentNode === parent ? before : null);
    parent.insertBefore(trails, wash.nextSibling);
  }

  function size(view) {
    ratio = Math.min(globalThis.devicePixelRatio || 1, 2);
    width = view.width;
    height = view.height;
    for (const canvas of [wash, trails]) {
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }
  }

  function drawWash() {
    const ctx = wash.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, wash.width, wash.height);
    const small = document.createElement('canvas');
    small.width = field.cols;
    small.height = field.rows;
    const sctx = small.getContext('2d');
    const image = sctx.createImageData(field.cols, field.rows);
    for (let k = 0; k < field.speed.length; k++) {
      const s = field.speed[k];
      if (Number.isNaN(s)) continue;
      const [r, g, b, a] = windColor(s);
      image.data.set([r, g, b, Math.round(a * 255)], k * 4);
    }
    sctx.putImageData(image, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    // Each grid point is the middle of its pixel in the small picture.
    const scale = field.cell * ratio;
    ctx.drawImage(small, -scale / 2, -scale / 2, field.cols * scale, field.rows * scale);
  }

  function place(i) {
    // A few tries at a spot with wind; else it waits a frame.
    for (let t = 0; t < 4; t++) {
      const x = Math.random() * width;
      const y = Math.random() * height;
      const at = fieldAt(field, x, y);
      if (at && at.speed >= STILL) {
        xs[i] = x;
        ys[i] = y;
        ages[i] = MIN_AGE + Math.floor(Math.random() * (MAX_AGE - MIN_AGE));
        return;
      }
    }
    ages[i] = 0;
  }

  function seed() {
    const count = Math.min(MAX_STREAKS, Math.round((width * height) / AREA_PER_STREAK));
    xs = new Float32Array(count);
    ys = new Float32Array(count);
    ages = new Uint16Array(count);
    for (let i = 0; i < count; i++) {
      place(i);
      // Start part-way through their lives, so they do not all end at once.
      ages[i] = Math.floor(Math.random() * ages[i]);
    }
  }

  // Each step: the old trails fade a little, then every streak moves on and
  // draws the bit it moved, a dark edge under a white line, as on Windy.
  function step(ctx) {
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = `rgba(0,0,0,${FADE})`;
    ctx.fillRect(0, 0, width, height);
    ctx.globalCompositeOperation = 'source-over';
    const path = new Path2D();
    for (let i = 0; i < xs.length; i++) {
      if (ages[i] === 0) {
        place(i);
        continue;
      }
      const at = fieldAt(field, xs[i], ys[i]);
      if (!at || at.speed < STILL) {
        ages[i] = 0;
        continue;
      }
      const x2 = xs[i] + at.dx;
      const y2 = ys[i] + at.dy;
      path.moveTo(xs[i], ys[i]);
      path.lineTo(x2, y2);
      xs[i] = x2;
      ys[i] = y2;
      ages[i]--;
    }
    ctx.strokeStyle = 'rgba(20,24,28,0.4)';
    ctx.lineWidth = 3;
    ctx.stroke(path);
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.lineWidth = 1.6;
    ctx.stroke(path);
  }

  function animate() {
    frame = 0;
    if (!shown || !field) return;
    step(trails.getContext('2d'));
    frame = requestAnimationFrame(animate);
  }

  function stopAnimation() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  }

  return {
    /**
     * Draw the wind for a view, and set the streaks going.
     * @param {ReturnType<typeof cameraView>} view
     * @param {(lat: number, lon: number) => {u: number, v: number, speed: number}|null} windAt
     */
    draw(view, windAt) {
      stopAnimation();
      attach();
      size(view);
      field = screenField(view, windAt);
      shown = field.any;
      if (!shown) {
        wash.style.opacity = '0';
        trails.style.opacity = '0';
        return;
      }
      drawWash();
      const ctx = trails.getContext('2d');
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.lineCap = 'round';
      ctx.clearRect(0, 0, width, height);
      seed();
      wash.style.transition = trails.style.transition = 'opacity 0.3s';
      wash.style.opacity = '1';
      trails.style.opacity = '1';
      if (still) {
        // No motion wanted: the streaks drawn once, with their trails.
        for (let i = 0; i < 30; i++) step(ctx);
        return;
      }
      frame = requestAnimationFrame(animate);
    },

    /** While the map moves: hidden, as the picture no longer fits. */
    hide() {
      stopAnimation();
      // At once: the picture no longer fits the map.
      wash.style.transition = trails.style.transition = 'none';
      wash.style.opacity = '0';
      trails.style.opacity = '0';
    },

    /** Switched off: hidden and taken off the page. */
    remove() {
      stopAnimation();
      shown = false;
      field = null;
      wash.remove();
      trails.remove();
    },

    /** Whether the canvases are in this element (a new map may have taken the old one's place). */
    isIn: (element) => wash.parentNode === element || !wash.parentNode,

    /** How many streaks there are, for the tests. */
    get streaks() {
      return shown ? xs.length : 0;
    },
  };
}
