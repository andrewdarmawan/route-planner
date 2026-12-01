// Reads the Japan Meteorological Agency's pages of this season's cherry
// blossom and autumn leaves (生物季節観測の情報) into the dates file of the
// seasons layer. The layout of that file is described in
// extension/viewer/seasons.js.
//
// The pages: https://www.data.jma.go.jp/sakura/data/index.html
// Their terms allow reuse with the source named (出典：気象庁ホームページ).
//
// Cherry blossom (one page for the first flowers, one for full bloom): a
// table for each region, a row for each city:
//   地点名 | 観測日 | 平年差(日) | 平年日 | 昨年差(日) | 昨年日 | 観測しているさくらの種類
// The page is for one year. A date in December belongs to the December
// before it. An empty 観測日 means it has not happened yet.
//
// Autumn leaves (maple turning, maple falling, ginkgo turning, ginkgo
// falling): one table with two years side by side:
//   地点名 | 観測日 | 平年差 | 昨年差 | 観測日 | 平年差 | 昨年差 | 代替種目
// These pages give no usual date, only how many days from it each
// observation was, so the usual date is the observation less that
// difference. "-" stands for not observed and "///" for no value.

import { SEASON_STATIONS, SEASONS_FORMAT } from '../../extension/viewer/seasons.js';

export const JMA_PAGES = {
  sakura: ['https://www.data.jma.go.jp/sakura/data/sakura_kaika.html', 'https://www.data.jma.go.jp/sakura/data/sakura_mankai.html'],
  ginkgo: ['https://www.data.jma.go.jp/sakura/data/phn_012.html', 'https://www.data.jma.go.jp/sakura/data/phn_013.html'],
  maple: ['https://www.data.jma.go.jp/sakura/data/phn_014.html', 'https://www.data.jma.go.jp/sakura/data/phn_015.html'],
};

const DAY_MS = 86400000;

/** A page's bytes as text, in the character set the page or the server names. */
export function decodePage(bytes, contentType = '') {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 2048));
  const named = /charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] ?? /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(named).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', minus: '-', plusmn: '±' };

/** The text of a piece of HTML: tags out, entities read, wide digits and signs made plain. */
export function plainText(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&(\w+);/g, (whole, name) => ENTITIES[name] ?? whole)
    .normalize('NFKC')
    .replace(/[\u2212\u2010-\u2015]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every row of every table in a page, as the texts of its cells. */
export function tableRows(html) {
  const rows = [];
  for (const row of html.match(/<tr\b[\s\S]*?(?=<tr\b|<\/table|$)/gi) ?? []) {
    const cells = [...row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)(?=<t[dh]\b|<\/tr|$)/gi)].map((cell) => plainText(cell[1]));
    if (cells.length) rows.push(cells);
  }
  return rows;
}

const stationOf = (cell) => {
  const name = (cell ?? '').replace(/\s/g, '');
  return Object.hasOwn(SEASON_STATIONS, name) ? name : null;
};

/** "3月24日" or "2月 4日" as [month, day], or null. */
export function monthDay(text) {
  const m = /(\d{1,2})\s*月\s*(\d{1,2})\s*日/.exec(text ?? '');
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  const back = new Date(Date.UTC(2024, month - 1, day));
  return back.getUTCMonth() === month - 1 && back.getUTCDate() === day ? [month, day] : null;
}

const two = (number) => String(number).padStart(2, '0');
const usualText = ([month, day]) => `${two(month)}-${two(day)}`;
const isoText = (year, [month, day]) => `${year}-${two(month)}-${two(day)}`;

/**
 * Read one of the two cherry blossom pages.
 * @returns {{year: number, stations: Record<string, {usual: string|null, seen: string|null, species: string}>}}
 * @throws when the page does not say which year it is for
 */
