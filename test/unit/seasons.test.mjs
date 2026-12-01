// The seasons layer: telling cherry, ginkgo and maple apart by their
// OpenStreetMap tags, building the spots file, reading the weather agency's
// pages, reading heights out of elevation tiles, and working out what a spot
// looks like on a day.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';

import {
  SEASON_KINDS,
  SEASON_STATIONS,
  SEASONS_ATTRIBUTION,
  SEASONS_OSMIUM,
  dayOfYear,
  describeSpot,
  formatDay,
  kilometres,
  parseDay,
  readSeasonDates,
  readSeasonSpots,
  seasonDay,
  seasonSpot,
  spotDates,
  spotOn,
  stageColor,
  stageLabel,
} from '../../extension/viewer/seasons.js';
import { OSM_ATTRIBUTION } from '../../extension/viewer/credits.js';
import { SHOPS_ATTRIBUTION } from '../../extension/viewer/shops.js';
import { DEM_CHECKS, decodePng, demHeight, heightsOf, tileAt } from '../../scripts/seasons/elevation.mjs';
import { datesFile, decodePage, monthDay, parseAutumn, parseSakura, plainText, tableRows } from '../../scripts/seasons/jma.mjs';
import { FEWEST_TREES, pointsAlong, spotsFile } from '../../scripts/seasons/spots.mjs';

const DAY = 86400000;
const point = (id, lon, lat, tags) => ({ type: 'Feature', id, geometry: { type: 'Point', coordinates: [lon, lat] }, properties: tags });

// ------------------------------------------------------------ which trees

test('trees are told apart by their species tags, in Latin, Japanese and English', () => {
  const kind = (tags) => seasonSpot({ natural: 'tree', ...tags })?.kind ?? null;
  assert.equal(kind({ species: 'Cerasus × yedoensis' }), 'sakura');
  assert.equal(kind({ species: 'Prunus serrulata' }), 'sakura');
  assert.equal(kind({ 'species:ja': 'ソメイヨシノ' }), 'sakura');
  assert.equal(kind({ 'genus:ja': 'サクラ属' }), 'sakura');
  assert.equal(kind({ 'species:en': 'Cherry blossom' }), 'sakura');
  assert.equal(kind({ genus: 'Ginkgo' }), 'ginkgo');
  assert.equal(kind({ 'species:ja': 'イチョウ' }), 'ginkgo');
  assert.equal(kind({ species: 'Acer palmatum' }), 'maple');
  assert.equal(kind({ 'species:ja': 'イロハモミジ' }), 'maple');
  // Not these: other trees, and a genus that could be a plum.
  assert.equal(kind({ species: 'Zelkova serrata' }), null);
  assert.equal(kind({ genus: 'Prunus' }), null);
  assert.equal(kind({}), null);
});

test('plums, peaches and apricots are not cherries, though they share a genus', () => {
  const kind = (tags) => seasonSpot({ natural: 'tree', ...tags })?.kind ?? null;
  assert.equal(kind({ genus: 'Prunus', 'species:ja': 'ウメ' }), null);
  assert.equal(kind({ 'genus:ja': 'サクラ属', species: 'Prunus mume' }), null);
  assert.equal(kind({ 'genus:ja': 'サクラ属', 'species:ja': 'モモ' }), null);
  assert.equal(kind({ name: '梅' }), null);
});

test('a species written as a name is a species; a name of its own makes a tree a spot by itself', () => {
  assert.deepEqual(seasonSpot({ natural: 'tree', species: 'Cerasus × yedoensis' }), { kind: 'sakura', source: 'trees' });
  assert.deepEqual(seasonSpot({ natural: 'tree', name: 'ソメイヨシノ' }), { kind: 'sakura', source: 'trees' });
  assert.deepEqual(seasonSpot({ natural: 'tree', name: 'イチョウ', genus: 'Ginkgo' }), { kind: 'ginkgo', source: 'trees' });
  assert.deepEqual(seasonSpot({ natural: 'tree', name: '三春滝桜' }), { kind: 'sakura', source: 'tree' });
  assert.deepEqual(seasonSpot({ natural: 'tree', name: '大イチョウ', genus: 'Ginkgo' }), { kind: 'ginkgo', source: 'tree' });
  assert.deepEqual(seasonSpot({ natural: 'tree', name: '北金ヶ沢の大銀杏' }), { kind: 'ginkgo', source: 'tree' });
  // A name that says nothing about the tree.
  assert.equal(seasonSpot({ natural: 'tree', name: '御神木' }), null);
});

test('rows of trees count as trees, by species or by a name like 桜並木', () => {
  assert.deepEqual(seasonSpot({ natural: 'tree_row', species: 'Ginkgo biloba' }), { kind: 'ginkgo', source: 'trees' });
  assert.deepEqual(seasonSpot({ natural: 'tree_row', name: '桜並木' }), { kind: 'sakura', source: 'trees' });
  assert.deepEqual(seasonSpot({ natural: 'tree_row', name: 'いちょう並木' }), { kind: 'ginkgo', source: 'trees' });
  assert.equal(seasonSpot({ natural: 'tree_row' }), null);
});

