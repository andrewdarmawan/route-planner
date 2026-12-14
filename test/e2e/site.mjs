// The website the end-to-end tests download from, and the stand-ins for the
// hosts the map layers read: traffic tiles, and the weather agency's rain
// pictures. Shared by the Firefox test (run.mjs) and the Chrome test
// (chrome.mjs). Importing it starts the server.

import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

import { spotsFile } from '../../scripts/seasons/spots.mjs';
import { shopsFile } from '../../scripts/shops/convert.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const root = join(here, '..', '..');
export const extensionDir = join(root, 'extension');
export const fixture = join(root, 'test', 'fixtures', 'loop.gpx');

export const gpx = await readFile(fixture);

// The same route as a Japanese tool would write it: named 秩父ループ and
// encoded as Shift_JIS, which reads as garbage if taken for UTF-8.
export const JAPANESE_NAME = '秩父ループ';
const shiftJisGpx = (() => {
  const text = gpx.toString('latin1').replace('encoding="UTF-8"', 'encoding="Shift_JIS"');
  const [before, after] = text.split('Chichibu test loop');
  const name = Buffer.from([0x92, 0x81, 0x95, 0x83, 0x83, 0x8b, 0x81, 0x5b, 0x83, 0x76]);
  return Buffer.concat([Buffer.from(before, 'latin1'), name, Buffer.from(after, 'latin1')]);
})();
const page = await readFile(join(here, 'site', 'index.html'));
// Made-up traffic tiles with the real ones' layer and property names.
const trafficTiles = await readFile(join(root, 'test', 'fixtures', 'traffic-sample.pmtiles'));
// A stand-in for the weather agency's rain pictures: a time list every five
// minutes and a tile that is one disc, a different colour for each time.
// Like the real site, it has pictures at even zoom levels only, and answers
// for any other tile with "200 OK" and a blank picture. The forecast for 30
// minutes ahead is slow to arrive, to test a picture that lands late.
const png = (size, colour) => {
  const [r, g, b] = colour ?? [0, 0, 0];
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const inside = colour !== null && Math.hypot(x - size / 2, y - size / 2) < size * 0.42;
      rows.set(inside ? [r, g, b, 255] : [0, 0, 0, 0], y * (size * 4 + 1) + 1 + x * 4);
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
};
const RAIN_COLOURS = [[160, 210, 255], [33, 140, 255], [0, 65, 255], [250, 245, 0], [255, 153, 0], [255, 40, 0]];
const rainTiles = RAIN_COLOURS.map((colour) => png(256, colour));
const blankRainTile = png(256, null);
const SLOW_RAIN_MINUTES = 30;
const SLOW_RAIN_MS = 1500;
export const jmaTime = (ms) => new Date(ms).toISOString().replace(/\D/g, '').slice(0, 14);
const FIVE_MINUTES = 5 * 60000;
export const rainNow = Math.floor(Date.now() / FIVE_MINUTES) * FIVE_MINUTES;
const rainPast = Array.from({ length: 37 }, (_, i) => {
  const time = jmaTime(rainNow - i * FIVE_MINUTES);
  return { basetime: time, validtime: time, elements: ['hrpns', 'hrpns_nd'] };
});
const rainForecast = Array.from({ length: 12 }, (_, i) => ({
  basetime: jmaTime(rainNow),
  validtime: jmaTime(rainNow + (12 - i) * FIVE_MINUTES),
  elements: ['hrpns', 'hrpns_nd'],
}));
/** How often the stand-in data hosts were asked, for the tests to read. */
export const requests = {
  traffic: 0,
  rain: { lists: 0, tiles: 0, odd: 0, slow: 0 },
  osmAgents: [],
  shops: 0,
  seasons: { spots: 0, dates: 0 },
  reports: { listings: 0, places: 0, searches: 0, reverse: 0 },
  wind: { calls: 0, places: 0 },
};

