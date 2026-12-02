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

// One hue, light to dark, so the order reads from the colour alone. The lines
// are also wider the busier the road, and in the viewer sit on a white edge
// so they show on the aerial photo.
//
// The hue can be chosen (TRAFFIC_COLOURS). Pink is the first choice: it
// stands apart from Strava's blue heatmap and orange route, from the viewer's
// blue route, and from the yellow, orange, red and green the base maps use
// for their own roads. Purple was the only colour up to version 0.13.
//
// The thresholds are a starting guess, not a standard.
export const TRAFFIC_COLOURS = [
  { id: 'pink', label: 'Pink', ramp: ['#f59ac8', '#e2539f', '#b8166f', '#6e0842'] },
  { id: 'purple', label: 'Purple', ramp: ['#c586e0', '#a14fce', '#7a29a8', '#48106a'] },
  { id: 'green', label: 'Green', ramp: ['#9ed99a', '#4cae4f', '#237a2b', '#0b4413'] },
  { id: 'brown', label: 'Brown', ramp: ['#e2bd8c', '#c0813f', '#8a4f1c', '#4d2808'] },
  { id: 'black', label: 'Black', ramp: ['#b5b5b5', '#7a7a7a', '#424242', '#0d0d0d'] },
];
export const TRAFFIC_DEFAULT_COLOUR = 'pink';

/** A choice from TRAFFIC_COLOURS by id, or the default one. */
export function trafficColour(id) {
  return TRAFFIC_COLOURS.find((c) => c.id === id) ?? TRAFFIC_COLOURS.find((c) => c.id === TRAFFIC_DEFAULT_COLOUR);
}

const CLASSES = [
  { id: 'quiet', from: 1, label: 'Under 1,000', note: 'quiet', width: 2 },
  { id: 'moderate', from: 1000, label: '1,000 to 5,000', note: null, width: 2.7 },
  { id: 'busy', from: 5000, label: '5,000 to 10,000', note: null, width: 3.4 },
  { id: 'heavy', from: 10000, label: 'Over 10,000', note: 'heavy', width: 4.2 },
];

/** The traffic classes, quietest first, coloured with one of TRAFFIC_COLOURS (by id). */
export function trafficClasses(colour) {
  const { ramp } = trafficColour(colour);
  return CLASSES.map((c, i) => ({ ...c, color: ramp[i] }));
}

/** The traffic classes in the default colour. */
export const TRAFFIC_CLASSES = trafficClasses();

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

const byClass = (key, classes = TRAFFIC_CLASSES) => [
  'step',
  VEHICLES,
  TRAFFIC_NO_COUNT[key],
  ...classes.flatMap((c) => [c.from, c[key]]),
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

/**
 * Layers to draw under the route, bottom first. Ids all start "traffic-".
 * @param {{colour?: string}} [options] one of TRAFFIC_COLOURS, by id
 */
export function trafficLayers({ colour } = {}) {
  const classes = trafficClasses(colour);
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
      paint: { 'line-color': byClass('color', classes), 'line-width': zoomed(byClass('width')) },
    },
  ];
}

/** The layers a click or hover should look for roads in. */
export const TRAFFIC_HIT_LAYERS = ['traffic-roads', 'traffic-motorway'];

/** Middle to middle of two dots, in dot widths. */
const DOT_GAP = 2.4;

/** How trafficBesideLayers() can draw the roads. */
export const TRAFFIC_LOOKS = [
  { id: 'dots', label: 'Dots' },
  { id: 'dot-pair', label: 'Dotted pair' },
  { id: 'pair', label: 'Lines' },
];
export const TRAFFIC_DEFAULT_LOOK = 'dots';