test('parks and sights are taken by what their name says, not by a district that holds the word', () => {
  const spot = (tags) => seasonSpot(tags);
  assert.deepEqual(spot({ leisure: 'park', name: '千本桜公園' }), { kind: 'sakura', source: 'place' });
  assert.deepEqual(spot({ tourism: 'attraction', name: '目黒川の桜並木' }), { kind: 'sakura', source: 'place' });
  assert.deepEqual(spot({ leisure: 'garden', name: '紅葉山庭園' }), { kind: 'maple', source: 'place' });
  assert.deepEqual(spot({ tourism: 'viewpoint', name: 'もみじ谷展望台' }), { kind: 'maple', source: 'place' });
  assert.deepEqual(spot({ tourism: 'attraction', name: '大銀杏' }), { kind: 'ginkgo', source: 'place' });
  assert.deepEqual(spot({ leisure: 'park', name: 'Sakura Park', 'name:ja': '中央公園' }), { kind: 'sakura', source: 'place' });
  assert.equal(spot({ leisure: 'park', name: '桜ヶ丘公園' }), null);
  assert.equal(spot({ tourism: 'viewpoint', name: '桜島展望所' }), null);
  assert.equal(spot({ leisure: 'park', name: 'もみじ台公園' }), null);
  assert.equal(spot({ leisure: 'park', name: '中央公園' }), null);
  // Only these kinds of place.
  assert.equal(spot({ shop: 'bakery', name: '千本桜' }), null);
  assert.equal(spot(null), null);
});

test('romanised district names, other plants named for cherries, and trees named for maple leaves are left out', () => {
  const kind = (tags) => seasonSpot(tags)?.kind ?? null;
  // An English name is only read where there is no Japanese one.
  assert.equal(kind({ leisure: 'park', name: '佐倉城址公園', 'name:en': 'Sakura Castle Ruins Park' }), null);
  assert.equal(kind({ leisure: 'park', name: '桜田公園', 'name:en': 'Sakurada Park' }), null);
  assert.equal(kind({ tourism: 'attraction', name: '二見ヶ浦 夫婦岩', 'name:en': 'Sakurai Futamigaura' }), null);
  assert.equal(kind({ tourism: 'attraction', 'name:en': 'Cherry blossoms' }), 'sakura');
  // Moss phlox, cosmos and a river.
  assert.equal(kind({ leisure: 'park', name: 'みさと芝桜公園' }), null);
  assert.equal(kind({ tourism: 'attraction', name: '富士芝桜まつり' }), null);
  assert.equal(kind({ leisure: 'park', name: '寺山秋桜公園' }), null);
  assert.equal(kind({ leisure: 'park', name: '花見川緑地' }), null);
  assert.equal(kind({ leisure: 'park', name: '花見川千本桜緑地' }), 'sakura');
  // A famous tree mapped as a sight, and the old way of writing 桜.
  assert.equal(kind({ tourism: 'attraction', name: '三春の滝桜' }), 'sakura');
  assert.equal(kind({ tourism: 'attraction', name: '吉野山之櫻' }), 'sakura');
  // A name mapped with spaces in it, or with a second name after it.
  assert.equal(kind({ leisure: 'park', name: '平和 さくら 公園' }), 'sakura');
  assert.equal(kind({ tourism: 'attraction', name: '石割桜', 'name:ja': '盛岡の石割桜（いしわりざくら）' }), 'sakura');
  assert.equal(kind({ natural: 'tree', genus: 'Cherry', 'species:ja': 'ソメイヨシノ' }), 'sakura');
  // The London plane and the sweetgum are not maples, and a Latin genus wins.
  assert.equal(kind({ natural: 'tree', genus: 'Platanus', 'taxon:ja': 'モミジバスズカケノキ' }), null);
  assert.equal(kind({ natural: 'tree', species: 'Liquidambar styraciflua', 'species:ja': 'モミジバフウ' }), null);
  assert.equal(kind({ natural: 'tree', genus: 'Carpinus', 'genus:ja': 'サクラ属' }), null);
  assert.equal(kind({ natural: 'tree', genus: 'Acer', 'species:ja': 'イロハモミジ' }), 'maple');
});

test('the filter for the extract covers everything the rules look at, and no woods', () => {
  assert.deepEqual(SEASONS_OSMIUM, ['n/natural=tree', 'w/natural=tree_row', 'nwr/leisure=park,garden', 'nwr/tourism=attraction,viewpoint']);
  assert.match(SEASONS_ATTRIBUTION, /OpenStreetMap<\/a> contributors/);
  // The same text as the base map and the shops layer, so the map shows it once.
  assert.ok(SEASONS_ATTRIBUTION.startsWith(OSM_ATTRIBUTION));
  assert.equal(SHOPS_ATTRIBUTION, OSM_ATTRIBUTION);
  assert.match(SEASONS_ATTRIBUTION, /出典：気象庁ホームページ/);
  assert.match(SEASONS_ATTRIBUTION, /国土地理院/);
});

// ------------------------------------------------------------- spots file

test('trees are counted in squares, and a square with a handful becomes one spot at their middle', () => {
  const cherry = { natural: 'tree', species: 'Cerasus × yedoensis' };
  // Six trees a few metres apart, well inside one square; two more far away.
  const lon = 139.08013;
  const lat = 35.99513;
  const features = [
    ...Array.from({ length: 6 }, (_, i) => point(`n${i + 1}`, lon + i * 0.0001, lat, cherry)),
    point('n20', 139.2, 36.1, cherry),
    point('n21', 139.2001, 36.1, cherry),
    // The same tree twice in the extract.
    point('n1', lon, lat, cherry),
    // Cut down.
    point('n22', lon, lat, { ...cherry, 'removed:natural': 'tree' }),
    point('n23', lon, lat, { natural: 'tree', species: 'Zelkova serrata' }),
  ];
  const { file, counts, read } = spotsFile(features, { generated: '2026-12-01T00:00:00Z', osm: '2026-11-30T21:00:00Z' });
  assert.equal(read, features.length);
  assert.deepEqual(file.kinds, ['sakura', 'ginkgo', 'maple']);
  assert.equal(file.spots.length, 1);
  const [spotLon, spotLat, kind, height, source, trees, name, id] = file.spots[0];
  assert.ok(Math.abs(spotLon - (lon + 0.00025)) < 0.00002);
  assert.equal(spotLat, lat);
  assert.deepEqual([kind, height, source, trees, name, id], [0, null, 0, 6, '', '']);
  assert.deepEqual(counts, { 'sakura trees': 1, sakura: 1 });
  assert.equal(FEWEST_TREES, 5);
});

