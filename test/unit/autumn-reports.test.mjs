// The reading of tenki.jp's autumn colour pages, against pages written to
// match what the real ones looked like on 1 December 2026 (the real pages
// are not kept in this repository), and the loader that asks for them.

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  REPORT_PREFECTURES,
  REPORT_STATUSES,
  cellCentre,
  cellPoints,
  cellOf,
  describeReport,
  geocodeQuery,
  issuedTime,
  listingUrl,
  pageText,
  readAddress,
  readEntry,
  readGeocode,
  readListing,
  readMapSpots,
  readPrefecture,
  reportFeatures,
  reportsFetchAllowed,
  reportsLayers,
  reportLeaves,
  leafImageName,
} from '../../extension/lib/autumn-reports.js';
import { LISTING_FRESH_MS, PAGE_PAUSE_MS, createAutumnReports } from '../../extension/lib/autumn-reports-loader.js';

const listEntry = ({ id, name, city, status, usual = '11月中旬～12月上旬', region = 3, pref = 16 }) => `
  <li class="spot"><a href="/kouyou/${region}/${pref}/${id}.html">
    <p class="name">${name}<span class="city">${city}</span></p>
    <p class="state"><img src="/images/icon/kouyou/${status}.png" alt="${status}">${status}</p>
    <img class="photo" src="/photo/${id}.jpg" alt="${name}">
    <p class="usual">例年の見頃：${usual}</p>
    <p class="words">都内でも有数のスポットです。約300mの並木が色づくと…</p>
  </a></li>`;
const rankEntry = ({ id, name, city, status, region = 3, pref = 16 }) => `
  <li><a href='https://tenki.jp/kouyou/${region}/${pref}/${id}.html'><span>${name}</span> <img alt="${status}" src="x.png"><span>${status}</span> <img src="p.jpg" alt="${name}"><span>${name}</span><span>${city}</span></a></li>`;
const listingPage = ({ title = '東京都の紅葉見頃時期・天気情報 2026', issued = '01日15:00発表', ranking = [], list = [], pages = 1, pref = 16 }) => `<!doctype html>
<html><head><title>${title} - 日本気象協会 tenki.jp</title><script>var spots = [{"href": "/kouyou/3/16/99999.html"}];</script></head>
<body><h1>${title}</h1><h2>${title}${issued}</h2>
<p>※紅葉の状態は、01日現在の情報です。</p>
<ul class="ranking">${ranking.map(rankEntry).join('')}</ul>
<ul class="list">${list.map(listEntry).join('')}</ul>
<div class="pager">&lt;&lt; <span>1</span> ${Array.from({ length: pages - 1 }, (_, i) => `<a href="/kouyou/3/${pref}/page-${i + 2}.html">${i + 2}</a>`).join(' ')}</div>
<h2>今日の天気(東京都) 01日19:00発表</h2>
<a href="/kouyou/map/?map_pref_id=16">地図から探す</a>
</body></html>`;
const spotPage = (address) => `<html><body><h1>高尾山</h1><table>
<tr><th>現在の紅葉</th><td><img alt="色あせ始め" src="x.png">色あせ始め</td></tr>
<tr><th>住所</th><td>${address}</td></tr>
<tr><th>電車アクセス</th><td>京王線高尾山口駅から徒歩5分</td></tr></table></body></html>`;

