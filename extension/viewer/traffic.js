// The road traffic layer: what the data is, how it is drawn, and how one
// road's numbers are read. No map or page code here, so Node tests can use it.
//
// The data is Japan's Road Traffic Census of autumn 2021 (令和3年度 全国道路・
// 街路交通情勢調査), published by the Ministry of Land, Infrastructure,
// Transport and Tourism. It has measured or estimated traffic for every
// section of expressway, national road, prefectural road and main
// designated-city road. Small local roads are not in it.
//
// The vector tiles are the ones built and hosted by
// https://github.com/shiwaku/mlit-road-traffic-census-converter, read straight
// from one PMTiles file with HTTP range requests. The property names below
// are the census's own column names, full-width characters included, and
// must match the tiles exactly.

export const TRAFFIC_TILES_URL =
  'https://shi-works.com/pmtiles/mlit-road-traffic-census/traffic_census_2021_converted.pmtiles';

export const TRAFFIC_SOURCE_LAYER = 'traffic_census_2021';

export const TRAFFIC_FIELDS = {
  /** Vehicles in 24 hours, both directions. */
  vehicles: '２４時間自動車類交通量（上下合計）／合計（台）',
  /** Of those, large vehicles (trucks and buses). */
  largeVehicles: '２４時間自動車類交通量（上下合計）／大型車（台）',
  /** Share of large vehicles in the 12 daytime hours, in percent. */
  largeShare: '昼間１２時間大型車混入率（％）',
  /** For example 「3：一般国道」. */
  roadType: '道路種別',
  roadName: '路線名',
  lanes: '車線数',
};

// The census is under Japan's Public Data License 1.0, which asks for the
// source to be named and for processing to be stated, with who did it. The
// road lines are MLIT's too: the converter takes them from the ministry's own
// census map.
export const TRAFFIC_ATTRIBUTION =
  '出典：<a href="https://www.mlit.go.jp/road/census/r3/index.html" target="_blank" rel="noopener">国土交通省 令和3年度 全国道路・街路交通情勢調査</a>' +
  '（<a href="https://www.mlit.go.jp/link.html" target="_blank" rel="noopener">PDL1.0</a>）を' +
  '<a href="https://github.com/shiwaku/mlit-road-traffic-census-converter" target="_blank" rel="noopener">shiwaku</a> がタイルに加工、本ビューアが色分けして表示';

// One hue, light to dark, so the order reads from the colour alone. It is
// purple because the route is blue and the base maps draw their own roads in
// yellow, orange, red and green. The lines are also wider the busier the
// road, and sit on a white edge so they show on the aerial photo.
//
// The thresholds are a starting guess, not a standard.
export const TRAFFIC_CLASSES = [
  { id: 'quiet', from: 1, label: 'Under 1,000', note: 'quiet', color: '#c586e0', width: 2 },
  { id: 'moderate', from: 1000, label: '1,000 to 5,000', note: null, color: '#a14fce', width: 2.7 },
  { id: 'busy', from: 5000, label: '5,000 to 10,000', note: null, color: '#7a29a8', width: 3.4 },
  { id: 'heavy', from: 10000, label: 'Over 10,000', note: 'heavy', color: '#48106a', width: 4.2 },
];

export const TRAFFIC_NO_COUNT = { id: 'no-count', label: 'In the census, no count', color: '#8d96a0', width: 1.8 };
export const TRAFFIC_MOTORWAY = { id: 'motorway', label: 'Expressway (no bicycles)', color: '#6b737c', width: 2 };

const ROAD_TYPES = {
  1: 'Expressway',
  2: 'Urban expressway',
  3: 'National road',
  4: 'Main prefectural road',
  5: 'Main city road',
  6: 'Prefectural road',
  7: 'City road',
};
const MOTORWAY_TYPES = ['1', '2'];

// ------------------------------------------------------------ reading values

/**
 * A count from the tiles as a number, or null. Values may arrive as numbers
 * or as text.
 *
 * This reads text exactly the way the map's own `to-number` does, and no
 * more generously, so that a road's popup can never disagree with its colour.
 * Text the map cannot read as a number, such as "14,200" or full-width
 * digits, is "no count" in both places.
 */