// A stand-in for Open-Meteo's forecast: a steady 5 m/s wind from the north
// everywhere, at every hour, with 9 m/s gusts. Over the test loop it blows
// in the rider's face on the way north and behind them on the way back.
export const WIND_SPEED = 5;
function windForecast(url) {
  const lats = (url.searchParams.get('latitude') ?? '').split(',').map(Number);
  const lons = (url.searchParams.get('longitude') ?? '').split(',').map(Number);
  const past = Number(url.searchParams.get('past_hours') ?? 0);
  const ahead = Number(url.searchParams.get('forecast_hours') ?? 24);
  const hour = Math.floor(Date.now() / 3600000) * 3600;
  const time = Array.from({ length: past + ahead }, (_, i) => hour + (i - past) * 3600);
  requests.wind.calls++;
  requests.wind.places += lats.length;
  const one = (lat, i) => ({
    latitude: lat,
    longitude: lons[i],
    hourly_units: { time: 'unixtime', wind_speed_10m: 'm/s', wind_direction_10m: '°', wind_gusts_10m: 'm/s' },
    hourly: { time, wind_speed_10m: time.map(() => WIND_SPEED), wind_direction_10m: time.map(() => 0), wind_gusts_10m: time.map(() => 9) },
  });
  const answer = lats.map(one);
  return answer.length === 1 ? answer[0] : answer;
}

// A stand-in for the shops data file: a few made-up places around the test
// route, put through the same code that builds the real file. The 7-Eleven
// sits exactly on the route's start, where a test can click it.
const place = (id, lon, lat, tags) => ({ type: 'Feature', id, geometry: { type: 'Point', coordinates: [lon, lat] }, properties: tags });
const shopsData = JSON.stringify(
  shopsFile(
    [
      place('n101', 139.0855, 35.9917, { shop: 'convenience', brand: 'セブン-イレブン', name: 'セブン-イレブン 秩父テスト店', opening_hours: '24/7' }),
      place('n102', 139.14, 36.0, { shop: 'convenience', brand: 'FamilyMart', name: 'ファミリーマート 試験店' }),
      place('n103', 139.17, 35.985, { shop: 'convenience', brand: 'Lawson', name: 'ローソン 試験店', opening_hours: 'Mo-Su 06:00-24:00' }),
      place('n104', 139.15, 35.97, { shop: 'convenience', name: '山田商店' }),
      place('w105', 139.155, 36.015, { highway: 'rest_area', name: '道の駅 テスト' }),
      place('n106', 139.12, 36.02, { shop: 'supermarket', name: 'Not a kind the layer shows' }),
    ],
    { generated: '2026-12-01T03:17:00Z', osm: '2026-11-30T21:20:00Z' },
  ).file,
);