test('the words of a link to a place give its name, town, state and usual season', () => {
  assert.deepEqual(readEntry('高尾山 八王子市 色あせ始め 色あせ始め 高尾山 例年の見頃：11月中旬～12月上旬 まとまってイロハモミジが…'), {
    name: '高尾山',
    city: '八王子市',
    status: 'fading',
    usual: '11月中旬～12月上旬',
  });
  // Name and town run together, as the real list has them.
  assert.deepEqual(readEntry('明治神宮外苑港区 紅葉見頃 紅葉見頃 明治神宮外苑 例年の見頃：11月中旬～12月上旬 都内でも有数の…'), {
    name: '明治神宮外苑',
    city: '港区',
    status: 'peak',
    usual: '11月中旬～12月上旬',
  });
  // The ranking says it the other way round, with no season.
  assert.deepEqual(readEntry('六義園 色づき始め 色づき始め 六義園文京区'), { name: '六義園', city: '文京区', status: 'turning', usual: '' });
  // A name with a space in it.
  assert.equal(readEntry('箱根 仙石原 箱根町 落葉 落葉 箱根 仙石原 例年の見頃：10月下旬').name, '箱根 仙石原');
  assert.equal(readEntry('箱根 仙石原 箱根町 落葉 落葉 箱根 仙石原 例年の見頃：10月下旬').city, '箱根町');
  assert.equal(readEntry('奥多摩湖 奥多摩町 青葉 青葉 奥多摩湖').status, 'green');
  // A town that begins with the place's name, in both forms.
  assert.equal(readEntry('長瀞長瀞町 紅葉見頃 紅葉見頃 長瀞 例年の見頃：11月上旬').city, '長瀞町');
  assert.deepEqual(readEntry('箱根 落葉 落葉 箱根 箱根箱根町'), { name: '箱根', city: '箱根町', status: 'fallen', usual: '' });
  // No state, no report.
  assert.equal(readEntry('高尾山 八王子市 高尾山 例年の見頃：11月中旬'), null);
  assert.equal(readEntry(''), null);
  assert.deepEqual(REPORT_STATUSES.map((status) => status.word), ['青葉', '色づき始め', '紅葉見頃', '色あせ始め', '落葉']);
});

test('a listing page gives each place once, how many pages there are and when the states were given out', () => {
  const page = listingPage({
    ranking: [
      { id: 34655, name: '高尾山', city: '八王子市', status: '色あせ始め' },
      { id: 30125, name: '六義園', city: '文京区', status: '紅葉見頃' },
    ],
    list: [
      { id: 34655, name: '高尾山', city: '八王子市', status: '色あせ始め' },
      { id: 30688, name: '明治神宮外苑', city: '港区', status: '色あせ始め', usual: '11月中旬～12月上旬' },
      { id: 32201, name: '上野恩賜公園', city: '台東区', status: '落葉', usual: '11月下旬' },
    ],
    pages: 2,
  });
  const listing = readListing(page);
  assert.deepEqual(
    listing.spots.map((spot) => [spot.id, spot.name, spot.city, spot.status, spot.usual, spot.path]),
    [
      ['34655', '高尾山', '八王子市', 'fading', '11月中旬～12月上旬', '/kouyou/3/16/34655.html'],
      // Only in the ranking: no usual season there.
      ['30125', '六義園', '文京区', 'peak', '', '/kouyou/3/16/30125.html'],
      ['30688', '明治神宮外苑', '港区', 'fading', '11月中旬～12月上旬', '/kouyou/3/16/30688.html'],
      ['32201', '上野恩賜公園', '台東区', 'fallen', '11月下旬', '/kouyou/3/16/32201.html'],
    ],
  );
  assert.equal(listing.pages, 2);
  // The heading runs the year and the day together: "…2026" then "01日15:00発表".
  assert.deepEqual(listing.issued, { year: 2026, day: 1, hour: 15, minute: 0 });
  assert.match(listing.title, /東京都の紅葉見頃時期/);
  // A link in a script is not a place, and other links are not places.
  assert.equal(listing.spots.some((spot) => spot.id === '99999'), false);
  assert.deepEqual(readListing('<html><body>nothing</body></html>'), { spots: [], pages: 1, issued: null, title: '' });
});

test('the day a page gives is the latest such day not after now, in Japan', () => {
  const at = (iso) => Date.parse(iso);
  const issued = { year: 2026, day: 1, hour: 15, minute: 0 };
  assert.equal(issuedTime(issued, at('2026-12-01T16:40:00Z')), at('2026-12-01T06:00:00Z'));
  // The 30th, read on the 1st: last month's.
  assert.equal(issuedTime({ ...issued, day: 30 }, at('2026-12-01T16:40:00Z')), at('2026-11-30T06:00:00Z'));
  // The 31st, read on 1 December: November has none, so October's (a stale page), not 1 December.
  assert.equal(issuedTime({ ...issued, day: 31 }, at('2026-12-01T16:40:00Z')), at('2026-10-31T06:00:00Z'));
  // Just after midnight in Japan on the 2nd, the 1st's report is still the latest.
  assert.equal(issuedTime(issued, at('2026-12-01T15:30:00Z')), at('2026-12-01T06:00:00Z'));
  assert.equal(issuedTime(null, at('2026-12-01T16:40:00Z')), null);
  assert.equal(issuedTime({ day: 40, hour: 15, minute: 0 }, at('2026-12-01T16:40:00Z')), null);
});