export function toCount(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** The class a daily vehicle count falls in, or null when there is no count. */
export function trafficClass(vehicles) {
  if (vehicles === null || !(vehicles >= 1)) return null;
  let found = TRAFFIC_CLASSES[0];
  for (const c of TRAFFIC_CLASSES) if (vehicles >= c.from) found = c;
  return found;
}

/**
 * The leading digit of 「3：一般国道」, as text, or null. Like the map's
 * expressway filter, it looks at the first character as it is.
 */
function roadTypeCode(value) {
  const code = String(value ?? '')[0];
  return code && ROAD_TYPES[code] ? code : null;
}

/**
 * What to show for one road section.
 * @param {Record<string, unknown>} properties a tile feature's properties
 */
export function describeRoad(properties) {
  const p = properties ?? {};
  const code = roadTypeCode(p[TRAFFIC_FIELDS.roadType]);
  const motorway = MOTORWAY_TYPES.includes(code);
  const vehicles = toCount(p[TRAFFIC_FIELDS.vehicles]);
  const counted = vehicles !== null && vehicles >= 1;
  const largeVehicles = toCount(p[TRAFFIC_FIELDS.largeVehicles]);
  const largeShare = toCount(p[TRAFFIC_FIELDS.largeShare]);
  const lanes = toCount(p[TRAFFIC_FIELDS.lanes]);
  const name = typeof p[TRAFFIC_FIELDS.roadName] === 'string' ? p[TRAFFIC_FIELDS.roadName].trim() : '';
  return {
    name: name || null,
    type: code ? ROAD_TYPES[code] : null,
    motorway,
    vehicles: counted ? vehicles : null,
    largeVehicles: counted && largeVehicles !== null && largeVehicles >= 0 ? largeVehicles : null,
    largeShare: largeShare !== null && largeShare >= 0 && largeShare <= 100 ? largeShare : null,
    lanes: lanes !== null && lanes >= 1 ? lanes : null,
    class: motorway ? null : trafficClass(counted ? vehicles : null),
  };
}

// ------------------------------------------------------------------ drawing

export const TRAFFIC_SOURCE_ID = 'traffic';

/** The source for the map style. `url` is the address of the PMTiles file. */
export function trafficSource(url = TRAFFIC_TILES_URL) {
  return { type: 'vector', url: `pmtiles://${url}`, attribution: TRAFFIC_ATTRIBUTION };
}

/** Roads appear from this map zoom. Further out there are too many to read. */
export const TRAFFIC_MIN_ZOOM = 6;

// A missing or unreadable count becomes 0, which no real section has.
const VEHICLES = [
  'case',
  ['has', TRAFFIC_FIELDS.vehicles],
  ['to-number', ['get', TRAFFIC_FIELDS.vehicles], 0],
  0,
];
const IS_MOTORWAY = [
  'in',
  ['slice', ['to-string', ['get', TRAFFIC_FIELDS.roadType]], 0, 1],
  ['literal', MOTORWAY_TYPES],
];

const byClass = (key) => [
  'step',
  VEHICLES,
  TRAFFIC_NO_COUNT[key],
  ...TRAFFIC_CLASSES.flatMap((c) => [c.from, c[key]]),
];

/** Line width that grows with zoom. `width` is the width at zoom 11. */
const zoomed = (width, extra = 0) => [
  'interpolate',
  ['linear'],
  ['zoom'],
  6,
  ['+', ['*', width, 0.45], extra],
  11,
  ['+', width, extra],
  15,
  ['+', ['*', width, 1.9], extra],
];

const round = { 'line-cap': 'round', 'line-join': 'round' };

/** Layers to draw under the route, bottom first. Ids all start "traffic-". */
export function trafficLayers() {
  const base = {
    source: TRAFFIC_SOURCE_ID,
    'source-layer': TRAFFIC_SOURCE_LAYER,
    type: 'line',
    minzoom: TRAFFIC_MIN_ZOOM,
  };
  const roads = ['!', IS_MOTORWAY];
  return [
    {
      ...base,
      id: 'traffic-edge',
      // Not under expressways: a white edge would make them stand out.
      filter: roads,
      layout: { ...round, 'line-sort-key': VEHICLES },
      paint: { 'line-color': '#ffffff', 'line-opacity': 0.85, 'line-width': zoomed(byClass('width'), 2) },
    },
    {
      ...base,
      id: 'traffic-motorway',
      filter: IS_MOTORWAY,
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': TRAFFIC_MOTORWAY.color,
        'line-width': zoomed(TRAFFIC_MOTORWAY.width),
        'line-dasharray': [2, 1.5],
      },
    },
    {
      ...base,
      id: 'traffic-roads',
      filter: roads,
      // Busier roads are drawn last, so they stay visible where roads meet.
      layout: { ...round, 'line-sort-key': VEHICLES },
      paint: { 'line-color': byClass('color'), 'line-width': zoomed(byClass('width')) },
    },
  ];
}

