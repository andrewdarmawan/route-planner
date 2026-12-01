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

const METRES_A_DEGREE = 111195;

/** Roughly how far apart two [lon, lat] points are, in metres. Good enough at these distances. */
const metres = (a, b) => Math.hypot((a[0] - b[0]) * Math.cos((a[1] * Math.PI) / 180), a[1] - b[1]) * METRES_A_DEGREE;

const cleanName = (tags) => String(tags.name ?? tags['name:ja'] ?? tags['name:en'] ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);

/**
 * Places kept so far, findable by where they are: squares a little wider
 * than `reach` metres, so everything within reach of a point is in its
 * square or one of the eight around it. Japan has 50,000 stores; comparing
 * each with every other would take minutes.
 */
function placesNear(reach) {
  const step = (reach * 1.02) / METRES_A_DEGREE;
  const squares = new Map();
  const rowOf = (lat) => Math.floor(lat / step);
  const columnOf = (row, lon) => Math.floor(lon / (step / Math.cos(((row + 0.5) * step * Math.PI) / 180)));
  return {
    add(place) {
      const row = rowOf(place.centre[1]);
      const key = `${row}:${columnOf(row, place.centre[0])}`;
      if (!squares.has(key)) squares.set(key, []);
      squares.get(key).push(place);
    },
    /** The first place near a point that the test accepts, or undefined. */
    find(centre, test) {
      const row = rowOf(centre[1]);
      for (let r = row - 1; r <= row + 1; r++) {
        const column = columnOf(r, centre[0]);
        for (let c = column - 1; c <= column + 1; c++) {
          const found = squares.get(`${r}:${c}`)?.find(test);
          if (found) return found;
        }
      }
      return undefined;
    },
  };
}

/**
 * Build the data file from GeoJSON features with OpenStreetMap tags as their
 * properties.
 *
 * @param {Iterable<object>} features
 * @param {{generated?: string, osm?: string|null}} [dates]
 * @returns {{file: object, counts: Record<string, number>, merged: Record<string, number>}}
 *     the file, how many of each badge it holds, and how many objects of
 *     each kind were taken for a place already there
 */
export function shopsFile(features, { generated = new Date().toISOString(), osm = null } = {}) {
  const categories = SHOP_CATEGORIES.map((category) => category.id);
  const brands = SHOP_BRANDS.map((brand) => brand.id);
  const seen = new Set();
  const merged = {};
  const kept = [];
  // A place is often mapped more than once: a michi-no-eki as a point, as
  // its grounds and as its car park, each spelled a little differently; a
  // store as a point and as its building. For a kind with `merge`, such
  // objects are taken as one place, and the one that says most is kept. The
  // same name far apart is two places (there is a 道の駅なんごう in Aomori
  // and another in Miyazaki).
  const near = new Map(
    SHOP_CATEGORIES.filter((category) => category.merge).map((category) => [
      category.id,
      placesNear(Math.max(category.merge.within ?? 0, category.merge.sameName ?? 0, category.merge.sameBrand ?? 0)),
    ]),
  );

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

    const brand = category.brands ? shopBrand(tags) : null;
    const name = category.tidyName ? category.tidyName(cleanName(tags)) : cleanName(tags);
    const hours = typeof tags.opening_hours === 'string' ? tags.opening_hours.trim().slice(0, 80) : '';
    const place = {
      category,
      brand,
      centre,
      name,
      key: nameKey(name),
      id,
      hours,
      // Lower is better: the kind of object first, then one with opening
      // hours, then the name that says more ("ファミリーマート 秩父店" over "ファミリーマート").
      order: [category.prefer ? category.prefer(tags) : 0, hours ? 0 : 1, -nameKey(name).length],
    };

    const places = near.get(category.id);
    if (places) {
      const { within = 0, sameName = 0, sameBrand = 0 } = category.merge;
      const same = places.find(centre, (other) => {
        const distance = metres(other.centre, centre);
        if (distance < within) return true;
        if (place.key && other.key === place.key && distance < sameName) return true;
        // The same chain or, for stores of no chain, the same name.
        return distance < sameBrand && (brand ? other.brand === brand : !other.brand && place.key !== '' && other.key === place.key);
      });
      if (same) {
        merged[category.id] = (merged[category.id] ?? 0) + 1;
        const better = place.order.findIndex((value, i) => value !== same.order[i]);
        if (better >= 0 && place.order[better] < same.order[better]) {
          // It takes the other's part, but not its position among the
          // squares, so places near the first one mapped still find it.
          Object.assign(same, { brand, name, key: place.key, id, hours, order: place.order, shown: centre });
        }
        continue;
      }
      places.add(place);
    }
    kept.push(place);
  }

  const counts = {};
  const rows = kept.map((place) => {
    const badge = place.brand ? place.brand.id : place.category.id;
    counts[badge] = (counts[badge] ?? 0) + 1;
    const [lon, lat] = place.shown ?? place.centre;
    return [lon, lat, categories.indexOf(place.category.id), place.brand ? brands.indexOf(place.brand.id) : -1, place.name, place.id, place.hours];
  });
  // In a fixed order, so two builds of the same data give the same file.
  rows.sort((a, b) => a[2] - b[2] || a[0] - b[0] || a[1] - b[1] || String(a[5]).localeCompare(String(b[5])));
  return { file: { format: SHOPS_FORMAT, generated, osm, categories, brands, places: rows }, counts, merged };
}
