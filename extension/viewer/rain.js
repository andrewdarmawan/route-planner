// The rain layer: where its pictures come from and how its times are read.
// No map or page code here, so Node tests can use it.
//
// The pictures are the Japan Meteorological Agency's high-resolution
// precipitation nowcast (高解像度降水ナウキャスト): rain intensity over Japan
// every five minutes, for the past few hours and, as JMA's own short
// forecast, the next hour. They are the same map tiles JMA's "雨雲の動き" page
// draws (https://www.jma.go.jp/bosai/nowc/), already coloured by JMA.
//
// JMA allows its website's content to be reused when the source is named.
// The tile addresses below are not a documented service, though: they are
// what JMA's own page requests, and they can change without notice.

export const RAIN_BASE_URL = 'https://www.jma.go.jp/bosai/jmatile/data/nowc';

/** The tile set to draw: rain intensity. */
const ELEMENT = 'hrpns';

// JMA's terms ask for the source to be named, and for a note when the content
// has been processed. Drawing it see-through over another map counts here.
export const RAIN_ATTRIBUTION =
  '出典：<a href="https://www.jma.go.jp/bosai/nowc/" target="_blank" rel="noopener">気象庁ホームページ</a>「雨雲の動き」を加工して表示';

/** Tile zoom levels the pictures exist at. */
export const RAIN_MIN_ZOOM = 4;
export const RAIN_MAX_ZOOM = 10;

/** Roughly the area the nowcast covers: [west, south, east, north]. */
export const RAIN_BOUNDS = [118, 20, 150, 48];

/**
 * JMA's rain colours, lightest rain first, as its own legend and the tiles
 * have them. `from` is millimetres an hour.
 */
export const RAIN_SCALE = [
  { from: 0, color: '#f2f2ff' },
  { from: 1, color: '#a0d2ff' },
  { from: 5, color: '#218cff' },
  { from: 10, color: '#0041ff' },
  { from: 20, color: '#fff500' },
  { from: 30, color: '#ff9900' },
  { from: 50, color: '#ff2800' },
  { from: 80, color: '#b40068' },
];

/** How much of the past and of the forecast the time slider offers. */
const PAST_MINUTES = 60;
const FORECAST_MINUTES = 60;

// -------------------------------------------------------------------- times

/** Where the lists of available times are: observed, then forecast. */
export const rainTimesUrls = (base = RAIN_BASE_URL) => ({
  past: `${base}/targetTimes_N1.json`,
  forecast: `${base}/targetTimes_N2.json`,
});

/** "20261201083500" (UTC) as milliseconds, or null. */
export function parseJmaTime(text) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(text ?? ''));
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1).map(Number);
  const time = Date.UTC(year, month - 1, day, hour, minute, second);
  // Rejects things like month 13, which Date.UTC would quietly roll over.
  return new Date(time).getUTCMonth() === month - 1 && hour < 24 && minute < 60 ? time : null;
}

/**
 * Read one of JMA's time lists.
 * @param {unknown} list entries like {basetime, validtime, elements}
 * @returns {Array<{basetime: string, validtime: string, time: number}>} oldest first
 */
export function parseRainTimes(list) {
  if (!Array.isArray(list)) return [];
  const byTime = new Map();
  for (const entry of list) {
    const { basetime, validtime, elements } = entry ?? {};
    if (Array.isArray(elements) && !elements.includes(ELEMENT)) continue;
    const time = parseJmaTime(validtime);
    if (time === null || parseJmaTime(basetime) === null) continue;
    // The same moment from two runs: keep the newer run.
    const known = byTime.get(time);
    if (!known || basetime > known.basetime) byTime.set(time, { basetime, validtime, time });
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

/**
 * The frames for the time slider: the last hour as observed, then JMA's
 * forecast for the next hour.
 *
 * @param {unknown} pastList JMA's list of observed times
 * @param {unknown} forecastList JMA's list of forecast times; may be missing
 * @returns {{frames: Array<{basetime: string, validtime: string, time: number, forecast: boolean}>, latest: number}}
 *     `latest` is the index of the newest observed frame, or -1 when there are none
 */
export function rainFrames(pastList, forecastList) {
  const past = parseRainTimes(pastList);
  if (past.length === 0) return { frames: [], latest: -1 };
  const newest = past[past.length - 1].time;
  const frames = past
    .filter((f) => f.time >= newest - PAST_MINUTES * 60000)
    .map((f) => ({ ...f, forecast: false }));
  const latest = frames.length - 1;
  for (const f of parseRainTimes(forecastList)) {
    if (f.time > newest && f.time <= newest + FORECAST_MINUTES * 60000) frames.push({ ...f, forecast: true });
  }
  return { frames, latest };
}

/**
 * What to say about a frame, for example "25 min earlier" or "30 min later, forecast".
 * @param {{time: number, forecast: boolean}} frame
 * @param {number} latestTime the time of the newest observed frame
 */
export function describeFrame(frame, latestTime) {
  const minutes = Math.round((frame.time - latestTime) / 60000);
  if (minutes === 0) return 'latest';
  if (minutes < 0) return `${-minutes} min earlier`;
  return `${minutes} min later${frame.forecast ? ', forecast' : ''}`;
}

// -------------------------------------------------------------------- tiles

/** The address of one picture tile. */
export function rainTileUrl(base, { basetime, validtime }, z, x, y) {
  return `${base}/${basetime}/none/${validtime}/surf/${ELEMENT}/${z}/${x}/${y}.png`;
}

/** The address the map is given for a frame's tiles; see parseRainTileAddress. */
export const rainTileTemplate = ({ basetime, validtime }) => `jmarain://${basetime}/${validtime}/{z}/{x}/{y}`;

/** Take apart an address made from rainTileTemplate, or null. */
export function parseRainTileAddress(url) {
  const m = /^jmarain:\/\/(\d{14})\/(\d{14})\/(\d+)\/(\d+)\/(\d+)$/.exec(url);
  if (!m) return null;
  return { basetime: m[1], validtime: m[2], z: Number(m[3]), x: Number(m[4]), y: Number(m[5]) };
}

/**
 * The tile one zoom level out that contains tile z/x/y, and which quarter of
 * it that is. JMA publishes even zoom levels only, so an odd
 * level's tile is cut out of its parent.
 *
 * @returns {{z: number, x: number, y: number, left: 0|1, top: 0|1}}
 */
export function parentTile(z, x, y) {
  return { z: z - 1, x: x >> 1, y: y >> 1, left: x & 1, top: y & 1 };
}