test('a row of trees counts as one tree every ten metres along it', () => {
  // About 200 m of ginkgo avenue, running north.
  const line = [
    [139.7, 35.67],
    [139.7, 35.6718],
  ];
  assert.equal(pointsAlong(line).length, 20);
  assert.equal(pointsAlong([[139.7, 35.67]]).length, 1);
  const row = { type: 'Feature', id: 'w5', geometry: { type: 'LineString', coordinates: line }, properties: { natural: 'tree_row', species: 'Ginkgo biloba' } };
  const { file } = spotsFile([row]);
  assert.ok(file.spots.length >= 1 && file.spots.length <= 2);
  assert.equal(file.spots.reduce((sum, spot) => sum + spot[5], 0) >= 15, true);
  assert.equal(file.spots[0][2], 1);
});

test('named trees and places are kept one by one, and a place mapped twice is one', () => {
  const park = (id, lon, lat) => point(id, lon, lat, { leisure: 'park', name: '千本桜 公園' });
  const { file, counts } = spotsFile([
    point('n1', 140.5, 37.4, { natural: 'tree', name: '三春滝桜', species: 'Cerasus itosakura' }),
    park('n2', 139.1, 36.0),
    // Its grounds, mapped as an area, with the name spelled without the space.
    {
      type: 'Feature',
      id: 'a14',
      geometry: { type: 'Polygon', coordinates: [[[139.1, 36.0], [139.102, 36.0], [139.102, 36.002], [139.1, 36.0]]] },
      properties: { leisure: 'park', name: '千本桜公園' },
    },
    // Another park of the same name, in another town.
    park('n3', 139.6, 36.3),
    point('n4', 135.7, 35.0, { tourism: 'attraction', name: '紅葉谷' }),
  ]);
  const rows = file.spots.map(([lon, lat, kind, , source, trees, name, id]) => [lon, lat, kind, source, trees, name, id]);
  assert.deepEqual(rows, [
    [140.5, 37.4, 0, 1, 1, '三春滝桜', 'n1'],
    [139.1, 36.0, 0, 2, 0, '千本桜 公園', 'n2'],
    [139.6, 36.3, 0, 2, 0, '千本桜 公園', 'n3'],
    [135.7, 35.0, 2, 2, 0, '紅葉谷', 'n4'],
  ]);
  assert.deepEqual(counts, { 'sakura tree': 1, sakura: 3, 'sakura place': 2, 'maple place': 1, maple: 1 });
});

test('the spots file reads back, and bad rows are left out', () => {
  const read = readSeasonSpots({
    format: 1,
    generated: '2026-12-03T03:20:00Z',
    osm: '2026-12-02T21:20:00Z',
    kinds: ['sakura', 'ginkgo', 'maple'],
    spots: [
      [139.1, 36.0, 0, 250, 0, 12, '', ''],
      [140.5, 37.4, 0, null, 1, 1, '三春滝桜', 'n1'],
      [135.7, 35.0, 2, 80, 2, 0, '紅葉谷', 'w9'],
      [500, 36, 0, 1, 0, 5, '', ''],
      [139, 36, 7, 1, 0, 5, '', ''],
      'nonsense',
    ],
  });
  assert.equal(read.osm, '2026-12-02T21:20:00Z');
  assert.deepEqual(read.spots, [
    { lon: 139.1, lat: 36.0, kind: 'sakura', height: 250, source: 'trees', trees: 12, name: '', osm: '' },
    { lon: 140.5, lat: 37.4, kind: 'sakura', height: null, source: 'tree', trees: 1, name: '三春滝桜', osm: 'n1' },
    { lon: 135.7, lat: 35.0, kind: 'maple', height: 80, source: 'place', trees: 0, name: '紅葉谷', osm: 'w9' },
  ]);
  assert.throws(() => readSeasonSpots({ format: 2, spots: [] }), /cannot read/);
  assert.throws(() => readSeasonSpots(null), /cannot read/);
});

// -------------------------------------------------------- elevation tiles

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (bytes) => {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** Write a PNG, each line written the given way (0 as it is, 1 to 4 as differences). */
function encodePng(width, height, channels, pixels, filter = 0, palette = null) {
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = filter;
    for (let i = 0; i < stride; i++) {
      const value = pixels[y * stride + i];
      const left = i >= channels ? pixels[y * stride + i - channels] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + i] : 0;
      const upLeft = y > 0 && i >= channels ? pixels[(y - 1) * stride + i - channels] : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        predicted = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      raw[y * (stride + 1) + 1 + i] = (value - predicted) & 255;
    }
  }
  const chunk = (type, body) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, 'latin1');
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])), 0);
    return Buffer.concat([head, body, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = palette ? 3 : { 1: 0, 3: 2, 4: 6 }[channels];
  const packed = deflateSync(raw);
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', header),
      ...(palette ? [chunk('PLTE', Buffer.from(palette))] : []),
      // In two pieces, as large pictures are.
      chunk('IDAT', packed.subarray(0, 10)),
      chunk('IDAT', packed.subarray(10)),
      chunk('IEND', Buffer.alloc(0)),
    ]),
  );
}