// Stand-ins for the two data files of the seasons layer. The spots are
// made-up trees and places around the test route, put through the same code
// that builds the real file, then given heights. The named cherry tree sits
// exactly on the route's start, where a test can click it.
const seasonsBuilt = spotsFile(
  [
    place('n201', 139.0855, 35.9917, { natural: 'tree', name: '試験の一本桜', species: 'Cerasus itosakura' }),
    // Six cherry trees up a hill: one spot.
    ...Array.from({ length: 6 }, (_, i) => place(`n${210 + i}`, 139.1201 + i * 0.0001, 35.9901, { natural: 'tree', species: 'Cerasus × yedoensis' })),
    // Two more by themselves: too few to be a spot.
    place('n220', 139.13, 36.01, { natural: 'tree', 'species:ja': 'ソメイヨシノ' }),
    place('n221', 139.1301, 36.01, { natural: 'tree', 'species:ja': 'ソメイヨシノ' }),
    place('w230', 139.15, 36.0, { leisure: 'park', name: '千本桜公園' }),
    ...Array.from({ length: 8 }, (_, i) => place(`n${240 + i}`, 139.1401, 35.9701 + i * 0.0001, { natural: 'tree', genus: 'Ginkgo' })),
    place('n250', 139.17, 35.99, { tourism: 'attraction', name: '紅葉谷' }),
    place('n251', 139.16, 35.98, { natural: 'tree', species: 'Zelkova serrata' }),
  ],
  { generated: '2026-12-01T03:17:00Z', osm: '2026-11-30T21:20:00Z' },
).file;
const seasonsHeights = { n201: 30, w230: 30, n250: 430 };
for (const spot of seasonsBuilt.spots) {
  // The cherry trees on the hill are 600 m above the city the dates come from.
  spot[3] = seasonsHeights[spot[7]] ?? (spot[2] === 0 ? 630 : 30);
}
// Stand-ins for tenki.jp's autumn colour pages for Saitama, where the test
// route is, and for the two lookups of the Geospatial Information Authority.
// Made-up places, in the layout the real pages had on 1 December 2026 (as
// the review of the change found them, live): in each link to a place the
// photo's description comes first, then the name, the town and the state
// as a picture and a word; 20 places a page; and on page 1 a script that
// draws the listing's map, with tenki.jp's own position for each place.
// Three places: 長瀞 on the map (exactly on the route's start, where a test
// can click it), 三峯神社 not on the map but with an address the lookup
// knows, and 中津峡 on neither. A place of the next prefecture is on the
// map too, as on the real pages, and must not be taken for Saitama's.
const reportPlaces = [
  { id: 90001, name: '長瀞', city: '長瀞町', state: '紅葉見頃', usual: '11月上旬～11月下旬', address: '秩父郡長瀞町長瀞', at: [139.0855, 35.9917], mapped: true },
  { id: 90002, name: '三峯神社', city: '秩父市', state: '色あせ始め', usual: '10月下旬～11月上旬', address: '〒369-1902 秩父市三峰298-1', at: [139.16, 36.005], mapped: false },
  { id: 90003, name: '中津峡', city: '秩父市', state: '落葉', usual: '10月下旬', address: '', at: null, mapped: false },
];
/** The places of the stand-in pages, for the tests to compare with. */
export const reportSpots = reportPlaces.map(({ id, name, state, at }) => ({ id: String(id), name, state, at }));
const reportEntry = (place) => `<li><a href="/kouyou/3/14/${place.id}.html"><img src="/photo/${place.id}.jpg" alt="${place.name}">
  <p class="name">${place.name}<span>${place.city}</span><img src="/images/kouyou/state.png" alt="${place.state}">${place.state}</p>
  <p class="bloom-expectation">例年の見頃：${place.usual}</p><p>渓谷の両岸が色づき始めます…</p><p>今週末 12/05 ( 土 ) 晴</p></a></li>`;
const mapEntry = (id, [lon, lat], path, name, state) =>
  `spot_entries.push({'id':${id},'lat':${lat},'lon':${lon},'rank':1,'popup':'<div class="clearfix"><div class="map-point-kouyou-name"><a href="${path}">${name}</a></div><div class="map-point-kouyou-info"><span class="map-point-kouyou-telop">紅葉見頃情報：${state}</span><br><span class="map-point-kouyou-kind">紅葉の情報：モミジ</span></div></div>'});`;
const reportMap = [
  'var spot_entries = [];',
  ...reportPlaces.filter((one) => one.mapped).map((one) => mapEntry(one.id, one.at, `/kouyou/3/14/${one.id}.html`, one.name, one.state)),
  mapEntry(90009, [139.12, 35.95], '/kouyou/3/16/90009.html', '隣の都の渓谷', '紅葉見頃'),
].join('\n');
const reportListing = (places, page) => {
  const now = new Date(Date.now() + 9 * 3600000);
  const day = String(now.getUTCDate()).padStart(2, '0');
  const datetime = `${now.toISOString().slice(0, 10)}T15:00:00+09:00`;
  const first = reportPlaces[0];
  const second = reportPlaces[1];
  return `<!doctype html><html><head><meta charset="utf-8"><title>埼玉県の紅葉見頃時期・天気情報 2026 - tenki.jp</title>${page === 1 ? `<script>${reportMap}</script>` : ''}</head><body>
<h1>埼玉県の紅葉見頃時期・天気情報 2026</h1><h2>埼玉県の紅葉見頃時期・天気情報 2026<time datetime="${datetime}">${day}日15:00発表</time></h2>
${
  page === 1
    ? `<ul class="popular"><li><a href="https://tenki.jp/kouyou/3/14/${first.id}.html"><img src="/photo/${first.id}.jpg" alt="${first.name}"><img alt="${first.state}" src="s.png">${first.state} ${first.name}<span class="pref">${first.city}</span></a></li></ul>
<ol class="pc-kouyou-ranking-1"><li><a href="/kouyou/3/14/${second.id}.html"><img src="/photo/${second.id}.jpg" alt="${second.name}"> 2位 ${second.name} 埼玉県 <img alt="${second.state}" src="s.png">${second.state}</a></li></ol>`
    : ''
}
<ul class="list">${places.map(reportEntry).join('')}</ul>
<p>&lt;&lt; <a href="/kouyou/3/14/">1</a> <a href="/kouyou/3/14/page-2.html">2</a></p><h2>今日の天気(埼玉県) <time datetime="${now.toISOString().slice(0, 10)}T19:00:00+09:00">${day}日19:00発表</time></h2></body></html>`;
};
const reportPlacePage = (place) => `<!doctype html><html><head><meta charset="utf-8"><title>${place.name}の紅葉 - tenki.jp</title></head><body><h1>${place.name}</h1>
<table><tr><th>現在の紅葉</th><td>${place.state}</td></tr><tr><th>住所</th><td>${place.address}</td></tr><tr><th>電車アクセス</th><td>駅から徒歩10分</td></tr></table></body></html>`;