test("a place's page gives its address", () => {
  assert.equal(readAddress(spotPage('八王子市高尾町2176')), '八王子市高尾町2176');
  assert.equal(readAddress(spotPage('〒193-0844 東京都八王子市高尾町2176')), '東京都八王子市高尾町2176');
  assert.equal(readAddress('<dl><dt>住所</dt><dd>文京区本駒込6-16-3</dd></dl>'), '文京区本駒込6-16-3');
  assert.equal(readAddress('<p>住所：港区北青山1</p>'), '港区北青山1');
  // No address given: the next label is not one.
  assert.equal(readAddress('<table><tr><th>住所</th><td></td></tr><tr><th>電車アクセス</th><td>駅から5分</td></tr></table>'), '');
  assert.equal(readAddress('<p>nothing here</p>'), '');
  assert.equal(geocodeQuery('東京都', '八王子市高尾町2176'), '東京都八王子市高尾町2176');
  assert.equal(geocodeQuery('東京都', '東京都八王子市高尾町2176'), '東京都八王子市高尾町2176');
  assert.equal(geocodeQuery('京都府', '京都市右京区嵯峨'), '京都府京都市右京区嵯峨');
  assert.equal(pageText('<p>a&amp;b&nbsp;c&#12354;</p><img alt="絵"><script>x</script>'), 'a&b cあ\n絵');
});

test('the two lookups are read, and each prefecture has its pages', () => {
  assert.deepEqual(readGeocode([{ geometry: { coordinates: [139.242889, 35.62466], type: 'Point' }, type: 'Feature', properties: { addressCode: '', title: '東京都八王子市高尾町２１７６番地' } }]), [139.242889, 35.62466]);
  assert.equal(readGeocode([]), null);
  assert.equal(readGeocode([{ geometry: { coordinates: [0, 0] } }]), null);
  assert.equal(readGeocode({ error: 'x' }), null);
  assert.equal(readPrefecture({ results: { muniCd: '13201', lv01Nm: '南浅川町' } }), '13');
  assert.equal(readPrefecture({ results: { muniCd: '1101' } }), '01');
  assert.equal(readPrefecture({}), null);
  assert.equal(cellOf(139.2437, 35.6312), '356,1392');
  assert.deepEqual(cellCentre(139.2437, 35.6312), [139.25, 35.65]);

  assert.equal(REPORT_PREFECTURES.size, 46, 'every prefecture but Okinawa');
  const pages = (code) => REPORT_PREFECTURES.get(code).pages.map(([region, number]) => listingUrl('https://tenki.jp', region, number));
  // The ones seen on the site on 1 December 2026.
  assert.deepEqual(pages('13'), ['https://tenki.jp/kouyou/3/16/']);
  assert.deepEqual(pages('14'), ['https://tenki.jp/kouyou/3/17/']);
  assert.deepEqual(pages('11'), ['https://tenki.jp/kouyou/3/14/']);
  assert.deepEqual(pages('20'), ['https://tenki.jp/kouyou/3/23/']);
  assert.deepEqual(pages('01'), ['https://tenki.jp/kouyou/1/1/', 'https://tenki.jp/kouyou/1/2/', 'https://tenki.jp/kouyou/1/3/', 'https://tenki.jp/kouyou/1/4/']);
  assert.equal(REPORT_PREFECTURES.get('26').name, '京都府');
  assert.equal(REPORT_PREFECTURES.get('46').name, '鹿児島県');
  assert.equal(listingUrl('https://tenki.jp/', 3, 23, 3), 'https://tenki.jp/kouyou/3/23/page-3.html');
});

