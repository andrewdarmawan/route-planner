// Reads tenki.jp's autumn colour reports for the prefecture in the middle of
// the map, a page at a time, and remembers what it read. What the pages say
// and which pages there are is in autumn-reports.js; this file does the
// asking, the waiting and the remembering.
//
// Everything is asked for through `fetchText`, which the caller gives: the
// viewer asks the sites itself, a page on Strava asks through the background
// script. Everything remembered goes through `store`, which is the
// extension's own storage on this computer.

import {
  GEOCODER_URL,
  REPORT_PREFECTURES,
  REPORTS_SITE,
  REVERSE_GEOCODER_URL,
  cellOf,
  cellPoints,
  geocodeQuery,
  geocodeUrl,
  issuedTime,
  listingUrl,
  readAddress,
  readGeocode,
  readListing,
  readMapSpots,
  readPrefecture,
  reverseGeocodeUrl,
  spotUrl,
} from './autumn-reports.js';

/** The storage key everything read is kept under. */
export const REPORTS_STORE_KEY = 'autumnReports';
/** The layout of what is kept. Bumped when it changes, which forgets the old. */
const STORE_FORMAT = 1;

/** A prefecture's reports are read again after this long. tenki.jp gives new ones out once a day. */
export const LISTING_FRESH_MS = 3 * 3600000;
/** A place whose address could not be found is tried again after this long. */
const RETRY_PLACE_MS = 7 * 24 * 3600000;
/** A square found to be all sea is asked about again after this long. */
const RETRY_SEA_MS = 7 * 24 * 3600000;
/** The pause between two pages asked of tenki.jp, so the reading is no faster than a person clicking through. */
export const PAGE_PAUSE_MS = 1000;

const DEFAULT_URLS = { reports: REPORTS_SITE, geocoder: GEOCODER_URL, reverseGeocoder: REVERSE_GEOCODER_URL };

/**
 * @param {object} options
 * @param {(url: string) => Promise<string>} options.fetchText asks for a page; throws when it cannot be had,
 *     with the answer's HTTP status as the error's `status` where there was an answer
 * @param {{get: () => Promise<object|null|undefined>, set: (value: object) => Promise<void>}} options.store
 * @param {{reports?: string, geocoder?: string, reverseGeocoder?: string}} [options.urls] stand-ins, for the tests
 * @param {() => number} [options.now]
 * @param {(ms: number) => Promise<void>} [options.pause]
 */