/** How many spots the stand-in file holds. */
export const seasonsSpotCount = seasonsBuilt.spots.length;
const seasonsSpots = JSON.stringify(seasonsBuilt);
const seasonsDates = JSON.stringify({
  format: 1,
  generated: '2027-03-28T00:40:00Z',
  kinds: {
    sakura: {
      year: 2027,
      stations: {
        熊谷: { group: '', first: ['03-28', '2027-03-25'], second: ['04-04', null] },
        東京: { group: '', first: ['03-24', '2027-03-19'], second: ['03-31', '2027-03-27'] },
      },
    },
    ginkgo: { year: 2026, stations: { 熊谷: { group: '', first: ['11-20', '2026-11-25'], second: ['12-05', null] } } },
    maple: { year: 2026, stations: { 熊谷: { group: '', first: ['11-28', '2026-11-30'], second: ['12-12', null] } } },
  },
});

export const stravaPage = await readFile(join(here, 'site', 'strava.html'));
export const stravaMapPage = await readFile(join(here, 'site', 'strava-map.html'));
export const pageImport = await readFile(join(extensionDir, 'content', 'strava', 'page-import.js'), 'utf8');

// ------------------------------------------------------------ test website

let onceServed = false;
export const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const attachment = (name) => ({
    'content-type': 'application/gpx+xml',
    'content-disposition': `attachment; filename="${name}"`,
  });
  if (/^tile\.openstreetmap\.org(:|$)/.test(req.headers.host ?? '')) {
    // The Chrome test points this host name here, to see the User-Agent
    // that OpenStreetMap would see.
    requests.osmAgents.push(req.headers['user-agent'] ?? '');
    res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' }).end('tile');
  } else if (url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html' }).end(page);
  } else if (url.pathname === '/strava.html') {
    res.writeHead(200, { 'content-type': 'text/html' }).end(stravaPage);
  } else if (url.pathname === '/route.gpx') {
    res.writeHead(200, url.searchParams.has('raw') ? { 'content-type': 'text/plain' } : attachment('route.gpx'));
    res.end(gpx);
  } else if (url.pathname === '/sjis.gpx') {
    res.writeHead(200, url.searchParams.has('raw') ? { 'content-type': 'application/octet-stream' } : attachment('sjis.gpx'));
    res.end(shiftJisGpx);
  } else if (url.pathname === '/once.gpx') {
    if (onceServed) {
      res.writeHead(410, { 'content-type': 'text/plain' }).end('gone');
    } else {
      onceServed = true;
      res.writeHead(200, attachment('once.gpx')).end(gpx);
    }
  } else if (url.pathname === '/traffic.pmtiles') {
    // Answers byte ranges, as a PMTiles host must, and sends no CORS headers:
    // the viewer has to reach it through the extension's own permissions.
    requests.traffic++;
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    if (range) {
      const start = Number(range[1]);
      const end = Math.min(range[2] ? Number(range[2]) : Infinity, trafficTiles.length - 1);
      res.writeHead(206, {
        'content-type': 'application/octet-stream',
        'content-range': `bytes ${start}-${end}/${trafficTiles.length}`,
        'accept-ranges': 'bytes',
      });
      res.end(trafficTiles.subarray(start, end + 1));
    } else {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'accept-ranges': 'bytes' }).end(trafficTiles);
    }
  } else if (url.pathname === '/jma/targetTimes_N1.json' || url.pathname === '/jma/targetTimes_N2.json') {
    // No CORS headers here either.
    requests.rain.lists++;
    const list = url.pathname.endsWith('N1.json') ? rainPast : rainForecast;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(list));
  } else if (url.pathname.startsWith('/jma/')) {
    const tile = /^\/jma\/(\d{14})\/none\/(\d{14})\/surf\/hrpns\/(\d+)\/\d+\/\d+\.png$/.exec(url.pathname);
    requests.rain.tiles++;
    if (!tile) {
      res.writeHead(400).end('not a rain tile');
    } else if (Number(tile[3]) % 2 === 1) {
      requests.rain.odd++;
      res.writeHead(200, { 'content-type': 'image/png' }).end(blankRainTile);
    } else {
      const minute = Number(tile[2].slice(10, 12));
      const send = () => res.writeHead(200, { 'content-type': 'image/png' }).end(rainTiles[(minute / 5) % rainTiles.length]);
      if (tile[2] === jmaTime(rainNow + SLOW_RAIN_MINUTES * 60000)) {
        setTimeout(() => {
          requests.rain.slow++;
          send();
        }, SLOW_RAIN_MS);
      } else {
        send();
      }
    }
  } else if (url.pathname === '/shops-japan.json') {
    // No CORS headers: read through the extension's own permissions.
    requests.shops++;
    res.writeHead(200, { 'content-type': 'application/json' }).end(shopsData);
  } else if (url.pathname === '/seasons-spots-japan.json') {
    requests.seasons.spots++;
    res.writeHead(200, { 'content-type': 'application/json' }).end(seasonsSpots);
  } else if (url.pathname === '/seasons-dates-japan.json') {
    requests.seasons.dates++;
    res.writeHead(200, { 'content-type': 'application/json' }).end(seasonsDates);
  } else if (url.pathname.startsWith('/tenki/kouyou/')) {
    // No CORS headers: read through the extension's own permissions.
    const html = (body) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
    const placePage = /^\/tenki\/kouyou\/3\/14\/(\d+)\.html$/.exec(url.pathname);
    const found = placePage && reportPlaces.find((one) => String(one.id) === placePage[1]);
    if (url.pathname === '/tenki/kouyou/3/14/') {
      requests.reports.listings++;
      html(reportListing(reportPlaces.slice(0, 2), 1));
    } else if (url.pathname === '/tenki/kouyou/3/14/page-2.html') {
      requests.reports.listings++;
      html(reportListing(reportPlaces.slice(2), 2));
    } else if (found) {
      requests.reports.places++;
      html(reportPlacePage(found));
    } else {
      res.writeHead(404).end('not found');
    }
  } else if (url.pathname === '/gsi/search') {
    requests.reports.searches++;
    const asked = url.searchParams.get('q') ?? '';
    const found = reportPlaces.find((one) => one.at && asked === `埼玉県${one.address.replace(/^〒\S+\s+/, '')}`);
    const answer = found ? [{ geometry: { coordinates: found.at, type: 'Point' }, type: 'Feature', properties: { addressCode: '', title: asked } }] : [];
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
  } else if (url.pathname === '/gsi/reverse') {
    requests.reports.reverse++;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ results: { muniCd: '11207', lv01Nm: '大宮' } }));
  } else if (url.pathname === '/open-meteo/v1/forecast') {
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }).end(JSON.stringify(windForecast(url)));
  } else if (url.pathname === '/open-meteo-used-up/v1/forecast') {
    res
      .writeHead(429, { 'content-type': 'application/json', 'access-control-allow-origin': '*' })
      .end(JSON.stringify({ error: true, reason: 'Daily API request limit exceeded. Please try again tomorrow.' }));
  } else if (url.pathname === '/notes.txt') {
    res.writeHead(200, {
      'content-type': 'text/plain',
      'content-disposition': 'attachment; filename="notes.txt"',
    });
    res.end('not a route');
  } else {
    res.writeHead(404).end('not found');
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
export const site = `http://127.0.0.1:${server.address().port}/`;