test('only the pages and lookups the reports need may be fetched', () => {
  const urls = { reports: 'https://tenki.jp', geocoder: 'https://msearch.gsi.go.jp/address-search/AddressSearch', reverseGeocoder: 'https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress' };
  const ok = (url) => reportsFetchAllowed(url, urls);
  assert.ok(ok('https://tenki.jp/kouyou/3/16/'));
  assert.ok(ok('https://tenki.jp/kouyou/3/16/page-2.html'));
  assert.ok(ok('https://tenki.jp/kouyou/3/16/34655.html'));
  assert.ok(ok('https://msearch.gsi.go.jp/address-search/AddressSearch?q=%E6%9D%B1%E4%BA%AC'));
  assert.ok(ok('https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lat=35.6500&lon=139.2500'));
  for (const no of [
    'https://tenki.jp/',
    'https://tenki.jp/forecast/3/16/',
    'https://tenki.jp/kouyou/3/16/?x=1',
    'https://tenki.jp/kouyou/3/16/../../../forecast/',
    'https://tenki.jp.example.com/kouyou/3/16/',
    'http://tenki.jp/kouyou/3/16/',
    'https://user@tenki.jp/kouyou/3/16/',
    'https://msearch.gsi.go.jp/address-search/AddressSearch',
    'https://msearch.gsi.go.jp/address-search/AddressSearch?q=a&x=b',
    'https://msearch.gsi.go.jp/other?q=a',
    'https://www.strava.com/api/v3/athlete',
    'not an address',
    null,
  ]) {
    assert.equal(ok(no), false, String(no));
  }
  // Stand-ins under a folder of a test site.
  const test = { reports: 'http://127.0.0.1:8123/tenki', geocoder: 'http://127.0.0.1:8123/gsi/search', reverseGeocoder: 'http://127.0.0.1:8123/gsi/reverse' };
  assert.ok(reportsFetchAllowed('http://127.0.0.1:8123/tenki/kouyou/3/16/', test));
  assert.equal(reportsFetchAllowed('http://127.0.0.1:8123/kouyou/3/16/', test), false);
  assert.ok(reportsFetchAllowed('http://127.0.0.1:8123/gsi/search?q=x', test));
});

test('reports become map features and words', () => {
  const spots = [
    { id: '1', name: '高尾山', city: '八王子市', status: 'fading', usual: '11月中旬～12月上旬', path: '/kouyou/3/16/1.html', lon: 139.24, lat: 35.62 },
    { id: '2', name: '六義園', city: '文京区', status: 'peak', usual: '', path: '/kouyou/3/16/2.html' },
  ];
  const { features } = reportFeatures(spots);
  // A place not yet found on the map is not drawn.
  assert.deepEqual(features.map((feature) => [feature.properties.id, feature.geometry.coordinates]), [['1', [139.24, 35.62]]]);
  assert.equal(features[0].properties.status, 'fading');
  // A maple leaf for each place, in its state's colour: one picture for each state.
  const layers = reportsLayers('reports', 'source');
  assert.deepEqual(layers.map((layer) => [layer.id, layer.type]), [['reports', 'symbol']]);
  assert.deepEqual(layers[0].layout['icon-image'], ['concat', 'autumn-leaf-', ['get', 'status']]);
  assert.deepEqual(reportLeaves().map((leaf) => leaf.name), REPORT_STATUSES.map((status) => leafImageName(status.id)));
  assert.equal(reportLeaves()[3].color, REPORT_STATUSES[3].color);
  assert.deepEqual(describeReport(spots[0], { issued: Date.parse('2026-12-01T06:00:00Z'), read: Date.parse('2026-12-01T16:00:00Z') }), {
    title: '高尾山',
    city: '八王子市',
    status: 'Starting to fade',
    word: '色あせ始め',
    color: REPORT_STATUSES[3].color,
    when: 'Reported 1 Dec, 15:00',
    usual: 'Usually at its best 11月中旬～12月上旬',
    url: 'https://tenki.jp/kouyou/3/16/1.html',
  });
  assert.equal(describeReport(spots[1], { issued: null, read: Date.parse('2026-12-01T16:05:00Z') }).when, 'Read 2 Dec, 01:05');
});

// ----------------------------------------------------------------- the loader

