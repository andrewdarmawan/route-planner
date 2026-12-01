// The reading of tenki.jp's autumn colour pages, against pages written to
// match what the real ones looked like on 1 December 2026 (the real pages
// are not kept in this repository), and the loader that asks for them.

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  REPORT_PREFECTURES,
  REPORT_STATUSES,
  cellCentre,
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
  readPrefecture,
  reportFeatures,
  reportsFetchAllowed,
  reportsLayers,
} from '../../extension/lib/autumn-reports.js';
import { LISTING_FRESH_MS, PAGE_PAUSE_MS, createAutumnReports } from '../../extension/lib/autumn-reports-loader.js';

const listEntry = ({ id, name, city, status, usual = '11月中旬～12月上旬', pref = 16 }) => `
  <li class="spot"><a href="/kouyou/3/${pref}/${id}.html">
    <p class="name">${name}<span class="city">${city}</span></p>
    <p class="state"><img src="/images/icon/kouyou/${status}.png" alt="${status}">${status}</p>
    <img class="photo" src="/photo/${id}.jpg" alt="${name}">
    <p class="usual">例年の見頃：${usual}</p>
    <p class="words">都内でも有数のスポットです。約300mの並木が色づくと…</p>
  </a></li>`;
const rankEntry = ({ id, name, city, status, pref = 16 }) => `
  <li><a href='https://tenki.jp/kouyou/3/${pref}/${id}.html'><span>${name}</span> <img alt="${status}" src="x.png"><span>${status}</span> <img src="p.jpg" alt="${name}"><span>${name}</span><span>${city}</span></a></li>`;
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
  assert.equal(features[0].properties.color, REPORT_STATUSES[3].color);
  assert.deepEqual(reportsLayers('reports', 'source').map((layer) => layer.id), ['reports-halo', 'reports']);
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

function standIn({ pages, addresses = {}, prefecture = '13201', coordinates = {} }) {
  const asked = [];
  let clock = Date.parse('2026-12-01T16:40:00Z');
  let saved = null;
  const waits = [];
  const fetchText = async (url) => {
    asked.push(url);
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/LonLatToAddress')) return JSON.stringify(prefecture ? { results: { muniCd: prefecture, lv01Nm: 'x' } } : {});
    if (pathname.endsWith('/AddressSearch')) {
      const found = coordinates[searchParams.get('q')];
      return JSON.stringify(found ? [{ geometry: { coordinates: found, type: 'Point' }, type: 'Feature', properties: { title: searchParams.get('q') } }] : []);
    }
    if (pathname in pages) return pages[pathname];
    const id = /\/(\d+)\.html$/.exec(pathname)?.[1];
    if (id && id in addresses) return spotPage(addresses[id]);
    throw new Error(`404 for ${url}`);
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
  return { asked, waits, reports, tick: (ms) => void (clock += ms), saved: () => saved };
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

  const sea = standIn({ pages: {}, prefecture: null });
  assert.equal(await sea.reports().load({ lon: 141.5, lat: 34.0 }), null);
  assert.equal(sea.asked.length, 1);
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
  const page = (name, id) => listingPage({ title: `${name}の紅葉見頃時期・天気情報 2026`, list: [{ id, name: `${name}の滝`, city: '札幌市', status: '落葉', pref: 1 }] });
  const site = standIn({
    prefecture: '01101',
    pages: { '/kouyou/1/1/': page('道北', 11), '/kouyou/1/2/': page('道央', 12), '/kouyou/1/3/': page('道東', 13), '/kouyou/1/4/': page('道南', 14) },
  });
  const result = await site.reports().load({ lon: 141.35, lat: 43.06 });
  assert.deepEqual(result.spots.map((spot) => spot.name), ['道北の滝', '道央の滝', '道東の滝', '道南の滝']);
  assert.equal(result.name, '北海道');
});
