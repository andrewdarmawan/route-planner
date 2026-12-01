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

test('toCount reads numbers, plain text, full-width digits and separators', () => {
  assert.equal(toCount(1234), 1234);
  assert.equal(toCount('1234'), 1234);
  assert.equal(toCount('１２，３４５'), 12345);
  assert.equal(toCount('12,345'), 12345);
  assert.equal(toCount('8.5'), 8.5);
  assert.equal(toCount(''), null);
  assert.equal(toCount('－'), null);
  assert.equal(toCount(undefined), null);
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
  for (const type of ['1：高速自動車国道', '2：都市高速道路', '１：高速自動車国道']) {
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