export function parseSakura(html) {
  const year = Number(/(\d{4})\s*年\s*のさくら/.exec(plainText(html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')))?.[1]);
  if (!Number.isInteger(year)) throw new Error('The cherry blossom page does not say which year it is for');
  // Where the columns are, from the headings, in case one is ever added.
  let columns = { seen: 1, usual: 3, species: 6 };
  const stations = {};
  for (const cells of tableRows(html)) {
    if (cells[0]?.includes('地点名')) {
      const find = (word, otherwise) => {
        const index = cells.findIndex((cell) => cell.includes(word));
        return index > 0 ? index : otherwise;
      };
      columns = { seen: find('観測日', 1), usual: find('平年日', 3), species: find('種類', 6) };
      continue;
    }
    const name = stationOf(cells[0]);
    if (!name || stations[name]) continue;
    const usual = monthDay(cells[columns.usual]);
    const seen = monthDay(cells[columns.seen]);
    stations[name] = {
      usual: usual ? usualText(usual) : null,
      // "観測日が12月の場合は、前年の12月に観測したことを表します"
      seen: seen ? isoText(seen[0] === 12 ? year - 1 : year, seen) : null,
      species: /[ぁ-んァ-ヶ一-龠]/.test(cells[columns.species] ?? '') ? cells[columns.species] : '',
    };
  }
  return { year, stations };
}

/**
 * Read one of the four autumn pages.
 * @returns {{years: [number, number], stations: Record<string, Array<{seen: string|null, usual: string|null}>>}}
 *     for each station, the earlier and the later of the page's two years
 * @throws when the page does not say which years it is for
 */
export function parseAutumn(html) {
  const text = plainText(html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ''));
  const m = /(\d{4})\s*年\s*[-~〜]\s*(\d{4})\s*年/.exec(text);
  if (!m) throw new Error('The autumn page does not say which years it is for');
  const years = [Number(m[1]), Number(m[2])];
  const stations = {};
  for (const cells of tableRows(html)) {
    const name = stationOf(cells[0]);
    if (!name || stations[name] || cells.length < 7) continue;
    stations[name] = years.map((year, index) => {
      const date = monthDay(cells[1 + index * 3]);
      if (!date) return { seen: null, usual: null };
      // Leaves may fall in the January after: still that autumn's.
      const seenYear = date[0] <= 4 ? year + 1 : year;
      const seen = Date.UTC(seenYear, date[0] - 1, date[1]);
      const difference = /^[+-]?\d{1,3}$/.test(cells[2 + index * 3] ?? '') ? Number(cells[2 + index * 3]) : null;
      const usual = difference === null ? null : new Date(seen - difference * DAY_MS);
      return {
        seen: isoText(seenYear, date),
        usual: usual ? usualText([usual.getUTCMonth() + 1, usual.getUTCDate()]) : null,
      };
    });
  }
  return { years, stations };
}

/**
 * Put the six pages together.
 *
 * @param {{sakura: [string, string], ginkgo: [string, string], maple: [string, string]}} pages
 *     the HTML of each kind's two pages, first event then second
 * @param {{generated?: string}} [options]
 * @returns {{file: object, counts: Record<string, number>, notes: string[]}}
 *     the file, how many stations of each kind have a usual date for the
 *     first event, and anything odd that was noticed
 */
export function datesFile(pages, { generated = new Date().toISOString() } = {}) {
  const kinds = {};
  const counts = {};
  const notes = [];

  {
    const [first, second] = pages.sakura.map(parseSakura);
    if (first.year !== second.year) notes.push(`The two cherry blossom pages are for different years (${first.year}, ${second.year}); full bloom left out.`);
    const stations = {};
    for (const [name, bloom] of Object.entries(first.stations)) {
      const full = first.year === second.year ? second.stations[name] : null;
      stations[name] = {
        // そめいよしの is the usual tree; another species is named.
        group: bloom.species === 'そめいよしの' ? '' : bloom.species,
        first: [bloom.usual, bloom.seen],
        second: [full?.usual ?? null, full?.seen ?? null],
      };
    }
    kinds.sakura = { year: first.year, stations };
  }

  for (const kind of ['ginkgo', 'maple']) {
    const [first, second] = pages[kind].map(parseAutumn);
    // The season to show: the later year once anything has been seen in it.
    const later = Object.values(first.stations).some((years) => years[1].seen !== null);
    const year = first.years[later ? 1 : 0];
    const pick = (page, name) => {
      const years = page.stations[name];
      if (!years) return [null, null];
      const index = page.years.indexOf(year);
      // The usual date is the same whichever year it is worked out from;
      // the later year's is taken where both have one.
      const usuals = years.map((entry) => entry.usual).filter(Boolean);
      if (usuals.length === 2 && usuals[0] !== usuals[1]) {
        const days = Math.abs(Date.parse(`2023-${usuals[0]}`) - Date.parse(`2023-${usuals[1]}`)) / DAY_MS;
        if (days > 1 && days < 363) notes.push(`${kind} ${name}: the two years give different usual dates (${usuals.join(', ')}).`);
      }
      return [usuals.at(-1) ?? null, index >= 0 ? years[index].seen : null];
    };
    const stations = {};
    for (const name of Object.keys(first.stations)) {
      stations[name] = { group: '', first: pick(first, name), second: pick(second, name) };
    }
    kinds[kind] = { year, stations };
  }

  for (const [kind, { stations }] of Object.entries(kinds)) {
    counts[kind] = Object.values(stations).filter((station) => station.first[0] !== null).length;
  }
  return { file: { format: SEASONS_FORMAT, generated, kinds }, counts, notes };
}

/** Download one page. */
export async function fetchPage(url) {
  let last = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 3000 * attempt));
    try {
      const response = await fetch(url, { headers: { 'user-agent': 'gpx-viewer-data-build' }, signal: AbortSignal.timeout(30000) });
      if (!response.ok) throw new Error(`${response.status} for ${url}`);
      return decodePage(new Uint8Array(await response.arrayBuffer()), response.headers.get('content-type') ?? '');
    } catch (error) {
      last = error;
    }
  }
  throw last;
}
