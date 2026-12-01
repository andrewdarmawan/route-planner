// Links that open Google Maps at a place, and working out which place a map
// on someone else's page is showing. No page, map or extension code here.
//
// Google does not allow its map to be drawn inside another map, so the
// extension only ever links to it, in Google's documented "Maps URLs" format.
// No key is needed and nothing is sent to Google until a link is followed.
// https://developers.google.com/maps/documentation/urls/get-started#map-action

const wrapLon = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;

/**
 * @param {{lat: number, lon: number, zoom?: number|null}} view `zoom` is
 *     Google's: 0 is the whole world and 21 is a single building
 * @returns {string|null} null when the position is not a place on Earth
 */
export function googleMapsUrl({ lat, lon, zoom = null }) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90) return null;
  const params = new URLSearchParams({
    api: '1',
    map_action: 'map',
    center: `${lat.toFixed(6)},${wrapLon(lon).toFixed(6)}`,
  });
  if (Number.isFinite(zoom)) params.set('zoom', String(Math.min(21, Math.max(0, Math.round(zoom)))));
  return `https://www.google.com/maps/@?${params}`;
}

/**
 * Google's zoom for a zoom of MapLibre or Mapbox GL. Those count from a
 * world that is 512 pixels wide and Google from one that is 256, so the
 * same picture is one level higher at Google.
 */
export const googleZoom = (glZoom) => (Number.isFinite(glZoom) ? glZoom + 1 : null);

/**
 * Read a map position from the end of a page address, as map pages that
 * keep their position there write it: "#12.5/36.01/139.15" (zoom, latitude,
 * longitude), possibly followed by more parts. Strava's map pages write it
 * this way (checked on the live pages, 2026-12-01), a few seconds after
 * they load and again whenever the map moves.
 *
 * Some pages put the longitude before the latitude. Where one of the two
 * numbers cannot be a latitude, as everywhere in Japan, that one is taken as
 * the longitude; otherwise the order above is assumed.
 *
 * @returns {{lat: number, lon: number, zoom: number}|null} `zoom` is the page's own, as written
 */
export function viewFromHash(hash) {
  const m = /^#?(?:map=)?(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)(?:[/&]|$)/.exec(String(hash ?? ''));
  if (!m) return null;
  const [zoom, a, b] = m.slice(1).map(Number);
  if (zoom < 0 || zoom > 24 || Math.abs(a) > 180 || Math.abs(b) > 180) return null;
  const [lat, lon] = Math.abs(a) > 90 ? [b, a] : [a, b];
  if (Math.abs(lat) > 90) return null;
  return { lat, lon, zoom };
}

const TILE = /\/(\d{1,2})\/(\d+)\/(\d+)(?:@\dx)?(?:\.[a-z0-9.]+)?(?:[?#]|$)/i;

/** The z, x and y in a map tile's address, or null. */
export function tileInAddress(url) {
  const m = TILE.exec(String(url ?? ''));
  if (!m) return null;
  const [z, x, y] = m.slice(1).map(Number);
  if (z > 22 || x >= 2 ** z || y >= 2 ** z) return null;
  // Picture tiles are drawn half the size of tiles of data, so a map shows
  // them one zoom level deeper. Data tiles come as .pbf or .mvt, or with no
  // ending at all, as Strava's own do.
  return { z, x, y, picture: /\.(png|jpe?g|webp)\d*(?:[?#]|$)/i.test(String(url)) };
}

const tileLon = (x, z) => (x / 2 ** z) * 360 - 180;
const tileLat = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;

/**
 * Estimate what a map is showing from the tiles it loaded last. It is rough:
 * the middle of the area those tiles cover, and their zoom level.
 *
 * @param {Array<{url: string, time: number}>} requests tile requests the page made; `time` in milliseconds
 * @returns {{lat: number, lon: number, zoom: number}|null} `zoom` as a GL map would count it
 */
export function viewFromTiles(requests) {
  const tiles = [];
  for (const { url, time } of Array.isArray(requests) ? requests : []) {
    const tile = tileInAddress(url);
    if (tile && Number.isFinite(time)) tiles.push({ ...tile, time });
  }
  if (tiles.length === 0) return null;
  // The last burst: what was loaded within a few seconds of the newest tile.
  const newest = Math.max(...tiles.map((t) => t.time));
  const burst = tiles.filter((t) => newest - t.time <= 4000);
  // A map loads one zoom level at a time; take the level most of the burst is at.
  const counts = new Map();
  for (const t of burst) counts.set(t.z, (counts.get(t.z) ?? 0) + 1);
  const [z] = [...counts].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
  const level = burst.filter((t) => t.z === z);
  const xs = level.map((t) => t.x);
  const ys = level.map((t) => t.y);
  const lon = (tileLon(Math.min(...xs), z) + tileLon(Math.max(...xs) + 1, z)) / 2;
  const lat = (tileLat(Math.min(...ys), z) + tileLat(Math.max(...ys) + 1, z)) / 2;
  const pictures = level.filter((t) => t.picture).length * 2 > level.length;
  return { lat, lon, zoom: pictures ? z - 1 : z };
}

/**
 * Where a map page is looking: from its address if it says, otherwise from
 * the tiles it loaded.
 * @returns {{lat: number, lon: number, zoom: number, from: 'address'|'tiles'}|null} `zoom` as a GL map counts it
 */
export function mapView({ hash, tiles }) {
  const fromHash = viewFromHash(hash);
  if (fromHash) return { ...fromHash, from: 'address' };
  const fromTiles = viewFromTiles(tiles);
  return fromTiles ? { ...fromTiles, from: 'tiles' } : null;
}

/**
 * Whether an address is a Google Maps page (or Google's consent page on the
 * way to one), on any of Google's country domains.
 */
export function isGoogleMaps(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const host = /^(www|maps|consent)\.google\.[a-z]{2,3}(?:\.[a-z]{2})?$/.exec(parsed.hostname);
  if (!host) return false;
  return host[1] !== 'www' || /^\/maps(?:[/?]|$)/.test(parsed.pathname);
}
