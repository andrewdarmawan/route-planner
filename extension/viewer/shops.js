// The shops layer: which places it shows, how each kind is told apart in
// OpenStreetMap's tags, and how the data file is read. No map or page code
// here: the viewer uses it to draw, and scripts/shops/ uses the same lists to
// build the data file, so a kind of place is described in one spot.
//
// The data is one file for all of Japan, built from OpenStreetMap about once
// a month by .github/workflows/shops-data.yml and kept on this repository's
// `data` branch. The viewer downloads it whole the first time the layer is
// switched on. Nothing about the area on screen is sent anywhere.
//
// To add a kind of place: add an entry to SHOP_CATEGORIES (its OpenStreetMap
// tags, a test for them, and a badge), then let the data file be rebuilt.

export const SHOPS_DATA_URL = 'https://raw.githubusercontent.com/andrewdarmawan/route-planner/data/shops-japan.json';

import { OSM_ATTRIBUTION } from './credits.js';

/** The layout of the data file. Bumped when the layout changes. */
export const SHOPS_FORMAT = 1;

// OpenStreetMap's data is under the Open Database License, which asks for
// this credit wherever the data is shown.
export const SHOPS_ATTRIBUTION = OSM_ATTRIBUTION;

const tagText = (tags, keys) =>
  keys
    .map((key) => tags[key])
    .filter((value) => typeof value === 'string')
    .join('\n');

/**
 * Convenience store chains, told apart by what the store is called. The
 * badge is a letter on the chain's main colour, not its logo. Order matters:
 * the first match wins, so "Lawson Store 100" comes before "Lawson".
 */
export const SHOP_BRANDS = [
  { id: 'seven', label: '7-Eleven', badge: '7', color: '#e8590c', pattern: /7\s*[-‐－−]?\s*eleven|セブン\s*[-‐－−ｰー]?\s*イレブン/i },
  { id: 'familymart', label: 'FamilyMart', badge: 'F', color: '#2b8a3e', pattern: /family\s*mart|ファミリーマート|ファミマ/i },
  { id: 'lawson100', label: 'Lawson Store 100', short: 'Lawson 100', badge: 'L', color: '#2f9e44', pattern: /lawson\s*store\s*100|ローソンストア\s*100/i },
  { id: 'lawson', label: 'Lawson', badge: 'L', color: '#1864ab', pattern: /lawson|ローソン/i },
  { id: 'ministop', label: 'Ministop', badge: 'M', color: '#f2c200', ink: '#1b1f23', pattern: /mini\s*stop|ミニストップ/i },
  { id: 'dailyyamazaki', label: 'Daily Yamazaki', badge: 'D', color: '#c92a2a', pattern: /daily\s*yamazaki|デイリーヤマザキ|ヤマザキデイリー/i },
  { id: 'seicomart', label: 'Seicomart', badge: 'S', color: '#f08c00', ink: '#1b1f23', pattern: /seico\s*mart|セイコーマート/i },
  { id: 'newdays', label: 'NewDays', badge: 'N', color: '#0b7285', pattern: /new\s*days|ニューデイズ/i },
  { id: 'poplar', label: 'Poplar', badge: 'P', color: '#a61e4d', pattern: /poplar|ポプラ/i },
];

/**
 * The chain a convenience store belongs to, or null for an independent one.
 * The brand tags are believed before the name, which may mention another
 * chain ("… opposite Lawson").
 */
export function shopBrand(tags) {
  for (const keys of [['brand', 'brand:en', 'brand:ja'], ['name', 'name:en', 'name:ja', 'operator']]) {
    const text = tagText(tags ?? {}, keys);
    const brand = text && SHOP_BRANDS.find((b) => b.pattern.test(text));
    if (brand) return brand;
  }
  return null;
}

const MICHI_NO_EKI = /道の駅|michi[\s-]*no[\s-]*eki|roadside station/i;

