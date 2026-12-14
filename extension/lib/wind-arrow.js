// The wind layer's arrow: a picture for the maps, and the same arrow as SVG
// for the legends. It points up, so a map turns it to where the wind blows.

import { WIND_BANDS } from '../viewer/wind.js';

/** The arrow in a 24 by 24 box, pointing up: a head and a shaft. */
export const WIND_ARROW_PATH = 'M12 2 L19 11 L14.2 11 L14.2 22 L9.8 22 L9.8 11 L5 11 Z';

/** The colour of the arrow's edge, so it shows on light and dark maps alike. */
const EDGE = '#1d1f21';

/**
 * The arrow as a picture for a map, with a white halo outside a thin dark edge.
 * @param {string} color
 * @param {{size?: number, ratio?: number}} [options] `size` in CSS pixels; `ratio` pixels to a CSS pixel
 * @returns {{image: ImageData, ratio: number}}
 */
export function drawWindArrow(color, { size = 26, ratio = 2 } = {}) {
  const pixels = Math.round(size * ratio);
  const canvas = document.createElement('canvas');
  canvas.width = pixels;
  canvas.height = pixels;
  const ctx = canvas.getContext('2d');
  const margin = 2;
  const scale = pixels / (24 + margin * 2);
  ctx.setTransform(scale, 0, 0, scale, margin * scale, margin * scale);
  const arrow = new Path2D(WIND_ARROW_PATH);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(255,255,255,0.95)';
  ctx.lineWidth = 3.2;
  ctx.stroke(arrow);
  ctx.fillStyle = color;
  ctx.fill(arrow);
  ctx.strokeStyle = EDGE;
  ctx.lineWidth = 0.7;
  ctx.stroke(arrow);
  return { image: ctx.getImageData(0, 0, pixels, pixels), ratio };
}

/** One picture for each speed band, named as the arrows layer asks for them. */
export const windArrowPictures = () => WIND_BANDS.map((band, i) => ({ name: `wind-arrow-${i}`, ...drawWindArrow(band.color) }));

/**
 * The arrow as an SVG element, for a legend.
 * @param {string} color
 * @param {number} [size] in CSS pixels
 * @param {number} [rotate] degrees clockwise
 */
export function windArrowIcon(color, size = 16, rotate = 45) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('wind-arrow');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', WIND_ARROW_PATH);
  path.setAttribute('fill', color);
  path.setAttribute('stroke', EDGE);
  path.setAttribute('stroke-width', '1');
  path.setAttribute('stroke-linejoin', 'round');
  path.setAttribute('transform', `rotate(${rotate} 12 12)`);
  svg.append(path);
  return svg;
}
