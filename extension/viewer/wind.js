// The wind layer: where the forecast comes from, which places to ask about,
// and what the wind does to a ride. No map or page code here, so Node tests
// can use it.
//
// The forecast is Open-Meteo's (https://open-meteo.com/), free for personal,
// non-commercial use, with its data under CC BY 4.0. Over Japan its default
// mix of models gives the wind of the Japan Meteorological Agency's MSM
// model, which has a point every 0.05° (about 5 km) and runs about four days
// ahead; Open-Meteo fills in gusts, which MSM does not give, from other
// models. It was checked live on 2026-12-14: the wind speed and direction it
// answers over Tokyo match `models=jma_msm` hour for hour.
//
// Open-Meteo counts each place in a request as a call, and allows about
// 10,000 a day. So the map asks for the forecast at points on a fixed grid,
// a few hundred at most for any view, and keeps each point's answer for an
// hour: moving the map back and forth asks for nothing new.

export const WIND_API_URL = 'https://api.open-meteo.com/v1/forecast';

export const WIND_ATTRIBUTION =
  'Wind: <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a> (JMA MSM), <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>';

/** The area the layer asks about: Japan, as for the rain layer. [west, south, east, north] */
export const WIND_BOUNDS = [122, 23, 149, 46];

/** MSM's grid: no use asking about points closer together than this, in degrees. */
export const WIND_DATA_STEP = 0.05;

/** How far ahead the time slider reaches, in hours. */
export const WIND_SLIDER_HOURS = 72;
/** How far ahead the forecast is asked for, in hours: past the slider, for a ride that starts late in it. */
const FORECAST_HOURS = 96;

/** How long a point's forecast is kept before it is asked for again. MSM runs every three hours. */
export const WIND_MAX_AGE_MS = 60 * 60 * 1000;

/** The most places in one request, which keeps its address short. */
const BATCH = 100;
/** About how far apart the arrows are on screen, in CSS pixels. */
const ARROW_SPACING_PX = 90;
/** The most arrows, and so places asked about, for one view. */
const MAX_ARROWS = 300;

/**
 * Wind speed bands for the arrows' colour, in metres a second, as a cyclist
 * feels them. `from` is the band's lowest speed.
 */
export const WIND_BANDS = [
  { from: 0, color: '#8fc6e8', label: 'Calm', note: '0–2 m/s' },
  { from: 2, color: '#4cae6b', label: 'Light', note: '2–4' },
  { from: 4, color: '#d9c32b', label: 'Moderate', note: '4–6' },
  { from: 6, color: '#f08a24', label: 'Fresh', note: '6–8' },
  { from: 8, color: '#d63a2f', label: 'Strong', note: '8–11' },
  { from: 11, color: '#8e2a8c', label: 'Very strong', note: '11+' },
];

export const windBand = (speed) => {
  let band = 0;
  WIND_BANDS.forEach((b, i) => {
    if (speed >= b.from) band = i;
  });
  return band;
};

/**
 * The colour of the wash under the flowing wind for a speed in m/s, as
 * [red, green, blue, opacity 0 to 1]: the speed bands' colours, blended
 * between the bands, and stronger as the wind is. Still air is barely tinted,
 * so the map shows through where the wind does not matter.
 */
export function windColor(speed) {
  const s = Math.max(0, Number.isFinite(speed) ? speed : 0);
  // The middle of each band, then the top of the last.
  const stops = [1, 3, 5, 7, 9.5, 14];
  const rgb = WIND_BANDS.map((band) => [1, 3, 5].map((i) => parseInt(band.color.slice(i, i + 2), 16)));
  let k = 0;
  while (k < stops.length - 2 && s > stops[k + 1]) k++;
  const t = Math.min(1, Math.max(0, (s - stops[k]) / (stops[k + 1] - stops[k])));
  const [r, g, b] = [0, 1, 2].map((c) => Math.round(rgb[k][c] + (rgb[k + 1][c] - rgb[k][c]) * t));
  const opacity = Math.min(0.5, 0.12 + s * 0.04);
  return [r, g, b, Math.round(opacity * 100) / 100];
}

