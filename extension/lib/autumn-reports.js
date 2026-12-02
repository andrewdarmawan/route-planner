// What autumn colour spots themselves report today, read from tenki.jp
// (日本気象協会) by the browser the extension runs in.
//
// The dots of the autumn layer are estimates. tenki.jp publishes, for
// several hundred well-known places, what the place itself reported that
// day: still green, starting to turn, at its best, starting to fade, fallen.
// Its terms allow private use and reading with a browser, and do not allow
// its content to be copied out or published, so:
//   - nothing here runs in the repository's data jobs, and no file of these
//     reports is ever published: the pages are read by the user's own
//     browser, when the user has switched the reports on;
//   - only the prefecture in the middle of the map is read, a few pages at
//     a time with a pause between them, and kept on this computer so the
//     same page is not asked for again for hours (a place's address: ever).
//
// Where each place is comes from the map on a listing's first page, which
// tenki.jp draws from a script with every place's position. The rare place
// missing from it is placed by the address on its own page, looked up once
// with the address search of the Geospatial Information Authority of Japan
// (地理院地図's own search).
//
// This file has no page, map or network in it: it reads the pages' text and
// decides what to ask for. autumn-reports-loader.js does the asking.

export const REPORTS_SITE = 'https://tenki.jp';
export const GEOCODER_URL = 'https://msearch.gsi.go.jp/address-search/AddressSearch';
export const REVERSE_GEOCODER_URL = 'https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress';

export const REPORTS_ATTRIBUTION =
  '<a href="https://tenki.jp/kouyou/" target="_blank" rel="noopener">紅葉の状況：tenki.jp（日本気象協会）</a> | ' +
  '<a href="https://maps.gsi.go.jp/" target="_blank" rel="noopener">位置：国土地理院 住所検索</a>';

/** The words tenki.jp uses for a place's state, in the order the season goes. */
export const REPORT_STATUSES = [
  { id: 'green', word: '青葉', label: 'Still green', color: '#5c9e3f' },
  { id: 'turning', word: '色づき始め', label: 'Starting to turn', color: '#f0b400' },
  { id: 'peak', word: '紅葉見頃', label: 'At its best', color: '#e03131' },
  { id: 'fading', word: '色あせ始め', label: 'Starting to fade', color: '#a8623a' },
  { id: 'fallen', word: '落葉', label: 'Leaves fallen', color: '#868e96' },
];
const STATUS_BY_WORD = new Map(REPORT_STATUSES.map((status) => [status.word, status]));
const STATUS_BY_ID = new Map(REPORT_STATUSES.map((status) => [status.id, status]));
export const reportStatus = (id) => STATUS_BY_ID.get(id) ?? null;
const STATUS_WORDS = new RegExp(REPORT_STATUSES.map((status) => status.word).join('|'), 'g');

// ------------------------------------------------------------ prefectures
//
// tenki.jp files its places under a region and a prefecture:
// /kouyou/{region}/{prefecture}/. Its prefecture numbers are the national
// (JIS) ones plus three, because Hokkaido takes four numbers of its own
// (道北, 道央, 道東, 道南), which sit under region 1. Okinawa has no pages.

const REGIONS = [
  [2, ['青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県'], 2],
  [3, ['茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県'], 8],
  [4, ['新潟県', '富山県', '石川県', '福井県'], 15],
  [3, ['山梨県', '長野県'], 19],
  [5, ['岐阜県', '静岡県', '愛知県', '三重県'], 21],
  [6, ['滋賀県', '京都府', '大阪府', '兵庫県', '奈良県', '和歌山県'], 25],
  [7, ['鳥取県', '島根県', '岡山県', '広島県', '山口県'], 31],
  [8, ['徳島県', '香川県', '愛媛県', '高知県'], 36],
  [9, ['福岡県', '佐賀県', '長崎県', '熊本県', '大分県', '宮崎県', '鹿児島県'], 40],
];

/**
 * Each prefecture by its national number ("13" is Tokyo): its name, and the
 * listing pages that hold its places, as [region, prefecture, a name the
 * page is expected to carry].
 */
