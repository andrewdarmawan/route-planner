// The blossom layer on the page and the map: its switch, the day it shows,
// its dots and the details of a clicked spot. (Autumn colours are in
// reports-layer.js.) Which trees there are, how
// their dates are worked out and what a spot looks like on a day lives in
// seasons.js.

import { $, element, setting, showLegendSection } from './dom.js';
import {
  SEASON_KINDS,
  SEASON_LAYERS,
  SEASON_STAGES,
  SEASONS_ATTRIBUTION,
  SEASONS_DATES_URL,
  SEASONS_SPOTS_URL,
  aboutDay,
  describeSpot,
  formatDay,
  parseDay,
  readSeasonDates,
  readSeasonSpots,
  spotDates,
  spotOn,
  stageColor,
} from './seasons.js';
import { osmUrl, shopsDataDate } from './shops.js';

/** Spots out of season are only drawn from about this zoom, so the ones in season stand out across the country. */
const OFF_SEASON_ZOOM = 8;

/** Today's date in Japan, as "2027-03-24". */
export const todayInJapan = (now = Date.now()) => formatDay(now + 9 * 3600000);

/**
 * The two data files, read, with each spot's usual dates worked out once
 * (they do not depend on the day shown). Strava's map pages use it too.
 */
export function readSeasonData(spotsFile, datesFile) {
  const read = readSeasonSpots(spotsFile);
  const dates = readSeasonDates(datesFile);
  return {
    osm: read.osm ?? read.generated,
    dates,
    spots: read.spots.map((spot) => ({ spot, estimate: spotDates(spot, dates.kinds[spot.kind]) })),
  };
}

/**
 * The spots as they look on one day, as map features, and how many of each
 * kind are at their best. Strava's map pages use it too.
 * @param {{spot: object, estimate: object|null}[]} spots
 * @param {number} time the day, as a time
 * @param {string[]} [kinds] the kinds of tree to draw; all of them if left out.
 *     A feature's `index` is the spot's place among all the spots either way.
 */
export function seasonFeatures(spots, time, kinds = SEASON_KINDS.map((kind) => kind.id)) {
  const best = Object.fromEntries(kinds.map((kind) => [kind, 0]));
  const features = [];
  spots.forEach(({ spot, estimate }, index) => {
    if (!kinds.includes(spot.kind)) return;
    const stage = spotOn(spot.kind, estimate, time)?.stage ?? 'off';
    if (stage === 'peak') best[spot.kind] += 1;
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [spot.lon, spot.lat] },
      properties: {
        index,
        stage,
        color: stageColor(spot.kind, stage),
        ring: SEASON_KINDS.find((kind) => kind.id === spot.kind).color,
        // A place only known by its name is drawn a little smaller than mapped trees.
        size: SEASON_STAGES[stage].size * (spot.source === 'place' ? 0.8 : 1),
        // The best on top.
        order: -SEASON_STAGES[stage].rank,
      },
    });
  });
  return { collection: { type: 'FeatureCollection', features }, best };
}

/** What a legend says beside a kind of tree: how many spots are at their best. */
export const bestCount = (count, layer) => (count > 0 ? `${count.toLocaleString('en-US')} ${layer.best}` : `none ${layer.best}`);

/** The map layer that draws the dots. Strava's map pages use it too. */
export function seasonsLayer(id, source) {
  const off = ['==', ['get', 'stage'], 'off'];
  const fade = (seen, hidden) => ['interpolate', ['linear'], ['zoom'], OFF_SEASON_ZOOM - 1, ['case', off, hidden, seen], OFF_SEASON_ZOOM, ['case', off, 0.75, seen]];
  return {
    id,
    type: 'circle',
    source,
    layout: { 'circle-sort-key': ['get', 'order'] },
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, ['*', ['get', 'size'], 0.35], 9, ['*', ['get', 'size'], 0.8], 13, ['*', ['get', 'size'], 1.25]],
      'circle-color': ['get', 'color'],
      'circle-opacity': fade(0.95, 0),
      'circle-stroke-color': ['get', 'ring'],
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 4, 0.5, 9, 1.2, 13, 1.6],
      'circle-stroke-opacity': fade(1, 0),
    },
  };
}