// ------------------------------------------------------------------ the grid

const round = (value, digits = 4) => Number(value.toFixed(digits));

/**
 * A point of a grid `step` degrees apart: its key and its position. The key
 * is the position alone: every point of a coarser grid (WIND_DATA_STEP times
 * a power of two) is also a point of the finest, so zooming in or out reuses
 * what was read at another zoom.
 */
export function gridCell(lat, lon, step = WIND_DATA_STEP) {
  const i = Math.round(lat / step);
  const j = Math.round(lon / step);
  const at = { lat: round(i * step), lon: round(j * step) };
  return { key: `${at.lat}:${at.lon}`, ...at };
}

/** The spacing of arrows for a map zoom, in degrees: WIND_DATA_STEP times a power of two. */
export function arrowStep(zoom) {
  const wanted = (ARROW_SPACING_PX * 360) / (512 * 2 ** zoom);
  return WIND_DATA_STEP * 2 ** Math.round(Math.log2(wanted / WIND_DATA_STEP));
}

const inside = (lat, lon, [west, south, east, north]) => lon >= west && lon <= east && lat >= south && lat <= north;

/**
 * The arrows for a view, and the grid points whose forecast they need.
 *
 * Zoomed out, each arrow sits on a grid point. Zoomed in past MSM's own
 * spacing, the arrows sit closer together and take their wind from the four
 * grid points around them.
 *
 * @param {[number, number, number, number]} bounds the view: [west, south, east, north]
 * @param {number} zoom the map's zoom
 * @returns {{step: number, dataStep: number, arrows: Array<{lat: number, lon: number}>, cells: Array<{key: string, lat: number, lon: number}>}}
 */
export function windGrid(bounds, zoom) {
  const [w0, s0, e0, n0] = bounds;
  const west = Math.max(w0, WIND_BOUNDS[0]);
  const south = Math.max(s0, WIND_BOUNDS[1]);
  const east = Math.min(e0, WIND_BOUNDS[2]);
  const north = Math.min(n0, WIND_BOUNDS[3]);
  let step = arrowStep(Number.isFinite(zoom) ? zoom : 5);
  if (!(west < east && south < north)) return { step, dataStep: Math.max(step, WIND_DATA_STEP), arrows: [], cells: [] };
  // Never more than MAX_ARROWS, however tall the window.
  while (((east - west) / step + 1) * ((north - south) / step + 1) > MAX_ARROWS) step *= 2;
  const dataStep = Math.max(step, WIND_DATA_STEP);

  const arrows = [];
  for (let i = Math.ceil(south / step); i * step <= north; i++) {
    for (let j = Math.ceil(west / step); j * step <= east; j++) arrows.push({ lat: round(i * step), lon: round(j * step) });
  }
  const cells = new Map();
  const add = (lat, lon) => {
    const cell = gridCell(lat, lon, dataStep);
    if (inside(cell.lat, cell.lon, WIND_BOUNDS)) cells.set(cell.key, cell);
  };
  if (step >= dataStep) {
    for (const arrow of arrows) add(arrow.lat, arrow.lon);
  } else {
    for (let i = Math.floor(south / dataStep); i * dataStep <= north + dataStep; i++) {
      for (let j = Math.floor(west / dataStep); j * dataStep <= east + dataStep; j++) add(i * dataStep, j * dataStep);
    }
  }
  return { step, dataStep, arrows, cells: [...cells.values()] };
}

// ------------------------------------------------------------- the forecast

/** The address of a forecast for some places. */
export function windRequestUrl(base, cells) {
  const params = new URLSearchParams({
    latitude: cells.map((c) => c.lat).join(','),
    longitude: cells.map((c) => c.lon).join(','),
    hourly: 'wind_speed_10m,wind_direction_10m,wind_gusts_10m',
    wind_speed_unit: 'ms',
    timeformat: 'unixtime',
    timezone: 'GMT',
    past_hours: '2',
    forecast_hours: String(FORECAST_HOURS),
  });
  return `${base}?${params}`;
}

