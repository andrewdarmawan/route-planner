// The seasons layer: cherry blossom and autumn colour. Which trees it shows,
// how they are told apart in OpenStreetMap's tags, how the usual dates for a
// spot are worked out, and what a spot looks like on a given day. No map or
// page code here: the viewer uses it to draw, and scripts/seasons/ uses the
// same rules to build the data files.
//
// Two things are known, from two sources:
//
// - Where the trees are, from OpenStreetMap: trees and rows of trees mapped
//   with their species, single trees famous enough to have a name, and
//   parks and sights named for their cherry trees or autumn leaves.
// - When they turn, from the Japan Meteorological Agency, which watches one
//   sample tree in each of 58 cities and publishes the usual date (the
//   1991-2020 average) and this season's date for cherry blossom, maple and
//   ginkgo.
//
// A spot's dates are estimated from the cities nearest to it, moved for the
// difference in height: blossom comes later higher up, autumn colour
// earlier. It is a rule of thumb, good to within several days at best, and
// the viewer says "about" wherever it shows one of these dates.
//
// To add a kind of tree: add an entry to SEASON_KINDS, teach
// scripts/seasons/jma.mjs where its dates are published, and rebuild.

import { OSM_ATTRIBUTION } from './credits.js';

export const SEASONS_SPOTS_URL = 'https://raw.githubusercontent.com/andrewdarmawan/route-planner/data/seasons-spots-japan.json';
export const SEASONS_DATES_URL = 'https://raw.githubusercontent.com/andrewdarmawan/route-planner/data/seasons-dates-japan.json';

/** The layout of the two data files. Bumped when a layout changes. */
export const SEASONS_FORMAT = 1;

// OpenStreetMap asks for its credit wherever its data is shown. The weather
// agency's terms ask for the source to be named, and for a note when its
// content has been worked on, as these dates have been. The heights of the
// spots are read from the Geospatial Information Authority's elevation
// tiles, which ask for the same.
export const SEASONS_ATTRIBUTION =
  `${OSM_ATTRIBUTION} | ` +
  '<a href="https://www.data.jma.go.jp/sakura/data/index.html" target="_blank" rel="noopener">出典：気象庁ホームページ「生物季節観測の情報」を加工して表示</a> | ' +
  '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">標高：国土地理院 標高タイルを加工して作成</a>';

const DAY_MS = 86400000;

// --------------------------------------------------------------- the kinds

const text = (tags, keys) =>
  keys
    .map((key) => tags[key])
    .filter((value) => typeof value === 'string')
    .join('\n');

const TAXON_KEYS = ['species', 'genus', 'taxon', 'species:ja', 'genus:ja', 'taxon:ja', 'species:en', 'genus:en', 'taxon:en'];
// The English name is only read where there is no Japanese one: romanised
// names hold district and town names the rules below cannot see
// ("Sakuragaoka Park", "Sakura Castle Ruins Park" for 佐倉城址公園).
const namesOf = (tags) => text(tags, ['name', 'name:ja']) || text(tags, ['name:en']);

// Plums, peaches and apricots share a genus with cherries in many tags.
// Moss phlox (芝桜), cosmos (秋桜) and primroses (桜草) only share the word.
const NOT_CHERRY =
  /ウメ|梅|mume|モモ|桃|persica|スモモ|李|salicina|アンズ|杏|armeniaca|plum|peach|apricot|芝桜|芝ざくら|芝さくら|シバザクラ|シバ桜|秋桜|桜草|サクラソウ|サクライソウ/i;
const CHERRY =
  /cerasus|サクラ|ザクラ|さくら|ざくら|桜|ソメイヨシノ|染井吉野|cherry blossom|sakura|(?:flowering|japanese|yoshino|weeping) cherry|prunus\s*(?:×|x)?\s*(?:yedoensis|serrulata|jamasakura|sargentii|lannesiana|itosakura|subhirtella|campanulata|speciosa|incisa|pendula|verecunda|spachiana|nipponica|kanzakura)/i;
