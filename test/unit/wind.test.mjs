import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  WIND_BANDS,
  WIND_BOUNDS,
  WIND_DATA_STEP,
  WIND_MAX_AGE_MS,
  arrowStep,
  bearing,
  compass,
  createWindForecast,
  describeAhead,
  describeFelt,
  describeWind,
  fromVector,
  gridCell,
  parseWindResponse,
  routeCells,
  routeWind,
  routeWindFeatures,
  sliderTime,
  stretchAt,
  toVector,
  windArrowFeatures,
  windColor,
  windHitLayer,
  windAt,
  windAtSpot,
  windBand,
  windGrid,
  windOnRider,
  windRequestUrl,
} from '../../extension/viewer/wind.js';
import { analyse } from '../../extension/viewer/gpx.js';

const HOUR = 3600000;
const T0 = Date.UTC(2026, 11, 14, 9);

/** A forecast that is the same everywhere: a list of [speed, from, gust] by hour from T0. */
function steady(hours) {
  const times = hours.map((_, i) => T0 + i * HOUR);
  const series = { times, u: [], v: [], gust: [] };
  for (const [speed, from, gust = null] of hours) {
    const { u, v } = toVector(speed, from);
    series.u.push(u);
    series.v.push(v);
    series.gust.push(gust);
  }
  return () => series;
}

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);

test('wind vectors go both ways, with the direction the wind comes from', () => {
  // From the north: blowing south.
  const north = toVector(5, 0);
  close(north.u, 0);
  close(north.v, -5);
  // From the west: blowing east.
  const west = toVector(4, 270);
  close(west.u, 4);
  close(west.v, 0);
  for (const from of [0, 45, 135, 200, 270, 359]) {
    const back = fromVector(...Object.values(toVector(7, from)));
    close(back.speed, 7);
    close(back.from, from, 1e-6);
  }
  assert.deepEqual(fromVector(0, 0), { speed: 0, from: 0 });
});

test('grid cells are keyed by step and position, so near points share one', () => {
  const a = gridCell(35.6812, 139.7671);
  const b = gridCell(35.69, 139.76);
  assert.equal(a.key, b.key);
  assert.equal(a.lat, 35.7);
  assert.equal(a.lon, 139.75);
  assert.notEqual(gridCell(35.6812, 139.7671, 0.1).key, a.key);
  // A coarser grid's point is the same place as the finest grid's, and shares its forecast.
  assert.equal(gridCell(36, 139.6, 0.4).key, gridCell(36, 139.6).key);
});

test('arrows are about 90 px apart at any zoom, on a step that doubles', () => {
  close(arrowStep(10.3), WIND_DATA_STEP, 1e-9);
  close(arrowStep(5) / arrowStep(6), 2);
  assert.ok(arrowStep(14) < WIND_DATA_STEP);
});

test('the grid for a view: arrows on grid points when zoomed out, between them when zoomed in', () => {
  // Kanto at zoom 8.
  const wide = windGrid([138.5, 35, 140.5, 36.5], 8);
  assert.ok(wide.step >= WIND_DATA_STEP);
  assert.equal(wide.dataStep, wide.step);
  assert.ok(wide.arrows.length > 10 && wide.arrows.length <= 300);
  assert.equal(wide.cells.length, wide.arrows.length);

  // Zoomed into one valley: a few model points, more arrows than that.
  const close14 = windGrid([139.05, 35.98, 139.12, 36.02], 14);
  assert.equal(close14.dataStep, WIND_DATA_STEP);
  assert.ok(close14.step < WIND_DATA_STEP);
  assert.ok(close14.arrows.length > close14.cells.length);
  // Every arrow has its four model points among the cells.
  const keys = new Set(close14.cells.map((c) => c.key));
  for (const { lat, lon } of close14.arrows) {
    const i = Math.floor(lat / WIND_DATA_STEP);
    const j = Math.floor(lon / WIND_DATA_STEP);
    for (const [di, dj] of [[0, 0], [0, 1], [1, 0], [1, 1]]) assert.ok(keys.has(gridCell((i + di) * WIND_DATA_STEP, (j + dj) * WIND_DATA_STEP).key));
  }
});

test('the grid never asks about too many places, nor about places outside Japan', () => {
  // The whole of East Asia in a huge window at a low zoom.
  const huge = windGrid([100, 10, 160, 55], 7);
  assert.ok(huge.cells.length <= 300, `${huge.cells.length} places`);
  for (const cell of huge.cells) {
    assert.ok(cell.lon >= WIND_BOUNDS[0] && cell.lon <= WIND_BOUNDS[2] && cell.lat >= WIND_BOUNDS[1] && cell.lat <= WIND_BOUNDS[3]);
  }
  assert.deepEqual(windGrid([-10, 40, 0, 50], 8).cells, []);
});

