// Turns OpenStreetMap objects into the shops data file the viewer reads.
// The layout of the file is described in extension/viewer/shops.js, which
// also says which objects count as which kind of place.

import { SHOP_BRANDS, SHOP_CATEGORIES, SHOPS_FORMAT, shopBrand, shopCategory } from '../../extension/viewer/shops.js';

/** The arguments for `osmium tags-filter` that pull out every kind of place. */
export const osmiumFilters = () => [...new Set(SHOP_CATEGORIES.flatMap((category) => category.osmium))];

const round5 = (value) => Math.round(value * 1e5) / 1e5;

/** The middle of a GeoJSON geometry's bounding box, or null. */
export function centreOf(geometry) {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  const visit = (coordinates) => {
    if (typeof coordinates?.[0] === 'number') {
      const [lon, lat] = coordinates;
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
      west = Math.min(west, lon);
      east = Math.max(east, lon);
      south = Math.min(south, lat);
      north = Math.max(north, lat);
    } else if (Array.isArray(coordinates)) {
      coordinates.forEach(visit);
    }
  };
  visit(geometry?.coordinates);
  return Number.isFinite(west) ? [round5((west + east) / 2), round5((south + north) / 2)] : null;
}

/**
 * OpenStreetMap's id for a feature written by `osmium export
 * --add-unique-id=type_id`: "n123" and "w45" as they are. An area is "a"
 * and twice a way's id, or twice a relation's id plus one.
 */
export function osmId(featureId) {
  const m = /^([nwra])(\d+)$/.exec(String(featureId ?? ''));
  if (!m) return '';
  const number = Number(m[2]);
  if (m[1] !== 'a') return `${m[1]}${number}`;
  return number % 2 === 0 ? `w${number / 2}` : `r${(number - 1) / 2}`;
}

// "道の駅 ちちぶ", "道の駅ちちぶ" and "道の駅「ちちぶ」" name the same place.
const nameKey = (name) => name.normalize('NFKC').replace(/[\s:・「」『』()]/g, '');

/** Roughly how far apart two [lon, lat] points are, in metres. Good enough at these distances. */
const metres = (a, b) => Math.hypot((a[0] - b[0]) * Math.cos((a[1] * Math.PI) / 180), a[1] - b[1]) * 111195;

const cleanName = (tags) => String(tags.name ?? tags['name:ja'] ?? tags['name:en'] ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);

/**
 * Build the data file from GeoJSON features with OpenStreetMap tags as their
 * properties.
 *
 * @param {Iterable<object>} features
 * @param {{generated?: string, osm?: string|null}} [dates]
 * @returns {{file: object, counts: Record<string, number>}} the file, and how many of each badge it holds
 */
export function shopsFile(features, { generated = new Date().toISOString(), osm = null } = {}) {
  const categories = SHOP_CATEGORIES.map((category) => category.id);
  const brands = SHOP_BRANDS.map((brand) => brand.id);
  const counts = {};
  const seen = new Set();
  // A michi-no-eki is often mapped twice or more: as a point, as its grounds,
  // as its car park, each spelled a little differently. For a kind with
  // `merge`, two close together, or with the same name nearby, are taken as
  // one. The same name far apart is two places (there is a 道の駅なんごう in
  // Aomori and another in Miyazaki).
  const merged = [];
  const places = [];

  for (const feature of features) {
    const tags = feature?.properties ?? {};
    const category = shopCategory(tags);
    if (!category) continue;
    // Closed for good, or not open yet.
    if (Object.keys(tags).some((key) => /^(disused|abandoned|demolished|removed|razed|was|proposed|construction):/.test(key))) continue;
    const centre = centreOf(feature.geometry);
    if (!centre) continue;
    const id = osmId(feature.id);
    if (id && seen.has(id)) continue;
    seen.add(id);

    const name = cleanName(tags);
    if (category.merge) {
      const key = nameKey(name);
      const near = (other) =>
        other.category === category.id && metres(other.centre, centre) < (key && other.key === key ? category.merge.sameName : category.merge.within);
      if (merged.some(near)) continue;
      merged.push({ category: category.id, key, centre });
    }
    const brand = category.brands ? shopBrand(tags) : null;
    const hours = typeof tags.opening_hours === 'string' ? tags.opening_hours.trim().slice(0, 80) : '';
    places.push([centre[0], centre[1], categories.indexOf(category.id), brand ? brands.indexOf(brand.id) : -1, name, id, hours]);
    const badge = brand ? brand.id : category.id;
    counts[badge] = (counts[badge] ?? 0) + 1;
  }

  // In a fixed order, so two builds of the same data give the same file.
  places.sort((a, b) => a[2] - b[2] || a[0] - b[0] || a[1] - b[1] || String(a[5]).localeCompare(String(b[5])));
  return { file: { format: SHOPS_FORMAT, generated, osm, categories, brands, places }, counts };
}
