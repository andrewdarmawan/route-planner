// What the extension asks for when it is installed, and what it asks for
// only when a feature is switched on.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { chromeManifest } from '../../scripts/chrome-manifest.mjs';

const manifest = JSON.parse(await readFile(new URL('../../extension/manifest.json', import.meta.url), 'utf8'));
const { AUTO_OPEN_PERMISSIONS, BLOB_SCRIPTS, reportsPermissions } = await import('../../extension/lib/permissions.js');

const everySite = (pattern) => pattern === '<all_urls>' || /^\*:\/\/\*\//.test(pattern) || /^https?:\/\/\*\//.test(pattern);

for (const [browser, m] of [
  ['Firefox', manifest],
  ['Chrome', chromeManifest(manifest)],
]) {
  test(`${browser}: installing asks for Strava and OpenStreetMap's tiles only`, () => {
    assert.deepEqual(m.host_permissions, ['https://www.strava.com/*', 'https://tile.openstreetmap.org/*']);
    assert.ok(!m.permissions.includes('downloads'), 'downloads is asked for when automatic opening is switched on');
    for (const script of m.content_scripts) {
      for (const pattern of script.matches) {
        assert.ok(!everySite(pattern), `${script.js} runs on ${pattern}`);
        assert.match(pattern, /^https:\/\/www\.strava\.com\//);
      }
    }
    for (const entry of m.web_accessible_resources) for (const pattern of entry.matches) assert.ok(!everySite(pattern));
  });

  test(`${browser}: what is asked for later is listed as optional`, () => {
    for (const permission of AUTO_OPEN_PERMISSIONS.permissions) assert.ok(m.optional_permissions.includes(permission));
    for (const origin of [...AUTO_OPEN_PERMISSIONS.origins, ...reportsPermissions('https://tenki.jp').origins]) {
      assert.ok(m.optional_host_permissions.includes(origin), origin);
    }
    assert.ok(m.permissions.includes('scripting'), 'the blob: watchers are registered at run time');
  });
}

test('the blob: watchers are the files the manifest used to list, on every site', async () => {
  for (const script of BLOB_SCRIPTS) {
    assert.deepEqual(script.matches, ['<all_urls>']);
    for (const file of script.js) await readFile(new URL(`../../extension/${file}`, import.meta.url));
  }
});

test('the reports permission follows the reports site in use', () => {
  assert.deepEqual(reportsPermissions('https://tenki.jp'), { origins: ['https://tenki.jp/*'] });
  assert.deepEqual(reportsPermissions('http://127.0.0.1:8000/tenki/'), { origins: ['http://127.0.0.1:8000/*'] });
  assert.deepEqual(reportsPermissions('not a url'), { origins: ['https://tenki.jp/*'] });
});
