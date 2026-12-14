// The viewer's map layers on Strava's map pages (traffic, rain, shops and
// seasons): the parts with no page or
// map in them, shared by the background script, the content script and the
// tests. See content/strava/layers.mjs for how it fits together.
//
// Strava's map pages carry a see-through MapLibre map on top of Strava's own
// map, kept in step with it, for add-ons to draw on: the page offers it as
// window.strava.maps.getMap(). The layers go there. Their data does not come
// from Strava's page: the content script asks the background script for it,
// which fetches it with the extension's own permissions, from these hosts
// only, sending no cookies and nothing about Strava.

import { GEOCODER_URL, REPORTS_SITE, REVERSE_GEOCODER_URL, reportsFetchAllowed } from './autumn-reports.js';
import { RAIN_BASE_URL } from '../viewer/rain.js';
import { SEASONS_DATES_URL, SEASONS_SPOTS_URL } from '../viewer/seasons.js';
import { SHOPS_DATA_URL } from '../viewer/shops.js';
import { TRAFFIC_TILES_URL } from '../viewer/traffic.js';
import { WIND_API_URL } from '../viewer/wind.js';
import { fetchRange } from './range-fetch.js';

/** The address scheme the map asks the content script for tiles with. */
export const LAYER_PROTOCOL = 'routeplanner';

/** Storage key for stand-in data addresses (the tests use it), as {traffic, rain, shops, seasonsSpots, seasonsDates, reports, geocoder, reverseGeocoder, wind}. */
export const LAYER_URLS_KEY = 'stravaLayerUrls';
/** Storage key for which layers are on, and whether the panel is open. */
export const LAYER_CHOICES_KEY = 'stravaLayers';

export const DEFAULT_LAYER_URLS = {
  traffic: TRAFFIC_TILES_URL,
  rain: RAIN_BASE_URL,
  shops: SHOPS_DATA_URL,
  seasonsSpots: SEASONS_SPOTS_URL,
  seasonsDates: SEASONS_DATES_URL,
  // The autumn colour reports: tenki.jp's pages, and the two lookups that place them (see autumn-reports.js).
  reports: REPORTS_SITE,
  geocoder: GEOCODER_URL,
  reverseGeocoder: REVERSE_GEOCODER_URL,
  // The wind forecast (Open-Meteo): its address, with a question after it.
  wind: WIND_API_URL,
};

/** The data addresses to use: the real ones, or the stand-ins kept in storage. */
export function layerUrls(stored) {
  const urls = { ...DEFAULT_LAYER_URLS };
  if (stored && typeof stored === 'object') {
    for (const key of Object.keys(urls)) {
      if (typeof stored[key] === 'string' && /^https?:\/\//.test(stored[key])) urls[key] = stored[key];
    }
  }
  return urls;
}

/**
 * Whether the background script may fetch this address for a Strava page:
 * the traffic, shops and seasons files exactly, anything under JMA's
 * nowcast folder, the wind forecast's address with any question, and the
 * pages and lookups of the autumn colour reports.
 */
export function layerFetchAllowed(url, urls) {
  if (typeof url !== 'string') return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) return false;
  const normal = parsed.href;
  for (const key of ['traffic', 'shops', 'seasonsSpots', 'seasonsDates']) if (normal === new URL(urls[key]).href) return true;
  const rainBase = new URL(`${urls.rain.replace(/\/+$/, '')}/`).href;
  if (normal.startsWith(rainBase) && !normal.slice(rainBase.length).split('/').includes('..')) return true;
  const wind = new URL(urls.wind);
  if (parsed.origin === wind.origin && parsed.pathname === wind.pathname && !parsed.hash) return true;
  return reportsFetchAllowed(normal, urls);
}

const whole = (text) => (/^\d{1,9}$/.test(text) ? Number(text) : NaN);

/**
 * Read a tile address the map asked for:
 *   routeplanner://traffic/{z}/{x}/{y}
 *   routeplanner://rain/{basetime}/{validtime}/{z}/{x}/{y}
 * @returns {{kind: 'traffic'|'rain', z: number, x: number, y: number, basetime?: string, validtime?: string} | null}
 */
export function parseLayerAddress(url) {
  const match = /^routeplanner:\/\/(traffic|rain)\/([\d/]+)$/.exec(String(url ?? ''));
  if (!match) return null;
  const parts = match[2].split('/');
  let kind = match[1];
  let times = {};
  if (kind === 'rain') {
    if (parts.length !== 5 || !parts[0].match(/^\d{14}$/) || !parts[1].match(/^\d{14}$/)) return null;
    times = { basetime: parts.shift(), validtime: parts.shift() };
  } else if (parts.length !== 3) {
    return null;
  }
  const [z, x, y] = parts.map(whole);
  if (!(z >= 0 && z <= 24) || !(x >= 0 && x < 2 ** z) || !(y >= 0 && y < 2 ** z)) return null;
  return { kind, z, x, y, ...times };
}

export const trafficTileTemplate = () => `${LAYER_PROTOCOL}://traffic/{z}/{x}/{y}`;
export const rainTileTemplateFor = ({ basetime, validtime }) => `${LAYER_PROTOCOL}://rain/${basetime}/${validtime}/{z}/{x}/{y}`;

/** Bytes as base64, for a message to a content script (Chrome sends messages as JSON). */
export function toBase64(bytes) {
  const view = new Uint8Array(bytes);
  let text = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < view.length; i += CHUNK) text += String.fromCharCode(...view.subarray(i, i + CHUNK));
  return btoa(text);
}

export function fromBase64(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/** Each layer's ids on Strava's map start with this, so they never meet Strava's own. */
export const LAYER_PREFIX = 'route-planner-';

/**
 * The viewer's layers for Strava's map: ids prefixed, and sources renamed.
 * @param {object[]} layers MapLibre layer definitions
 * @param {Record<string, string>} sources the viewer's source id -> the id on Strava's map
 */
export function forStravaMap(layers, sources) {
  return layers.map((layer) => ({
    ...layer,
    id: LAYER_PREFIX + layer.id,
    ...(layer.source ? { source: sources[layer.source] ?? LAYER_PREFIX + layer.source } : {}),
  }));
}

/** The largest answer passed on: the shops file is about 3.4 MB. */
const MAX_LAYER_BYTES = 32 * 1024 * 1024;

/**
 * Background only: fetch layer data for a content script on Strava's pages.
 * @param {{url: string, offset?: number, length?: number, fresh?: boolean}} message
 * @param {(key: string) => Promise<object>} readStorage storage.local.get
 * @returns {Promise<{status: number, data: string, etag: string|null}>} data in base64
 */
export async function fetchLayerData(message, readStorage) {
  const { [LAYER_URLS_KEY]: stored } = await readStorage(LAYER_URLS_KEY);
  const { url, offset, length, fresh } = message ?? {};
  if (!layerFetchAllowed(url, layerUrls(stored))) throw new Error('Not an address the layers use');
  if (offset !== undefined) {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 1 || length > MAX_LAYER_BYTES) {
      throw new Error('Bad byte range');
    }
    // Part of the traffic tiles file: asked for again when the server sends
    // the whole file instead, or fails (see range-fetch.js).
    const part = await fetchRange(url, offset, length);
    return { status: 206, data: toBase64(part.data), etag: part.etag };
  }
  const response = await fetch(url, { credentials: 'omit', cache: fresh ? 'no-store' : 'default', referrerPolicy: 'no-referrer' });
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > MAX_LAYER_BYTES) throw new Error('Answer too large');
  return { status: response.status, data: toBase64(bytes), etag: response.headers.get('etag') };
}
