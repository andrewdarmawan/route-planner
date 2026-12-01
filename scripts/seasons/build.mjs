// Builds the two data files of the seasons layer (cherry blossom and autumn
// colour).
//
//   node scripts/seasons/build.mjs filters
//       prints the arguments for `osmium tags-filter`
//
//   node scripts/seasons/build.mjs spots <places.geojsonseq> <seasons-spots-japan.json>
//         [--osm <time>] [--heights-from <an earlier spots file>] [--no-heights] [--min <kind>=<count> …]
//       reads what `osmium export -f geojsonseq --add-unique-id=type_id`
//       wrote, looks up each spot's height, and writes the spots file.
//       Heights already in an earlier file are reused, so only new spots are
//       asked of the elevation tiles.
//
//   node scripts/seasons/build.mjs dates <seasons-dates-japan.json> [--pages <folder>] [--min <kind>=<count> …]
//       reads the weather agency's six pages (from a folder of saved pages
//       named like the agency's, if given) and writes the dates file.
//
// With --min, a command fails rather than write a file with fewer of
// something than expected, so a broken source cannot replace a good file.
//
// .github/workflows/shops-data.yml builds the spots once a month and
// .github/workflows/seasons-dates.yml the dates once a day. By hand, with
// osmium-tool installed:
//
//   curl -fLO https://download.openstreetmap.fr/extracts/asia/japan-latest.osm.pbf
//   osmium tags-filter japan-latest.osm.pbf $(node scripts/seasons/build.mjs filters) -o trees.osm.pbf
//   osmium export trees.osm.pbf -f geojsonseq --add-unique-id=type_id -o trees.geojsonseq
//   node scripts/seasons/build.mjs spots trees.geojsonseq seasons-spots-japan.json
//   node scripts/seasons/build.mjs dates seasons-dates-japan.json

import { createReadStream } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';

import { SEASONS_OSMIUM } from '../../extension/viewer/seasons.js';
import { heightsOf } from './elevation.mjs';
import { JMA_PAGES, datesFile, decodePage, fetchPage, tableRows } from './jma.mjs';
import { spotsBuilder } from './spots.mjs';

const [command, ...args] = process.argv.slice(2);

/** Split the arguments into the plain ones and the options. */
function read(list, flags = []) {
  const plain = [];
  const options = { min: [] };
  for (let i = 0; i < list.length; i++) {
    const arg = list[i];
    if (!arg.startsWith('--')) plain.push(arg);
    else if (flags.includes(arg)) options[arg.slice(2)] = true;
    else if (arg === '--min') options.min.push(list[++i].split('='));
    else options[arg.slice(2)] = list[++i];
  }
  return { plain, options };
}

function checkMinimums(minimums, counts) {
  for (const [name, least] of minimums) {
    if ((counts[name] ?? 0) < Number(least)) {
      throw new Error(`Only ${counts[name] ?? 0} of "${name}", expected at least ${least}. Nothing written.`);
    }
  }
}

async function write(output, file) {
  const json = JSON.stringify(file);
  await writeFile(output, json);
  console.log(`wrote ${output} (${(Buffer.byteLength(json) / 1e6).toFixed(2)} MB)`);
}

