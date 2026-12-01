// The shops layer: telling kinds of place and chains apart by their
// OpenStreetMap tags, building the data file, and reading it back.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  SHOP_BRANDS,
  SHOP_CATEGORIES,
  SHOPS_ATTRIBUTION,
  describeShop,
  osmUrl,
  readShops,
  shopBadges,
  shopBrand,
  shopCategory,
  shopsDataDate,
} from '../../extension/viewer/shops.js';
import { centreOf, osmId, osmiumFilters, shopsFile } from '../../scripts/shops/convert.mjs';

const point = (id, lon, lat, tags) => ({ type: 'Feature', id, geometry: { type: 'Point', coordinates: [lon, lat] }, properties: tags });

test('chains are recognised in Japanese and English, by brand before name', () => {
  const brand = (tags) => shopBrand(tags)?.id ?? null;
  assert.equal(brand({ brand: 'セブン-イレブン' }), 'seven');
  assert.equal(brand({ name: '7-Eleven Chichibu' }), 'seven');
  // Spelled with a minus sign, as some stores are.
  assert.equal(brand({ name: 'セブン−イレブン 秩父店' }), 'seven');
  assert.equal(brand({ 'brand:en': 'FamilyMart' }), 'familymart');
  assert.equal(brand({ name: 'ローソン 横瀬店' }), 'lawson');
  assert.equal(brand({ brand: 'ローソンストア100' }), 'lawson100');
  assert.equal(brand({ name: 'ミニストップ' }), 'ministop');
  assert.equal(brand({ brand: 'デイリーヤマザキ' }), 'dailyyamazaki');
  assert.equal(brand({ brand: 'Seicomart' }), 'seicomart');
  assert.equal(brand({ name: 'NewDays 秩父' }), 'newdays');
  assert.equal(brand({ name: '山田商店' }), null);
  assert.equal(brand({}), null);
  // The name mentions another chain; the brand tag decides.
  assert.equal(brand({ brand: 'FamilyMart', name: 'ファミリーマート ローソン前店' }), 'familymart');
});

test('a michi-no-eki is a rest or service area named as one, not a bus stop named after it', () => {
  const category = (tags) => shopCategory(tags)?.id ?? null;
  assert.equal(category({ highway: 'rest_area', name: '道の駅 ちちぶ' }), 'michi_no_eki');
  assert.equal(category({ highway: 'services', name: '道の駅 果樹公園あしがくぼ' }), 'michi_no_eki');
  assert.equal(category({ highway: 'rest_area', 'name:en': 'Michi-no-Eki Chichibu' }), 'michi_no_eki');
  assert.equal(category({ highway: 'bus_stop', name: '道の駅ちちぶ' }), null);
  assert.equal(category({ highway: 'rest_area', name: 'Plain lay-by' }), null);
  assert.equal(category({ shop: 'convenience' }), 'convenience');
  assert.equal(category({ shop: 'supermarket' }), null);
  assert.equal(category(undefined), null);
});

