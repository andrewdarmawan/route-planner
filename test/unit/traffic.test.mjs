import assert from 'node:assert/strict';
import { test } from 'node:test';

import { expression, validateStyleMin } from '@maplibre/maplibre-gl-style-spec';

import {
  TRAFFIC_CLASSES,
  TRAFFIC_FIELDS,
  TRAFFIC_HIT_LAYERS,
  TRAFFIC_MOTORWAY,
  TRAFFIC_NO_COUNT,
  TRAFFIC_SOURCE_ID,
  TRAFFIC_ATTRIBUTION,
  TRAFFIC_MIN_ZOOM,
  TRAFFIC_SOURCE_LAYER,
  describeRoad,
  toCount,
  trafficClass,
  trafficLayers,
  trafficSource,
} from '../../extension/viewer/traffic.js';

const F = TRAFFIC_FIELDS;
const road = (vehicles, extra = {}) => ({
  [F.roadType]: '6：一般都道府県道',
  [F.roadName]: '秩父上名栗線',
  ...(vehicles === undefined ? {} : { [F.vehicles]: vehicles }),
  ...extra,
});

test('toCount reads numbers and plain numeric text, as the map does', () => {
  assert.equal(toCount(1234), 1234);
  assert.equal(toCount('1234'), 1234);
  assert.equal(toCount(' 640 '), 640);
  assert.equal(toCount('8.5'), 8.5);
  assert.equal(toCount(''), 0);
  // Not readable by the map's to-number either, so not read here.
  assert.equal(toCount('12,345'), null);
  assert.equal(toCount('１２３４５'), null);
  assert.equal(toCount('－'), null);
  assert.equal(toCount(undefined), null);
  assert.equal(toCount(null), null);
  assert.equal(toCount(true), null);
  assert.equal(toCount(Number.NaN), null);
});

test('trafficClass puts counts in the right band', () => {
  const id = (n) => trafficClass(n)?.id ?? null;
  assert.equal(id(1), 'quiet');
  assert.equal(id(999), 'quiet');
  assert.equal(id(1000), 'moderate');
  assert.equal(id(4999), 'moderate');
  assert.equal(id(5000), 'busy');
  assert.equal(id(9999), 'busy');
  assert.equal(id(10000), 'heavy');
  assert.equal(id(80000), 'heavy');
  assert.equal(id(0), null);
  assert.equal(id(null), null);
});

test('describeRoad gives the numbers shown for a road', () => {
  const described = describeRoad(road(6400, { [F.largeVehicles]: 512, [F.largeShare]: 8, [F.lanes]: 2 }));
  assert.deepEqual(
    { ...described, class: described.class.id },
    {
      name: '秩父上名栗線',
      type: 'Prefectural road',
      motorway: false,
      vehicles: 6400,
      largeVehicles: 512,
      largeShare: 8,
      lanes: 2,
      class: 'busy',
    },
  );
});

test('describeRoad copes with missing and odd values', () => {
  const none = describeRoad(road(undefined));
  assert.equal(none.vehicles, null);
  assert.equal(none.class, null);
  assert.equal(none.largeVehicles, null);

  assert.equal(describeRoad(road(0)).vehicles, null, 'a count of zero means no count');
  assert.equal(describeRoad(road('640')).class.id, 'quiet');
  assert.equal(describeRoad(road(640, { [F.largeShare]: 250 })).largeShare, null);
  assert.deepEqual(describeRoad({}), {
    name: null,
    type: null,
    motorway: false,
    vehicles: null,
    largeVehicles: null,
    largeShare: null,
    lanes: null,
    class: null,
  });
  assert.equal(describeRoad(null).name, null);
});

test('describeRoad marks expressways, which get no traffic band', () => {
  for (const type of ['1：高速自動車国道', '2：都市高速道路', 1, 2]) {
    const described = describeRoad(road(41000, { [F.roadType]: type }));
    assert.equal(described.motorway, true, type);
    assert.equal(described.class, null);
    assert.equal(described.vehicles, 41000);
  }
  assert.equal(describeRoad(road(41000, { [F.roadType]: '3：一般国道' })).motorway, false);
});