/** Spots out of season are not drawn far out, so are not offered there. */
export const seasonSpotShown = (properties, zoom) => properties?.stage !== 'off' || zoom >= OFF_SEASON_ZOOM - 0.5;

/** What the popup says about a clicked spot. */
export function seasonPopupContent(spot) {
  const box = element('div', 'road-popup season-popup');
  box.append(element('strong', null, spot.title));
  if (spot.kind) box.append(element('span', 'kind', spot.kind));
  const stage = element('p', 'stage');
  const dot = element('i');
  dot.style.background = spot.color;
  dot.style.borderColor = spot.ring;
  const words = element('span');
  words.append(element('b', null, spot.stageLabel), ` on ${spot.day}`);
  stage.append(dot, words);
  box.append(stage);
  if (spot.lines.length) {
    const dates = element('p', 'dates');
    spot.lines.forEach((line, index) => {
      if (index) dates.append(element('br'));
      dates.append(line);
    });
    box.append(dates);
  }
  if (spot.basis) box.append(element('p', 'source', `${spot.basis} A rule of thumb: expect several days either way.`));
  const source = element('p', 'source');
  if (spot.osmUrl) {
    const link = element('a', null, 'OpenStreetMap');
    link.href = spot.osmUrl;
    link.target = '_blank';
    link.rel = 'noopener';
    source.append(`${spot.how}. From `, link, '.');
  } else {
    source.textContent = `${spot.how}. From OpenStreetMap.`;
  }
  box.append(source);
  if (spot.reports) {
    // The dates above are worked out, not seen: say where to read what the place itself reports.
    const reports = element('p', 'source');
    const link = element('a', null, spot.reports.name);
    link.href = spot.reports.url;
    link.target = '_blank';
    link.rel = 'noopener';
    reports.append('Reports from the places themselves: ', link, '.');
    box.append(reports);
  }
  return box;
}

/**
 * Wire up the switches of the layers in SEASON_LAYERS (now only blossom).
 * Nothing is downloaded until one of them is first switched on; then the two
 * data files for all of Japan are downloaded once, for all.
 *
 * @param {Promise<import('../vendor/maplibre/maplibre-gl.mjs').Map>} mapReady resolves once the style has loaded
 * @param {{toast: (message: string) => void, onChange?: () => void}} options
 *     `onChange` is called when a layer is switched off or shows another
 *     day, so that a popup about a spot can be closed
 * @returns {{at: (map: object, point: {x: number, y: number}) => object|null, layer: (id: string) => object}}
 *     `at` gives the spot drawn at a place on the screen, described for the
 *     popup; `layer` gives one of the layers, to ask whether it is
 *     showing today (`showsToday`) and to hear when that changes (`listen`)
 */