/** The layers a click or hover should look for roads in. */
export const TRAFFIC_HIT_LAYERS = ['traffic-roads', 'traffic-motorway'];

/**
 * The roads drawn for a map where they lie on top of someone else's roads
 * and route, as on Strava's route builder: no white edge, thin, see-through,
 * and from zoom 12 drawn as a pair of lines, one on each side of the road,
 * so the road, the route on it and the heatmap stay in sight between them
 * (one thin line down the middle further out). Ids and source
 * as in trafficLayers(), plus a mirrored "-pair" layer for each.
 *
 * @param {{opacity?: number}} [options] how strongly the lines are drawn, 0.2 to 1
 */
export function trafficBesideLayers({ opacity = 0.7 } = {}) {
  const strength = Math.min(1, Math.max(0.2, Number.isFinite(opacity) ? opacity : 0.7));
  const THIN = 0.45;
  // Zoom, how much wider than at zoom 11, and the gap between the road's middle and each line.
  const stops = [
    [6, 0.45, 1],
    [11, 1, 3],
    [15, 1.9, 5],
  ];
  const width = (w) => ['interpolate', ['linear'], ['zoom'], ...stops.flatMap(([z, f]) => [z, ['*', w, f * THIN]])];
  // Further out than PAIR_FROM, one line down the road's middle: the gap could
  // not hold a route there, and two lines would tangle on hairpins and loops.
  const PAIR_FROM = 12;
  const at = (w, f, gap, side) => ['*', side, ['+', ['*', w, (f * THIN) / 2], gap]];
  const offset = (w, side) => ['interpolate', ['linear'], ['zoom'], PAIR_FROM - 0.01, 0, PAIR_FROM, at(w, 1.225, 3.5, side), 15, at(w, 1.9, 5, side)];
  const base = {
    source: TRAFFIC_SOURCE_ID,
    'source-layer': TRAFFIC_SOURCE_LAYER,
    type: 'line',
    minzoom: TRAFFIC_MIN_ZOOM,
  };
  const motorway = (side) => ({
    ...base,
    id: side > 0 ? 'traffic-motorway' : 'traffic-motorway-pair',
    ...(side > 0 ? {} : { minzoom: PAIR_FROM }),
    filter: IS_MOTORWAY,
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: {
      'line-color': TRAFFIC_MOTORWAY.color,
      'line-width': width(TRAFFIC_MOTORWAY.width),
      'line-offset': offset(TRAFFIC_MOTORWAY.width, side),
      'line-dasharray': [2, 1.5],
      'line-opacity': strength,
    },
  });
  const roads = (side) => ({
    ...base,
    id: side > 0 ? 'traffic-roads' : 'traffic-roads-pair',
    ...(side > 0 ? {} : { minzoom: PAIR_FROM }),
    filter: ['!', IS_MOTORWAY],
    // Butt ends: round ends of see-through sections overlap into dark dots where they meet.
    layout: { 'line-cap': 'butt', 'line-join': 'round', 'line-sort-key': VEHICLES },
    paint: {
      'line-color': byClass('color'),
      'line-width': width(byClass('width')),
      'line-offset': offset(byClass('width'), side),
      'line-opacity': strength,
    },
  });
  return [motorway(1), motorway(-1), roads(1), roads(-1)];
}

/** The layers a hover should look for roads in, for trafficBesideLayers(). */
export const TRAFFIC_BESIDE_HIT_LAYERS = ['traffic-roads', 'traffic-roads-pair', 'traffic-motorway', 'traffic-motorway-pair'];
