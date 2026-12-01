// Copies the MapLibre GL JS build from node_modules into the extension, so the
// extension folder can be loaded in Firefox without a build step.
import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const from = join(root, 'node_modules', 'maplibre-gl');
const to = join(root, 'extension', 'vendor', 'maplibre');

const files = [
  ['dist/maplibre-gl.mjs', 'maplibre-gl.mjs'],
  ['dist/maplibre-gl-worker.mjs', 'maplibre-gl-worker.mjs'],
  ['dist/maplibre-gl.css', 'maplibre-gl.css'],
  ['LICENSE.txt', 'LICENSE.txt'],
];

await mkdir(to, { recursive: true });
for (const [src, dest] of files) {
  await copyFile(join(from, src), join(to, dest));
  console.log(`vendored ${dest}`);
}