if (command === 'filters') {
  console.log(SEASONS_OSMIUM.join(' '));
} else if (command === 'spots') {
  const { plain, options } = read(args, ['--no-heights']);
  const [input, output] = plain;
  if (!input || !output) throw new Error('Usage: build.mjs spots <places.geojsonseq> <seasons-spots-japan.json>');

  // One feature a line. Lines may start with the "record separator" character.
  const builder = spotsBuilder();
  for await (const line of createInterface({ input: createReadStream(input, 'utf8') })) {
    const text = line.replace(/^\u001e/, '').trim();
    if (text) builder.add(JSON.parse(text));
  }
  const { file, counts, read: objects } = builder.finish({ osm: options.osm || null });
  console.log(`${objects} objects read, ${file.spots.length} spots kept`);
  for (const [name, count] of Object.entries(counts).sort()) console.log(`  ${String(count).padStart(6)}  ${name}`);
  checkMinimums(options.min, counts);

  // Heights. First the ones an earlier build already looked up.
  const key = (spot) => `${spot[0]},${spot[1]}`;
  let reused = 0;
  if (options['heights-from']) {
    try {
      const earlier = JSON.parse(await readFile(options['heights-from'], 'utf8'));
      const known = new Map(earlier.spots.filter((spot) => Number.isFinite(spot[3])).map((spot) => [key(spot), spot[3]]));
      for (const spot of file.spots) {
        if (known.has(key(spot))) {
          spot[3] = known.get(key(spot));
          reused += 1;
        }
      }
    } catch (error) {
      console.log(`No heights taken from an earlier file (${error.message}).`);
    }
  }
  const unknown = file.spots.filter((spot) => spot[3] === null);
  if (options['no-heights']) {
    console.log('Heights not looked up.');
  } else if (unknown.length) {
    const { heights, tiles, failed, checked, problem } = await heightsOf(unknown.map((spot) => [spot[0], spot[1]]));
    unknown.forEach((spot, index) => {
      spot[3] = heights[index];
    });
    if (!checked) {
      // Shown as a warning on the run's page. The file is still written: a
      // spot without a height gets the dates of the cities around it as
      // they are.
      console.log(`::warning::The elevation tiles did not read right (${problem}). No heights were added.`);
    } else if (failed > 0) {
      console.log(`::warning::${failed} of ${tiles} elevation tiles could not be read.`);
    }
    console.log(`${tiles} elevation tiles asked for, ${failed} failed`);
  }
  const withHeight = file.spots.filter((spot) => spot[3] !== null).length;
  console.log(`${withHeight} of ${file.spots.length} spots have a height (${reused} from the earlier file)`);
  await write(output, file);
} else if (command === 'dates') {
  const { plain, options } = read(args);
  const [output] = plain;
  if (!output) throw new Error('Usage: build.mjs dates <seasons-dates-japan.json>');
  const page = async (url) => (options.pages ? decodePage(new Uint8Array(await readFile(join(options.pages, basename(url))))) : fetchPage(url));
  const pages = {};
  for (const [kind, urls] of Object.entries(JMA_PAGES)) {
    // One after the other: six small pages, no need to hurry the agency's server.
    pages[kind] = [await page(urls[0]), await page(urls[1])];
  }
  const { file, counts, notes } = datesFile(pages);
  for (const [kind, { year, stations }] of Object.entries(file.kinds)) {
    const all = Object.values(stations);
    const seen = (event) => all.filter((station) => station[event][1] !== null).length;
    console.log(`${kind} ${year}: ${all.length} stations, ${counts[kind]} with a usual date, ${seen('first')} seen so far, ${seen('second')} for the second event`);
    // A few well-known cities, to check against the agency's page by eye.
    for (const name of ['札幌', '東京', '鹿児島']) {
      if (stations[name]) console.log(`  ${name}: ${JSON.stringify(stations[name])}`);
    }
  }
  for (const note of notes) console.log(`note: ${note}`);
  try {
    checkMinimums(options.min, counts);
  } catch (error) {
    // What the pages looked like, to see what changed.
    for (const [kind, urls] of Object.entries(JMA_PAGES)) {
      urls.forEach((url, index) => {
        const rows = tableRows(pages[kind][index]);
        console.log(`${basename(url)}: ${pages[kind][index].length} characters, ${rows.length} table rows`);
        for (const row of rows.slice(0, 5)) console.log(`  ${row.join(' | ').slice(0, 200)}`);
      });
    }
    throw error;
  }
  await write(output, file);
} else {
  throw new Error('Usage: build.mjs filters | spots <in> <out> | dates <out>');
}