/** Wind from a direction (degrees, where it blows from) as where it blows to, east and north, in m/s. */
export function toVector(speed, from) {
  const radians = (from * Math.PI) / 180;
  return { u: -speed * Math.sin(radians), v: -speed * Math.cos(radians) };
}

/** The other way: speed, and the direction it blows from, 0 to 360. */
export function fromVector(u, v) {
  const speed = Math.hypot(u, v);
  const from = ((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360;
  return { speed, from: speed > 0 ? from : 0 };
}

/**
 * Read Open-Meteo's answer: one object for one place, a list for several.
 * @returns {Array<{times: number[], u: number[], v: number[], gust: Array<number|null>}|null>} in the order asked, null where it gave nothing usable
 */
export function parseWindResponse(json, count) {
  const list = Array.isArray(json) ? json : [json];
  const out = [];
  for (let i = 0; i < count; i++) {
    const hourly = list[i]?.hourly;
    if (!hourly || !Array.isArray(hourly.time)) {
      out.push(null);
      continue;
    }
    const series = { times: [], u: [], v: [], gust: [] };
    hourly.time.forEach((time, k) => {
      const speed = hourly.wind_speed_10m?.[k];
      const from = hourly.wind_direction_10m?.[k];
      if (!Number.isFinite(time) || !Number.isFinite(speed) || !Number.isFinite(from)) return;
      const { u, v } = toVector(speed, from);
      const gust = hourly.wind_gusts_10m?.[k];
      series.times.push(time * 1000);
      series.u.push(u);
      series.v.push(v);
      series.gust.push(Number.isFinite(gust) ? gust : null);
    });
    out.push(series.times.length ? series : null);
  }
  return out;
}

/**
 * A place's wind at a time, between the hours either side.
 * @returns {{u: number, v: number, speed: number, from: number, gust: number|null}|null} null outside the forecast
 */
export function windAt(series, time) {
  const { times } = series ?? {};
  if (!times?.length || !(time >= times[0]) || !(time <= times[times.length - 1])) return null;
  let k = 0;
  while (k < times.length - 1 && times[k + 1] < time) k++;
  const k1 = Math.min(k + 1, times.length - 1);
  const t = times[k1] > times[k] ? (time - times[k]) / (times[k1] - times[k]) : 0;
  const mix = (a, b) => a + (b - a) * t;
  const u = mix(series.u[k], series.u[k1]);
  const v = mix(series.v[k], series.v[k1]);
  const g0 = series.gust[k];
  const g1 = series.gust[k1];
  const gust = g0 !== null && g1 !== null ? mix(g0, g1) : (g0 ?? g1);
  return { u, v, gust, ...fromVector(u, v) };
}

/**
 * Why the forecast could not be read. `limit` when Open-Meteo says the day's
 * allowance is used up; `busy` when it says too many were asked for in the
 * last minute or hour (it also allows only 600 a minute and 5,000 an hour),
 * which passes soon.
 */
export class WindError extends Error {
  constructor(message, { limit = false, busy = false } = {}) {
    super(message);
    this.limit = limit;
    this.busy = busy;
  }
}

/**
 * The forecasts read so far, by grid point, and the reading of more.
 *
 * @param {object} options
 * @param {(url: string) => Promise<{status: number, json: unknown}>} options.fetchJson
 * @param {string} [options.base] the forecast's address
 * @param {() => number} [options.now]
 */
export function createWindForecast({ fetchJson, base = WIND_API_URL, now = () => Date.now() }) {
  /** key -> {series, read} */
  const known = new Map();
  /** key -> promise, for points being asked about now. */
  const asking = new Map();
  /** Goes up each time forecasts are read, so a map can tell it has something new to draw. */
  let revision = 0;

  const fresh = (key) => {
    const entry = known.get(key);
    return entry && now() - entry.read < WIND_MAX_AGE_MS;
  };

  async function ask(cells) {
    const { status, json } = await fetchJson(windRequestUrl(base, cells));
    if (status === 429) {
      const reason = typeof json?.reason === 'string' ? json.reason : '';
      const daily = /daily/i.test(reason);
      throw new WindError(`Open-Meteo: ${reason || 'too many requests'}`, { limit: daily, busy: !daily });
    }
    if (status !== 200) throw new WindError(`Wind forecast request failed: ${status}${json?.reason ? ` (${json.reason})` : ''}`);
    const read = now();
    parseWindResponse(json, cells.length).forEach((series, i) => known.set(cells[i].key, { series, read }));
    revision++;
  }

  return {
    /** A point's forecast, or undefined when it has not been read. */
    series: (key) => known.get(key)?.series,

    /** Whether every point has a forecast that is fresh enough. */
    has: (cells) => cells.every((cell) => fresh(cell.key)),

    /**
     * Read the points that are missing or stale.
     * @param {Array<{key: string, lat: number, lon: number}>} cells
     */
    async load(cells) {
      const missing = cells.filter((cell) => !fresh(cell.key) && !asking.has(cell.key));
      const waits = cells.map((cell) => asking.get(cell.key)).filter(Boolean);
      for (let i = 0; i < missing.length; i += BATCH) {
        const batch = missing.slice(i, i + BATCH);
        const pending = ask(batch).finally(() => {
          for (const cell of batch) if (asking.get(cell.key) === pending) asking.delete(cell.key);
        });
        for (const cell of batch) asking.set(cell.key, pending);
        waits.push(pending);
      }
      const results = await Promise.allSettled(waits);
      const failed = results.find((r) => r.status === 'rejected');
      if (failed) throw failed.reason;
    },

    /** Goes up each time forecasts are read. */
    get revision() {
      return revision;
    },

    /** How many points are known: for the tests. */
    get size() {
      return known.size;
    },
  };
}

// ---------------------------------------------------------------- the arrows

/**
 * The wind at a spot at a time, from the grid points around it.
 * @param {(key: string) => object|undefined} seriesOf a grid point's forecast
 */
export function windAtSpot(seriesOf, lat, lon, time, dataStep = WIND_DATA_STEP) {
  const i0 = Math.floor(lat / dataStep);
  const j0 = Math.floor(lon / dataStep);
  const fi = lat / dataStep - i0;
  const fj = lon / dataStep - j0;
  let u = 0;
  let v = 0;
  let gust = 0;
  let weights = 0;
  let gustWeights = 0;
  for (const [di, dj] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
    const weight = (di ? fi : 1 - fi) * (dj ? fj : 1 - fj);
    if (weight <= 1e-9) continue;
    const cell = gridCell((i0 + di) * dataStep, (j0 + dj) * dataStep, dataStep);
    const wind = windAt(seriesOf(cell.key), time);
    if (!wind) continue;
    u += wind.u * weight;
    v += wind.v * weight;
    weights += weight;
    if (wind.gust !== null) {
      gust += wind.gust * weight;
      gustWeights += weight;
    }
  }
  if (weights < 0.5) return null;
  return { u: u / weights, v: v / weights, gust: gustWeights ? gust / gustWeights : null, ...fromVector(u / weights, v / weights) };
}

/**
 * The arrows to draw for a time, as GeoJSON points. Each says its speed and
 * which way it points (where the wind blows to, clockwise from north).
 */
export function windArrowFeatures(grid, seriesOf, time) {
  const features = [];
  for (const { lat, lon } of grid.arrows) {
    const wind = windAtSpot(seriesOf, lat, lon, time, grid.dataStep);
    if (!wind) continue;
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [lon, lat] },
      properties: {
        speed: round(wind.speed, 1),
        from: Math.round(wind.from),
        to: Math.round((wind.from + 180) % 360),
        gust: wind.gust === null ? null : round(wind.gust, 1),
        band: windBand(wind.speed),
      },
    });
  }
  return { type: 'FeatureCollection', features };
}