const GINKGO = /ginkgo|イチョウ|いちょう|銀杏|公孫樹/i;
const MAPLE = /\bacer\b|カエデ|かえで|楓|モミジ|もみじ|maple/i;
// The London plane (モミジバスズカケノキ, Platanus × acerifolia) and the
// sweetgum (モミジバフウ, Liquidambar) are named for their maple-like leaves.
const NOT_MAPLE = /モミジバ|platanus|liquidambar|プラタナス|スズカケ|フウ属/i;
// Where a Latin genus is mapped it wins over the other tags (a Carpinus
// mapped with genus:ja=サクラ属 is not a cherry).
const LATIN_GENUS = { sakura: /^(?:prunus|cerasus)\b/i, ginkgo: /^ginkgo\b/i, maple: /^acer\b/i };
const otherGenus = (tags, kindId) => {
  const genus = typeof tags.genus === 'string' ? tags.genus.trim() : '';
  return /^[A-Z][a-z]+$/.test(genus) && !LATIN_GENUS[kindId].test(genus) && !/maple|ginkgo|cherry|sakura/i.test(genus);
};
// A name as written, and without the spaces some Japanese names are mapped
// with ("平和 さくら 公園").
const placeForms = (name) => [name, name.replace(/[ \u3000]+/g, '')];
// 櫻 is the old way of writing 桜 (吉野山之櫻).
const newStyle = (name) => name.replace(/櫻/g, '桜');

// Names of parks and sights that say what they are known for. Names of
// districts that only happen to hold the word (桜ヶ丘, 桜島, もみじ台) are
// taken out first.
const PLACE_NOISE =
  /芝桜|芝ざくら|芝さくら|シバザクラ|シバ桜|秋桜|桜草|花見川|花見小路|花見寺|花見堂|花見山遺跡|モミジバフウ|桜島|sakurajima|桜[ヶケがガ]丘|桜台|桜町|桜木|桜井|桜川|桜田|桜新町|桜上水|桜橋|桜通|桜[小中]学|さくら(?:保育|幼稚|こども|クリニック|薬局|病院)|紅葉[ヶケがガ]丘|紅葉台|紅葉町|もみじ[ヶケがガ]丘|もみじ台|もみじ野/gi;
const CHERRY_PLACE =
  /桜並木|桜堤|千本桜|桜[のノ之]|桜回廊|桜峠|桜まつり|桜公園|桜園|桜苑|桜林|桜広場|さくら(?:並木|堤|の|公園|広場|通り|ロード|回廊|名所|まつり)|サクラ(?:並木|ロード|の|公園)|一本桜|[しシ]だれ桜|枝垂れ?桜|夜桜|花見|山桜|八重桜|河津桜|ソメイヨシノ|[^芝秋]桜$|cherry blossom|\bsakura\b/im;
const GINKGO_PLACE = /(?:いちょう|イチョウ|銀杏)(?:並木|通り|ロード|の|公園)|大(?:いちょう|イチョウ|銀杏)|ginkgo/i;
const MAPLE_PLACE = /紅葉|もみじ|モミジ|楓|カエデ|黄葉|maple|autumn (?:leaves|colou?rs?)/i;

/**
 * The kinds of tree the layer shows.
 *
 * - `tree`: whether a tree's species tags say it is this kind.
 * - `named`: whether a single tree's own name says so ("三春滝桜").
 * - `place`: whether the name of a park or sight says it is known for them.
 * - `perHundredMetres`: how many days later (or, negative, earlier) the
 *   season comes for each 100 m of height. Commonly given as two to three
 *   days for both blossom and autumn colour.
 * - `color`: the kind's own colour, drawn around every spot.
 * - `events`: what the agency records, first and second.
 */
