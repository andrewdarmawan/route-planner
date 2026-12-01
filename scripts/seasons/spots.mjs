// Turns OpenStreetMap objects into the spots file of the seasons layer. The
// layout of the file, and which objects count as what, is described in
// extension/viewer/seasons.js.
//
// A single cherry tree on a street corner is not somewhere to ride to, so
// trees and rows of trees are counted in squares of about 250 m and a
// square becomes a spot once it holds a handful. Trees with a name of their
// own, and parks and sights named for their trees, are kept one by one.

import { SEASON_KINDS, SEASONS_FORMAT, SPOT_SOURCES, seasonSpot, spotName } from '../../extension/viewer/seasons.js';
import { centreOf, osmId } from '../shops/convert.mjs';

/** The side of a counting square, in metres. */
export const CELL_METRES = 250;
/** A square is a spot from this many trees. */
export const FEWEST_TREES = 5;
/** A row of trees is counted as one tree for every so many metres. */
export const ROW_SPACING_METRES = 10;
/** Two places of one name this close are one place mapped twice. */
const SAME_PLACE_METRES = 500;

const METRES_A_DEGREE = 111195;
const CELL_DEGREES = CELL_METRES / METRES_A_DEGREE;

const round5 = (value) => Math.round(value * 1e5) / 1e5;
const metres = (a, b) => Math.hypot((a[0] - b[0]) * Math.cos((a[1] * Math.PI) / 180), a[1] - b[1]) * METRES_A_DEGREE;
const nameKey = (name) => name.normalize('NFKC').replace(/[\s:・「」『』()]/g, '');

/** The square a point falls in. Squares are narrower in degrees of longitude further north. */
function cellOf(lon, lat) {
  const row = Math.floor(lat / CELL_DEGREES);
  const width = CELL_DEGREES / Math.cos(((row + 0.5) * CELL_DEGREES * Math.PI) / 180);
  return `${row}:${Math.floor(lon / width)}`;
}

/** Points along a line, one every `spacing` metres, starting half a step in. At least one. */
export function pointsAlong(line, spacing = ROW_SPACING_METRES) {
  const points = [];
  let next = spacing / 2;
  let walked = 0;
  for (let i = 1; i < line.length; i++) {
    const from = line[i - 1];
    const to = line[i];
    const length = metres(from, to);
    while (length > 0 && next <= walked + length) {
      const part = (next - walked) / length;
      points.push([from[0] + (to[0] - from[0]) * part, from[1] + (to[1] - from[1]) * part]);
      next += spacing;
    }
    walked += length;
  }
  if (points.length === 0 && line.length > 0) points.push(line[0]);
  return points;
}

/** Every line of a geometry, as lists of [lon, lat]. */
function linesOf(geometry) {
  if (geometry?.type === 'LineString') return [geometry.coordinates];
  if (geometry?.type === 'MultiLineString') return geometry.coordinates;
  // A row mapped as a closed ring comes out as an area; its outline is the row.
  if (geometry?.type === 'Polygon') return geometry.coordinates.slice(0, 1);
  if (geometry?.type === 'MultiPolygon') return geometry.coordinates.map((polygon) => polygon[0]);
  return [];
}

const GONE = /^(disused|abandoned|demolished|removed|razed|was|proposed|construction):/;

/**
 * Collects features one at a time, so the whole extract never has to be held
 * in memory, and gives the spots at the end.
 */
export function spotsBuilder() {
  const kinds = SEASON_KINDS.map((kind) => kind.id);
  const cells = new Map();
  const single = [];
  const seen = new Set();
  let read = 0;

  const count = (kind, lon, lat) => {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
    const key = `${kind}:${cellOf(lon, lat)}`;
    const cell = cells.get(key) ?? { kind, trees: 0, lon: 0, lat: 0 };
    cell.trees += 1;
    cell.lon += lon;
    cell.lat += lat;
    cells.set(key, cell);
  };

  return {
    /** Take one GeoJSON feature with OpenStreetMap tags as its properties. */
    add(feature) {
      read += 1;
      const tags = feature?.properties ?? {};
      const spot = seasonSpot(tags);
      if (!spot) return;
      // Cut down, or not planted yet.
      if (Object.keys(tags).some((key) => GONE.test(key))) return;
      const id = osmId(feature.id);
      if (id) {
        if (seen.has(id)) return;
        seen.add(id);
      }
      if (spot.source === 'trees') {
        if (feature.geometry?.type === 'Point') {
          count(spot.kind, ...feature.geometry.coordinates);
        } else {
          for (const line of linesOf(feature.geometry)) {
            for (const [lon, lat] of pointsAlong(line)) count(spot.kind, lon, lat);
          }
        }
        return;
      }
      const centre = centreOf(feature.geometry);
      if (!centre) return;
      single.push({ kind: spot.kind, source: spot.source, centre, name: spotName(tags), id });
    },

    /**
     * @param {{generated?: string, osm?: string|null}} [dates]
     * @returns {{file: object, counts: Record<string, number>, read: number}}
     *     the file, with every height still unknown, and how many spots of
     *     each kind and source it holds
     */
    finish({ generated = new Date().toISOString(), osm = null } = {}) {
      const spots = [];
      const counts = {};
      const tally = (kind, source) => {
        counts[`${kind} ${source}`] = (counts[`${kind} ${source}`] ?? 0) + 1;
        counts[kind] = (counts[kind] ?? 0) + 1;
      };
      for (const cell of cells.values()) {
        if (cell.trees < FEWEST_TREES) continue;
        spots.push([round5(cell.lon / cell.trees), round5(cell.lat / cell.trees), kinds.indexOf(cell.kind), null, SPOT_SOURCES.indexOf('trees'), cell.trees, '', '']);
        tally(cell.kind, 'trees');
      }
      // A park is often mapped as a point and again as its grounds.
      const kept = [];
      for (const one of single) {
        const key = nameKey(one.name);
        const twice = kept.some((other) => other.kind === one.kind && other.key === key && key !== '' && metres(other.centre, one.centre) < SAME_PLACE_METRES);
        if (twice) continue;
        kept.push({ ...one, key });
        spots.push([one.centre[0], one.centre[1], kinds.indexOf(one.kind), null, SPOT_SOURCES.indexOf(one.source), one.source === 'tree' ? 1 : 0, one.name, one.id]);
        tally(one.kind, one.source);
      }
      // In a fixed order, so two builds of the same data give the same file.
      spots.sort((a, b) => a[2] - b[2] || a[4] - b[4] || a[0] - b[0] || a[1] - b[1] || String(a[7]).localeCompare(String(b[7])));
      return { file: { format: SEASONS_FORMAT, generated, osm, kinds, spots }, counts, read };
    },
  };
}

/** Build the spots file from a list of features. For small inputs and tests. */
export function spotsFile(features, dates) {
  const builder = spotsBuilder();
  for (const feature of features) builder.add(feature);
  return builder.finish(dates);
}