test('a PNG reads back the same however its lines were written', () => {
  const width = 7;
  const height = 5;
  const rgb = Uint8Array.from({ length: width * height * 3 }, (_, i) => (i * 37 + (i % 11) * 91) & 255);
  for (const filter of [0, 1, 2, 3, 4]) {
    const decoded = decodePng(encodePng(width, height, 3, rgb, filter));
    assert.deepEqual([decoded.width, decoded.height], [width, height]);
    assert.deepEqual(decoded.rgb, rgb, `filter ${filter}`);
  }
  // With an alpha channel, which is dropped.
  const rgba = Uint8Array.from({ length: width * height * 4 }, (_, i) => (i % 4 === 3 ? 255 : rgb[Math.floor(i / 4) * 3 + (i % 4)]));
  assert.deepEqual(decodePng(encodePng(width, height, 4, rgba, 4)).rgb, rgb);
  // With a palette.
  const indexes = Uint8Array.from({ length: width * height }, (_, i) => i % 3);
  const palette = [10, 20, 30, 40, 50, 60, 70, 80, 90];
  const fromPalette = decodePng(encodePng(width, height, 1, indexes, 1, palette));
  assert.deepEqual([...fromPalette.rgb.subarray(0, 9)], palette);
  assert.throws(() => decodePng(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9])), /Not a PNG/);
});

test('a pixel of an elevation tile gives a height, a depth, or nothing', () => {
  // 3,776.00 m is 377,600: 5 × 65536 + 195 × 256 + 0.
  assert.equal(demHeight(5, 195, 0), 3776);
  assert.equal(demHeight(0, 0, 0), 0);
  assert.equal(demHeight(0, 1, 44), 3);
  assert.equal(demHeight(128, 0, 0), null);
  // One centimetre below the sea.
  assert.equal(demHeight(255, 255, 255), -0.01);
});

test('a place is found in its tile', () => {
  // Tokyo at zoom 11.
  assert.deepEqual([tileAt(139.7671, 35.6812, 11).x, tileAt(139.7671, 35.6812, 11).y], [1819, 806]);
  const corner = tileAt(-180, 85.0511, 3);
  assert.deepEqual([corner.x, corner.y, corner.px], [0, 0, 0]);
});

/** A tile that is one height all over. */
function flatTile(metres) {
  const x = Math.round(metres * 100);
  const pixels = new Uint8Array(256 * 256 * 3);
  for (let p = 0; p < 256 * 256; p++) {
    pixels[p * 3] = x >> 16;
    pixels[p * 3 + 1] = (x >> 8) & 255;
    pixels[p * 3 + 2] = x & 255;
  }
  return encodePng(256, 256, 3, pixels, 2);
}

test('heights are looked up tile by tile, each tile asked for once, and only after the known places read right', async () => {
  const fuji = tileAt(DEM_CHECKS[0].lon, DEM_CHECKS[0].lat);
  const tokyo = tileAt(DEM_CHECKS[1].lon, DEM_CHECKS[1].lat);
  const asked = [];
  const fetchTile = async (zoom, x, y) => {
    asked.push(`${zoom}/${x}/${y}`);
    if (x === fuji.x && y === fuji.y) return flatTile(3700);
    if (x === tokyo.x && y === tokyo.y) return flatTile(4);
    // No tile out at sea; a broken server further north.
    if (x < 1750) return null;
    if (y < 780) throw new Error('503');
    return flatTile(432.4);
  };
  const places = [
    [139.08, 35.99],
    [139.081, 35.991],
    [139.7671, 35.6812],
    [125.0, 30.0],
    [141.35, 43.06],
  ];
  const result = await heightsOf(places, { fetchTile });
  assert.equal(result.checked, true);
  assert.deepEqual(result.heights, [432, 432, 4, null, null]);
  assert.equal(result.failed, 1);
  assert.equal(new Set(asked).size, asked.length, 'a tile was asked for twice');
  assert.equal(result.tiles, 5);

  // A server that answers with the wrong heights: nothing is taken from it.
  const wrong = await heightsOf(places, { fetchTile: async () => flatTile(100) });
  assert.equal(wrong.checked, false);
  assert.match(wrong.problem, /Mount Fuji read as 100 m/);
  assert.deepEqual(wrong.heights, [null, null, null, null, null]);
  const down = await heightsOf(places, {
    fetchTile: async () => {
      throw new Error('down');
    },
  });
  assert.equal(down.checked, false);
  assert.match(down.problem, /read as nothing/);
});

// ----------------------------------------------------- the agency's pages

const sakuraPage = (year, title, regions) => `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8">
<title>気象庁 | ${year}年のさくらの${title}</title><style>td { color: red }</style></head><body>
<h1>${year}年のさくらの${title}状況 （本ページは12月から6月までの間、1日3回更新しています。）</h1>
${regions
  .map(
    ([region, rows]) => `<table class="data2_s">
<caption>【${region}】</caption>
<tr><th>地点名</th><th>観測日</th><th>平年差(日)</th><th>平年日</th><th>昨年差(日)</th><th>昨年日</th><th>観測しているさくらの種類<br>（空欄の場合は、そめいよしの）</th></tr>
${rows.map((cells) => `<tr>${cells.map((cell, i) => (i === 0 ? `<th>${cell}</th>` : `<td>${cell}</td>`)).join('')}</tr>`).join('\n')}
</table>`,
  )
  .join('\n')}
<p>観測日が12月の場合は、前年の12月に観測したことを表します。</p></body></html>`;