export const SEASON_KINDS = [
  {
    id: 'sakura',
    label: 'Cherry blossom',
    trees: 'cherry trees',
    tree: (tags) => {
      const taxon = text(tags, TAXON_KEYS);
      return CHERRY.test(taxon) && !NOT_CHERRY.test(taxon) && !otherGenus(tags, 'sakura');
    },
    named: (name) => /桜|ザクラ|さくら|サクラ|cherry/i.test(newStyle(name)) && !NOT_CHERRY.test(newStyle(name)),
    place: (name) => placeForms(newStyle(name)).some((form) => CHERRY_PLACE.test(form.replace(PLACE_NOISE, ''))),
    perHundredMetres: 2.5,
    color: '#d6336c',
    events: ['Blooms', 'Full bloom'],
  },
  {
    id: 'ginkgo',
    label: 'Ginkgo',
    trees: 'ginkgo trees',
    tree: (tags) => GINKGO.test(text(tags, TAXON_KEYS)) && !otherGenus(tags, 'ginkgo'),
    named: (name) => GINKGO.test(name),
    place: (name) => GINKGO_PLACE.test(name),
    perHundredMetres: -2.5,
    color: '#e8a400',
    events: ['Turns yellow', 'Leaves fall'],
  },
  {
    id: 'maple',
    label: 'Maple',
    trees: 'maple trees',
    tree: (tags) => {
      const taxon = text(tags, TAXON_KEYS);
      return MAPLE.test(taxon) && !NOT_MAPLE.test(taxon) && !otherGenus(tags, 'maple');
    },
    named: (name) => /もみじ|モミジ|紅葉|楓|カエデ|maple/i.test(name) && !NOT_MAPLE.test(name),
    place: (name) => placeForms(name).some((form) => MAPLE_PLACE.test(form.replace(PLACE_NOISE, ''))),
    perHundredMetres: -2.5,
    color: '#c92a2a',
    events: ['Turns red', 'Leaves fall'],
  },
];

const KIND_BY_ID = new Map(SEASON_KINDS.map((kind) => [kind.id, kind]));
export const seasonKind = (id) => KIND_BY_ID.get(id) ?? null;

/** How a spot is known. */
export const SPOT_SOURCES = ['trees', 'tree', 'place'];

const PLACE_TAGS = (tags) => /^(park|garden)$/.test(tags.leisure ?? '') || /^(attraction|viewpoint)$/.test(tags.tourism ?? '');

// Many trees carry their species as their name ("ソメイヨシノ"). That is not a
// name of the tree's own. Species are written in katakana, so a name in
// katakana alone is taken for one, as are the everyday words below.
const SPECIES_AS_NAME =
  /^(?:[\p{Script=Katakana}ー・\s]+|[桜楓]|桜の木|さくら|山桜|八重桜|[枝し][垂だ]れ?桜|河津桜|染井吉野|大島桜|寒桜|彼岸桜|銀杏|公孫樹|いちょう|紅葉|もみじ|(?:japanese |yoshino |weeping |flowering )?cherry(?: blossoms?)?(?: trees?)?|sakura|ginkgo(?: biloba)?(?: trees?)?|(?:japanese )?maple(?: trees?)?)$/iu;

/** The name an object goes by, tidied. */
export const spotName = (tags) =>
  String(tags?.name ?? tags?.['name:ja'] ?? tags?.['name:en'] ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);

/**
 * What one OpenStreetMap object is to this layer, or null.
 * @returns {{kind: string, source: 'trees'|'tree'|'place'}|null} `trees`
 *     is a tree or row of trees of a known species, to be counted with its
 *     neighbours; `tree` a single tree with a name of its own; `place` a
 *     park or sight named for its trees.
 */
export function seasonSpot(tags) {
  const t = tags ?? {};
  const names = namesOf(t);
  const isTree = t.natural === 'tree';
  const isRow = t.natural === 'tree_row';
  if (isTree || isRow) {
    const name = spotName(t);
    const own = name !== '' && !SPECIES_AS_NAME.test(name);
    // The species, from its own tags or from a name that is only a species.
    const bySpecies = SEASON_KINDS.find((kind) => kind.tree(t)) ?? (name && !own ? SEASON_KINDS.find((kind) => kind.tree({ species: name })) : undefined);
    if (bySpecies) return { kind: bySpecies.id, source: isTree && own ? 'tree' : 'trees' };
    // No species mapped, but the name gives it away: a famous tree ("三春滝桜"),
    // or a row called 桜並木.
    const byName = own && SEASON_KINDS.find((kind) => kind.named(names) || (isRow && kind.place(names)));
    if (byName) return { kind: byName.id, source: isTree ? 'tree' : 'trees' };
    return null;
  }
  if (names && PLACE_TAGS(t)) {
    const kind = SEASON_KINDS.find((k) => k.place(names));
    if (kind) return { kind: kind.id, source: 'place' };
  }
  return null;
}

/**
 * The layers the spots are shown as: spring's blossom and autumn's colours
 * are switched on and off apart, and each shows a day of its own. `id` names
 * the layer's switch, its legend and its saved choice; `kinds` are the trees
 * it draws; `best` says what a spot at its best is doing; `reports` is where
 * to read what the places themselves say today.
 */
