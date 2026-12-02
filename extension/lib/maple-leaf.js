// A maple leaf, the mark of an autumn colour report on the map and in the
// legends. One outline, as an SVG path in a 24 by 24 box, serves both: the
// legends draw it as SVG, the maps as a picture made with a canvas.

/** The width and height of the box the outline is drawn in. */
export const LEAF_BOX = 24;

/**
 * The outline: seven pointed lobes like a Japanese maple's (イロハモミジ),
 * the middle one longest, the lowest pair short and pointing down, and a
 * short stalk. Worked out once from the angles and lengths below.
 */
export const MAPLE_LEAF_PATH = (() => {
  const cx = 12;
  const cy = 11.8;
  const reach = 10.6;
  // Clockwise from straight up, in degrees, with each lobe's length.
  const lobes = [
    [-138, 0.52],
    [-94, 0.8],
    [-47, 0.95],
    [0, 1],
    [47, 0.95],
    [94, 0.8],
    [138, 0.52],
  ];
  const at = (degrees, length) => {
    const radians = (degrees * Math.PI) / 180;
    return [cx + Math.sin(radians) * reach * length, cy - Math.cos(radians) * reach * length];
  };
  const points = [];
  // The stalk, from its foot up to where the leaf starts on its left.
  points.push([cx + 0.6, cy + 3], [cx + 1.3, cy + reach * 0.92], [cx + 0.3, cy + reach * 0.95], [cx - 0.6, cy + 3]);
  lobes.forEach(([angle, length], index) => {
    // The notch before the lobe, then its two shoulders either side of the point.
    const before = index ? (lobes[index - 1][0] + angle) / 2 : angle - 20;
    points.push(at(before, index ? 0.36 : 0.3));
    const spread = 17 + (1 - length) * 8;
    points.push(at(angle - spread, length * 0.6), at(angle - spread * 0.4, length * 0.84), at(angle, length));
    points.push(at(angle + spread * 0.4, length * 0.84), at(angle + spread, length * 0.6));
  });
  points.push(at(160, 0.3));
  return `M${points.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join('L')}Z`;
})();

/** The colour of a leaf's edge, so that leaves of every colour show on light and dark maps. */
export const LEAF_EDGE = '#3b2a1e';

/**
 * A leaf as an SVG element, for a legend.
 * @param {string} color
 * @param {number} [size] in CSS pixels
 */
export function mapleLeafIcon(color, size = 16) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${LEAF_BOX} ${LEAF_BOX}`);
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('maple-leaf');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', MAPLE_LEAF_PATH);
  path.setAttribute('fill', color);
  path.setAttribute('stroke', LEAF_EDGE);
  path.setAttribute('stroke-width', '1.1');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

/**
 * A leaf as a picture for a map: a white edge outside a thin dark one, so
 * that it stands out on the aerial photo, Strava's map and the route alike.
 * @param {string} color
 * @param {{size?: number, ratio?: number}} [options] `size` in CSS pixels; `ratio` pixels to a CSS pixel
 * @returns {{image: ImageData, ratio: number}}
 */
export function drawMapleLeaf(color, { size = 26, ratio = 2 } = {}) {
  const pixels = Math.round(size * ratio);
  const canvas = document.createElement('canvas');
  canvas.width = pixels;
  canvas.height = pixels;
  const ctx = canvas.getContext('2d');
  // The outline is drawn a little inside the picture, leaving room for the white edge.
  const margin = 2.2;
  const scale = pixels / (LEAF_BOX + margin * 2);
  ctx.setTransform(scale, 0, 0, scale, margin * scale, margin * scale);
  const leaf = new Path2D(MAPLE_LEAF_PATH);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3.6;
  ctx.stroke(leaf);
  ctx.fillStyle = color;
  ctx.fill(leaf);
  ctx.strokeStyle = LEAF_EDGE;
  ctx.lineWidth = 0.8;
  ctx.stroke(leaf);
  return { image: ctx.getImageData(0, 0, pixels, pixels), ratio };
}