test('every kind of place and every chain has a badge and a filter', () => {
  const badges = shopBadges();
  assert.equal(badges.length, SHOP_CATEGORIES.length + SHOP_BRANDS.length);
  assert.equal(new Set(badges.map((b) => b.icon)).size, badges.length, 'two badges share a name');
  for (const badge of badges) {
    assert.ok(badge.label && badge.badge, JSON.stringify(badge));
    assert.match(badge.color, /^#[0-9a-f]{6}$/);
    assert.match(badge.ink, /^#[0-9a-f]{6}$/);
  }
  assert.deepEqual(osmiumFilters(), ['nwr/highway=rest_area,services', 'nwr/name=*道の駅*', 'nwr/shop=convenience']);
  assert.match(SHOPS_ATTRIBUTION, /OpenStreetMap<\/a> contributors/);
});

test('an area is placed at its middle, and keeps the id of the way or relation it came from', () => {
  assert.deepEqual(centreOf({ type: 'Point', coordinates: [139.0855, 35.9917] }), [139.0855, 35.9917]);
  assert.deepEqual(
    centreOf({ type: 'MultiPolygon', coordinates: [[[[139.17, 36.06], [139.172, 36.06], [139.172, 36.062], [139.17, 36.062], [139.17, 36.06]]]] }),
    [139.171, 36.061],
  );
  assert.equal(centreOf({ type: 'Point', coordinates: [] }), null);
  assert.equal(osmId('n123'), 'n123');
  assert.equal(osmId('w45'), 'w45');
  assert.equal(osmId('a90'), 'w45');
  assert.equal(osmId('a91'), 'r45');
  assert.equal(osmId('nonsense'), '');
});

test('the data file keeps wanted places once each, and reads back as map features', () => {
  const area = { type: 'MultiPolygon', coordinates: [[[[139.17, 36.06], [139.172, 36.06], [139.172, 36.062], [139.17, 36.06]]]] };
  const { file, counts } = shopsFile(
    [
      point('n1', 139.086, 35.992, { shop: 'convenience', brand: 'セブン-イレブン', name: 'セブン-イレブン 秩父上町店', opening_hours: '24/7' }),
      point('n3', 139.12, 36.01, { shop: 'convenience', name: '山田商店' }),
      point('n4', 139.13, 36.02, { shop: 'supermarket', name: 'Not wanted' }),
      point('n5', 139.14, 36.03, { highway: 'bus_stop', name: '道の駅ちちぶ' }),
      point('n6', 139.15, 36.04, { highway: 'rest_area', name: '道の駅 ちちぶ' }),
      // The same station again as its grounds, and the same way twice as osmium writes closed ways.
      { type: 'Feature', id: 'w20', geometry: { type: 'LineString', coordinates: area.coordinates[0][0] }, properties: { highway: 'rest_area', name: '道の駅 ちちぶ' } },
      { type: 'Feature', id: 'w21', geometry: { type: 'LineString', coordinates: area.coordinates[0][0] }, properties: { shop: 'convenience', brand: 'Lawson' } },
      { type: 'Feature', id: 'a42', geometry: area, properties: { shop: 'convenience', brand: 'Lawson' } },
      point('n7', 139.16, 36.05, { shop: 'convenience', 'disused:shop': 'convenience', name: 'Closed for good' }),
    ],
    { generated: '2026-12-01T03:17:00Z', osm: '2026-11-30T21:20:00Z' },
  );
  assert.deepEqual(counts, { seven: 1, convenience: 1, michi_no_eki: 1, lawson: 1 });
  assert.equal(file.format, 1);
  assert.equal(file.places.length, 4);

  const { features, osm, generated } = readShops(JSON.parse(JSON.stringify(file)));
  assert.equal(osm, '2026-11-30T21:20:00Z');
  assert.equal(generated, '2026-12-01T03:17:00Z');
  const byId = Object.fromEntries(features.map((f) => [f.properties.osm, f]));
  assert.deepEqual(Object.keys(byId).sort(), ['n1', 'n3', 'n6', 'w21']);
  assert.deepEqual(byId.n1.geometry.coordinates, [139.086, 35.992]);
  assert.equal(byId.n1.properties.icon, 'brand-seven');
  assert.equal(byId.n3.properties.icon, 'convenience');
  assert.equal(byId.n6.properties.icon, 'michi_no_eki');
  assert.equal(byId.w21.properties.icon, 'brand-lawson');
  assert.ok(byId.n6.properties.rank < byId.n1.properties.rank, 'a michi-no-eki outranks a store when badges collide');
});

test('a michi-no-eki mapped more than once is kept once, and two that share a name far apart are both kept', () => {
  const rest = (id, lon, lat, name) => point(id, lon, lat, { highway: 'rest_area', name });
  const { file, counts } = shopsFile([
    // One station spelled three ways, a few metres apart.
    rest('n1', 133.6800, 35.2800, '道の駅 蒜山高原'),
    rest('n2', 133.6801, 35.2801, '道の駅蒜山高原'),
    rest('n3', 133.6802, 35.2800, '道の駅「蒜山高原」'),
    // Its car park under another name, 300 m away.
    rest('n4', 133.6830, 35.2810, '道の駅蒜山高原駐車ゾーン'),
    // The same name again 3 km away: still the same station.
    rest('n5', 133.7100, 35.2900, '道の駅 蒜山高原'),
    // Two real stations with one name, at opposite ends of the country.
    rest('n6', 141.3300, 40.4200, '道の駅なんごう'),
    rest('n7', 131.3800, 31.5400, '道の駅なんごう'),
    // Another station 760 m from the first, under its own name.
    rest('n8', 133.6880, 35.2820, '道の駅 風の家'),
  ]);
  assert.deepEqual(counts, { michi_no_eki: 4 });
  assert.deepEqual(file.places.map((row) => row[5]).sort(), ['n1', 'n6', 'n7', 'n8']);
});

test('a michi-no-eki mapped only as tourist information or as a car park is found, and gives way to its rest area', () => {
  const category = (tags) => shopCategory(tags)?.id ?? null;
  assert.equal(category({ tourism: 'information', name: '道の駅 みなの' }), 'michi_no_eki');
  assert.equal(category({ amenity: 'parking', name: '道の駅 みなの 駐車場' }), 'michi_no_eki');
  // Named after the station, but not the station.
  assert.equal(category({ amenity: 'toilets', name: '道の駅 みなの' }), null);
  assert.equal(category({ shop: 'farm', name: '道の駅 みなの 直売所' }), null);
  assert.equal(category({ highway: 'bus_stop', tourism: 'information', name: '道の駅 みなの' }), null);
  assert.equal(category({ tourism: 'information', information: 'guidepost', name: '道の駅 みなの' }), null);
  assert.equal(category({ tourism: 'information', information: 'office', name: '道の駅 みなの' }), 'michi_no_eki');
  assert.equal(category({ amenity: 'parking', name: '市営駐車場' }), null);
  // Which station? It does not say.
  assert.equal(category({ amenity: 'parking', name: '道の駅駐車場' }), null);
  assert.equal(category({ amenity: 'parking', name: '道の駅 第2駐車場' }), null);
  assert.equal(category({ tourism: 'information', name: '「道の駅」' }), null);
  assert.equal(category({ highway: 'rest_area', name: '道の駅' }), 'michi_no_eki');

  const { file, counts, merged } = shopsFile([
    // The car park comes first in the extract, the rest area after: the rest area is kept.
    point('n1', 139.1000, 36.0700, { amenity: 'parking', name: '道の駅 みなの 第2駐車場' }),
    point('n2', 139.1010, 36.0705, { highway: 'rest_area', name: '道の駅 みなの', opening_hours: '09:00-17:00' }),
    point('n3', 139.1012, 36.0704, { tourism: 'information', name: '道の駅みなの 案内所' }),
    // A station with nothing but an information point.
    point('n4', 138.9000, 36.2000, { tourism: 'information', name: '道の駅 上野' }),
    // A station with nothing but two car parks: one place, named without "car park".
    point('n5', 138.5000, 36.4000, { amenity: 'parking', name: '道の駅 六合 駐車場' }),
    point('n6', 138.5008, 36.4003, { amenity: 'parking', name: '道の駅 六合 大型車駐車場' }),
  ]);
  assert.deepEqual(counts, { michi_no_eki: 3 });
  assert.deepEqual(merged, { michi_no_eki: 3 });
  assert.deepEqual(
    file.places.map(([lon, lat, , , name, id, hours]) => [lon, lat, name, id, hours]),
    [
      [138.5, 36.4, '道の駅 六合', 'n5', ''],
      [138.9, 36.2, '道の駅 上野', 'n4', ''],
      // Drawn where the rest area is, not where the car park was.
      [139.101, 36.0705, '道の駅 みなの', 'n2', '09:00-17:00'],
    ],
  );
});

test('of two rest areas for one michi-no-eki, the one linked to Wikidata gives the name', () => {
  const { file, merged } = shopsFile([
    // A building in the station, with the longer name, comes first.
    point('w1', 135.8001, 34.5701, { highway: 'services', name: '道の駅 道路情報提供施設' }),
    point('w2', 135.8000, 34.5700, { highway: 'services', name: '道の駅 レスティ唐古・鍵', wikidata: 'Q1' }),
    point('w3', 135.8002, 34.5702, { highway: 'services', name: '道の駅 レスティ唐古・鍵 道路情報提供施設 別館' }),
  ]);
  assert.deepEqual(merged, { michi_no_eki: 2 });
  assert.deepEqual(file.places.map((place) => [place[4], place[5]]), [['道の駅 レスティ唐古・鍵', 'w2']]);
});

test('a store mapped twice is kept once, the one that says more; neighbours of other chains stay', () => {
  const store = (id, lon, lat, tags) => point(id, lon, lat, { shop: 'convenience', ...tags });
  const { file, counts, merged } = shopsFile([
    // A bare point, and 10 m away the building with the branch's name and hours.
    store('n1', 139.00000, 36.00000, { brand: 'FamilyMart', name: 'ファミリーマート' }),
    store('w2', 139.00010, 36.00003, { brand: 'FamilyMart', name: 'ファミリーマート 秩父上町店', opening_hours: '24/7' }),
    // A Lawson next door: another chain, so another store.
    store('n3', 139.00012, 36.00008, { brand: 'Lawson', name: 'ローソン 秩父上町店' }),
    // Two 7-Elevens 60 m apart are two stores.
    store('n4', 139.01000, 36.00000, { brand: 'セブン-イレブン' }),
    store('n5', 139.01066, 36.00000, { brand: 'セブン-イレブン' }),
    // Stores of no chain: the same name side by side is one store, different names are two.
    store('n6', 139.02000, 36.00000, { name: '山田商店' }),
    store('n7', 139.02010, 36.00000, { name: '山田商店' }),
    store('n8', 139.02012, 36.00005, { name: '鈴木商店' }),
    store('n9', 139.03000, 36.00000, {}),
    store('n10', 139.03005, 36.00000, {}),
  ]);
  assert.deepEqual(counts, { familymart: 1, lawson: 1, seven: 2, convenience: 4 });
  assert.deepEqual(merged, { convenience: 2 });
  const family = file.places.find((row) => row[5] === 'w2');
  assert.deepEqual(family, [139.0001, 36.00003, 1, 1, 'ファミリーマート 秩父上町店', 'w2', '24/7']);
  assert.deepEqual(file.places.map((row) => row[5]).sort(), ['n10', 'n3', 'n4', 'n5', 'n6', 'n8', 'n9', 'w2']);
});

test('every store in Japan is compared only with the ones around it', () => {
  // 60,000 stores on a grid 200 m apart, and a second copy of every tenth one 8 m away.
  const features = [];
  for (let i = 0; i < 60000; i++) {
    const lon = 135 + (i % 300) * 0.0022;
    const lat = 34 + Math.floor(i / 300) * 0.0018;
    features.push(point(`n${i}`, lon, lat, { shop: 'convenience', brand: 'Lawson' }));
    if (i % 10 === 0) features.push(point(`n${100000 + i}`, lon + 0.00009, lat, { shop: 'convenience', brand: 'Lawson' }));
  }
  const started = Date.now();
  const { counts, merged } = shopsFile(features);
  assert.deepEqual(counts, { lawson: 60000 });
  assert.deepEqual(merged, { convenience: 6000 });
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
});

test('a file in another layout is refused, and rows it cannot draw are skipped', () => {
  assert.throws(() => readShops({ format: 2, places: [] }), /layout/);
  assert.throws(() => readShops(null), /layout/);
  assert.throws(() => readShops('<html>Not found</html>'), /layout/);
  const { features } = readShops({
    format: 1,
    categories: ['convenience', 'a kind from a newer build'],
    brands: ['seven', 'a chain from a newer build'],
    places: [
      [139.1, 36, 0, 0, 'ok', 'n1', ''],
      [139.1, 36, 1, -1, 'unknown kind', 'n2', ''],
      [139.1, 36, 0, 1, 'unknown chain', 'n3', ''],
      [999, 36, 0, 0, 'bad longitude', 'n4', ''],
      ['139.1', 36, 0, 0, 'text for a number', 'n5', ''],
      'not a row',
    ],
  });
  assert.deepEqual(features.map((f) => [f.properties.osm, f.properties.icon]), [['n1', 'brand-seven'], ['n3', 'convenience']]);
});

test('a place is described for its popup', () => {
  assert.deepEqual(describeShop({ name: 'セブン-イレブン 秩父上町店', kind: '7-Eleven', hours: '24/7', osm: 'n1' }), {
    title: 'セブン-イレブン 秩父上町店',
    kind: '7-Eleven',
    hours: 'Open 24 hours',
    osmUrl: 'https://www.openstreetmap.org/node/1',
  });
  assert.deepEqual(describeShop({ name: '', kind: 'Lawson', hours: 'Mo-Su 06:00-24:00', osm: 'w21' }), {
    title: 'Lawson',
    kind: null,
    hours: 'Mo-Su 06:00-24:00',
    osmUrl: 'https://www.openstreetmap.org/way/21',
  });
  assert.equal(describeShop(undefined).title, 'Shop');
  assert.equal(osmUrl('r7'), 'https://www.openstreetmap.org/relation/7');
  assert.equal(osmUrl('javascript:alert(1)'), null);
  assert.equal(shopsDataDate('2026-11-30T21:20:00Z'), '30 Nov 2026');
  assert.equal(shopsDataDate(null), null);
});