export const SEASON_LAYERS = [
  {
    id: 'blossom',
    label: 'Blossom',
    title: 'Cherry blossom',
    kinds: ['sakura'],
    best: 'in full bloom',
    reports: { name: 'tenki.jp', url: 'https://tenki.jp/sakura/' },
  },
  {
    id: 'autumn',
    label: 'Autumn',
    title: 'Autumn colours',
    kinds: ['ginkgo', 'maple'],
    best: 'at their best',
    reports: { name: 'tenki.jp', url: 'https://tenki.jp/kouyou/' },
  },
];

/** The layer a kind of tree is drawn in. */
export const seasonLayerOf = (kind) => SEASON_LAYERS.find((layer) => layer.kinds.includes(kind)) ?? null;

/**
 * What to pull out of the OpenStreetMap extract, in the syntax of `osmium
 * tags-filter`. Woods are left out: Japan's are mapped as land cover by the
 * hundred thousand, and few have a name.
 */
export const SEASONS_OSMIUM = ['n/natural=tree', 'w/natural=tree_row', 'nwr/leisure=park,garden', 'nwr/tourism=attraction,viewpoint'];

// ------------------------------------------------------------ the stations
//
// The cities where the agency watches a sample tree: name as the agency
// writes it, longitude, latitude and height in metres of its observatory
// there. Rounded: a few kilometres or metres either way change nothing here.

export const SEASON_STATIONS = {
  稚内: [141.678, 45.415, 3],
  旭川: [142.372, 43.757, 120],
  網走: [144.279, 44.018, 38],
  札幌: [141.329, 43.06, 17],
  帯広: [143.212, 42.922, 38],
  釧路: [144.377, 42.985, 5],
  室蘭: [140.975, 42.312, 40],
  函館: [140.753, 41.817, 35],
  青森: [140.769, 40.822, 3],
  秋田: [140.099, 39.717, 6],
  盛岡: [141.166, 39.698, 155],
  山形: [140.345, 38.255, 153],
  仙台: [140.897, 38.262, 39],
  福島: [140.47, 37.759, 67],
  新潟: [139.018, 37.894, 4],
  金沢: [136.633, 36.589, 6],
  富山: [137.202, 36.709, 9],
  長野: [138.192, 36.662, 418],
  宇都宮: [139.869, 36.549, 119],
  福井: [136.223, 36.056, 9],
  前橋: [139.06, 36.405, 112],
  熊谷: [139.38, 36.15, 30],
  水戸: [140.467, 36.38, 29],
  岐阜: [136.762, 35.4, 13],
  名古屋: [136.965, 35.168, 51],
  甲府: [138.554, 35.667, 273],
  銚子: [140.857, 35.739, 20],
  津: [136.519, 34.734, 3],
  静岡: [138.403, 34.975, 14],
  東京: [139.75, 35.692, 25],
  横浜: [139.652, 35.439, 39],
  松江: [133.066, 35.457, 17],
  鳥取: [134.238, 35.487, 7],
  京都: [135.732, 35.014, 41],
  彦根: [136.244, 35.276, 87],
  下関: [130.925, 33.948, 3],
  広島: [132.462, 34.398, 4],
  岡山: [133.925, 34.686, 5],
  神戸: [135.212, 34.697, 5],
  大阪: [135.518, 34.682, 23],
  和歌山: [135.164, 34.229, 14],
  奈良: [135.837, 34.674, 102],
  福岡: [130.375, 33.582, 3],
  佐賀: [130.305, 33.266, 6],
  大分: [131.619, 33.235, 5],
  長崎: [129.867, 32.734, 27],
  熊本: [130.707, 32.813, 38],
  鹿児島: [130.547, 31.555, 4],
  宮崎: [131.414, 31.938, 9],
  松山: [132.777, 33.843, 32],
  高松: [134.054, 34.318, 9],
  高知: [133.549, 33.567, 1],
  徳島: [134.574, 34.067, 2],
  名瀬: [129.495, 28.379, 3],
  那覇: [127.687, 26.207, 28],
  南大東島: [131.229, 25.829, 15],
  宮古島: [125.278, 24.794, 40],
  石垣島: [124.164, 24.337, 6],
};

// ------------------------------------------------------------------- dates