function standIn({ pages, addresses = {}, prefecture = '13201', coordinates = {}, land = null }) {
  const asked = [];
  /** Set to make every answer fail, as with the network down. */
  const state = { offline: false };
  let clock = Date.parse('2026-12-01T16:40:00Z');
  let saved = null;
  const waits = [];
  const fetchText = async (url) => {
    asked.push(url);
    if (state.offline) throw new TypeError('NetworkError when attempting to fetch resource.');
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/LonLatToAddress')) {
      // land: which points are on land, where only some are.
      const onLand = land ? land(Number(searchParams.get('lon')), Number(searchParams.get('lat'))) : Boolean(prefecture);
      return JSON.stringify(onLand ? { results: { muniCd: prefecture, lv01Nm: 'x' } } : {});
    }
    if (pathname.endsWith('/AddressSearch')) {
      const found = coordinates[searchParams.get('q')];
      return JSON.stringify(found ? [{ geometry: { coordinates: found, type: 'Point' }, type: 'Feature', properties: { title: searchParams.get('q') } }] : []);
    }
    if (pathname in pages) return pages[pathname];
    const id = /\/(\d+)\.html$/.exec(pathname)?.[1];
    if (id && id in addresses) return spotPage(addresses[id]);
    throw Object.assign(new Error(`404 for ${url}`), { status: 404 });
  };
  const reports = () =>
    createAutumnReports({
      fetchText,
      store: { get: async () => saved, set: async (value) => void (saved = JSON.parse(JSON.stringify(value))) },
      now: () => clock,
      pause: async (ms) => {
        waits.push(ms);
        clock += ms;
      },
    });
  return { asked, waits, reports, state, tick: (ms) => void (clock += ms), saved: () => saved };
}

const tokyo = {
  '/kouyou/3/16/': listingPage({
    list: [
      { id: 34655, name: '高尾山', city: '八王子市', status: '色あせ始め' },
      { id: 30125, name: '六義園', city: '文京区', status: '紅葉見頃' },
    ],
    pages: 2,
  }),
  '/kouyou/3/16/page-2.html': listingPage({ list: [{ id: 32201, name: '上野恩賜公園', city: '台東区', status: '落葉' }], pages: 2 }),
};
const tokyoAddresses = { 34655: '八王子市高尾町2176', 30125: '文京区本駒込6-16-3', 32201: '' };
const tokyoCoordinates = { '東京都八王子市高尾町2176': [139.242889, 35.62466], '東京都文京区本駒込6-16-3': [139.7464, 35.7331] };

test('the loader reads the prefecture in the middle of the map, a page at a time, and finds each place once', async () => {
  const site = standIn({ pages: tokyo, addresses: tokyoAddresses, coordinates: tokyoCoordinates });
  const updates = [];
  const result = await site.reports().load({ lon: 139.2437, lat: 35.6312 }, { onUpdate: (state) => updates.push([state.spots.length, state.placed]) });

  assert.equal(result.code, '13');
  assert.equal(result.name, '東京都');
  assert.equal(result.done, true);
  assert.equal(result.issued, Date.parse('2026-12-01T06:00:00Z'));
  assert.deepEqual(
    result.spots.map((spot) => [spot.name, spot.status, spot.lon ?? null, spot.lat ?? null]),
    [
      ['高尾山', 'fading', 139.242889, 35.62466],
      ['六義園', 'peak', 139.7464, 35.7331],
      // No address on its page: it is in the list, but not on the map.
      ['上野恩賜公園', 'fallen', null, null],
    ],
  );
  // The places appear one by one.
  assert.deepEqual(updates, [[3, 0], [3, 1], [3, 2], [3, 2]]);
  assert.deepEqual(site.asked, [
    // The middle of the square the map's middle is in, not the exact spot.
    'https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lat=35.6500&lon=139.2500',
    'https://tenki.jp/kouyou/3/16/',
    'https://tenki.jp/kouyou/3/16/page-2.html',
    'https://tenki.jp/kouyou/3/16/34655.html',
    `https://msearch.gsi.go.jp/address-search/AddressSearch?q=${encodeURIComponent('東京都八王子市高尾町2176')}`,
    'https://tenki.jp/kouyou/3/16/30125.html',
    `https://msearch.gsi.go.jp/address-search/AddressSearch?q=${encodeURIComponent('東京都文京区本駒込6-16-3')}`,
    'https://tenki.jp/kouyou/3/16/32201.html',
  ]);
  // Every page of tenki.jp's after the first waited its turn.
  assert.deepEqual(site.waits, [PAGE_PAUSE_MS, PAGE_PAUSE_MS, PAGE_PAUSE_MS, PAGE_PAUSE_MS]);

  // Again, at once, from another page of the extension: everything is remembered, nothing is asked.
  const before = site.asked.length;
  const again = await site.reports().load({ lon: 139.21, lat: 35.69 });
  assert.equal(again.placed, 2);
  assert.equal(site.asked.length, before);

  // Hours later the states are read again, but no place is looked up twice,
  // and the one without an address is left alone for a week.
  site.tick(LISTING_FRESH_MS + 1000);
  const later = await site.reports().load({ lon: 139.2437, lat: 35.6312 });
  assert.equal(later.placed, 2);
  assert.deepEqual(site.asked.slice(before), ['https://tenki.jp/kouyou/3/16/', 'https://tenki.jp/kouyou/3/16/page-2.html']);
});