// ------------------------------------------------------------- map layers

const style = {
  version: 8,
  sources: { [TRAFFIC_SOURCE_ID]: trafficSource('https://example.org/traffic.pmtiles') },
  layers: trafficLayers(),
};

test('the layers form a valid map style', () => {
  assert.deepEqual(validateStyleMin(style).map((e) => e.message), []);
  assert.equal(style.sources[TRAFFIC_SOURCE_ID].url, 'pmtiles://https://example.org/traffic.pmtiles');
  for (const layer of style.layers) {
    assert.ok(layer.id.startsWith('traffic-'));
    assert.equal(layer['source-layer'], TRAFFIC_SOURCE_LAYER);
  }
  for (const id of TRAFFIC_HIT_LAYERS) assert.ok(style.layers.some((l) => l.id === id), id);
});

/** Evaluate a layer's paint or filter expression for one feature. */
function evaluate(spec, type, properties, zoom = 11) {
  const compiled = expression.createExpression(spec, { type });
  assert.equal(compiled.result, 'success', JSON.stringify(compiled.value));
  return compiled.value.evaluate({ zoom }, { properties, type: 'LineString' });
}

const layer = (id) => style.layers.find((l) => l.id === id);
const colorOf = (properties) => evaluate(layer('traffic-roads').paint['line-color'], 'color', properties).toString();
const widthOf = (properties, zoom) => evaluate(layer('traffic-roads').paint['line-width'], 'number', properties, zoom);
const css = (hex) => expression.createExpression(hex, { type: 'color' }).value.evaluate({ zoom: 0 }).toString();

test('roads are coloured by their band on the map, the same as in the legend', () => {
  const cases = [
    [640, 'quiet'],
    ['640', 'quiet'],
    [1000, 'moderate'],
    [6400, 'busy'],
    [14200, 'heavy'],
  ];
  for (const [vehicles, id] of cases) {
    const band = TRAFFIC_CLASSES.find((c) => c.id === id);
    assert.equal(trafficClass(toCount(vehicles)).id, id);
    assert.equal(colorOf(road(vehicles)), css(band.color), `${vehicles} vehicles`);
    assert.equal(widthOf(road(vehicles), 11), band.width);
  }
});

test('roads without a usable count are drawn grey, not as quiet', () => {
  for (const properties of [road(undefined), road(0), road('－'), road('')]) {
    assert.equal(colorOf(properties), css(TRAFFIC_NO_COUNT.color), JSON.stringify(properties[F.vehicles]));
  }
});

test('lines get wider as the map zooms in', () => {
  assert.ok(widthOf(road(6400), 7) < widthOf(road(6400), 11));
  assert.ok(widthOf(road(6400), 11) < widthOf(road(6400), 15));
});

test('expressways go to their own layer and other roads do not', () => {
  const inMotorway = (p) => evaluate(layer('traffic-motorway').filter, 'boolean', p);
  const inRoads = (p) => evaluate(layer('traffic-roads').filter, 'boolean', p);
  const expressway = road(41000, { [F.roadType]: '1：高速自動車国道' });
  const urban = road(90000, { [F.roadType]: '2：都市高速道路' });
  const national = road(14200, { [F.roadType]: '3：一般国道' });

  assert.deepEqual([inMotorway(expressway), inRoads(expressway)], [true, false]);
  assert.deepEqual([inMotorway(urban), inRoads(urban)], [true, false]);
  assert.deepEqual([inMotorway(national), inRoads(national)], [false, true]);
  assert.deepEqual([inMotorway({}), inRoads({})], [false, true]);
  assert.equal(layer('traffic-motorway').paint['line-color'], TRAFFIC_MOTORWAY.color);
});

test('the white edge is not drawn under expressways', () => {
  const edged = (p) => evaluate(layer('traffic-edge').filter, 'boolean', p);
  assert.equal(edged(road(41000, { [F.roadType]: '1：高速自動車国道' })), false);
  assert.equal(edged(road(14200, { [F.roadType]: '3：一般国道' })), true);
});