test('the forecast address asks for wind in m/s by the hour, for each place', () => {
  const url = new URL(windRequestUrl('https://api.open-meteo.com/v1/forecast', [gridCell(35.7, 139.75), gridCell(35, 135.75)]));
  assert.equal(url.origin + url.pathname, 'https://api.open-meteo.com/v1/forecast');
  assert.equal(url.searchParams.get('latitude'), '35.7,35');
  assert.equal(url.searchParams.get('longitude'), '139.75,135.75');
  assert.equal(url.searchParams.get('hourly'), 'wind_speed_10m,wind_direction_10m,wind_gusts_10m');
  assert.equal(url.searchParams.get('wind_speed_unit'), 'ms');
  assert.equal(url.searchParams.get('timeformat'), 'unixtime');
  assert.ok(Number(url.searchParams.get('forecast_hours')) >= 72);
  // No model named: Open-Meteo's default uses JMA's MSM over Japan and fills in gusts.
  assert.equal(url.searchParams.get('models'), null);
});

test("Open-Meteo's answer is read for one place or many, skipping empty hours", () => {
  const hourly = (speeds) => ({
    time: speeds.map((_, i) => T0 / 1000 + i * 3600),
    wind_speed_10m: speeds,
    wind_direction_10m: speeds.map(() => 90),
    wind_gusts_10m: speeds.map((s) => (s === null ? null : s + 3)),
  });
  const [one] = parseWindResponse({ hourly: hourly([2, 3, null]) }, 1);
  assert.equal(one.times.length, 2);
  assert.equal(one.times[1], T0 + HOUR);
  close(one.u[1], -3);
  assert.equal(one.gust[1], 6);
  const many = parseWindResponse([{ hourly: hourly([1]) }, { hourly: { time: [] } }, {}], 3);
  assert.equal(many.length, 3);
  assert.ok(many[0]);
  assert.equal(many[1], null);
  assert.equal(many[2], null);
  // Gusts missing (as with models=jma_msm) are kept as null.
  const [noGusts] = parseWindResponse({ hourly: { ...hourly([4]), wind_gusts_10m: [null] } }, 1);
  assert.equal(noGusts.gust[0], null);
});

test('the wind between two hours is mixed as vectors, and is unknown outside the forecast', () => {
  const series = steady([[4, 0, 6], [4, 90, 8]])();
  const half = windAt(series, T0 + HOUR / 2);
  close(half.from, 45, 1e-6);
  close(half.speed, Math.SQRT2 * 2);
  close(half.gust, 7);
  assert.equal(windAt(series, T0 - 1), null);
  assert.equal(windAt(series, T0 + HOUR + 1), null);
  assert.equal(windAt(undefined, T0), null);
  close(windAt(series, T0 + HOUR).from, 90, 1e-6);
});

test('the wind at a spot is mixed from the grid points around it', () => {
  const series = new Map();
  const put = (lat, lon, speed) => series.set(gridCell(lat, lon).key, steady([[speed, 270], [speed, 270]])());
  put(36, 139.05, 2);
  put(36, 139.1, 4);
  put(36.05, 139.05, 2);
  put(36.05, 139.1, 4);
  const middle = windAtSpot((key) => series.get(key), 36.025, 139.075, T0);
  close(middle.speed, 3);
  close(middle.from, 270, 1e-6);
  // With most of the points missing, there is no answer.
  series.delete(gridCell(36, 139.05).key);
  series.delete(gridCell(36.05, 139.05).key);
  series.delete(gridCell(36.05, 139.1).key);
  assert.equal(windAtSpot((key) => series.get(key), 36.025, 139.075, T0), null);
});

test('arrows point where the wind blows, coloured by its speed', () => {
  const grid = windGrid([139, 35.9, 139.2, 36.1], 9);
  const { features } = windArrowFeatures(grid, steady([[7, 315, 12]]), T0);
  assert.equal(features.length, grid.arrows.length);
  const [arrow] = features;
  assert.equal(arrow.properties.from, 315);
  assert.equal(arrow.properties.to, 135);
  assert.equal(arrow.properties.band, windBand(7));
  assert.equal(arrow.properties.gust, 12);
  const layer = windHitLayer('wind', 'wind');
  assert.equal(layer.type, 'circle');
  assert.equal(layer.paint['circle-opacity'], 0);
  assert.equal(windBand(0), 0);
  assert.equal(windBand(1.9), 0);
  assert.equal(windBand(2), 1);
  assert.equal(windBand(30), 5);
});

