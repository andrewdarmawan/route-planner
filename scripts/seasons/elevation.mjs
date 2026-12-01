// Heights for the spots, from the elevation tiles of the Geospatial
// Information Authority of Japan (国土地理院 標高タイル, "dem_png"):
// https://maps.gsi.go.jp/development/demtile.html
//
// Each tile is a PNG picture whose colours hold the height of the ground.
// With x = 65536 × red + 256 × green + blue:
//   x < 2^23   height = x × 0.01 m
//   x = 2^23   no value (sea, or outside Japan)
//   x > 2^23   height = (x − 2^24) × 0.01 m   (below sea level)
//
// A spot's height only moves its dates by two or three days for each 100 m,
// so coarse tiles do: at zoom 11 a pixel is about 60 m across, and all of
// Japan's spots fall in a few hundred tiles.

import { inflateSync } from 'node:zlib';

export const DEM_TILES_URL = 'https://cyberjapandata.gsi.go.jp/xyz/dem_png/{z}/{x}/{y}.png';
export const DEM_ZOOM = 11;
const TILE = 256;

/**
 * Read a PNG into its pixels. Enough of the format for these tiles: 8 bits a
 * channel, not interlaced; grey, RGB, palette, with or without alpha.
 * @param {Uint8Array} bytes
 * @returns {{width: number, height: number, rgb: Uint8Array}} three bytes a pixel
 */
export function decodePng(bytes) {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (data.length < 8 || data.readUInt32BE(0) !== 0x89504e47 || data.readUInt32BE(4) !== 0x0d0a1a0a) throw new Error('Not a PNG');
  let width = 0;
  let height = 0;
  let colourType = -1;
  let palette = null;
  const packed = [];
  for (let at = 8; at + 8 <= data.length; ) {
    const length = data.readUInt32BE(at);
    const type = data.toString('latin1', at + 4, at + 8);
    const body = data.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      colourType = body[9];
      if (body[8] !== 8 || body[12] !== 0) throw new Error('A kind of PNG this cannot read (bit depth or interlacing)');
    } else if (type === 'PLTE') {
      palette = body;
    } else if (type === 'IDAT') {
      packed.push(body);
    } else if (type === 'IEND') {
      break;
    }
    at += 12 + length;
  }
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colourType];
  if (!channels || !width || !height) throw new Error('A kind of PNG this cannot read (colour type)');
  if (colourType === 3 && !palette) throw new Error('A PNG with a palette but no colours');

  const raw = inflateSync(Buffer.concat(packed));
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) throw new Error('A PNG cut short');
  const lines = Buffer.alloc(stride * height);
  // Each line starts with a byte saying how it was written: as it is, or as
  // the difference from the pixel to the left, the line above, or both.
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const from = y * (stride + 1) + 1;
    const to = y * stride;
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? lines[to + i - channels] : 0;
      const up = y > 0 ? lines[to + i - stride] : 0;
      const upLeft = y > 0 && i >= channels ? lines[to + i - stride - channels] : 0;
      let value = raw[from + i];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      } else if (filter !== 0) throw new Error('A PNG line written in an unknown way');
      lines[to + i] = value & 255;
    }
  }

  const rgb = new Uint8Array(width * height * 3);
  for (let p = 0; p < width * height; p++) {
    const at = p * channels;
    if (colourType === 2 || colourType === 6) {
      rgb[p * 3] = lines[at];
      rgb[p * 3 + 1] = lines[at + 1];
      rgb[p * 3 + 2] = lines[at + 2];
    } else if (colourType === 3) {
      const colour = lines[at] * 3;
      rgb[p * 3] = palette[colour];
      rgb[p * 3 + 1] = palette[colour + 1];
      rgb[p * 3 + 2] = palette[colour + 2];
    } else {
      rgb[p * 3] = rgb[p * 3 + 1] = rgb[p * 3 + 2] = lines[at];
    }
  }
  return { width, height, rgb };
}

/** The height a pixel's colour stands for, in metres, or null for no value. */
export function demHeight(red, green, blue) {
  const x = red * 65536 + green * 256 + blue;
  if (x === 8388608) return null;
  return (x < 8388608 ? x : x - 16777216) * 0.01;
}