/**
 * A layer that draws nothing, on the grid points, so the mouse can find the
 * wind there (on Strava's map, where the flowing wind is drawn off the map).
 */
export function windHitLayer(id, source) {
  return {
    id,
    type: 'circle',
    source,
    paint: { 'circle-radius': 45, 'circle-opacity': 0, 'circle-stroke-width': 0 },
  };
}

// -------------------------------------------------------------------- words

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
export const compass = (degrees) => COMPASS[Math.round((((degrees % 360) + 360) % 360) / 45) % 8];

export const kmh = (ms) => Math.round(ms * 3.6);

/** For example "5 m/s (18 km/h) from the NW, gusts 11 m/s". */
export function describeWind({ speed, from, gust }) {
  const text = speed < 0.5 ? 'Calm' : `${speed.toFixed(speed < 10 ? 1 : 0)} m/s (${kmh(speed)} km/h) from the ${compass(from)}`;
  return gust !== null && gust !== undefined && gust >= speed + 1 ? `${text}, gusts ${Math.round(gust)} m/s` : text;
}

/** The forecast hour for a slider position: whole hours from the hour now. */
export const sliderTime = (now, hours) => Math.floor(now / 3600000) * 3600000 + hours * 3600000;

/** For example "now" or "in 5 h" or "in 2 days 3 h". */
export function describeAhead(time, now) {
  const hours = Math.round((time - Math.floor(now / 3600000) * 3600000) / 3600000);
  if (hours <= 0) return 'now';
  if (hours < 24) return `in ${hours} h`;
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return `in ${days} day${days > 1 ? 's' : ''}${rest ? ` ${rest} h` : ''}`;
}