test('the loader stops when told to, shows what it remembers first, and reads nothing at sea', async () => {
  const site = standIn({ pages: tokyo, addresses: tokyoAddresses, coordinates: tokyoCoordinates });
  let seen = 0;
  const first = await site.reports().load(
    { lon: 139.2437, lat: 35.6312 },
    {
      onUpdate: () => {
        seen += 1;
      },
      // After the listing and the first place.
      cancelled: () => seen >= 2,
    },
  );
  assert.equal(first.done, false);
  assert.equal(first.placed, 1);
  assert.equal(site.asked.some((url) => url.endsWith('/30125.html')), false);

  // Picking up again: what was found is shown at once, then the rest.
  const updates = [];
  const second = await site.reports().load({ lon: 139.2437, lat: 35.6312 }, { onUpdate: (state) => updates.push(state.placed) });
  assert.equal(updates[0], 1);
  assert.equal(second.placed, 2);
  assert.equal(second.done, true);

  // At sea: the middle and the four corners of the square are asked, once a week at most.
  const sea = standIn({ pages: {}, prefecture: null });
  assert.equal(await sea.reports().load({ lon: 141.5, lat: 34.0 }), null);
  assert.equal(sea.asked.length, 5);
  assert.equal(await sea.reports().load({ lon: 141.5, lat: 34.0 }), null);
  assert.equal(sea.asked.length, 5);
  sea.tick(8 * 24 * 3600000);
  await sea.reports().load({ lon: 141.5, lat: 34.0 });
  assert.equal(sea.asked.length, 10);
  // Okinawa has no pages.
  const okinawa = standIn({ pages: {}, prefecture: '47201' });
  assert.equal(await okinawa.reports().load({ lon: 127.68, lat: 26.21 }), null);
});

test('a page that names another prefecture, or cannot be had, gives an error and is not remembered', async () => {
  const wrong = standIn({ pages: { '/kouyou/3/16/': listingPage({ title: '神奈川県の紅葉見頃時期・天気情報 2026', list: [{ id: 1, name: '箱根', city: '箱根町', status: '落葉' }] }) } });
  await assert.rejects(wrong.reports().load({ lon: 139.2437, lat: 35.6312 }), /names another place/);
  assert.equal(wrong.saved()?.prefectures?.['13'], undefined);
  const gone = standIn({ pages: {} });
  await assert.rejects(gone.reports().load({ lon: 139.2437, lat: 35.6312 }), /404/);
  // The next asker is not held up by the failure.
  await assert.rejects(gone.reports().load({ lon: 139.2437, lat: 35.6312 }), /404/);
});

test('Hokkaido is read from its four pages', async () => {
  const page = (name, id, pref) => listingPage({ title: `${name}の紅葉見頃時期・天気情報 2026`, list: [{ id, name: `${name}の滝`, city: '札幌市', status: '落葉', region: 1, pref }] });
  const site = standIn({
    prefecture: '01101',
    pages: { '/kouyou/1/1/': page('道北', 11, 1), '/kouyou/1/2/': page('道央', 12, 2), '/kouyou/1/3/': page('道東', 13, 3), '/kouyou/1/4/': page('道南', 14, 4) },
  });
  const result = await site.reports().load({ lon: 141.35, lat: 43.06 });
  assert.deepEqual(result.spots.map((spot) => spot.name), ['道北の滝', '道央の滝', '道東の滝', '道南の滝']);
  assert.equal(result.name, '北海道');
});