test('the wind on a rider: behind is positive, in the face negative', () => {
  const fromNorth = toVector(5, 0);
  close(windOnRider(fromNorth, 0).along, -5);
  close(windOnRider(fromNorth, 180).along, 5);
  close(windOnRider(fromNorth, 90).along, 0);
  close(windOnRider(fromNorth, 90).across, 5);
  close(bearing({ lat: 36, lon: 139 }, { lat: 36.1, lon: 139 }), 0, 1e-6);
  close(bearing({ lat: 36, lon: 139 }, { lat: 36, lon: 139.1 }), 90, 0.1);
});

/** Straight north 10 km, then straight back south. */
function outAndBack() {
  const line = [];
  for (let i = 0; i <= 100; i++) line.push({ lat: 36 + i * 0.0009, lon: 139.1, ele: null, time: null });
  for (let i = 99; i >= 0; i--) line.push({ lat: 36 + i * 0.0009, lon: 139.1, ele: null, time: null });
  return analyse([line]).points;
}

test('along a route: headwind going north into a north wind, tailwind coming back', () => {
  const points = outAndBack();
  const result = routeWind(points, { start: T0, speedKmh: 20 }, steady(Array.from({ length: 4 }, () => [5, 0, 9])));
  const { summary } = result;
  close(summary.share['strong-head'], 0.5, 0.02);
  close(summary.share['strong-tail'], 0.5, 0.02);
  close(summary.known, 1);
  close(summary.meanAlong, 0, 0.1);
  close(summary.worst.along, -5, 0.01);
  assert.ok(summary.worst.at < 10000);
  assert.equal(summary.gust.speed, 9);
  // 20 km at 20 km/h.
  close(summary.finish - summary.start, HOUR, 2 * 60000);
  assert.equal(stretchAt(result, 2000).kind, 'strong-head');
  assert.equal(stretchAt(result, 18000).kind, 'strong-tail');
  assert.equal(describeFelt(stretchAt(result, 2000)), 'Headwind 5.0 m/s');
  const features = routeWindFeatures(result).features;
  assert.equal(features.length, result.stretches.length);
  assert.ok(features.every((f) => f.geometry.coordinates.length >= 2 && /^#/.test(f.properties.color)));
});

test('along a route: stretches past the end of the forecast are marked as unknown', () => {
  const points = outAndBack();
  // One hour of forecast, and the ride takes two.
  const result = routeWind(points, { start: T0, speedKmh: 10 }, steady([[5, 0], [5, 0]]));
  close(result.summary.known, 0.5, 0.05);
  close(result.summary.share.unknown, 0.5, 0.05);
  assert.equal(describeFelt(stretchAt(result, 19000)), 'no forecast');
});

test('the grid points a route passes are each listed once', () => {
  const cells = routeCells(outAndBack());
  assert.equal(new Set(cells.map((c) => c.key)).size, cells.length);
  // 10 km north is about four 0.05° steps of latitude.
  assert.ok(cells.length >= 3 && cells.length <= 4, `${cells.length} cells`);
});

test('a route that cuts the corner of a grid square still gets the wind there', () => {
  // North-east, just past the corner where four grid squares meet (36.025, 139.075),
  // so it crosses the north-west square for only about 150 m.
  const points = [];
  let d = 0;
  for (let k = 0; k <= 120; k++) {
    const lat = 36.0008 + k * 0.0004;
    const lon = 139.0502 + k * 0.0004;
    const last = points[points.length - 1];
    if (last) d += Math.hypot((lat - last.lat) * 111000, (lon - last.lon) * 90000);
    points.push({ lat, lon, d, line: 0 });
  }
  const keys = new Set(routeCells(points).map((c) => c.key));
  const result = routeWind(points, { start: T0, speedKmh: 20 }, (key) => (keys.has(key) ? steady([[5, 0], [5, 0], [5, 0]])() : undefined));
  assert.equal(result.summary.share.unknown, 0);
});

test('words for the wind', () => {
  assert.equal(compass(0), 'N');
  assert.equal(compass(350), 'N');
  assert.equal(compass(225), 'SW');
  assert.equal(describeWind({ speed: 5.04, from: 315, gust: 11.2 }), '5.0 m/s (18 km/h) from the NW, gusts 11 m/s');
  assert.equal(describeWind({ speed: 0.2, from: 0, gust: null }), 'Calm');
  assert.equal(describeWind({ speed: 4, from: 90, gust: 4.5 }), '4.0 m/s (14 km/h) from the E');
  const now = T0 + 20 * 60000;
  assert.equal(sliderTime(now, 0), T0);
  assert.equal(describeAhead(T0, now), 'now');
  assert.equal(describeAhead(T0 + 5 * HOUR, now), 'in 5 h');
  assert.equal(describeAhead(T0 + 27 * HOUR, now), 'in 1 day 3 h');
  assert.equal(describeAhead(T0 + 48 * HOUR, now), 'in 2 days');
});

test('the forecast store asks only for places it does not have, in batches, and keeps them an hour', async () => {
  let clock = T0;
  const asked = [];
  const forecast = createWindForecast({
    base: 'https://example.test/v1/forecast',
    now: () => clock,
    fetchJson: async (url) => {
      const params = new URL(url).searchParams;
      const lats = params.get('latitude').split(',');
      asked.push(lats.length);
      const hourly = { time: [T0 / 1000], wind_speed_10m: [3], wind_direction_10m: [180], wind_gusts_10m: [5] };
      return { status: 200, json: lats.length === 1 ? { hourly } : lats.map(() => ({ hourly })) };
    },
  });
  const cells = Array.from({ length: 150 }, (_, i) => gridCell(30 + i * 0.05, 135));
  await forecast.load(cells);
  assert.deepEqual(asked, [100, 50]);
  assert.ok(forecast.has(cells));
  close(windAt(forecast.series(cells[3].key), T0).from, 180, 1e-6);

  // Again, with one new place: only that one is asked about.
  await forecast.load([...cells.slice(0, 10), gridCell(29, 135)]);
  assert.deepEqual(asked, [100, 50, 1]);

  // Two loads at once share the request.
  const extra = [gridCell(28, 135), gridCell(28, 135.05)];
  await Promise.all([forecast.load(extra), forecast.load(extra)]);
  assert.deepEqual(asked, [100, 50, 1, 2]);

  // An hour on, it is read again.
  clock += WIND_MAX_AGE_MS + 1;
  assert.equal(forecast.has(extra), false);
  await forecast.load(extra);
  assert.deepEqual(asked, [100, 50, 1, 2, 2]);
});

test("the forecast store says when Open-Meteo's daily allowance is used up", async () => {
  const forecast = createWindForecast({ fetchJson: async () => ({ status: 429, json: { error: true, reason: 'Daily API request limit exceeded.' } }) });
  await assert.rejects(forecast.load([gridCell(35, 135)]), (error) => error.limit === true && error.busy === false);
  // Too many in the last minute is not the day's allowance: it passes soon.
  const busy = createWindForecast({ fetchJson: async () => ({ status: 429, json: { error: true, reason: 'Minutely API request limit exceeded. Please try again in one minute.' } }) });
  await assert.rejects(busy.load([gridCell(35, 135)]), (error) => error.limit === false && error.busy === true);
  const broken = createWindForecast({ fetchJson: async () => ({ status: 500, json: null }) });
  await assert.rejects(broken.load([gridCell(35, 135)]), (error) => error.limit === false && /500/.test(error.message));
  // A failed place is asked about again next time.
  let calls = 0;
  const flaky = createWindForecast({
    fetchJson: async () => {
      calls++;
      if (calls === 1) throw new Error('offline');
      return { status: 200, json: { hourly: { time: [T0 / 1000], wind_speed_10m: [1], wind_direction_10m: [0], wind_gusts_10m: [null] } } };
    },
  });
  await assert.rejects(flaky.load([gridCell(35, 135)]));
  await flaky.load([gridCell(35, 135)]);
  assert.equal(calls, 2);
});

test('the wash under the flowing wind runs through the bands\' colours and gets stronger with the wind', () => {
  const hex = (rgb) => `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
  assert.equal(hex(windColor(0).slice(0, 3)), WIND_BANDS[0].color);
  assert.equal(hex(windColor(5).slice(0, 3)), WIND_BANDS[2].color);
  assert.equal(hex(windColor(30).slice(0, 3)), WIND_BANDS[5].color);
  let last = -1;
  for (const speed of [0, 1, 2, 4, 6, 8, 11, 20]) {
    const opacity = windColor(speed)[3];
    assert.ok(opacity >= last && opacity > 0 && opacity <= 0.5, `${speed} m/s`);
    last = opacity;
  }
  assert.deepEqual(windColor(NaN), windColor(0));
});