/** How an object stands for a michi-no-eki: 0 a rest or service area, 1 tourist information, 2 a car park. Null: it does not. */
function michiNoEkiSort(tags) {
  if (/^(rest_area|services)$/.test(tags.highway ?? '')) return 0;
  // A stop, a shop, a toilet or the like named after the station.
  if (tags.highway || tags.shop || tags.public_transport) return null;
  // An information office, board or map stands at the station; a signpost
  // with the station's name on it points to it from somewhere else.
  if (tags.tourism === 'information') return /^(guidepost|route_marker|trail_blaze)$/.test(tags.information ?? '') ? null : 1;
  if (tags.amenity === 'parking') return 2;
  return null;
}

/** A michi-no-eki's name from the name of its car park: "道の駅 ちちぶ 第2駐車場" is the car park of 道の駅 ちちぶ. */
const michiNoEkiName = (name) => name.replace(/[\s　]*(?:第?[0-9０-９一二三四五]+)?[\s　]*(?:大型車?|普通車?|小型車?|臨時|第?[0-9０-９一二三四五]+)?[\s　]*(?:駐車場|駐車ゾーン|パーキング|parking)(?:[\s　]*[0-9０-９A-Za-zＡ-Ｚ一二三四五]+)?$/i, '').trim() || name;

function isMichiNoEki(tags) {
  const sort = michiNoEkiSort(tags);
  if (sort === null || !MICHI_NO_EKI.test(tagText(tags, ['name', 'name:ja', 'name:en', 'official_name']))) return false;
  if (sort === 0) return true;
  // An information point or a car park has to say which station: one named
  // just 「道の駅駐車場」 could belong to any station nearby.
  return ['name', 'name:ja', 'name:en', 'official_name'].some((key) => {
    const name = typeof tags[key] === 'string' ? tags[key] : '';
    return MICHI_NO_EKI.test(name) && /[\p{L}\p{N}]/u.test(michiNoEkiName(name).replace(new RegExp(MICHI_NO_EKI, 'gi'), ''));
  });
}

/**
 * The kinds of place the layer shows.
 *
 * - `osmium`: what to pull out of the OpenStreetMap extract, in the syntax of
 *   `osmium tags-filter`. It may pull out more than wanted.
 * - `matches`: whether one object's tags really are this kind.
 * - `badge`, `color`, `ink`: how it is drawn when it has no brand badge.
 * - `rank`: where there is no room for every badge, lower numbers stay.
 * - `merge` (optional): for a kind often mapped more than once, places of
 *   this kind are kept once when they are within `within` metres of each
 *   other, or have the same name within `sameName` metres, or belong to the
 *   same chain within `sameBrand` metres (for a store of no chain: have the
 *   same name). Leave a distance out where it does not apply: toilets really
 *   do stand close together and share a name.
 * - `prefer` (optional): of two objects taken for one place, the one this
 *   gives the lower number for is kept.
 * - `tidyName` (optional): turns an object's name into the place's.
 */
export const SHOP_CATEGORIES = [
  {
    id: 'michi_no_eki',
    label: 'Michi-no-eki',
    note: 'roadside station',
    // OpenStreetMap has no tag of its own for a michi-no-eki. Most are
    // mapped as rest areas (or service areas, when they sell fuel) whose
    // name says 道の駅. About one in six is only there as a tourist
    // information point or as a car park with the station's name, so those
    // count too, and give way to a rest area mapped for the same station.
    // Bus stops, toilets and shops named after one do not count.
    osmium: ['nwr/highway=rest_area,services', 'nwr/name=*道の駅*'],
    matches: isMichiNoEki,
    // The rest area first; of two rest areas, the one linked to Wikidata or
    // Wikipedia, which is the station rather than a building in it
    // ("道の駅 道路情報提供施設").
    prefer: (tags) => (michiNoEkiSort(tags) ?? 9) * 2 + (tags.wikidata || tags.wikipedia ? 0 : 1),
    tidyName: michiNoEkiName,
    badge: '道',
    color: '#7a4a1c',
    rank: 0,
    merge: { within: 500, sameName: 5000 },
  },
  {
    id: 'convenience',
    label: 'Convenience store',
    note: 'other chains',
    osmium: ['nwr/shop=convenience'],
    matches: (tags) => tags.shop === 'convenience',
    brands: true,
    badge: 'C',
    color: '#495057',
    rank: 1,
    // A store is often mapped as a point and again as its building.
    merge: { sameBrand: 25 },
  },
];