/** The tile a place falls in at a zoom, and the pixel in it. */
export function tileAt(lon, lat, zoom = DEM_ZOOM) {
  const n = 2 ** zoom;
  const fx = ((lon + 180) / 360) * n;
  const sin = Math.sin((lat * Math.PI) / 180);
  const fy = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n;
  const x = Math.floor(fx);
  const y = Math.floor(fy);
  return { x, y, px: Math.min(TILE - 1, Math.floor((fx - x) * TILE)), py: Math.min(TILE - 1, Math.floor((fy - y) * TILE)) };
}

/**
 * Ask for one tile. Gives its bytes, null where there is no tile (the sea),
 * and throws when the server could not be reached.
 */
export async function fetchDemTile(zoom, x, y) {
  const url = DEM_TILES_URL.replace('{z}', zoom).replace('{x}', x).replace('{y}', y);
  let last = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
    try {
      const response = await fetch(url, { headers: { 'user-agent': 'gpx-viewer-data-build' }, signal: AbortSignal.timeout(20000) });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`${response.status} for ${url}`);
      return new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      last = error;
    }
  }
  throw last;
}

// Two places whose heights are known, to tell a wrong reading from a right
// one before any height is written down: the summit of Mount Fuji (3,776 m;
// a 60 m pixel there averages somewhat lower) and Tokyo Station (about 3 m).
export const DEM_CHECKS = [
  { name: 'the summit of Mount Fuji', lon: 138.7274, lat: 35.3606, from: 3500, to: 3800 },
  { name: 'Tokyo Station', lon: 139.7671, lat: 35.6812, from: -5, to: 30 },
];

/**
 * Look up the height of each place.
 *
 * @param {Array<[number, number]>} places [lon, lat]
 * @param {object} [options]
 * @param {(zoom: number, x: number, y: number) => Promise<Uint8Array|null>} [options.fetchTile]
 * @param {number} [options.zoom]
 * @param {number} [options.atOnce] how many tiles are asked for at a time
 * @returns {Promise<{heights: Array<number|null>, tiles: number, failed: number, checked: boolean, problem: string|null}>}
 *     a height in whole metres for each place, or null. When the two known
 *     places do not read right, `checked` is false and every height is null:
 *     no height is better than a wrong one.
 */
export async function heightsOf(places, { fetchTile = fetchDemTile, zoom = DEM_ZOOM, atOnce = 4 } = {}) {
  const tiles = new Map();
  let failed = 0;
  const load = async (x, y) => {
    try {
      const bytes = await fetchTile(zoom, x, y);
      return bytes ? decodePng(bytes) : null;
    } catch (error) {
      failed += 1;
      if (failed <= 3) console.warn(`An elevation tile could not be read: ${error.message}`);
      return null;
    }
  };
  const heightAt = async (lon, lat) => {
    const { x, y, px, py } = tileAt(lon, lat, zoom);
    const key = `${x}/${y}`;
    if (!tiles.has(key)) tiles.set(key, load(x, y));
    const tile = await tiles.get(key);
    if (!tile || tile.width !== TILE || tile.height !== TILE) return null;
    const at = (py * TILE + px) * 3;
    return demHeight(tile.rgb[at], tile.rgb[at + 1], tile.rgb[at + 2]);
  };

  const none = (problem) => ({ heights: places.map(() => null), tiles: tiles.size, failed, checked: false, problem });
  for (const check of DEM_CHECKS) {
    const height = await heightAt(check.lon, check.lat);
    if (height === null || height < check.from || height > check.to) {
      return none(`${check.name} read as ${height === null ? 'nothing' : `${Math.round(height)} m`}, expected ${check.from} to ${check.to} m`);
    }
  }

  const heights = new Array(places.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < places.length) {
      const index = next++;
      const [lon, lat] = places[index];
      const height = await heightAt(lon, lat);
      heights[index] = height === null ? null : Math.round(height);
    }
  };
  await Promise.all(Array.from({ length: atOnce }, worker));
  return { heights, tiles: tiles.size, failed, checked: true, problem: null };
}