// The popup's numbers come from JavaScript and the colours from the map's own
// expressions. Whatever the tiles hold, the two must tell the same story.
test('the popup and the map agree on every kind of value', () => {
  const inMotorway = (p) => evaluate(layer('traffic-motorway').filter, 'boolean', p);
  const counts = [640, 0, -5, 14200, '640', ' 640 ', '14200', '14,200', '１４２００', '', '－', 'abc', '8.5', undefined];
  const types = ['1：高速自動車国道', '2：都市高速道路', '3：一般国道', '6：一般都道府県道', '１：高速自動車国道', ' 1：高速自動車国道', 1, 2, 3, '', undefined];

  for (const count of counts) {
    for (const type of types) {
      const properties = { ...(count === undefined ? {} : { [F.vehicles]: count }), ...(type === undefined ? {} : { [F.roadType]: type }) };
      const described = describeRoad(properties);
      const about = JSON.stringify(properties);

      assert.equal(inMotorway(properties), described.motorway, `expressway or not: ${about}`);
      if (described.motorway) continue;
      const expected = described.class ? described.class.color : TRAFFIC_NO_COUNT.color;
      assert.equal(colorOf(properties), css(expected), `colour: ${about}`);
    }
  }
});

test('the credit names the source, its licence and who processed it', () => {
  assert.match(TRAFFIC_ATTRIBUTION, /出典：.*国土交通省/);
  assert.match(TRAFFIC_ATTRIBUTION, /PDL1\.0/);
  assert.match(TRAFFIC_ATTRIBUTION, /shiwaku.*加工/);
  assert.equal(style.sources[TRAFFIC_SOURCE_ID].attribution, TRAFFIC_ATTRIBUTION);
  for (const l of style.layers) assert.equal(l.minzoom, TRAFFIC_MIN_ZOOM);
});

test('the roads drawn over another map are thin, see-through and beside the road', async () => {
  const { trafficBesideLayers, TRAFFIC_BESIDE_HIT_LAYERS } = await import('../../extension/viewer/traffic.js');
  const layers = trafficBesideLayers({ opacity: 0.5 });
  assert.deepEqual(layers.map((l) => l.id).sort(), [...TRAFFIC_BESIDE_HIT_LAYERS].sort());
  for (const layer of layers) {
    assert.equal(layer.paint['line-opacity'], 0.5);
    assert.equal(layer.paint['line-offset'][0], 'interpolate');
  }
  assert.equal(trafficBesideLayers({ opacity: 5 })[0].paint['line-opacity'], 1);
  assert.equal(trafficBesideLayers({ opacity: 0 })[0].paint['line-opacity'], 0.2);
  assert.equal(trafficBesideLayers()[0].paint['line-opacity'], 0.7);
  assert.deepEqual(validateStyleMin({ ...style, layers }).map((e) => e.message), []);
  // A busy road's line sits further out than a quiet one's, clear of the road's middle.
  const roads = layers.find((l) => l.id === 'traffic-roads');
  const quiet = evaluate(roads.paint['line-offset'], 'number', { [TRAFFIC_FIELDS.vehicles]: 500 }, 13);
  const busy = evaluate(roads.paint['line-offset'], 'number', { [TRAFFIC_FIELDS.vehicles]: 20000 }, 13);
  assert.ok(quiet >= 3 && busy > quiet, `${quiet} ${busy}`);
  // Its pair sits just as far out on the other side, so the road's middle stays clear.
  const pair = layers.find((l) => l.id === 'traffic-roads-pair');
  assert.equal(evaluate(pair.paint['line-offset'], 'number', { [TRAFFIC_FIELDS.vehicles]: 20000 }, 13), -busy);
  const motorways = layers.filter((l) => l.id.startsWith('traffic-motorway'));
  assert.equal(motorways.length, 2);
  for (const m of motorways) assert.deepEqual(m.paint['line-dasharray'], [2, 1.5]);
  // Zoomed out, one line down the middle: no offset, and no second line.
  assert.equal(evaluate(roads.paint['line-offset'], 'number', { [TRAFFIC_FIELDS.vehicles]: 20000 }, 10), 0);
  for (const id of ['traffic-roads-pair', 'traffic-motorway-pair']) assert.equal(layers.find((l) => l.id === id).minzoom, 12);
});