const bloomPage = sakuraPage(2027, '開花', [
  ['沖縄県', [['石垣島', '12月28日', '-21', '1月18日', '-38', '2月 4日', 'ひかんざくら'], ['那覇', '1月 5日', '-11', '1月16日', '-13', '1月18日', 'ひかんざくら']]],
  ['関東甲信地方', [['東京', '3月19日', '-5', '3月24日', '0', '3月19日', '&nbsp;'], ['長野', '', '', '4月11日', '', '4月 5日', '']]],
  ['北海道地方', [['札幌', '', '', '5月 1日', '', '4月23日', ''], ['旭川', '', '', '5月 4日', '', '4月25日', 'えぞやまざくら'], ['どこか', '', '', '5月 1日', '', '', '']]],
]);
const fullPage = sakuraPage(2027, '満開', [
  ['沖縄県', [['石垣島', '', '', '2月 3日', '', '2月16日', 'ひかんざくら'], ['那覇', '', '', '2月 4日', '', '2月 2日', 'ひかんざくら']]],
  ['関東甲信地方', [['東京', '３月２７日', '－４', '3月31日', '', '3月24日', ''], ['長野', '', '', '4月16日', '', '4月10日', '']]],
  ['北海道地方', [['札幌', '', '', '5月 5日', '', '4月27日', ''], ['旭川', '', '', '5月 6日', '', '4月28日', 'えぞやまざくら']]],
]);

const autumnPage = (heading, years, rows) => `<html><head><meta http-equiv="Content-Type" content="text/html; charset=UTF-8"><title>気象庁 | 生物季節観測の情報</title></head><body>
<h1>${heading} (${years[0]}年-${years[1]}年)</h1>
<table>
<tr><th rowspan="2">地点名</th><th colspan="3">${years[0]}年</th><th colspan="3">${years[1]}年</th><th rowspan="2">代替種目による観測</th></tr>
<tr><th>観測日</th><th>平年差</th><th>昨年差</th><th>観測日</th><th>平年差</th><th>昨年差</th></tr>
${rows.map((cells) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('\n')}
</table><p>平年差：正の数は平年より遅い</p></body></html>`;

const mapleTurns = autumnPage('かえでの紅葉日', [2025, 2026], [
  ['旭川', '10月22日', '-1', '-3', '10月29日', '+6', '+7', 'やまもみじ'],
  ['札幌', '11月 6日', '+9', '-5', '11月 9日', '+12', '+3', 'やまもみじ'],
  ['釧路', '-', '///', '///', '-', '///', '///', ''],
  ['山形', '11月12日', '+3', '+1', '-', '///', '///', ''],
  ['東京', '11月23日', '-5', '-10', '11月30日', '+2', '+7', ''],
  ['鹿児島', '12月 2日', '-13', '-8', '11月30日', '-15', '-2', ''],
]);
const mapleFalls = autumnPage('かえでの落葉日', [2025, 2026], [
  ['旭川', '11月 2日', '+1', '0', '11月 5日', '+4', '+3', 'やまもみじ'],
  ['札幌', '11月18日', '+6', '-2', '-', '///', '///', 'やまもみじ'],
  ['東京', '12月20日', '+7', '+2', '-', '///', '///', ''],
  ['鹿児島', '1月 3日', '+5', '+1', '-', '///', '///', ''],
]);
const ginkgoTurns = autumnPage('いちょうの黄葉日', [2026, 2027], [
  ['札幌', '11月 8日', '+5', '+1', '-', '///', '///', ''],
  ['東京', '11月25日', '+5', '-2', '-', '///', '///', ''],
]);
const ginkgoFalls = autumnPage('いちょうの落葉日', [2026, 2027], [['東京', '12月 9日', '+3', '0', '-', '///', '///', '']]);

test('page text is made plain: tags out, entities read, wide digits and signs narrowed', () => {
  assert.equal(plainText('<b>３月　２７日</b>&nbsp;'), '3月 27日');
  assert.equal(plainText('－４'), '-4');
  assert.equal(plainText('−4'), '-4');
  assert.equal(plainText('＋12'), '+12');
  assert.equal(plainText('a<br>b &amp; c<!-- no -->'), 'a b & c');
  assert.deepEqual(monthDay('2月 4日'), [2, 4]);
  assert.deepEqual(monthDay('12月28日'), [12, 28]);
  assert.equal(monthDay('2月30日'), null);
  assert.equal(monthDay('-'), null);
  // Rows are found whether or not their tags are closed.
  assert.deepEqual(tableRows('<table><tr><th>地点名<td>観測日<tr><td>東京<td>3月19日</table>'), [
    ['地点名', '観測日'],
    ['東京', '3月19日'],
  ]);
});

test('a page is read in the character set it names', () => {
  // "東京" in Shift_JIS.
  const sjis = new Uint8Array([...Buffer.from('<meta charset="Shift_JIS"><td>'), 0x93, 0x8c, 0x8b, 0x9e]);
  assert.equal(decodePage(sjis), '<meta charset="Shift_JIS"><td>東京');
  assert.equal(decodePage(new Uint8Array(Buffer.from('<td>東京'))), '<td>東京');
  const eucjp = new Uint8Array([0xc5, 0xec, 0xb5, 0xfe]);
  assert.equal(decodePage(eucjp, 'text/html; charset=EUC-JP'), '東京');
});

