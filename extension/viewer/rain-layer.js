// The rain layer on the page and the map: its switch, time slider, legend,
// and loading JMA's rain pictures. What the pictures are and how their times
// are read lives in rain.js.

import * as maplibregl from '../vendor/maplibre/maplibre-gl.mjs';

import { $, element, setting, showLegendSection } from './dom.js';
import {
  RAIN_ATTRIBUTION,
  RAIN_BASE_URL,
  RAIN_BOUNDS,
  RAIN_MAX_ZOOM,
  RAIN_MIN_ZOOM,
  RAIN_SCALE,
  describeFrame,
  parentTile,
  parseRainTileAddress,
  rainFrames,
  rainTileTemplate,
  rainTileUrl,
  rainTimesUrls,
} from './rain.js';

const SOURCE = 'rain';
const LAYER = 'rain';
const TILE = 256;
/** How often to look for a newer picture while the layer is on. */
const REFRESH_MS = 150 * 1000;

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });

function buildScale() {
  const scale = $('rain-scale');
  scale.replaceChildren(
    ...RAIN_SCALE.map(({ from, color }) => {
      const step = element('li');
      const swatch = element('i');
      swatch.style.background = color;
      step.append(swatch, element('span', null, String(from)));
      return step;
    }),
  );
}

/**
 * Wire up the rain switch. Nothing is requested from JMA until the layer is
 * first switched on.
 *
 * @param {Promise<import('../vendor/maplibre/maplibre-gl.mjs').Map>} mapReady resolves once the style has loaded
 * @param {{toast: (message: string) => void}} options
 */