/** "03-24" as the day of a year that is not a leap year, 1 to 365. Null if it is not a date. */
export function dayOfYear(monthDay) {
  const m = /^(\d{2})-(\d{2})$/.exec(String(monthDay ?? ''));
  if (!m) return null;
  const time = Date.UTC(2023, Number(m[1]) - 1, Number(m[2]));
  const back = new Date(time);
  if (back.getUTCMonth() !== Number(m[1]) - 1 || back.getUTCDate() !== Number(m[2])) return null;
  return Math.round((time - Date.UTC(2023, 0, 0)) / DAY_MS);
}

/** "2027-03-24" as a time, or null. */
export function parseDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? ''));
  if (!m) return null;
  const time = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const back = new Date(time);
  return back.getUTCMonth() === Number(m[2]) - 1 && back.getUTCDate() === Number(m[3]) ? time : null;
}

/** A time as "2027-03-24". */
export const formatDay = (time) => new Date(time).toISOString().slice(0, 10);

/**
 * Which year of a season a usual date falls in: 0 for the season's own, -1
 * for the one before, 1 for the one after. Cherry blossom belongs to the
 * year it is counted in, though it may open in the December before (in
 * Okinawa); autumn leaves may fall in the January after.
 */
function yearShift(kindId, month) {
  if (kindId === 'sakura') return month === 12 ? -1 : 0;
  return month <= 2 ? 1 : 0;
}

/** The day a usual date falls on in one season, as a time. */
export function seasonDay(kindId, monthDay, year) {
  if (dayOfYear(monthDay) === null) return null;
  const month = Number(monthDay.slice(0, 2));
  return Date.UTC(year + yearShift(kindId, month), month - 1, Number(monthDay.slice(3)));
}

/**
 * A usual date as a day number within its season: the day of the year, less
 * 365 when it falls in the year before and more when in the year after.
 */
function seasonDayNumber(kindId, monthDay) {
  const day = dayOfYear(monthDay);
  return day === null ? null : day + 365 * yearShift(kindId, Number(monthDay.slice(0, 2)));
}

/** The time of a day number (which may be a fraction) in the season of a year. */
function dayInSeason(day, year) {
  const whole = Math.floor(day);
  // Through a year that is not a leap year, so that day 83 is 24 March in every year.
  const usual = new Date(Date.UTC(2023, 0, whole));
  return Date.UTC(year + usual.getUTCFullYear() - 2023, usual.getUTCMonth(), usual.getUTCDate()) + (day - whole) * DAY_MS;
}

// ------------------------------------------------------- the two data files
//
// The spots, rebuilt about once a month from OpenStreetMap:
//
// {
//   "format": 1,
//   "generated": "2026-12-03T03:20:00Z",
//   "osm": "2026-12-02T21:20:00Z",          how recent the OpenStreetMap data is
//   "kinds": ["sakura", "ginkgo", "maple"],
//   "spots": [[lon, lat, kind index, height in metres or null, source index, trees, name, id], …]
// }
//
// `source index` points into SPOT_SOURCES. `trees` is how many trees are
// mapped there (0 for a place only known by its name). `id` is
// OpenStreetMap's, such as "n123", or "" for a group of trees.
//
// The dates, rebuilt each day from the agency's pages:
//
// {
//   "format": 1,
//   "generated": "2027-03-20T00:12:00Z",
//   "kinds": {
//     "sakura": {
//       "year": 2027,                         the season the observations belong to
//       "stations": {
//         "東京": { "group": "", "first": ["03-24", "2027-03-19"], "second": ["03-31", null] }, …
//       }
//     }, …
//   }
// }
//
// For each of the two events a station has its usual date and this
// season's, either of which may be null. `group` names the species where a
// station watches another than the usual one (ひかんざくら in Okinawa blooms in
// January), so that its dates are not mixed with its neighbours'.

/**
 * Read the spots file.
 * @returns {{generated: string|null, osm: string|null, spots: object[]}}
 * @throws when the file is not one this version can read
 */