test('the cherry blossom page gives each city its usual date, this year\'s, and its kind of tree', () => {
  const { year, stations } = parseSakura(bloomPage);
  assert.equal(year, 2027);
  assert.deepEqual(Object.keys(stations), ['石垣島', '那覇', '東京', '長野', '札幌', '旭川']);
  // Seen in December: the December before.
  assert.deepEqual(stations['石垣島'], { usual: '01-18', seen: '2026-12-28', species: 'ひかんざくら' });
  assert.deepEqual(stations['那覇'], { usual: '01-16', seen: '2027-01-05', species: 'ひかんざくら' });
  assert.deepEqual(stations['東京'], { usual: '03-24', seen: '2027-03-19', species: '' });
  assert.deepEqual(stations['長野'], { usual: '04-11', seen: null, species: '' });
  assert.deepEqual(stations['旭川'], { usual: '05-04', seen: null, species: 'えぞやまざくら' });
  assert.deepEqual(parseSakura(fullPage).stations['東京'], { usual: '03-31', seen: '2027-03-27', species: '' });
  assert.throws(() => parseSakura('<html><body>Service unavailable</body></html>'), /which year/);
});

test('the autumn page gives no usual date, so it is worked back from each observation', () => {
  const { years, stations } = parseAutumn(mapleTurns);
  assert.deepEqual(years, [2025, 2026]);
  // 22 October was a day early and 29 October six days late: both say 23 October.
  assert.deepEqual(stations['旭川'], [
    { seen: '2025-10-22', usual: '10-23' },
    { seen: '2026-10-29', usual: '10-23' },
  ]);
  assert.deepEqual(stations['東京'], [
    { seen: '2025-11-23', usual: '11-28' },
    { seen: '2026-11-30', usual: '11-28' },
  ]);
  assert.deepEqual(stations['鹿児島'][1], { seen: '2026-11-30', usual: '12-15' });
  assert.deepEqual(stations['釧路'], [
    { seen: null, usual: null },
    { seen: null, usual: null },
  ]);
  assert.deepEqual(stations['山形'][1], { seen: null, usual: null });
  // Leaves that fell in January belong to the autumn before.
  assert.deepEqual(parseAutumn(mapleFalls).stations['鹿児島'][0], { seen: '2026-01-03', usual: '12-29' });
  assert.throws(() => parseAutumn('<html></html>'), /which years/);
});

test('the six pages make the dates file, which reads back with how late each city is', () => {
  const { file, counts, notes } = datesFile(
    { sakura: [bloomPage, fullPage], ginkgo: [ginkgoTurns, ginkgoFalls], maple: [mapleTurns, mapleFalls] },
    { generated: '2026-12-01T00:40:00Z' },
  );
  assert.deepEqual(notes, []);
  assert.deepEqual(counts, { sakura: 6, ginkgo: 2, maple: 5 });
  assert.equal(file.format, 1);
  assert.equal(file.kinds.sakura.year, 2027);
  assert.deepEqual(file.kinds.sakura.stations['東京'], { group: '', first: ['03-24', '2027-03-19'], second: ['03-31', '2027-03-27'] });
  assert.deepEqual(file.kinds.sakura.stations['石垣島'], { group: 'ひかんざくら', first: ['01-18', '2026-12-28'], second: ['02-03', null] });
  assert.equal(file.kinds.sakura.stations['旭川'].group, 'えぞやまざくら');
  // Maple: the later year, since some cities have turned in it.
  assert.equal(file.kinds.maple.year, 2026);
  assert.deepEqual(file.kinds.maple.stations['東京'], { group: '', first: ['11-28', '2026-11-30'], second: ['12-13', null] });
  // Its usual date comes from the year before where this year has none yet.
  assert.deepEqual(file.kinds.maple.stations['山形'], { group: '', first: ['11-09', null], second: [null, null] });
  assert.deepEqual(file.kinds.maple.stations['釧路'], { group: '', first: [null, null], second: [null, null] });
  // Ginkgo: the page has moved on to a new pair of years and nothing has
  // been seen in the later one, so the earlier year is still the season.
  assert.equal(file.kinds.ginkgo.year, 2026);
  assert.deepEqual(file.kinds.ginkgo.stations['東京'], { group: '', first: ['11-20', '2026-11-25'], second: ['12-06', '2026-12-09'] });

  const dates = readSeasonDates(file);
  assert.equal(dates.generated, '2026-12-01T00:40:00Z');
  const tokyo = dates.kinds.sakura.stations.find((station) => station.name === '東京');
  assert.deepEqual(tokyo.first, { usual: '03-24', late: -5, seen: '2027-03-19' });
  assert.deepEqual(tokyo.second, { usual: '03-31', late: -4, seen: '2027-03-27' });
  assert.deepEqual([tokyo.lon, tokyo.lat, tokyo.height], SEASON_STATIONS['東京']);
  const ishigaki = dates.kinds.sakura.stations.find((station) => station.name === '石垣島');
  assert.equal(ishigaki.first.late, -21);
  assert.equal(ishigaki.group, 'ひかんざくら');
  // A city with no usual date says nothing about when, and is left out.
  assert.deepEqual(dates.kinds.maple.stations.map((station) => station.name), ['旭川', '札幌', '山形', '東京', '鹿児島']);
  assert.equal(dates.kinds.maple.stations.find((station) => station.name === '東京').first.late, 2);
  assert.throws(() => readSeasonDates({ format: 9 }), /cannot read/);
});

// ------------------------------------------------------ dates for one spot

