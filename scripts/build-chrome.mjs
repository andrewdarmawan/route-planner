// Builds the folder Chrome loads: a copy of extension/ with Chrome's manifest.
//
//   npm run build:chrome     writes dist/chrome/ and a zip of it
//
// In Chrome, open chrome://extensions, switch on Developer mode, click
// "Load unpacked" and choose dist/chrome.
import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromeManifest } from './chrome-manifest.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'extension');
const target = join(root, 'dist', 'chrome');

await rm(target, { recursive: true, force: true });
await cp(source, target, { recursive: true });
const firefox = JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8'));
await writeFile(join(target, 'manifest.json'), `${JSON.stringify(chromeManifest(firefox), null, 2)}\n`);
console.log(`Chrome build ${firefox.version} is in dist/chrome`);