export const REPORT_PREFECTURES = new Map([
  [
    '01',
    {
      code: '01',
      name: '北海道',
      pages: [
        [1, 1, '道北'],
        [1, 2, '道央'],
        [1, 3, '道東'],
        [1, 4, '道南'],
      ],
    },
  ],
  ...REGIONS.flatMap(([region, names, first]) =>
    names.map((name, index) => {
      const code = String(first + index).padStart(2, '0');
      return [code, { code, name, pages: [[region, first + index + 3, name]] }];
    }),
  ),
]);

/** The address of a listing page: the first page of a prefecture's places, or a later one. */
export const listingUrl = (site, region, prefecture, page = 1) => `${site.replace(/\/+$/, '')}/kouyou/${region}/${prefecture}/${page > 1 ? `page-${page}.html` : ''}`;

/** The address of a place's own page. */
export const spotUrl = (site, path) => `${site.replace(/\/+$/, '')}${path}`;

const SPOT_PATH = /^\/kouyou\/(\d{1,2})\/(\d{1,2})\/(\d{1,9})\.html$/;
const LISTING_PATH = /^\/kouyou\/\d{1,2}\/\d{1,2}\/(?:page-\d{1,2}\.html)?$/;

/**
 * Whether an address is one this module asks for: a listing page or a
 * place's page under the reports site, or one of the two lookups. The
 * background script checks this before fetching for a page on Strava.
 * @param {{reports: string, geocoder: string, reverseGeocoder: string}} urls
 */
export function reportsFetchAllowed(url, urls) {
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    return false;
  }
  if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password || parsed.hash) return false;
  const site = new URL(urls.reports);
  if (parsed.origin === site.origin && !parsed.search) {
    const base = site.pathname.replace(/\/+$/, '');
    if (!parsed.pathname.startsWith(`${base}/`)) return false;
    const path = parsed.pathname.slice(base.length);
    return SPOT_PATH.test(path) || LISTING_PATH.test(path);
  }
  for (const [key, names] of [
    ['geocoder', ['q']],
    ['reverseGeocoder', ['lat', 'lon']],
  ]) {
    const lookup = new URL(urls[key]);
    if (parsed.origin !== lookup.origin || parsed.pathname !== lookup.pathname) continue;
    const given = [...parsed.searchParams.keys()];
    return given.length === names.length && names.every((name) => given.includes(name));
  }
  return false;
}

// ------------------------------------------------------- reading the pages

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (text) =>
  text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (whole, name) => {
    if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole;
    const point = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : whole;
  });

/**
 * A piece of a page as the words a reader sees, a picture standing for its
 * description. Blocks (table cells, list items, lines) end with a line break.
 */
export function pageText(html) {
  return decode(
    String(html ?? '')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript)\b[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<img\b[^>]*?\balt\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/gi, (_, a, b) => ` ${a ?? b} `)
      .replace(/<br\b[^>]*>|<\/(?:p|div|li|tr|td|th|dt|dd|h[1-6]|table|ul|ol|dl|section|article|header|footer)\s*>/gi, '\n')
      .replace(/<[^>]*>/g, ' '),
  )
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

const oneLine = (text) => text.replace(/\s+/g, ' ').trim();

/** A town as the lists give it; not a prefecture, which is what the popularity ranking puts there. */
const townOnly = (city) => (city.length <= 20 && !/^(北海道|東京都|京都府|大阪府|[^\s\d]{2,3}県)$/.test(city) ? city : '');

/**
 * One link to a place, read. On tenki.jp's pages (checked live on
 * 1 December 2026) the photo's description comes first, so the words run
 * "小金井公園 小金井公園 小金井市 紅葉見頃 紅葉見頃 例年の見頃：… description"
 * in the list, "高尾山 色あせ始め 色あせ始め 高尾山八王子市" in the box of
 * popular places, and "東福寺通天橋 4位 東福寺通天橋 京都府 紅葉見頃 紅葉見頃"
 * in the popularity ranking: the name, the town, and the state twice (a
 * picture and a word). A state word later on is the description's.
 * @returns {{name: string, city: string, status: string, usual: string}|null}
 *     null when the link does not say what state the place is in
 */