export function readSeasonSpots(file) {
  if (!file || typeof file !== 'object' || file.format !== SEASONS_FORMAT) {
    throw new Error('The seasons spots are in a layout this version cannot read');
  }
  const kinds = Array.isArray(file.kinds) ? file.kinds : [];
  const spots = [];
  for (const row of Array.isArray(file.spots) ? file.spots : []) {
    if (!Array.isArray(row)) continue;
    const [lon, lat, kindIndex, height, sourceIndex, trees, name, id] = row;
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const kind = KIND_BY_ID.get(kinds[kindIndex]);
    if (!kind) continue;
    spots.push({
      lon,
      lat,
      kind: kind.id,
      height: Number.isFinite(height) ? height : null,
      source: SPOT_SOURCES[sourceIndex] ?? 'trees',
      trees: Number.isFinite(trees) && trees > 0 ? Math.round(trees) : 0,
      name: typeof name === 'string' ? name : '',
      osm: typeof id === 'string' ? id : '',
    });
  }
  const date = (value) => (typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null);
  return { generated: date(file.generated), osm: date(file.osm), spots };
}

/**
 * Read the dates file into, for each kind, the stations that can be used.
 * @returns {{generated: string|null, kinds: Record<string, {year: number, stations: object[]}>}}
 * @throws when the file is not one this version can read
 */
export function readSeasonDates(file) {
  if (!file || typeof file !== 'object' || file.format !== SEASONS_FORMAT) {
    throw new Error('The seasons dates are in a layout this version cannot read');
  }
  const kinds = {};
  for (const kind of SEASON_KINDS) {
    const entry = file.kinds?.[kind.id];
    const year = Number.isInteger(entry?.year) ? entry.year : null;
    const stations = [];
    if (year !== null && entry.stations && typeof entry.stations === 'object') {
      for (const [name, value] of Object.entries(entry.stations)) {
        const place = SEASON_STATIONS[name];
        if (!place || !value || typeof value !== 'object') continue;
        const event = (pair) => {
          const [usual, seen] = Array.isArray(pair) ? pair : [];
          const usualTime = seasonDay(kind.id, usual, year);
          const seenTime = parseDay(seen);
          return {
            usual: dayOfYear(usual) === null ? null : usual,
            // Days later (or, negative, earlier) than usual this season.
            late: usualTime !== null && seenTime !== null ? Math.round((seenTime - usualTime) / DAY_MS) : null,
            seen: seenTime === null ? null : seen,
          };
        };
        const first = event(value.first);
        // Without a usual date for its first event a station says nothing about when.
        if (first.usual === null) continue;
        stations.push({
          name,
          lon: place[0],
          lat: place[1],
          height: place[2],
          group: typeof value.group === 'string' ? value.group : '',
          first,
          second: event(value.second),
        });
      }
    }
    kinds[kind.id] = { year, stations };
  }
  const generated = typeof file.generated === 'string' && !Number.isNaN(Date.parse(file.generated)) ? file.generated : null;
  return { generated, kinds };
}

// ------------------------------------------------------ dates for one spot

const toRadians = (degrees) => (degrees * Math.PI) / 180;

/** Kilometres between two places, near enough. */
export function kilometres(lon1, lat1, lon2, lat2) {
  const x = toRadians(lon2 - lon1) * Math.cos(toRadians((lat1 + lat2) / 2));
  const y = toRadians(lat2 - lat1);
  return Math.hypot(x, y) * 6371;
}

/** How many of the nearest stations a spot's dates are worked out from. */
const NEIGHBOURS = 3;
/** A station further than this is left out when a nearer one exists. */
const FAR_KM = 200;
/** The correction for height is not trusted past this many days. */
const MOST_DAYS_FOR_HEIGHT = 60;

/**
 * The usual dates for one spot, and how this season is running near it.
 *
 * The nearest few stations are taken (only ones watching the same species
 * as the nearest), each one's usual date is moved for the difference in
 * height between it and the spot, and they are averaged, nearer ones
 * counting for more.
 *
 * @param {{lon: number, lat: number, height: number|null, kind: string}} spot
 * @param {{year: number|null, stations: object[]}} dates one kind's, from readSeasonDates
 * @returns {null|{
 *   first: number, second: number|null, late: number|null, year: number,
 *   near: {name: string, km: number, late: number|null},
 *   heightDays: number,
 * }} `first` and `second` are days into the season's year, as a usual year
 *     has them; `late` is how many days later than usual this season is
 *     running, or null where no nearby station has seen it yet;
 *     `heightDays` is how many days the height moved the dates
 */