test('dates are counted within their season, across New Year', () => {
  assert.equal(dayOfYear('01-01'), 1);
  assert.equal(dayOfYear('03-24'), 83);
  assert.equal(dayOfYear('12-31'), 365);
  assert.equal(dayOfYear('02-30'), null);
  assert.equal(dayOfYear('soon'), null);
  assert.equal(parseDay('2027-03-24'), Date.UTC(2027, 2, 24));
  assert.equal(parseDay('2027-02-30'), null);
  assert.equal(formatDay(Date.UTC(2027, 2, 24)), '2027-03-24');
  assert.equal(formatDay(seasonDay('sakura', '03-24', 2027)), '2027-03-24');
  // Okinawa's cherries may open the December before.
  assert.equal(formatDay(seasonDay('sakura', '12-28', 2027)), '2026-12-28');
  // Leaves that fall in January belong to the autumn before.
  assert.equal(formatDay(seasonDay('maple', '01-03', 2026)), '2027-01-03');
  assert.equal(formatDay(seasonDay('maple', '11-28', 2026)), '2026-11-28');
  assert.ok(Math.abs(kilometres(139.75, 35.692, 135.518, 34.682) - 400) < 10, 'Tokyo to Osaka is about 400 km');
});

const station = (name, first, second, { late = null, group = '' } = {}) => ({
  name,
  lon: SEASON_STATIONS[name][0],
  lat: SEASON_STATIONS[name][1],
  height: SEASON_STATIONS[name][2],
  group,
  first: { usual: first, late, seen: null },
  second: { usual: second, late: null, seen: null },
});

test('a spot takes its dates from the nearest cities, later for blossom the higher it is', () => {
  const dates = { year: 2027, stations: [station('東京', '03-24', '03-31', { late: -5 }), station('熊谷', '03-28', '04-04', { late: -3 }), station('福岡', '03-22', '03-31')] };
  // At Tokyo's own observatory.
  const [lon, lat, height] = SEASON_STATIONS['東京'];
  const there = spotDates({ lon, lat, height, kind: 'sakura' }, dates);
  assert.ok(Math.abs(there.first - 83) < 0.5, `${there.first}`);
  assert.equal(there.near.name, '東京');
  assert.equal(there.near.km, 0);
  assert.equal(there.heightDays, 0);
  assert.equal(there.late, -5);
  // 400 m higher, same place: ten days later.
  const above = spotDates({ lon, lat, height: height + 400, kind: 'sakura' }, dates);
  assert.ok(Math.abs(above.first - there.first - 10) < 0.01);
  assert.ok(Math.abs(above.second - there.second - 10) < 0.01);
  assert.equal(above.heightDays, 10);
  // Height unknown: the cities' dates as they are.
  assert.ok(Math.abs(spotDates({ lon, lat, height: null, kind: 'sakura' }, dates).first - there.first) < 0.01);
  // Between Tokyo and Kumagaya: between their dates. Fukuoka is too far to count.
  const between = spotDates({ lon: 139.55, lat: 35.92, height: 25, kind: 'sakura' }, dates);
  assert.ok(between.first > 83 && between.first < 87, `${between.first}`);
  assert.ok(between.late === -4 || between.late === -3 || between.late === -5);
  // Autumn colour comes earlier higher up.
  const maple = { year: 2026, stations: [station('東京', '11-28', '12-13')] };
  const hill = spotDates({ lon, lat, height: height + 800, kind: 'maple' }, maple);
  assert.ok(Math.abs(hill.first - (dayOfYear('11-28') - 20)) < 0.01);
  assert.equal(hill.heightDays, -20);
  assert.equal(hill.late, null);
  // Nothing to go on.
  assert.equal(spotDates({ lon, lat, height, kind: 'sakura' }, { year: 2027, stations: [] }), null);
  assert.equal(spotDates({ lon, lat, height, kind: 'sakura' }, { year: null, stations: dates.stations }), null);
});

test('cities that watch another species are not mixed with their neighbours, and Okinawa\'s is not moved for height', () => {
  const dates = {
    year: 2027,
    stations: [
      station('那覇', '01-16', '02-04', { group: 'ひかんざくら' }),
      station('名瀬', '01-17', '02-01', { group: 'ひかんざくら' }),
      station('鹿児島', '03-26', '04-04'),
      station('旭川', '05-04', '05-06', { group: 'えぞやまざくら' }),
      station('札幌', '05-01', '05-05'),
    ],
  };
  // Hills north of Naha, 300 m up: January still, not March, and not moved for the height.
  const yanbaru = spotDates({ lon: 128.2, lat: 26.7, height: 300, kind: 'sakura' }, dates);
  assert.ok(yanbaru.first > 14 && yanbaru.first < 19, `${yanbaru.first}`);
  assert.equal(yanbaru.heightDays, 0);
  // Near Asahikawa: its own tree's dates, without Sapporo's.
  const asahikawa = spotDates({ lon: 142.4, lat: 43.8, height: 120, kind: 'sakura' }, dates);
  assert.ok(Math.abs(asahikawa.first - dayOfYear('05-04')) < 0.01);
  // Near Sapporo: Sapporo's, without Asahikawa's.
  const sapporo = spotDates({ lon: 141.35, lat: 43.06, height: 17, kind: 'sakura' }, dates);
  assert.ok(Math.abs(sapporo.first - dayOfYear('05-01')) < 0.01);
});

// --------------------------------------------------------------- the stage

test('a cherry spot goes from buds to full bloom to over, around its dates', () => {
  const dates = { first: dayOfYear('03-24'), second: dayOfYear('03-31'), late: null, year: 2027 };
  const stage = (iso) => spotOn('sakura', dates, parseDay(iso)).stage;
  assert.equal(stage('2027-01-15'), 'off');
  assert.equal(stage('2027-03-01'), 'early');
  assert.equal(stage('2027-03-20'), 'soon');
  assert.equal(stage('2027-03-24'), 'partial');
  assert.equal(stage('2027-03-30'), 'partial');
  assert.equal(stage('2027-03-31'), 'peak');
  assert.equal(stage('2027-04-05'), 'peak');
  assert.equal(stage('2027-04-08'), 'falling');
  assert.equal(stage('2027-04-20'), 'over');
  assert.equal(stage('2027-06-01'), 'off');
  // Any year has a season.
  assert.equal(stage('2031-04-02'), 'peak');
  const on = spotOn('sakura', dates, parseDay('2027-03-20'));
  assert.equal(formatDay(on.first), '2027-03-24');
  assert.equal(formatDay(on.second), '2027-03-31');
  assert.equal(on.thisSeason, false);
  assert.equal(spotOn('sakura', null, parseDay('2027-03-20')), null);
});