export function readEntry(text) {
  // The prefecture's popularity ranking puts "4位" between the photo and the name.
  const words = oneLine(String(text ?? '').replace(/(^|\s)\d{1,3}位(?=\s)/g, ' '));
  const states = [...words.matchAll(STATUS_WORDS)];
  if (states.length === 0) return null;
  const first = states[0];
  // The state is said once or twice in a row (a picture and a word). A state
  // word further on is in the place's description ("落葉後も…", "色づき始めます").
  let end = first.index + first[0].length;
  for (const next of states.slice(1)) {
    if (words.slice(end, next.index).trim()) break;
    end = next.index + next[0].length;
  }
  const head = words.slice(0, first.index).trim();
  let tail = words.slice(end).trim();
  let usual = '';
  const usually = /例年の見頃\s*[:：]?\s*/.exec(tail);
  if (usually) {
    usual = (/^[^\s。]{1,30}/.exec(tail.slice(usually.index + usually[0].length)) ?? [''])[0];
    tail = tail.slice(0, usually.index).trim();
  }
  // The photo's description comes first on the real pages, so the lists
  // begin "小金井公園 小金井公園 小金井市 紅葉見頃 …": the name twice, then the town.
  let twice = '';
  for (let i = head.indexOf(' '); i > 0; i = head.indexOf(' ', i + 1)) {
    const once = head.slice(0, i);
    const after = head.slice(i + 1);
    if (after.startsWith(once) && (after.length === once.length || after[once.length] === ' ')) twice = once;
  }
  if (twice) {
    const city = head.slice(twice.length * 2 + 1).trim();
    if (twice.length > 60) return null;
    return { name: twice, city: townOnly(city), status: STATUS_BY_WORD.get(first[0]).id, usual };
  }
  // The name is what the two ends share: "高尾山 八王子市 … 高尾山" in the
  // lists, "高尾山 … 高尾山 高尾山八王子市" in the rankings (a picture's
  // description says the name once more).
  let shared = 0;
  while (shared < head.length && shared < tail.length && head[shared] === tail[shared]) shared += 1;
  let name = head.slice(0, shared).trim();
  let city = '';
  if (name) {
    // "嵐山 嵐山": the name twice, where the town began with it too.
    const half = name.slice(0, (name.length - 1) / 2);
    if (name === `${half} ${half}`) name = half;
    city = (head.slice(name.length).trim() || tail.slice(name.length).trim());
    // The name said once more before the town ("高尾山 高尾山八王子市"), but
    // not a town that begins with the name (長瀞 in 長瀞町, 箱根 in 箱根町).
    while (city.startsWith(name) && !/^[市区町村郡]/.test(city.slice(name.length))) city = city.slice(name.length).trim();
  } else {
    name = tail || head;
  }
  if (!name || name.length > 60) return null;
  return { name, city: townOnly(city), status: STATUS_BY_WORD.get(first[0]).id, usual };
}

/**
 * A listing page, read.
 * @param {string} html
 * @returns {{spots: {id: string, path: string, name: string, city: string, status: string, usual: string}[],
 *     pages: number, issued: {year: number|null, day: number, hour: number, minute: number, time?: number}|null, title: string}}
 *     the places the page gives a state for, how many pages the listing
 *     has, when the states were given out (time: the heading's own
 *     <time datetime>, where it has one), and the page's title and
 *     headings (to tell that it is the prefecture asked for)
 * @param {{region?: number, prefecture?: number}} [listing] the listing read: links to other listings' places are left out
 */