test("a listing page's map script gives each of its own places with tenki.jp's position", () => {
  // Made-up places, laid out as the real pages' script was on 1 December 2026.
  const entry = (id, lat, lon, rank, path, name, word) =>
    `spot_entries.push({'id':${id},'lat':${lat},'lon':${lon},'rank':${rank},'popup':'<div class="clearfix"><div class="map-point-kouyou-name" style="width:215px;"><a href="${path}">${name}</a></div><div class="map-point-kouyou-img"><a href="${path}"><img src="x.jpg" alt="${name}" title="${name}"></a></div><div class="map-point-kouyou-info"><span class="map-point-kouyou-telop">紅葉見頃情報：${word}</span><br><span class="map-point-kouyou-kind">紅葉の情報：モミジ</span></div></div>'});`;
  const page = `<html><head><script>
var spot_entries = [];
${entry(90001, 35.62501495544488, 139.24321873237227, 3, '/kouyou/3/16/90001.html', '見本山', '色あせ始め')}
${entry(90002, 35.70476433531555, 139.74932176454527, 1, '/kouyou/3/16/90002.html', '見本庭園(東側)', '紅葉見頃')}
${entry(90003, 35.8133, 139.1282, 3, '/kouyou/3/14/90003.html', '隣の県の渓谷', '色あせ始め')}
${entry(90004, 35.6, 139.7, 4, '/kouyou/3/16/90004.html', '見本公園', '青葉')}
${entry(90004, 35.6, 139.7, 4, '/kouyou/3/16/90004.html', '見本公園', '青葉')}
${entry(90005, 0, 0, 1, '/kouyou/3/16/90005.html', '位置のない所', '紅葉見頃')}
${entry(90006, 35.6, 139.7, 1, '/kouyou/3/16/90006.html', '状態のない所', '調査中')}
</script></head><body></body></html>`;
  assert.deepEqual(readMapSpots(page, 3, 16), [
    { id: '90001', path: '/kouyou/3/16/90001.html', name: '見本山', status: 'fading', lon: 139.24321873237227, lat: 35.62501495544488 },
    { id: '90002', path: '/kouyou/3/16/90002.html', name: '見本庭園(東側)', status: 'peak', lon: 139.74932176454527, lat: 35.70476433531555 },
    { id: '90004', path: '/kouyou/3/16/90004.html', name: '見本公園', status: 'green', lon: 139.7, lat: 35.6 },
  ]);
  // The neighbour's place is its own listing's.
  assert.deepEqual(readMapSpots(page, 3, 14).map((spot) => spot.id), ['90003']);
  assert.deepEqual(readMapSpots('<html></html>', 3, 16), []);
});

test("the real pages' layouts: the photo's description first, a description with a state word in it, the popularity ranking", () => {
  // The list: photo, name, town, state as a picture and a word, usual season, description, weekend weather.
  assert.deepEqual(readEntry('見本公園 見本公園 見本市 紅葉見頃 紅葉見頃 例年の見頃：11月中旬～12月上旬 落葉後も一面が赤く… 今週末 12/05 ( 土 ) 晴'), {
    name: '見本公園',
    city: '見本市',
    status: 'peak',
    usual: '11月中旬～12月上旬',
  });
  assert.equal(readEntry('見本寺 見本寺 京都市山科区 紅葉見頃 紅葉見頃 例年の見頃：11月中旬 11月上旬頃から色づき始めます。').name, '見本寺');
  // The best-now box: photo, name, town, state.
  assert.deepEqual(readEntry('見本 庭園 見本 庭園 北区 紅葉見頃'), { name: '見本 庭園', city: '北区', status: 'peak', usual: '' });
  // A town that begins with the name.
  assert.deepEqual(readEntry('長瀞 長瀞 長瀞町 紅葉見頃 紅葉見頃'), { name: '長瀞', city: '長瀞町', status: 'peak', usual: '' });
  // The popularity ranking: photo, rank, name, prefecture, state.
  assert.equal(readEntry('見本橋 4位 見本橋 京都府 紅葉見頃 紅葉見頃').name, '見本橋');
});