export function spotDates(spot, dates) {
  const kind = KIND_BY_ID.get(spot.kind);
  if (!kind || !dates || dates.year === null || dates.stations.length === 0) return null;
  const ranked = dates.stations
    .map((station) => ({ station, km: kilometres(spot.lon, spot.lat, station.lon, station.lat) }))
    .sort((a, b) => a.km - b.km);
  const nearest = ranked[0];
  const used = ranked
    .filter(({ station, km }, index) => station.group === nearest.station.group && (index === 0 || km <= FAR_KM))
    .slice(0, NEIGHBOURS);

  // ひかんざくら, watched in Okinawa and Amami, opens in the hills first, so
  // the rule about height does not hold for it.
  const perHundred = nearest.station.group === 'ひかんざくら' ? 0 : kind.perHundredMetres;
  const offsetFor = (station) => {
    if (spot.height === null) return 0;
    const days = ((spot.height - station.height) / 100) * perHundred;
    return Math.max(-MOST_DAYS_FOR_HEIGHT, Math.min(MOST_DAYS_FOR_HEIGHT, days));
  };
  const average = (pick) => {
    let sum = 0;
    let weights = 0;
    for (const { station, km } of used) {
      const value = pick(station);
      if (value === null) continue;
      const weight = 1 / Math.max(km, 5) ** 2;
      sum += value * weight;
      weights += weight;
    }
    return weights > 0 ? sum / weights : null;
  };
  const usualDay = (event) => (station) => {
    const day = seasonDayNumber(kind.id, station[event].usual);
    return day === null ? null : day + offsetFor(station);
  };

  const first = average(usualDay('first'));
  if (first === null) return null;
  const late = average((station) => station.first.late ?? station.second.late);
  return {
    first,
    second: average(usualDay('second')),
    late: late === null ? null : Math.round(late),
    year: dates.year,
    near: { name: nearest.station.name, km: Math.round(nearest.km), late: nearest.station.first.late },
    heightDays: Math.round(offsetFor(nearest.station)),
  };
}

// ------------------------------------------------------- how it looks today

/**
 * The stages a spot goes through, in order. `rank` puts the best on top
 * where spots overlap; `size` is the radius of its dot.
 */
export const SEASON_STAGES = {
  off: { rank: 6, size: 4 },
  early: { rank: 5, size: 4.5 },
  soon: { rank: 3, size: 5.5 },
  partial: { rank: 1, size: 7 },
  peak: { rank: 0, size: 8.5 },
  falling: { rank: 2, size: 6.5 },
  over: { rank: 4, size: 4 },
};

const STAGE_LABELS = {
  sakura: { off: 'Out of season', early: 'Buds', soon: 'About to bloom', partial: 'Blooming', peak: 'Full bloom', falling: 'Petals falling', over: 'Over' },
  ginkgo: { off: 'Out of season', early: 'Still green', soon: 'Starting to turn', partial: 'Turning yellow', peak: 'At its best', falling: 'Leaves falling', over: 'Over' },
  maple: { off: 'Out of season', early: 'Still green', soon: 'Starting to turn', partial: 'Turning red', peak: 'At its best', falling: 'Leaves falling', over: 'Over' },
};

const STAGE_COLORS = {
  sakura: { off: '#d0d0d0', early: '#f6dbe5', soon: '#f3aac5', partial: '#ec6f9f', peak: '#d6336c', falling: '#e6a9bf', over: '#b7a8ad' },
  ginkgo: { off: '#d0d0d0', early: '#bfd39f', soon: '#dcd870', partial: '#f3d23b', peak: '#f0a800', falling: '#c4a13a', over: '#aaa391' },
  maple: { off: '#d0d0d0', early: '#bfd39f', soon: '#e8c56d', partial: '#ee8a3c', peak: '#c92a2a', falling: '#a9622b', over: '#a59a92' },
};

export const stageLabel = (kindId, stage) => STAGE_LABELS[kindId]?.[stage] ?? '';
export const stageColor = (kindId, stage) => STAGE_COLORS[kindId]?.[stage] ?? '#d0d0d0';

/**
 * The stage one season is at on a day.
 * @param {string} kindId
 * @param {number} day days from the first event (negative before it)
 * @param {number} gap days from the first event to the second
 */