export function readListing(html, { region, prefecture } = {}) {
  const page = String(html ?? '');
  const spots = new Map();
  let pages = 1;
  for (const match of page.matchAll(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a\s*>/gi)) {
    let path;
    try {
      path = new URL(decode(match[1] ?? match[2]), `${REPORTS_SITE}/kouyou/`).pathname;
    } catch {
      continue;
    }
    const more = /\/page-(\d{1,2})\.html$/.exec(path);
    if (more && LISTING_PATH.test(path)) pages = Math.max(pages, Number(more[1]));
    const spot = SPOT_PATH.exec(path);
    if (!spot) continue;
    if ((region !== undefined && Number(spot[1]) !== region) || (prefecture !== undefined && Number(spot[2]) !== prefecture)) continue;
    const entry = readEntry(pageText(match[3]));
    if (!entry) continue;
    const id = spot[3];
    const earlier = spots.get(id);
    // The same place is linked from the ranking and from the list: keep the one that says more.
    if (!earlier || (!earlier.usual && entry.usual) || (!earlier.city && entry.city)) spots.set(id, { id, path, ...entry, usual: entry.usual || earlier?.usual || '', city: entry.city || earlier?.city || '' });
  }
  const text = pageText(page);
  const given = /(?:(20\d{2})\s*)?(\d{1,2})日\s*(\d{1,2})[:：](\d{2})\s*発表/.exec(text);
  const issued = given ? { year: given[1] ? Number(given[1]) : null, day: Number(given[2]), hour: Number(given[3]), minute: Number(given[4]) } : null;
  // The heading also says it as <time datetime="2026-12-01T15:00:00+09:00">, month and all.
  for (const [heading] of page.matchAll(/<h2\b[^>]*>[\s\S]*?<\/h2\s*>/gi)) {
    if (!heading.includes('発表')) continue;
    const time = Date.parse(/<time\b[^>]*?\bdatetime\s*=\s*"([^"]{10,40})"/i.exec(heading)?.[1] ?? '');
    if (issued && Number.isFinite(time)) issued.time = time;
    break;
  }
  // The page's title and its main heading. Not the other headings: "今日の天気(東京都)" names a prefecture too.
  const title = [/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(page)?.[1], /<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/i.exec(page)?.[1]]
    .filter(Boolean)
    .map((piece) => oneLine(pageText(piece)))
    .join(' | ');
  return { spots: [...spots.values()], pages: Math.min(pages, 10), issued, title };
}

/**
 * The places on a listing page's own map, with tenki.jp's position for each.
 * Page 1 of a listing draws its map from a script that lists every place of
 * the listing, on all its pages, and some of the neighbouring listings':
 *   spot_entries.push({'id':34655,'lat':35.625,'lon':139.243,'rank':3,'popup':'…
 *     <a href="/kouyou/3/16/34655.html">高尾山</a>…紅葉見頃情報：色あせ始め…'});
 * Only the listing's own places are kept (by the region and prefecture in
 * the link), so a neighbour's places are not filed under this prefecture.
 * @returns {{id: string, path: string, name: string, status: string, lon: number, lat: number}[]}
 */
export function readMapSpots(html, region, prefecture) {
  const spots = new Map();
  for (const [, entry] of String(html ?? '').matchAll(/spot_entries\.push\(\{([\s\S]*?)\}\);/g)) {
    const lat = Number(/'lat'\s*:\s*(-?[\d.]+)/.exec(entry)?.[1]);
    const lon = Number(/'lon'\s*:\s*(-?[\d.]+)/.exec(entry)?.[1]);
    const link = /<a href="(\/kouyou\/(\d{1,2})\/(\d{1,2})\/(\d{1,9})\.html)">([^<]{1,100})<\/a>/.exec(entry);
    const status = STATUS_BY_WORD.get(/紅葉見頃情報：([^<]{1,10})</.exec(entry)?.[1]?.trim());
    if (!link || Number(link[2]) !== region || Number(link[3]) !== prefecture || !status || !inJapan(lon, lat)) continue;
    const name = oneLine(decode(link[5]));
    if (name && !spots.has(link[4])) spots.set(link[4], { id: link[4], path: link[1], name, status: status.id, lon, lat });
  }
  return [...spots.values()];
}

const JAPAN_MS = 9 * 3600000;

/**
 * The time a page's "01日15:00発表" stands for. The page gives the day of
 * the month but not the month: it is the latest such day that is not after
 * now, in Japan.
 * @returns {number|null} a time, or null when the day does not fit
 */
