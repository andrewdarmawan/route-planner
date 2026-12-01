// Copies the browser builds of MapLibre GL JS and PMTiles from node_modules
// into the extension, so the extension folder can be loaded in Firefox
// without a build step.
import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const modules = join(root, 'node_modules');
const vendor = join(root, 'extension', 'vendor');

// [package, file in the package, folder under extension/vendor, file name]
const files = [
  ['maplibre-gl', 'dist/maplibre-gl.mjs', 'maplibre', 'maplibre-gl.mjs'],
  ['maplibre-gl', 'dist/maplibre-gl-worker.mjs', 'maplibre', 'maplibre-gl-worker.mjs'],
  ['maplibre-gl', 'dist/maplibre-gl.css', 'maplibre', 'maplibre-gl.css'],
  ['maplibre-gl', 'LICENSE.txt', 'maplibre', 'LICENSE.txt'],
  // The single-file build, which defines a global `pmtiles` and includes the
  // part of fflate it uses. The package ships no licence file of its own, so
  // extension/vendor/pmtiles/LICENSE.txt is kept by hand.
  ['pmtiles', 'dist/pmtiles.js', 'pmtiles', 'pmtiles.js'],
  ['fflate', 'LICENSE', 'pmtiles', 'LICENSE-fflate.txt'],
];

for (const [pkg, src, folder, dest] of files) {
  await mkdir(join(vendor, folder), { recursive: true });
  await copyFile(join(modules, pkg, src), join(vendor, folder, dest));
  console.log(`vendored ${folder}/${dest}`);
}