// ------------------------------------------------------------- along a route

/** Clockwise from north, from a to b, in degrees. */
export function bearing(a, b) {
  const rad = Math.PI / 180;
  const y = Math.sin((b.lon - a.lon) * rad) * Math.cos(b.lat * rad);
  const x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad) - Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos((b.lon - a.lon) * rad);
  return ((Math.atan2(y, x) / rad) + 360) % 360;
}

/**
 * How a wind meets a rider heading one way: `along` is the part behind them
 * (negative when it is in their face), `across` the part from the side, both
 * in m/s.
 */
export function windOnRider({ u, v }, heading) {
  const rad = (heading * Math.PI) / 180;
  return { along: u * Math.sin(rad) + v * Math.cos(rad), across: Math.abs(u * Math.cos(rad) - v * Math.sin(rad)) };
}

/** How a stretch of road feels, by the wind along it in m/s. */
export const ROUTE_WIND_CLASSES = [
  { id: 'strong-head', color: '#b3261e', label: 'Strong headwind', note: '3 m/s or more', test: (along) => along <= -3 },
  { id: 'head', color: '#f0883e', label: 'Headwind', note: '1–3 m/s', test: (along) => along <= -1 },
  { id: 'calm', color: '#8d969e', label: 'Little either way', note: 'or from the side', test: (along) => along < 1 },
  { id: 'tail', color: '#5fa8e8', label: 'Tailwind', note: '1–3 m/s', test: (along) => along < 3 },
  { id: 'strong-tail', color: '#1857a4', label: 'Strong tailwind', note: '3 m/s or more', test: () => true },
];
export const ROUTE_WIND_UNKNOWN = { id: 'unknown', color: '#c9ced3', label: 'No forecast', note: 'beyond its reach' };

export const routeWindClass = (along) => ROUTE_WIND_CLASSES.find((c) => c.test(along));

/** The length of the stretches the route is cut into, in metres. */
const stretchLength = (distance) => Math.min(1000, Math.max(200, distance / 300));

/**
 * The grid points a route passes, for reading their forecast before
 * `routeWind` needs them.
 * @param {Array<{lat: number, lon: number, d: number}>} points from gpx.js analyse()
 */
export function routeCells(points) {
  const cells = new Map();
  const add = (p) => {
    const cell = gridCell(p.lat, p.lon);
    if (inside(cell.lat, cell.lon, WIND_BOUNDS)) cells.set(cell.key, cell);
  };
  // Every point, not one every so often: routeWind looks up the grid point
  // nearest the middle of each stretch, and a route that cuts the corner of
  // a grid square for a few hundred metres would otherwise miss it.
  for (const p of points) add(p);
  return [...cells.values()];
}

/**
 * The wind along a route for a ride that starts at a time and keeps a steady
 * speed: the route cut into short stretches, each with the wind there at the
 * time the rider gets there, and a summary.
 *
 * @param {Array<{lat: number, lon: number, d: number, line: number}>} points from gpx.js analyse()
 * @param {object} ride
 * @param {number} ride.start when the ride starts, in ms
 * @param {number} ride.speedKmh average speed, stops included
 * @param {(key: string) => object|undefined} seriesOf a grid point's forecast
 */