function stageOn(kindId, day, gap) {
  if (kindId === 'sakura') {
    // First event: the first flowers. Second: full bloom.
    if (day < -30) return 'off';
    if (day < -7) return 'early';
    if (day < 0) return 'soon';
    if (day < gap) return 'partial';
    if (day <= gap + 5) return 'peak';
    if (day <= gap + 12) return 'falling';
    if (day <= gap + 25) return 'over';
    return 'off';
  }
  // First event: most of the leaves have turned. Second: most have fallen.
  const best = Math.max(4, gap / 2);
  if (day < -35) return 'off';
  if (day < -14) return 'early';
  if (day < -5) return 'soon';
  if (day < 0) return 'partial';
  if (day <= best) return 'peak';
  if (day <= gap) return 'falling';
  if (day <= gap + 14) return 'over';
  return 'off';
}

/** The usual gap between the two events when a spot's second is unknown. */
const USUAL_GAP = { sakura: 7, ginkgo: 14, maple: 12 };

/**
 * What a spot looks like on a day.
 *
 * @param {string} kindId
 * @param {ReturnType<typeof spotDates>} dates
 * @param {number} time the day, as a time
 * @returns {{stage: string, first: number, second: number, thisSeason: boolean}|null}
 *     `first` and `second` are the times of the two events in the season
 *     nearest that day; `thisSeason` says whether they were moved by this
 *     season's observations
 */
export function spotOn(kindId, dates, time) {
  if (!dates || !Number.isFinite(time)) return null;
  const gap = Math.max(1, dates.second === null ? USUAL_GAP[kindId] : dates.second - dates.first);
  const year = new Date(time).getUTCFullYear();
  let best = null;
  for (const y of [year - 1, year, year + 1]) {
    // Only the season the observations belong to is moved by them.
    const thisSeason = y === dates.year && dates.late !== null;
    const first = dayInSeason(dates.first + (thisSeason ? dates.late : 0), y);
    const stage = stageOn(kindId, (time - first) / DAY_MS, gap);
    const candidate = { stage, first, second: first + gap * DAY_MS, thisSeason };
    const nearer = best === null || Math.abs(time - first) < Math.abs(time - best.first);
    if (best === null || (stage !== 'off' && best.stage === 'off') || (nearer && (stage !== 'off') === (best.stage !== 'off'))) {
      best = candidate;
    }
  }
  return best;
}

/** "about 24 Mar", for a time. */
export function aboutDay(time, locale = 'en-GB') {
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(time));
}

/**
 * What to show for one spot on one day.
 * @param {object} spot from readSeasonSpots
 * @param {object|null} dates one kind's, from readSeasonDates
 * @param {number} time the day, as a time
 */
export function describeSpot(spot, dates, time) {
  const kind = KIND_BY_ID.get(spot.kind);
  const estimate = spotDates(spot, dates);
  const on = spotOn(spot.kind, estimate, time);
  const title =
    spot.name ||
    (spot.source === 'trees' ? `${spot.trees > 0 ? `${spot.trees} ` : ''}${kind.trees}` : kind.label);
  const how =
    spot.source === 'trees'
      ? `${spot.trees} mapped here with their species`
      : spot.source === 'tree'
        ? 'A single tree with a name of its own'
        : `Named for its ${kind.trees}; the trees themselves are not mapped`;
  const lines = [];
  let basis = null;
  if (estimate && on) {
    lines.push(`${kind.events[0]} about ${aboutDay(on.first)}`, `${kind.events[1]} about ${aboutDay(on.second)}`);
    const days = (count) => `${Math.abs(count)} day${Math.abs(count) === 1 ? '' : 's'}`;
    let from = `Worked out from ${estimate.near.name}, ${estimate.near.km} km away`;
    if (estimate.heightDays !== 0) {
      from += `, moved ${days(estimate.heightDays)} ${estimate.heightDays > 0 ? 'later' : 'earlier'} for the height (${Math.round(spot.height)} m)`;
    }
    // How late the season is comes from every city used, not only the
    // nearest, and only from those that have reported so far.
    const season = !on.thisSeason
      ? 'These are the usual dates.'
      : estimate.late === 0
        ? 'The cities nearby that have reported are on time this season.'
        : `The cities nearby that have reported are running ${days(estimate.late)} ${estimate.late > 0 ? 'late' : 'early'} this season.`;
    basis = `${from}. ${season}`;
  }
  return {
    title,
    kind: spot.name ? kind.label : null,
    stage: on?.stage ?? 'off',
    stageLabel: stageLabel(spot.kind, on?.stage ?? 'off'),
    how,
    lines,
    basis,
  };
}