test('this season\'s observations move this season only', () => {
  const dates = { first: dayOfYear('03-24'), second: dayOfYear('03-31'), late: -6, year: 2027 };
  const early = spotOn('sakura', dates, parseDay('2027-03-26'));
  // Full bloom came six days early: 25 March.
  assert.equal(early.stage, 'peak');
  assert.equal(early.thisSeason, true);
  assert.equal(formatDay(early.first), '2027-03-18');
  const nextYear = spotOn('sakura', dates, parseDay('2028-03-26'));
  assert.equal(nextYear.stage, 'partial');
  assert.equal(nextYear.thisSeason, false);
});

test('autumn colour is at its best from the day the agency records, and a season can run over New Year', () => {
  const dates = { first: dayOfYear('11-28'), second: dayOfYear('12-13'), late: null, year: 2026 };
  const stage = (iso) => spotOn('maple', dates, parseDay(iso)).stage;
  assert.equal(stage('2026-09-01'), 'off');
  assert.equal(stage('2026-11-01'), 'early');
  assert.equal(stage('2026-11-20'), 'soon');
  assert.equal(stage('2026-11-25'), 'partial');
  assert.equal(stage('2026-11-28'), 'peak');
  assert.equal(stage('2026-12-05'), 'peak');
  assert.equal(stage('2026-12-10'), 'falling');
  assert.equal(stage('2026-12-20'), 'over');
  assert.equal(stage('2027-02-01'), 'off');
  // Kagoshima's maples: best in late December, leaves down in January.
  const south = { first: dayOfYear('12-20'), second: dayOfYear('12-20') + 14, late: null, year: 2026 };
  assert.equal(spotOn('maple', south, parseDay('2027-01-02')).stage, 'falling');
  assert.equal(formatDay(spotOn('maple', south, parseDay('2027-01-02')).first), '2026-12-20');
  // Okinawa's cherries: open in January, buds the December before.
  const okinawa = { first: dayOfYear('01-16'), second: dayOfYear('02-04'), late: null, year: 2027 };
  assert.equal(spotOn('sakura', okinawa, parseDay('2026-12-28')).stage, 'early');
  assert.equal(formatDay(spotOn('sakura', okinawa, parseDay('2026-12-28')).first), '2027-01-16');
  // No date for the second event: the usual gap is assumed.
  const noSecond = { first: dayOfYear('11-28'), second: null, late: null, year: 2026 };
  assert.equal(formatDay(spotOn('maple', noSecond, parseDay('2026-11-28')).second), '2026-12-10');
});

test('every stage of every kind has a label and a colour', () => {
  for (const kind of SEASON_KINDS) {
    for (const stage of ['off', 'early', 'soon', 'partial', 'peak', 'falling', 'over']) {
      assert.ok(stageLabel(kind.id, stage), `${kind.id} ${stage}`);
      assert.match(stageColor(kind.id, stage), /^#[0-9a-f]{6}$/);
    }
  }
  assert.equal(stageLabel('sakura', 'peak'), 'Full bloom');
  assert.equal(stageColor('nothing', 'peak'), '#d0d0d0');
});

test('a spot is described for its popup, with what the dates rest on', () => {
  const dates = { year: 2027, stations: [station('東京', '03-24', '03-31', { late: -5 })] };
  const [lon, lat] = SEASON_STATIONS['東京'];
  const trees = describeSpot({ lon, lat, height: 425, kind: 'sakura', source: 'trees', trees: 12, name: '', osm: '' }, dates, parseDay('2027-03-30'));
  assert.equal(trees.title, '12 cherry trees');
  assert.equal(trees.kind, null);
  assert.equal(trees.stage, 'partial');
  assert.equal(trees.stageLabel, 'Blooming');
  assert.deepEqual(trees.lines, ['Blooms about 29 Mar', 'Full bloom about 5 Apr']);
  assert.equal(trees.basis, 'Worked out from 東京, 0 km away, moved 10 days later for the height (425 m). The cities nearby that have reported are running 5 days early this season.');
  assert.equal(trees.how, '12 mapped here with their species');

  const named = describeSpot({ lon, lat, height: null, kind: 'sakura', source: 'tree', trees: 1, name: '三春滝桜', osm: 'n1' }, dates, parseDay('2028-03-25'));
  assert.equal(named.title, '三春滝桜');
  assert.equal(named.kind, 'Cherry blossom');
  assert.deepEqual(named.lines, ['Blooms about 24 Mar', 'Full bloom about 31 Mar']);
  assert.equal(named.basis, 'Worked out from 東京, 0 km away. These are the usual dates.');

  const place = describeSpot({ lon, lat, height: 30, kind: 'maple', source: 'place', trees: 0, name: '紅葉谷', osm: 'w9' }, { year: 2026, stations: [] }, parseDay('2026-11-28'));
  assert.equal(place.stage, 'off');
  assert.deepEqual(place.lines, []);
  assert.equal(place.basis, null);
  assert.match(place.how, /Named for its maple trees/);
});