export function routeWind(points, { start, speedKmh }, seriesOf) {
  const metresPerMs = speedKmh / 3600;
  const distance = points.length ? points[points.length - 1].d : 0;
  const length = stretchLength(distance);
  const stretches = [];

  let first = 0;
  const close = (last) => {
    const a = points[first];
    const b = points[last];
    if (last <= first || b.d - a.d < 1) return;
    let middle = first;
    const midD = (a.d + b.d) / 2;
    while (middle < last && points[middle].d < midD) middle++;
    const time = start + midD / metresPerMs;
    const mid = points[middle];
    const wind = windAt(seriesOf(gridCell(mid.lat, mid.lon).key), time);
    const heading = bearing(a, b);
    const felt = wind ? windOnRider(wind, heading) : null;
    stretches.push({
      coordinates: points.slice(first, last + 1).map((p) => [p.lon, p.lat]),
      from: a.d,
      to: b.d,
      time,
      heading,
      wind,
      along: felt?.along ?? null,
      across: felt?.across ?? null,
      kind: felt ? routeWindClass(felt.along).id : ROUTE_WIND_UNKNOWN.id,
    });
  };
  for (let i = 1; i < points.length; i++) {
    if (points[i].line !== points[i - 1].line) {
      close(i - 1);
      first = i;
    } else if (points[i].d - points[first].d >= length || i === points.length - 1) {
      close(i);
      first = i;
    }
  }

  const share = {};
  for (const c of [...ROUTE_WIND_CLASSES, ROUTE_WIND_UNKNOWN]) share[c.id] = 0;
  let known = 0;
  let alongSum = 0;
  let worst = null;
  let gust = null;
  let crossStrong = 0;
  for (const s of stretches) {
    const metres = s.to - s.from;
    share[s.kind] += metres;
    if (s.along === null) continue;
    known += metres;
    alongSum += s.along * metres;
    if (!worst || s.along < worst.along) worst = s;
    if (s.wind.gust !== null && (gust === null || s.wind.gust > gust.wind.gust)) gust = s;
    if (s.across >= 5) crossStrong += metres;
  }
  const total = stretches.reduce((sum, s) => sum + s.to - s.from, 0) || 1;
  for (const id of Object.keys(share)) share[id] /= total;
  return {
    stretches,
    summary: {
      start,
      finish: start + distance / metresPerMs,
      share,
      known: known / total,
      meanAlong: known ? alongSum / known : null,
      worst: worst && worst.along < 0 ? { along: worst.along, at: (worst.from + worst.to) / 2, time: worst.time } : null,
      gust: gust ? { speed: gust.wind.gust, at: (gust.from + gust.to) / 2, time: gust.time } : null,
      crossStrong: crossStrong / total,
    },
  };
}

/** The stretches as GeoJSON lines, for the map. */
export function routeWindFeatures(result) {
  return {
    type: 'FeatureCollection',
    features: (result?.stretches ?? []).map((s) => ({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: s.coordinates },
      properties: { kind: s.kind, color: [...ROUTE_WIND_CLASSES, ROUTE_WIND_UNKNOWN].find((c) => c.id === s.kind).color },
    })),
  };
}

/** The stretch at a distance along the route, or null. */
export function stretchAt(result, d) {
  const list = result?.stretches ?? [];
  for (const s of list) if (d >= s.from && d <= s.to) return s;
  return null;
}

/** For example "Tailwind 2.5 m/s" or "Headwind 4.1 m/s, from the side 3.0". */
export function describeFelt(stretch) {
  if (!stretch || stretch.along === null) return 'no forecast';
  const { along, across } = stretch;
  const main = Math.abs(along) < 1 ? 'Little head or tail' : `${along < 0 ? 'Headwind' : 'Tailwind'} ${Math.abs(along).toFixed(1)} m/s`;
  return across >= 3 ? `${main}, from the side ${across.toFixed(1)}` : main;
}