export function initRain(mapReady, { toast }) {
  const toggle = $('rain-toggle');
  const slider = $('rain-slider');
  const label = $('rain-label');
  const latestButton = $('rain-latest');
  buildScale();

  // For the tests, which stand in for JMA with their own website.
  const base = setting.get('rain-url') || RAIN_BASE_URL;

  let frames = [];
  let latest = -1;
  let index = -1;
  /** True while the slider sits on the newest picture and should stay there. */
  let following = true;
  let shownKey = null;
  /** The frame on the map. */
  let shown = null;
  let timer = null;
  let refreshes = 0;
  let protocolAdded = false;
  let warned = false;

  // ------------------------------------------------------- loading tiles

  let delivered = 0;
  let blank = null;

  const blankTile = () => (blank ??= createImageBitmap(new ImageData(1, 1)));

  /** A tile's picture as a file, or null when JMA has none there. */
  async function fetchTile(frame, z, x, y, signal) {
    const response = await fetch(rainTileUrl(base, frame, z, x, y), { signal });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Rain tile request failed: ${response.status}`);
    return response.blob();
  }

  /** Parent pictures on their way: the four tiles cut from one share a single request. */
  const parents = new Map();

  function fetchParent(frame, z, x, y) {
    const key = rainTileUrl(base, frame, z, x, y);
    let pending = parents.get(key);
    if (!pending) {
      // Not tied to one tile's cancel signal: the others still want it.
      pending = fetchTile(frame, z, x, y).finally(() => parents.delete(key));
      parents.set(key, pending);
    }
    return pending;
  }

  /** One frame's picture for tile z/x/y, or null where there is none. */
  async function picture(frame, z, x, y, signal) {
    if (z % 2 === 0) {
      const file = await fetchTile(frame, z, x, y, signal);
      return file ? createImageBitmap(file) : null;
    }
    // JMA publishes even zoom levels only, and answers for an odd one with a
    // blank picture (200, not 404), so cut this tile out of its parent.
    if (z <= RAIN_MIN_ZOOM) return null;
    const parent = parentTile(z, x, y);
    const file = await fetchParent(frame, parent.z, parent.x, parent.y);
    if (!file) return null;
    const half = TILE / 2;
    return createImageBitmap(file, parent.left * half, parent.top * half, half, half, {
      resizeWidth: TILE,
      resizeHeight: TILE,
      resizeQuality: 'pixelated',
    });
  }

  async function loadTile({ url }, abort) {
    const address = parseRainTileAddress(url);
    if (!address) throw new Error(`Not a rain tile address: ${url}`);
    const { z, x, y } = address;
    let frame = address;
    for (;;) {
      const image = await picture(frame, z, x, y, abort.signal);
      // MapLibre does not cancel a tile's earlier request when the frame
      // changes, and keeps whichever answer arrives last. Answer with the
      // frame shown now, so a slow earlier frame cannot paint over it.
      if (!shown || (shown.basetime === frame.basetime && shown.validtime === frame.validtime)) {
        if (image) {
          // For the tests: how many pictures reached the map, and the last one's zoom and time.
          document.body.dataset.rainTiles = String(++delivered);
          document.body.dataset.rainTileZoom = String(z);
          document.body.dataset.rainTileFrame = frame.validtime;
        }
        return { data: image ?? (await blankTile()) };
      }
      frame = shown;
    }
  }

  // ------------------------------------------------------- showing a frame

  function show(map) {
    const frame = frames[index];
    if (!frame) return;

    slider.max = String(frames.length - 1);
    slider.value = String(index);
    slider.disabled = frames.length < 2;
    latestButton.disabled = index === latest;
    label.textContent = `${clock.format(frame.time)} · ${describeFrame(frame, frames[latest].time)}`;
    label.classList.toggle('forecast', frame.forecast);

    const key = `${frame.basetime}/${frame.validtime}`;
    if (key === shownKey) return;
    shownKey = key;
    shown = frame;
    document.body.dataset.rainFrame = frame.validtime;

    const tiles = [rainTileTemplate(frame)];
    const source = map.getSource(SOURCE);
    if (source) {
      source.setTiles(tiles);
      return;
    }
    if (!protocolAdded) {
      maplibregl.addProtocol('jmarain', loadTile);
      protocolAdded = true;
    }
    map.addSource(SOURCE, {
      type: 'raster',
      tiles,
      tileSize: TILE,
      minzoom: RAIN_MIN_ZOOM,
      maxzoom: RAIN_MAX_ZOOM,
      bounds: RAIN_BOUNDS,
      attribution: RAIN_ATTRIBUTION,
    });
    // Over the base map, under the traffic roads and the route.
    const above = ['traffic-edge', 'route-casing'].find((id) => map.getLayer(id));
    map.addLayer(
      {
        id: LAYER,
        type: 'raster',
        source: SOURCE,
        paint: { 'raster-opacity': 0.7, 'raster-resampling': 'nearest', 'raster-fade-duration': 0 },
      },
      above,
    );
  }

  async function readList(url) {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Rain times request failed: ${response.status}`);
    return response.json();
  }

  async function refresh(map) {
    // A tab nobody is looking at does not keep asking; see visibilitychange.
    if (document.hidden) return;
    // Two refreshes can overlap (the timer, the tab coming back). Only the
    // one started last may change what is shown.
    const run = ++refreshes;
    const urls = rainTimesUrls(base);
    try {
      const past = await readList(urls.past);
      // Without the forecast list there is still the past hour to show.
      const forecast = await readList(urls.forecast).catch(() => []);
      const next = rainFrames(past, forecast);
      if (next.latest < 0) throw new Error('JMA listed no rain pictures');
      if (!toggle.checked || run !== refreshes) return;

      const shownTime = frames[index]?.time;
      frames = next.frames;
      latest = next.latest;
      const same = frames.findIndex((f) => f.time === shownTime);
      if (following || same < 0) {
        index = latest;
        following = true;
      } else {
        index = same;
      }
      warned = false;
      document.body.dataset.rain = 'on';
      show(map);
    } catch (error) {
      console.error('Could not load the rain radar', error);
      if (!toggle.checked || run !== refreshes) return;
      document.body.dataset.rain = 'failed';
      if (frames.length === 0) label.textContent = 'not available';
      if (!warned) toast('The rain radar could not be loaded. Check the connection, then switch Rain off and on.');
      warned = true;
    }
  }

  async function apply() {
    const on = toggle.checked;
    showLegendSection('legend-rain', on);
    setting.set('rain', on ? 'on' : null);
    const map = await mapReady;
    clearInterval(timer);
    timer = null;
    if (map.getLayer(LAYER)) map.setLayoutProperty(LAYER, 'visibility', on ? 'visible' : 'none');
    if (!on) {
      document.body.dataset.rain = 'off';
      return;
    }
    if (frames.length === 0) label.textContent = 'loading';
    warned = false;
    await refresh(map);
    if (!toggle.checked) return;
    // Cleared again here: the switch may have been flipped twice meanwhile.
    clearInterval(timer);
    timer = setInterval(() => refresh(map), REFRESH_MS);
  }

  document.addEventListener('visibilitychange', async () => {
    if (!document.hidden && toggle.checked) refresh(await mapReady);
  });

  slider.addEventListener('input', async () => {
    index = Math.min(Math.max(Number(slider.value), 0), frames.length - 1);
    following = index === latest;
    show(await mapReady);
  });
  latestButton.addEventListener('click', async () => {
    index = latest;
    following = true;
    show(await mapReady);
  });

  toggle.addEventListener('change', apply);
  toggle.checked = setting.get('rain') === 'on';
  if (toggle.checked) apply();
}