export function createAutumnReports({ fetchText, store, urls = {}, now = Date.now, pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const at = { ...DEFAULT_URLS, ...Object.fromEntries(Object.entries(urls).filter(([, value]) => typeof value === 'string' && value)) };
  /** What is remembered: {format, cells: {cell: code}, prefectures: {code: {read, issued, spots}}, places: {id: {lon, lat, address} | {failed}}}. */
  let kept = null;
  /** One reading at a time, whoever asks. */
  let busy = Promise.resolve();
  let lastPage = 0;

  async function remembered() {
    if (kept) return kept;
    let value = null;
    try {
      value = await store.get();
    } catch {
      // Without storage, what is read lasts as long as the page does.
    }
    kept = value && value.format === STORE_FORMAT ? value : { format: STORE_FORMAT, cells: {}, prefectures: {}, places: {} };
    kept.cells ??= {};
    kept.prefectures ??= {};
    kept.places ??= {};
    return kept;
  }
  /**
   * Keep what is known. The viewer and a page on Strava may both be reading,
   * each with its own copy, so what the other has kept since is taken in
   * first: a place found once is not asked for again.
   */
  const remember = async () => {
    try {
      const other = await store.get();
      if (other && other.format === STORE_FORMAT) {
        kept.cells = { ...(other.cells ?? {}), ...kept.cells };
        for (const [code, theirs] of Object.entries(other.prefectures ?? {})) {
          const mine = kept.prefectures[code];
          if (!mine || theirs.read > mine.read) kept.prefectures[code] = theirs;
        }
        for (const [id, theirs] of Object.entries(other.places ?? {})) {
          const mine = kept.places[id];
          if (!mine || (!Number.isFinite(mine.lon) && Number.isFinite(theirs.lon))) kept.places[id] = theirs;
        }
      }
      await store.set(kept);
    } catch {
      // As above.
    }
  };

  /** A page of tenki.jp's, never sooner than the pause after the last. */
  async function page(url) {
    const wait = lastPage + PAGE_PAUSE_MS - now();
    if (wait > 0) await pause(wait);
    lastPage = now();
    return fetchText(url);
  }

  /**
   * The prefecture a place is in, as its national number, or null (the sea, or abroad).
   * Asked for the middle of the place's square, and where that is at sea
   * (宮島, 寒霞渓 and other places by the coast), near the square's corners,
   * nearest first. A prefecture is remembered for good; the sea for a week.
   */
  async function prefectureAt(lon, lat) {
    const memory = await remembered();
    const cell = cellOf(lon, lat);
    const known = memory.cells[cell];
    if (typeof known === 'string') return known;
    if (Number.isFinite(known?.sea) && now() - known.sea < RETRY_SEA_MS) return null;
    let code = null;
    for (const [pointLon, pointLat] of cellPoints(lon, lat)) {
      code = readPrefecture(JSON.parse(await fetchText(reverseGeocodeUrl(at.reverseGeocoder, pointLon, pointLat))));
      if (code) break;
    }
    memory.cells[cell] = code ?? { sea: now() };
    await remember();
    return code;
  }

  /** What is known of a prefecture's places now, each with its position if that has been found. */
  function snapshot(code, extra = {}) {
    const prefecture = REPORT_PREFECTURES.get(code);
    const read = kept.prefectures[code];
    const spots = (read?.spots ?? []).map((spot) => {
      const place = kept.places[spot.id];
      return place && Number.isFinite(place.lon) ? { ...spot, lon: place.lon, lat: place.lat } : { ...spot };
    });
    return {
      code,
      name: prefecture.name,
      site: at.reports,
      read: read?.read ?? null,
      issued: read?.issued ?? null,
      spots,
      placed: spots.filter((spot) => Number.isFinite(spot.lon)).length,
      done: false,
      ...extra,
    };
  }

  async function readListings(code) {
    const prefecture = REPORT_PREFECTURES.get(code);
    const spots = new Map();
    /** Each place on the map of a listing's first page, where tenki.jp itself puts it. */
    const mapped = new Map();
    let issued = null;
    for (const [region, number, expected] of prefecture.pages) {
      let pages = 1;
      for (let n = 1; n <= pages; n++) {
        const html = await page(listingUrl(at.reports, region, number, n));
        const listing = readListing(html, { region, prefecture: number });
        // A page that does not name the prefecture is not the page meant: the numbering has changed.
        if (!listing.title.includes(expected) && !listing.title.includes(prefecture.name)) throw new Error(`The page for ${prefecture.name} names another place`);
        if (n === 1) {
          pages = listing.pages;
          for (const spot of readMapSpots(html, region, number)) mapped.set(spot.id, spot);
        }
        issued ??= Number.isFinite(listing.issued?.time) ? listing.issued.time : issuedTime(listing.issued, now());
        for (const spot of listing.spots) {
          // The same place in a ranking on one page and in the list on another: keep the list's, which says more.
          const earlier = spots.get(spot.id);
          if (!earlier || (!earlier.usual && spot.usual)) spots.set(spot.id, spot);
        }
      }
    }
    // The map gives each place's name and state as tenki.jp has them, and its
    // position: a place found there needs no page of its own and no address search.
    for (const [id, onMap] of mapped) {
      const listed = spots.get(id);
      spots.set(id, { id, path: onMap.path, name: onMap.name, status: onMap.status, city: listed?.city ?? '', usual: listed?.usual ?? '' });
      kept.places[id] = { lon: onMap.lon, lat: onMap.lat };
    }
    kept.prefectures[code] = { read: now(), issued, spots: [...spots.values()] };
    await remember();
  }

  /**
   * Find where one place is that is not on the listing's map: its page for
   * the address, then the address search. Only an answer counts against the
   * place (no page, no address, no match), and is tried again a week later.
   * No answer at all (the network, a busy server) stops the reading, and the
   * place is asked about again at the next.
   */
  async function place(code, spot) {
    const prefecture = REPORT_PREFECTURES.get(code);
    let found = null;
    let address = '';
    try {
      address = readAddress(await page(spotUrl(at.reports, spot.path)));
    } catch (error) {
      if (error?.status !== 404 && error?.status !== 410) throw error;
      console.warn(`tenki.jp has no page for ${spot.name}`, error);
    }
    if (address) found = readGeocode(JSON.parse(await fetchText(geocodeUrl(at.geocoder, geocodeQuery(prefecture.name, address)))));
    kept.places[spot.id] = found ? { lon: found[0], lat: found[1], address } : { failed: now() };
    await remember();
  }

  /**
   * Read the reports for the prefecture a place on the map is in.
   *
   * @param {{lon: number, lat: number}} where the middle of the map
   * @param {object} [options]
   * @param {(state: object) => void} [options.onUpdate] called as places are found, with what is known so far
   * @param {() => boolean} [options.cancelled] asked between pages; true stops the reading
   * @returns {Promise<object|null>} what is known at the end: {code, name, site, read, issued, spots, placed, done},
   *     or null where there is no prefecture, or none with reports
   */
  function load(where, { onUpdate = () => {}, cancelled = () => false } = {}) {
    const run = async () => {
      if (cancelled()) return null;
      await remembered();
      const code = await prefectureAt(where.lon, where.lat);
      if (!code || !REPORT_PREFECTURES.has(code)) return null;
      const read = kept.prefectures[code];
      if (read) onUpdate(snapshot(code));
      if (!read || now() - read.read > LISTING_FRESH_MS) {
        if (cancelled()) return snapshot(code);
        await readListings(code);
        onUpdate(snapshot(code));
      }
      for (const spot of kept.prefectures[code].spots) {
        const known = kept.places[spot.id];
        if (known && (Number.isFinite(known.lon) || now() - known.failed < RETRY_PLACE_MS)) continue;
        if (cancelled()) return snapshot(code);
        await place(code, spot);
        onUpdate(snapshot(code));
      }
      return snapshot(code, { done: true });
    };
    const result = busy.then(run, run);
    busy = result.catch(() => {});
    return result;
  }

  return { load, prefectureAt };
}