/**
 * The roads drawn for a map where they lie on top of someone else's roads
 * and route, as on Strava's route builder: no white edge, see-through, and
 * drawn so the road, the route on it and the heatmap stay in sight. Ids and
 * source as in trafficLayers(), plus a mirrored "-pair" layer for each.
 *
 * - "dots" (the first choice): one line of round dots down the road's
 *   middle, with gaps between them for what is underneath. The "-pair"
 *   layers are then never drawn.
 * - "dot-pair": from zoom 12 a line of dots on each side of the road (one
 *   down the middle further out).
 * - "pair": the same pair as thin solid lines (version 0.11 to 0.13).
 *
 * @param {{opacity?: number, look?: string, colour?: string}} [options] how strongly the lines are
 *   drawn (0.2 to 1), one of TRAFFIC_LOOKS and one of TRAFFIC_COLOURS, by id
 */
export function trafficBesideLayers({ opacity = 0.7, look = TRAFFIC_DEFAULT_LOOK, colour } = {}) {
  const strength = Math.min(1, Math.max(0.2, Number.isFinite(opacity) ? opacity : 0.7));
  if (!TRAFFIC_LOOKS.some((l) => l.id === look)) look = TRAFFIC_DEFAULT_LOOK;
  const classes = trafficClasses(colour);
  const dotted = look !== 'pair';
  // How wide a line or dot is, against the full line of trafficLayers().
  const THIN = look === 'pair' ? 0.45 : look === 'dot-pair' ? 0.8 : 1.1;
  // Zoom, how much wider than at zoom 11, and the gap between the road's middle and each line.
  const stops = [
    [6, 0.45, 1],
    [11, 1, 3],
    [15, 1.9, 5],
    // Dots keep growing closer in, or they shrink to specks beside the road.
    ...(dotted ? [[17, 3]] : []),
  ];
  const width = (w) => ['interpolate', ['linear'], ['zoom'], ...stops.flatMap(([z, f]) => [z, ['*', w, f * THIN]])];
  // Further out than PAIR_FROM, one line down the road's middle: the gap could
  // not hold a route there, and two lines would tangle on hairpins and loops.
  const PAIR_FROM = 12;
  const at = (w, f, gap, side) => ['*', side, ['+', ['*', w, (f * THIN) / 2], gap]];
  const offset = (w, side) =>
    look === 'dots' ? 0 : ['interpolate', ['linear'], ['zoom'], PAIR_FROM - 0.01, 0, PAIR_FROM, at(w, 1.225, 3.5, side), 15, at(w, 1.9, 5, side), ...(dotted ? [17, at(w, 3, 6, side)] : [])];
  const base = {
    source: TRAFFIC_SOURCE_ID,
    'source-layer': TRAFFIC_SOURCE_LAYER,
    type: 'line',
    minzoom: TRAFFIC_MIN_ZOOM,
  };
  const shown = (side) => (side < 0 && look === 'dots' ? 'none' : 'visible');
  const motorway = (side) => ({
    ...base,
    id: side > 0 ? 'traffic-motorway' : 'traffic-motorway-pair',
    ...(side > 0 ? {} : { minzoom: PAIR_FROM }),
    filter: IS_MOTORWAY,
    layout: { 'line-cap': 'butt', 'line-join': 'round', visibility: shown(side) },
    paint: {
      'line-color': TRAFFIC_MOTORWAY.color,
      'line-width': width(TRAFFIC_MOTORWAY.width * (dotted ? 0.6 : 1)),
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
    // Lines have butt ends: round ends of see-through sections overlap into
    // dark dots where they meet. Dots are dashes of no length with round
    // ends, one line width across, DOT_GAP widths apart (middle to middle).
    layout: { 'line-cap': dotted ? 'round' : 'butt', 'line-join': 'round', 'line-sort-key': VEHICLES, visibility: shown(side) },
    paint: {
      'line-color': byClass('color', classes),
      'line-width': width(byClass('width')),
      'line-offset': offset(byClass('width'), side),
      'line-opacity': strength,
      ...(dotted ? { 'line-dasharray': [0, DOT_GAP] } : {}),
    },
  });
  return [motorway(1), motorway(-1), roads(1), roads(-1)];
}

/** The layers a hover should look for roads in, for trafficBesideLayers(). */
export const TRAFFIC_BESIDE_HIT_LAYERS = ['traffic-roads', 'traffic-roads-pair', 'traffic-motorway', 'traffic-motorway-pair'];
