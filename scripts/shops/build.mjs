// Builds the shops data file from an OpenStreetMap extract.
//
//   node scripts/shops/build.mjs filters
//       prints the arguments for `osmium tags-filter`
//   node scripts/shops/build.mjs convert <places.geojsonseq> <shops-japan.json> [--osm <time>] [--min <badge>=<count> …]
//       reads what `osmium export -f geojsonseq --add-unique-id=type_id`
//       wrote and writes the data file. With --min, it fails rather than
//       write a file that has fewer of something than expected, so a broken
//       extract cannot replace a good file.
//
// .github/workflows/shops-data.yml runs both once a month. To run it by
// hand, with osmium-tool installed:
//
//   curl -fLO https://download.openstreetmap.fr/extracts/asia/japan-latest.osm.pbf
//   osmium tags-filter japan-latest.osm.pbf $(node scripts/shops/build.mjs filters) -o places.osm.pbf
//   osmium export places.osm.pbf -f geojsonseq --add-unique-id=type_id -o places.geojsonseq
//   node scripts/shops/build.mjs convert places.geojsonseq shops-japan.json

import { createReadStream } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';

import { osmiumFilters, shopsFile } from './convert.mjs';

const [command, ...args] = process.argv.slice(2);

if (command === 'filters') {
  console.log(osmiumFilters().join(' '));
} else if (command === 'convert') {
  const [input, output, ...options] = args;
  if (!input || !output) throw new Error('Usage: build.mjs convert <places.geojsonseq> <shops-japan.json>');
  let osm = null;
  const minimums = [];
  for (let i = 0; i < options.length; i += 2) {
    if (options[i] === '--osm') osm = options[i + 1] || null;
    else if (options[i] === '--min') minimums.push(options[i + 1].split('='));
    else throw new Error(`Unknown option ${options[i]}`);
  }

  // One feature a line. Lines may start with the "record separator" character.
  const features = [];
  for await (const line of createInterface({ input: createReadStream(input, 'utf8') })) {
    const text = line.replace(/^\u001e/, '').trim();
    if (text) features.push(JSON.parse(text));
  }
  const { file, counts, merged } = shopsFile(features, { osm });

  console.log(`${features.length} objects read, ${file.places.length} places kept`);
  for (const [kind, count] of Object.entries(merged)) console.log(`  ${String(count).padStart(6)}  ${kind} mapped more than once, kept once`);
  for (const [badge, count] of Object.entries(counts).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(count).padStart(6)}  ${badge}`);
  }
  for (const [badge, least] of minimums) {
    if ((counts[badge] ?? 0) < Number(least)) {
      throw new Error(`Only ${counts[badge] ?? 0} of "${badge}", expected at least ${least}. Nothing written.`);
    }
  }
  const json = JSON.stringify(file);
  await writeFile(output, json);
  console.log(`wrote ${output} (${(Buffer.byteLength(json) / 1e6).toFixed(2)} MB)`);
} else {
  throw new Error('Usage: build.mjs filters | convert <in> <out>');
}