export function issuedTime(issued, now) {
  if (!issued || !(issued.day >= 1 && issued.day <= 31) || !(issued.hour >= 0 && issued.hour <= 24) || !(issued.minute >= 0 && issued.minute < 60)) return null;
  const today = new Date(now + JAPAN_MS);
  for (let back = 0; back < 3; back++) {
    const time = Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - back, issued.day, issued.hour, issued.minute) - JAPAN_MS;
    // A month without that day (the 31st of November) rolls over into the next: not it.
    if (new Date(time + JAPAN_MS).getUTCDate() !== issued.day) continue;
    // A day ahead is allowed for clocks that disagree.
    if (time <= now + 24 * 3600000) return time;
  }
  return null;
}

const LABELS_AFTER_ADDRESS = /^(電車アクセス|車アクセス|アクセス|問い合わせ|お問い合わせ|営業期間|料金|駐車場|電話)/;

/** The address on a place's page: the cell beside 住所. Empty when there is none. */
export function readAddress(html) {
  const lines = pageText(html).split('\n').map(oneLine).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let value = null;
    if (line === '住所') value = lines[i + 1] ?? '';
    else if (/^住所[\s:：]/.test(line)) value = line.replace(/^住所[\s:：]+/, '');
    if (value === null) continue;
    value = value.replace(/^〒?\s*\d{3}-?\d{4}\s*/, '').trim();
    if (!value || LABELS_AFTER_ADDRESS.test(value) || value.length > 80) continue;
    return value;
  }
  return '';
}

const STARTS_WITH_PREFECTURE = /^(北海道|東京都|京都府|大阪府|[^\s\d]{2,3}県)/;

/** What to ask the address search for: the address, with its prefecture in front if it has none. */
export function geocodeQuery(prefectureName, address) {
  const plain = oneLine(address);
  return STARTS_WITH_PREFECTURE.test(plain) ? plain : `${prefectureName}${plain}`;
}

export const geocodeUrl = (base, query) => `${base}?q=${encodeURIComponent(query)}`;
export const reverseGeocodeUrl = (base, lon, lat) => `${base}?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`;

const inJapan = (lon, lat) => Number.isFinite(lon) && Number.isFinite(lat) && lon > 122 && lon < 154 && lat > 20 && lat < 46;

/**
 * The address search's answer, read: where the first match is.
 * @param {unknown} answer the JSON it sent, parsed
 * @returns {[number, number]|null} [lon, lat]
 */
export function readGeocode(answer) {
  if (!Array.isArray(answer)) return null;
  for (const feature of answer) {
    const [lon, lat] = feature?.geometry?.coordinates ?? [];
    if (inJapan(lon, lat)) return [Math.round(lon * 1e6) / 1e6, Math.round(lat * 1e6) / 1e6];
  }
  return null;
}

/** The reverse lookup's answer, read: the national number of the prefecture, such as "13". Null at sea. */
export function readPrefecture(answer) {
  const code = String(answer?.results?.muniCd ?? '');
  if (!/^\d{4,5}$/.test(code)) return null;
  const prefecture = code.padStart(5, '0').slice(0, 2);
  return Number(prefecture) >= 1 && Number(prefecture) <= 47 ? prefecture : null;
}

/** The square, a tenth of a degree a side, a place falls in: the prefecture is asked for once a square. */
export const cellOf = (lon, lat) => `${Math.floor(lat * 10)},${Math.floor(lon * 10)}`;
/** The middle of that square, which is what is sent to the reverse lookup rather than the exact place looked at. */
export const cellCentre = (lon, lat) => [(Math.floor(lon * 10) + 0.5) / 10, (Math.floor(lat * 10) + 0.5) / 10];

/**
 * Where to ask which prefecture a square is in: its middle, then, for when
 * that is at sea, a point just inside each corner, the corner nearest the
 * place first. All are points of the square, never the exact place.
 */