export function initSeasons(mapReady, options) {
  // For the tests, and for anyone keeping their own copies of the data files.
  const spotsUrl = setting.get('seasons-spots-url') || SEASONS_SPOTS_URL;
  const datesUrl = setting.get('seasons-dates-url') || SEASONS_DATES_URL;

  /** The data once downloaded, or the download on its way. */
  let loading = null;
  async function download() {
    const get = async (url, what) => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Seasons ${what} request failed: ${response.status}`);
      return response.json();
    };
    const [spotsFile, datesFile] = await Promise.all([get(spotsUrl, 'spots'), get(datesUrl, 'dates')]);
    return readSeasonData(spotsFile, datesFile);
  }
  const load = () => {
    loading ??= download().then(
      (loaded) => {
        // A layer whose try failed earlier can use this download too, without being switched off and on.
        setTimeout(() => {
          for (const layer of layers) layer.retry();
        });
        return loaded;
      },
      (error) => {
        // Forget the failure, so switching off and on tries again.
        loading = null;
        throw error;
      },
    );
    return loading;
  };

  // Up to version 0.9 blossom and autumn colours were one layer, "Seasons".
  // Autumn is left off: it now reads tenki.jp, which should only start when asked for.
  if (setting.get('seasons') === 'on') for (const layer of SEASON_LAYERS) setting.set(layer.id, 'on');
  setting.set('seasons', null);

  const layers = [];
  for (const layer of SEASON_LAYERS) layers.push(initSeasonLayer(layer, mapReady, load, options));
  return {
    at(map, point) {
      const found = layers.map((layer) => ({ layer, spot: layer.at(map, point) })).filter((one) => one.spot);
      if (found.length < 2) return found[0]?.spot ?? null;
      // A spot of each under the click: the one drawn on top, which is the layer switched on last.
      const order = map.getStyle().layers.map((one) => one.id);
      found.sort((a, b) => order.indexOf(b.layer.mapLayer) - order.indexOf(a.layer.mapLayer));
      return found[0].spot;
    },
    layer: (id) => layers.find((layer) => layer.id === id),
  };
}

/** One of the layers: its switch, its legend, its day and its dots. */
function initSeasonLayer(layer, mapReady, load, { toast, onChange = () => {} }) {
  const SOURCE = `seasons-${layer.id}`;
  const LAYER = `seasons-${layer.id}`;
  const toggle = $(`${layer.id}-toggle`);
  const dayInput = $(`${layer.id}-day`);
  const todayButton = $(`${layer.id}-today`);
  const dataNote = $(`${layer.id}-data-note`);
  const list = $(`${layer.id}-list`);
  /** What the tests read: `data-blossom`, `data-blossom-day` and so on. */
  const flag = (name, value) => {
    const key = layer.id + name;
    if (value === null) delete document.body.dataset[key];
    else document.body.dataset[key] = value;
  };
  const kinds = SEASON_KINDS.filter((kind) => layer.kinds.includes(kind.id));

  dayInput.value = todayInJapan();
  /** The day "today" was when last looked at. */
  let today = dayInput.value;
  /** The day shown, as a time. An emptied date box means today. */
  const day = () => parseDay(dayInput.value) ?? parseDay(todayInJapan());

  /** The spots of every kind, each with the dates worked out for it. */
  let spots = null;
  let dates = null;
  /** How recent the OpenStreetMap data is. */
  let loadedOsm = null;
  let wired = false;
  /** Switched on, but the data could not be downloaded. */
  let failed = false;
  /** Told when the layer is switched, or shows another day. */
  const listeners = [];
  const tell = () => listeners.forEach((listener) => listener());

  // One row for each kind of tree, with how many spots are at their best.
  const counts = {};
  list.replaceChildren(
    ...kinds.map((kind) => {
      const row = element('li');
      const dot = element('i', 'season-dot');
      dot.style.background = stageColor(kind.id, 'peak');
      dot.style.borderColor = kind.color;
      counts[kind.id] = element('small');
      row.append(dot, element('span', null, kind.label), counts[kind.id]);
      return row;
    }),
  );

  /** The spots as they look on the day shown, as map features. */
  function features() {
    const time = day();
    const { collection, best } = seasonFeatures(spots, time, layer.kinds);
    for (const kind of kinds) counts[kind.id].textContent = bestCount(best[kind.id], layer);
    flag('Best', kinds.map((kind) => best[kind.id]).join(','));
    flag('Day', formatDay(time));
    flag('Count', String(collection.features.length));
    return collection;
  }

  function addToMap(map) {
    map.addSource(SOURCE, { type: 'geojson', data: features(), attribution: SEASONS_ATTRIBUTION });
    // On top of the route, so a spot on the route is not hidden under it.
    map.addLayer(seasonsLayer(LAYER, SOURCE));
    const date = shopsDataDate(loadedOsm);
    dataNote.textContent = date ? `Trees from OpenStreetMap, ${date}.` : 'Trees from OpenStreetMap.';
  }

  function wire(map) {
    if (wired) return;
    wired = true;
    // Tells the tests that dots have reached the screen.
    map.on('idle', () => {
      if (!toggle.checked || !map.getLayer(LAYER)) return;
      flag('Drawn', String(map.queryRenderedFeatures({ layers: [LAYER] }).length));
    });
  }

  async function apply() {
    const on = toggle.checked;
    failed = false;
    showLegendSection(`legend-${layer.id}`, on);
    setting.set(layer.id, on ? 'on' : null);
    tell();
    const map = await mapReady;
    if (on && !map.getSource(SOURCE)) {
      wire(map);
      dataNote.textContent = 'Loading…';
      try {
        const loaded = await load();
        spots = loaded.spots;
        dates = loaded.dates;
        loadedOsm = loaded.osm;
        if (!map.getSource(SOURCE)) addToMap(map);
      } catch (error) {
        console.error(`Could not load the ${layer.title.toLowerCase()} data`, error);
        dataNote.textContent = 'Not available.';
        if (toggle.checked) {
          failed = true;
          flag('', 'failed');
          toast(`The ${layer.title.toLowerCase()} data could not be loaded. Check the connection, then switch ${layer.label} off and on.`);
        }
        return;
      }
    }
    if (map.getLayer(LAYER)) map.setLayoutProperty(LAYER, 'visibility', toggle.checked ? 'visible' : 'none');
    if (!toggle.checked) onChange();
    flag('Drawn', null);
    flag('', toggle.checked ? 'on' : 'off');
  }

  async function showDay() {
    todayButton.disabled = dayInput.value === todayInJapan();
    tell();
    const map = await mapReady;
    if (!spots || !map.getSource(SOURCE)) return;
    onChange();
    flag('Drawn', null);
    map.getSource(SOURCE).setData(features());
  }

  dayInput.addEventListener('change', showDay);
  todayButton.addEventListener('click', () => {
    dayInput.value = todayInJapan();
    showDay();
  });
  todayButton.disabled = true;

  // A viewer left open past midnight in Japan: a day box still on what was
  // today moves on with it, and "Today" is offered again otherwise.
  setInterval(() => {
    const now = todayInJapan();
    if (now === today) return;
    const followed = dayInput.value === today;
    today = now;
    if (followed) dayInput.value = now;
    showDay();
  }, 60000);

  toggle.addEventListener('change', apply);
  toggle.checked = setting.get(layer.id) === 'on';
  if (toggle.checked) apply();

  return {
    /** The name of this layer on the map. */
    mapLayer: LAYER,
    /** Try again after a failed download, now that the other layer's has worked. */
    retry() {
      if (failed && toggle.checked) apply();
    },
    id: layer.id,
    /** Whether the layer is on and the day it shows is today. */
    showsToday: () => toggle.checked && formatDay(day()) === todayInJapan(),
    listen: (listener) => listeners.push(listener),
    at(map, point) {
      if (!toggle.checked || !spots || !map.getLayer(LAYER)) return null;
      const reach = 4;
      const found = map.queryRenderedFeatures(
        [
          [point.x - reach, point.y - reach],
          [point.x + reach, point.y + reach],
        ],
        { layers: [LAYER] },
      );
      // Spots out of season are not shown when zoomed far out, so cannot be clicked there.
      const feature = found.find((one) => seasonSpotShown(one.properties, map.getZoom()));
      const entry = feature && spots[feature.properties.index];
      if (!entry) return null;
      const time = day();
      const kind = SEASON_KINDS.find((one) => one.id === entry.spot.kind);
      const described = describeSpot(entry.spot, dates.kinds[entry.spot.kind], time);
      return {
        ...described,
        color: stageColor(entry.spot.kind, described.stage),
        ring: kind.color,
        day: aboutDay(time),
        osmUrl: osmUrl(entry.spot.osm),
        reports: layer.reports,
      };
    },
  };
}