/** The kind of place these tags describe, or null. The first match wins. */
export function shopCategory(tags) {
  return SHOP_CATEGORIES.find((category) => category.matches(tags ?? {})) ?? null;
}

/** Every badge the layer can draw: one for each chain, and one for each kind of place. */
export function shopBadges() {
  return [
    ...SHOP_CATEGORIES.map(({ id, label, note, badge, color, ink }) => ({ icon: id, label, note: note ?? null, badge, color, ink: ink ?? '#ffffff' })),
    ...SHOP_BRANDS.map(({ id, label, short, badge, color, ink }) => ({ icon: `brand-${id}`, label: short ?? label, note: null, badge, color, ink: ink ?? '#ffffff' })),
  ];
}

// ------------------------------------------------------------ the data file
//
// {
//   "format": 1,
//   "generated": "2026-12-01T03:17:00Z",     when the file was built
//   "osm": "2026-11-30T21:20:00Z",           how recent the OpenStreetMap data is
//   "categories": ["michi_no_eki", "convenience"],
//   "brands": ["seven", "familymart", …],
//   "places": [[lon, lat, category index, brand index or -1, name, id, hours], …]
// }
//
// A place is a row rather than an object to keep the file small: Japan has
// more than 50,000 convenience stores. `id` is OpenStreetMap's, such as
// "n123" for node 123 or "w45" for way 45. `hours` is OpenStreetMap's
// opening_hours text, or "" when it is not mapped.

const OSM_TYPES = { n: 'node', w: 'way', r: 'relation' };

/** "n123" as https://www.openstreetmap.org/node/123, or null. */
export function osmUrl(id) {
  const m = /^([nwr])(\d+)$/.exec(String(id ?? ''));
  return m ? `https://www.openstreetmap.org/${OSM_TYPES[m[1]]}/${m[2]}` : null;
}

/**
 * Read the data file.
 * @param {unknown} file the parsed JSON
 * @returns {{generated: string|null, osm: string|null, features: object[]}} GeoJSON point features
 * @throws when the file is not one this version can read
 */
export function readShops(file) {
  if (!file || typeof file !== 'object' || file.format !== SHOPS_FORMAT) {
    throw new Error('The shops data is in a layout this version cannot read');
  }
  const categories = Array.isArray(file.categories) ? file.categories : [];
  const brands = Array.isArray(file.brands) ? file.brands : [];
  const known = new Map(SHOP_CATEGORIES.map((category) => [category.id, category]));
  const knownBrands = new Map(SHOP_BRANDS.map((brand) => [brand.id, brand]));

  const features = [];
  for (const row of Array.isArray(file.places) ? file.places : []) {
    if (!Array.isArray(row)) continue;
    const [lon, lat, categoryIndex, brandIndex, name, id, hours] = row;
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    // A kind of place this version does not know how to draw is left out.
    const category = known.get(categories[categoryIndex]);
    if (!category) continue;
    const brand = knownBrands.get(brands[brandIndex]) ?? null;
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [lon, lat] },
      properties: {
        icon: brand ? `brand-${brand.id}` : category.id,
        rank: category.rank,
        kind: brand ? brand.label : category.label,
        name: typeof name === 'string' ? name : '',
        osm: typeof id === 'string' ? id : '',
        hours: typeof hours === 'string' ? hours : '',
      },
    });
  }
  const date = (value) => (typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null);
  return { generated: date(file.generated), osm: date(file.osm), features };
}

/**
 * What to show for one place.
 * @param {Record<string, unknown>} properties a feature's properties, as readShops wrote them
 */
export function describeShop(properties) {
  const p = properties ?? {};
  const name = typeof p.name === 'string' ? p.name.trim() : '';
  const kind = typeof p.kind === 'string' ? p.kind : 'Shop';
  const hours = typeof p.hours === 'string' ? p.hours.trim() : '';
  return {
    title: name || kind,
    kind: name && name !== kind ? kind : null,
    hours: hours === '24/7' ? 'Open 24 hours' : hours || null,
    osmUrl: osmUrl(p.osm),
  };
}

/** "2026-11-30T21:20:00Z" as "30 Nov 2026", for the legend. */
export function shopsDataDate(iso, locale = 'en-GB') {
  if (!iso) return null;
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(iso));
}