test('places on the listing map are placed from it, with no page of their own and no address search', async () => {
  const entry = (id, lat, lon, name, word) =>
    `spot_entries.push({'id':${id},'lat':${lat},'lon':${lon},'rank':1,'popup':'<div class="map-point-kouyou-name"><a href="/kouyou/3/16/${id}.html">${name}</a></div><span class="map-point-kouyou-telop">紅葉見頃情報：${word}</span>'});`;
  const map = `<script>${entry(34655, 35.625, 139.2432, '高尾山', '色あせ始め')}${entry(30125, 35.7325, 139.7484, '六義園', '紅葉見頃')}</script>`;
  const pages = { ...tokyo, '/kouyou/3/16/': tokyo['/kouyou/3/16/'].replace('</head>', `${map}</head>`) };
  const site = standIn({ pages, addresses: tokyoAddresses, coordinates: tokyoCoordinates });
  const state = await site.reports().load({ lon: 139.3, lat: 35.65 });
  assert.equal(state.spots.length, 3);
  assert.deepEqual(
    state.spots.filter((spot) => spot.id !== '32201').map((spot) => [spot.id, spot.name, spot.city, spot.lon, spot.lat]),
    [
      ['34655', '高尾山', '八王子市', 139.2432, 35.625],
      ['30125', '六義園', '文京区', 139.7484, 35.7325],
    ],
  );
  // Only the place missing from the map was looked up.
  assert.deepEqual(site.asked.filter((url) => /\/\d+\.html$|search/.test(url)).map((url) => new URL(url).pathname), ['/kouyou/3/16/32201.html']);
});

test("a square whose middle is at sea is asked about near its corners, the nearest first", async () => {
  assert.deepEqual(cellPoints(132.32, 34.27), [
    [132.35, 34.25],
    [132.31, 34.29],
    [132.31, 34.21],
    [132.39, 34.29],
    [132.39, 34.21],
  ]);
  assert.deepEqual(cellPoints(132.38, 34.28).slice(1, 2), [[132.39, 34.29]]);
  // Land only in the north-west corner of the square (宮島 lies like this).
  const site = standIn({ pages: tokyo, addresses: tokyoAddresses, coordinates: tokyoCoordinates, land: (lon, lat) => lon < 139.22 && lat > 35.68 });
  const state = await site.reports().load({ lon: 139.215, lat: 35.685 });
  assert.equal(state.code, '13');
  const asked = site.asked.filter((url) => url.includes('LonLatToAddress')).map((url) => new URL(url).search);
  // The middle, then the corner nearest the place looked at, which is on land.
  assert.deepEqual(asked, ['?lat=35.6500&lon=139.2500', '?lat=35.6900&lon=139.2100']);
});

test('a place whose page cannot be had for want of a network is asked about again next time, not a week later', async () => {
  const site = standIn({ pages: tokyo, addresses: tokyoAddresses, coordinates: tokyoCoordinates });
  const reports = site.reports();
  // The listings are read, then the network goes.
  let listings = 0;
  const first = reports.load(
    { lon: 139.2437, lat: 35.6312 },
    {
      onUpdate: (update) => {
        if (update.spots.length) listings += 1;
        if (listings === 1) site.state.offline = true;
      },
    },
  );
  await assert.rejects(first, /NetworkError/);
  assert.equal(Object.values(site.saved().places).filter((place) => place.failed).length, 0, 'a place was marked as not found');
  // An hour later, online again: the places are found.
  site.state.offline = false;
  site.tick(3600000);
  const second = await reports.load({ lon: 139.2437, lat: 35.6312 });
  assert.equal(second.placed, 2);
  assert.equal(second.done, true);
});

test("a listing keeps only its own places, takes the heading's own time, and the ranking's prefecture is not a town", () => {
  const html = `<html><head><title>京都府の紅葉見頃時期・天気情報 2026</title></head><body><h1>京都府の紅葉見頃時期・天気情報 2026</h1>
<h2>京都府の紅葉見頃時期・天気情報 2026<time datetime="2026-12-01T15:00:00+09:00">01日15:00発表</time></h2>
<ul><li><a href="/kouyou/6/29/90001.html"><img alt="見本橋">4位 見本橋 京都府 <img alt="紅葉見頃">紅葉見頃</a></li>
<li><a href="/kouyou/6/30/90002.html"><img alt="隣の寺"><p>隣の寺<span>奈良市</span></p><img alt="落葉">落葉</a></li></ul></body></html>`;
  const listing = readListing(html, { region: 6, prefecture: 29 });
  assert.deepEqual(listing.spots.map((spot) => [spot.id, spot.name, spot.city]), [['90001', '見本橋', '']]);
  assert.equal(listing.issued.time, Date.parse('2026-12-01T06:00:00Z'));
  // Without saying which listing, both are read.
  assert.equal(readListing(html).spots.length, 2);
});
