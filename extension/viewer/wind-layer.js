// The wind layer on the page and the map: its switch, time slider and
// legend, the flowing wind (see lib/wind-flow.js), and the headwind and
// tailwind along the route shown.
// What the forecast is and how the wind is worked out lives in wind.js.

import { $, element, setting, showLegendSection } from './dom.js';
import { createWindFlow } from '../lib/wind-flow.js';
import { windSwatch } from '../lib/wind-swatch.js';
import {
  ROUTE_WIND_CLASSES,
  ROUTE_WIND_UNKNOWN,
  WIND_API_URL,
  WIND_ATTRIBUTION,
  WIND_BANDS,
  WIND_SLIDER_HOURS,
  createWindForecast,
  describeAhead,
  describeFelt,
  describeWind,
  routeCells,
  routeWind,
  routeWindFeatures,
  sliderTime,
  stretchAt,
  windArrowFeatures,
  windAtSpot,
  windGrid,
} from './wind.js';

const ROUTE = 'route-wind';
/** Wait for the map to stop this long before asking about a new area. */
const SETTLE_MS = 400;
/** How often to look again while the layer is on: a stale forecast is read again, and "now" moves on. */
const REFRESH_MS = 10 * 60 * 1000;
const DEFAULT_SPEED = 22;

const when = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });

/** A time as a datetime-local input's value, in this computer's time zone. */
function localInputValue(time) {
  const d = new Date(time);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const nextHour = (now) => Math.ceil(now / 3600000) * 3600000;
const percent = (share) => `${Math.round(share * 100)}%`;
const km = (metres) => `km ${Math.round(metres / 1000)}`;

/**
 * Wire up the wind switch. Nothing is asked of Open-Meteo until the layer is
 * first switched on.
 *
 * @param {Promise<import('../vendor/maplibre/maplibre-gl.mjs').Map>} mapReady resolves once the style has loaded
 * @param {{toast: (message: string) => void}} options
 */
export function initWind(mapReady, { toast }) {
  const toggle = $('wind-toggle');
  const slider = $('wind-slider');
  const label = $('wind-label');
  const nowButton = $('wind-now');
  const problem = $('wind-problem');
  const zoomHint = $('wind-zoom-hint');
  const routeBox = $('wind-route');
  const startInput = $('wind-start');
  const speedInput = $('wind-speed');
  const summary = $('wind-route-summary');
  const key = $('wind-route-key');

  // For the tests, which stand in for Open-Meteo with their own website.
  const base = setting.get('wind-url') || WIND_API_URL;
  let requests = 0;
  const forecast = createWindForecast({
    base,
    fetchJson: async (url) => {
      document.body.dataset.windRequests = String(++requests);
      const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
      return { status: response.status, json: await response.json().catch(() => null) };
    },
  });

  $('wind-scale').replaceChildren(
    ...WIND_BANDS.map((band) => {
      const row = element('li');
      row.append(windSwatch(band.color), element('span', null, band.label), element('small', null, band.note));
      return row;
    }),
  );
  slider.max = String(WIND_SLIDER_HOURS);
  speedInput.value = String(Number(setting.get('wind-speed')) || DEFAULT_SPEED);

  /** The hour shown, or null to follow the hour now. */
  let chosen = null;
  let grid = null;
  let points = null;
  let ride = null;
  let timer = null;
  let settle = null;
  let warned = false;
  let added = false;
  /** The flowing wind over the map, once the layer is first switched on. */
  let flow = null;
  /** A retry after Open-Meteo said too many were asked for just now. */
  let retry = null;

  const shownTime = () => chosen ?? sliderTime(Date.now(), 0);
  const on = () => toggle.checked;

  function say(text) {
    problem.textContent = text ?? '';
    problem.hidden = !text;
  }

  function failed(error) {
    console.error('Could not load the wind forecast', error);
    if (!on()) return;
    document.body.dataset.wind = 'failed';
    say(
      error?.limit
        ? "Open-Meteo's free allowance for today is used up. The wind comes back after 9:00 Japan time."
        : error?.busy
          ? 'Open-Meteo has had too many questions in the last minute. The wind is asked for again shortly.'
          : 'The wind forecast could not be loaded. It is tried again when the map moves.',
    );
    if (!warned && !error?.busy) toast(error?.limit ? "Open-Meteo's free wind forecasts for today are used up." : 'The wind forecast could not be loaded. Check the connection.');
    warned = true;
    if (error?.busy) {
      clearTimeout(retry);
      retry = setTimeout(async () => {
        const map = await mapReady;
        await loadView(map);
        await drawRoute(map);
      }, 61000);
    }
  }

  // ------------------------------------------------------------- the map

  function addLayers(map) {
    if (added) return;
    added = true;
    // Over the map's picture, under its markers (in the same container, after it).
    flow = createWindFlow(map.getCanvasContainer(), { before: map.getCanvas().nextSibling });
    map.addSource(ROUTE, { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, attribution: WIND_ATTRIBUTION });
    // The route's wind colours on top of its blue line, under its arrows.
    map.addLayer(
      {
        id: ROUTE,
        type: 'line',
        source: ROUTE,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': 5 },
      },
      map.getLayer('route-arrows') ? 'route-arrows' : undefined,
    );
  }

  function showLabel() {
    const time = shownTime();
    const now = Date.now();
    slider.value = String(Math.round((time - sliderTime(now, 0)) / 3600000));
    nowButton.disabled = chosen === null;
    label.textContent = `${when.format(time)} · ${describeAhead(time, now)}`;
  }

  function drawWind(map) {
    // Mid-move the picture would not stay on the map: the next moveend draws it.
    if (!grid || !flow || !on() || map.isMoving()) return;
    const time = shownTime();
    const { dataStep } = grid;
    const canvas = map.getCanvas();
    const centre = map.getCenter();
    flow.draw(
      {
        // The same key keeps the streaks going where they are: only the hour or the forecast changed.
        key: [centre.lng, centre.lat, map.getZoom(), map.getBearing(), map.getPitch(), canvas.clientWidth, canvas.clientHeight].join(),
        width: canvas.clientWidth,
        height: canvas.clientHeight,
        project: (lng, lat) => {
          const p = map.project([lng, lat]);
          return [p.x, p.y];
        },
        unproject: (x, y) => {
          const p = map.unproject([x, y]);
          return [p.lng, p.lat];
        },
      },
      (lat, lng) => windAtSpot(forecast.series, lat, lng, time, dataStep),
      // The route and its headwind and tailwind colours show through, as the legend has them.
      { lines: points ? [points.map((p) => [p.lon, p.lat])] : [], width: 10 },
    );
    // The grid points with a forecast, for the tests.
    document.body.dataset.windArrows = String(windArrowFeatures(grid, forecast.series, time).features.length);
    document.body.dataset.windStreaks = String(flow.streaks);
  }

  async function loadView(map) {
    if (!on()) return;
    const bounds = map.getBounds();
    grid = windGrid([bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()], map.getZoom());
    zoomHint.hidden = grid.arrows.length > 0;
    drawWind(map);
    if (!grid.cells.length || forecast.has(grid.cells)) return;
    try {
      await forecast.load(grid.cells);
      if (!on()) return;
      say(null);
      warned = false;
      document.body.dataset.wind = 'on';
    } catch (error) {
      failed(error);
    }
    drawWind(map);
  }

  // ------------------------------------------------------------- the route

  function rideStart() {
    const value = startInput.value ? new Date(startInput.value).getTime() : NaN;
    return Number.isFinite(value) ? value : nextHour(Date.now());
  }

  function rideSpeed() {
    const speed = Number(speedInput.value);
    return speed >= 5 && speed <= 60 ? speed : DEFAULT_SPEED;
  }

  function drawKey(result) {
    const classes = [...ROUTE_WIND_CLASSES, ROUTE_WIND_UNKNOWN].filter((c) => c !== ROUTE_WIND_UNKNOWN || result.summary.share.unknown > 0);
    key.replaceChildren(
      ...classes.map((c) => {
        const row = element('li');
        const swatch = element('i', 'route-stretch');
        swatch.style.background = c.color;
        row.append(swatch, element('span', null, c.label), element('small', null, percent(result.summary.share[c.id])));
        return row;
      }),
    );
  }

  function describeRide({ summary: s }, read) {
    const parts = [`Finish about ${when.format(s.finish)}.`];
    if (s.known === 0) {
      parts.push(read ? 'The forecast does not reach that far yet.' : 'The wind forecast could not be read.');
      return parts.join(' ');
    }
    const head = s.share['strong-head'] + s.share.head;
    const tail = s.share['strong-tail'] + s.share.tail;
    parts.push(`Headwind ${percent(head)} of the way, tailwind ${percent(tail)}.`);
    if (s.worst) parts.push(`Strongest headwind ${Math.abs(s.worst.along).toFixed(1)} m/s around ${km(s.worst.at)} (${clock.format(s.worst.time)}).`);
    if (s.gust && s.gust.speed >= 8) parts.push(`Gusts up to ${Math.round(s.gust.speed)} m/s around ${km(s.gust.at)}.`);
    if (s.crossStrong >= 0.05) parts.push(`Strong wind from the side for ${percent(s.crossStrong)}.`);
    if (s.known < 0.999) parts.push(`No forecast yet for the last ${percent(1 - s.known)}.`);
    return parts.join(' ');
  }

  async function drawRoute(map) {
    if (!on() || !points) {
      ride = null;
      map.getSource(ROUTE)?.setData({ type: 'FeatureCollection', features: [] });
      delete document.body.dataset.windRoute;
      return;
    }
    const cells = routeCells(points);
    const options = { start: rideStart(), speedKmh: rideSpeed() };
    summary.textContent = 'Reading the forecast along the route…';
    let read = true;
    try {
      await forecast.load(cells);
    } catch (error) {
      read = false;
      failed(error);
    }
    if (!on() || !points) return;
    ride = routeWind(points, options, forecast.series);
    map.getSource(ROUTE)?.setData(routeWindFeatures(ride));
    drawKey(ride);
    summary.textContent = describeRide(ride, read);
    document.body.dataset.windRoute = ride.summary.known > 0 ? 'ready' : 'beyond';
  }

  // ------------------------------------------------------------- switching

  async function apply() {
    const showing = on();
    showLegendSection('legend-wind', showing);
    setting.set('wind', showing ? 'on' : null);
    const map = await mapReady;
    clearInterval(timer);
    timer = null;
    if (!showing) {
      flow?.remove();
      for (const id of [ROUTE]) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'none');
      document.body.dataset.wind = 'off';
      return;
    }
    addLayers(map);
    for (const id of [ROUTE]) map.setLayoutProperty(id, 'visibility', 'visible');
    warned = false;
    if (document.body.dataset.wind !== 'failed') document.body.dataset.wind = 'loading';
    showLabel();
    await loadView(map);
    if (document.body.dataset.wind === 'loading') document.body.dataset.wind = 'on';
    await drawRoute(map);
    if (!on()) return;
    clearInterval(timer);
    timer = setInterval(async () => {
      if (document.hidden || !on()) return;
      // A chosen hour that has gone by gives way to now.
      if (chosen !== null && chosen < sliderTime(Date.now(), 0)) chosen = null;
      showLabel();
      await loadView(map);
      await drawRoute(map);
    }, REFRESH_MS);
  }

  mapReady.then((map) => {
    // The flowing wind no longer fits once the map moves: hidden until it stops.
    map.on('movestart', () => {
      clearTimeout(settle);
      flow?.hide();
    });
    map.on('resize', () => {
      flow?.hide();
      if (!on()) return;
      clearTimeout(settle);
      settle = setTimeout(() => loadView(map), SETTLE_MS);
    });
    map.on('moveend', () => {
      if (!on()) return;
      clearTimeout(settle);
      settle = setTimeout(() => loadView(map), SETTLE_MS);
    });
  });

  slider.addEventListener('input', async () => {
    const hours = Math.min(Math.max(Number(slider.value), 0), WIND_SLIDER_HOURS);
    chosen = hours === 0 ? null : sliderTime(Date.now(), hours);
    showLabel();
    drawWind(await mapReady);
  });
  nowButton.addEventListener('click', async () => {
    chosen = null;
    showLabel();
    drawWind(await mapReady);
  });

  startInput.addEventListener('change', async () => {
    const map = await mapReady;
    // The arrows go to the hour the ride starts, to show what it sets off into.
    const start = Math.floor(rideStart() / 3600000) * 3600000;
    const hours = (start - sliderTime(Date.now(), 0)) / 3600000;
    if (hours >= 0 && hours <= WIND_SLIDER_HOURS) {
      chosen = hours === 0 ? null : start;
      showLabel();
      drawWind(map);
    }
    await drawRoute(map);
  });
  speedInput.addEventListener('change', async () => {
    setting.set('wind-speed', String(rideSpeed()));
    await drawRoute(await mapReady);
  });

  toggle.addEventListener('change', apply);
  toggle.checked = setting.get('wind') === 'on';
  if (toggle.checked) apply();

  return {
    /** A route was shown: the wind along it is worked out while the layer is on. */
    async setRoute(routePoints) {
      points = routePoints?.length > 1 ? routePoints : null;
      routeBox.hidden = !points;
      const now = Date.now();
      startInput.min = localInputValue(nextHour(now) - 3600000);
      startInput.max = localInputValue(sliderTime(now, WIND_SLIDER_HOURS + 12));
      if (!startInput.value || rideStart() < now - 3600000) startInput.value = localInputValue(nextHour(now));
      const map = await mapReady;
      // The new route is kept clear of the wind.
      drawWind(map);
      await drawRoute(map);
    },

    /** What the wind does at a distance along the route, for the readout under the profile; null when off. */
    feltAt(d) {
      if (!on() || !ride) return null;
      const stretch = stretchAt(ride, d);
      return stretch ? describeFelt(stretch) : null;
    },

    /** A box about the wind at a clicked spot, or null when the layer is off or has nothing there. */
    popupContent(lngLat) {
      if (!on()) return null;
      const time = shownTime();
      // The model's own grid where it has been read (along the route, or zoomed in), else the view's.
      const wind = windAtSpot(forecast.series, lngLat.lat, lngLat.lng, time) ?? (grid ? windAtSpot(forecast.series, lngLat.lat, lngLat.lng, time, grid.dataStep) : null);
      if (!wind) return null;
      const box = element('div', 'wind-popup');
      box.append(element('strong', null, `Wind, ${when.format(time)}`), element('span', null, describeWind(wind)));
      return box;
    },
  };
}