export function cellPoints(lon, lat) {
  const west = Math.floor(lon * 10) / 10;
  const south = Math.floor(lat * 10) / 10;
  const round = (value) => Math.round(value * 1e4) / 1e4;
  const corners = [
    [west + 0.01, south + 0.01],
    [west + 0.09, south + 0.01],
    [west + 0.01, south + 0.09],
    [west + 0.09, south + 0.09],
  ].map(([x, y]) => [round(x), round(y)]);
  corners.sort((a, b) => Math.hypot(a[0] - lon, a[1] - lat) - Math.hypot(b[0] - lon, b[1] - lat));
  return [cellCentre(lon, lat), ...corners];
}

// --------------------------------------------------------------- on the map

/** Below this zoom the middle of the map says little about where the rider is looking, so nothing is read. */
export const REPORTS_MIN_ZOOM = 7;

/**
 * The places that have been found on the map, as map features.
 * @param {{id: string, name: string, status: string, lon?: number, lat?: number}[]} spots
 */
export function reportFeatures(spots) {
  return {
    type: 'FeatureCollection',
    features: spots
      .filter((spot) => Number.isFinite(spot.lon) && Number.isFinite(spot.lat) && STATUS_BY_ID.has(spot.status))
      .map((spot) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [spot.lon, spot.lat] },
        properties: { id: spot.id, status: spot.status, order: spot.status === 'peak' ? 1 : 0 },
      })),
  };
}

/** The name of the map picture of a leaf in a state's colour. */
export const leafImageName = (status) => `autumn-leaf-${status}`;

/** The leaf pictures the reports layer needs, one for each state: their names and colours. */
export const reportLeaves = () => REPORT_STATUSES.map((status) => ({ name: leafImageName(status.id), color: status.color }));

/**
 * The map layer that draws the reports: a maple leaf in the colour of the
 * place's state, those at their best a little larger and on top. Every leaf
 * is drawn, even where they overlap: there are seldom more than a few dozen
 * in a prefecture. The pictures are added under the names `reportLeaves`
 * gives.
 */
export function reportsLayers(id, source) {
  const size = (scale) => ['case', ['==', ['get', 'status'], 'peak'], scale * 1.15, scale];
  return [
    {
      id,
      type: 'symbol',
      source,
      layout: {
        'icon-image': ['concat', 'autumn-leaf-', ['get', 'status']],
        'icon-size': ['interpolate', ['linear'], ['zoom'], 6, size(0.6), 10, size(0.85), 14, size(1.1)],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'symbol-sort-key': ['get', 'order'],
      },
    },
  ];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A time as a reader in Japan would say it: "1 Dec, 15:00". */
export function reportTime(time) {
  if (!Number.isFinite(time)) return '';
  const date = new Date(time + JAPAN_MS);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}, ${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`;
}

/**
 * A reading of one prefecture in a line, for the legend: how many places,
 * from when, and how far the finding of them on the map has got.
 * @param {{name: string, spots: object[], placed: number, done: boolean, issued: number|null, read: number|null}} state
 */
export function describeReading(state) {
  const total = state.spots.length;
  const when = Number.isFinite(state.issued) ? `reported ${reportTime(state.issued)}` : `read ${reportTime(state.read)}`;
  if (total === 0) return `${state.name}: no reports.`;
  if (!state.done && state.placed < total) return `${state.name}: ${total} places, ${when}. Finding them on the map: ${state.placed} of ${total}.`;
  const missing = total - state.placed;
  return `${state.name}: ${total} places, ${when}.${missing > 0 ? ` ${missing} could not be found on the map.` : ''}`;
}

/**
 * A report in words, for a popup or a tooltip.
 * @param {{name: string, city: string, status: string, usual: string, path: string}} spot
 * @param {{issued: number|null, read: number, site?: string}} when
 */
export function describeReport(spot, { issued, read, site = REPORTS_SITE }) {
  const status = STATUS_BY_ID.get(spot.status);
  return {
    title: spot.name,
    city: spot.city,
    status: status.label,
    word: status.word,
    color: status.color,
    // The page's own time when it gave one, otherwise when it was read.
    when: Number.isFinite(issued) ? `Reported ${reportTime(issued)}` : `Read ${reportTime(read)}`,
    usual: spot.usual ? `Usually at its best ${spot.usual}` : '',
    url: spotUrl(site, spot.path),
  };
}
