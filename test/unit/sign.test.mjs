// Where `npm run sign` finds the addons.mozilla.org API credentials.

import assert from 'node:assert/strict';
import test from 'node:test';

import { KEYCHAIN_ISSUER, KEYCHAIN_SECRET, findCredentials } from '../../scripts/sign.mjs';

const noKeychain = () => '';

test('web-ext names win', () => {
  const env = { WEB_EXT_API_KEY: 'user:1:2', WEB_EXT_API_SECRET: 's1', AMO_JWT_ISSUER: 'x', AMO_JWT_SECRET: 'y' };
  assert.deepEqual(findCredentials(env, noKeychain), { issuer: 'user:1:2', secret: 's1' });
});

test('AMO_JWT names work too', () => {
  const env = { AMO_JWT_ISSUER: 'user:3:4', AMO_JWT_SECRET: 's2' };
  assert.deepEqual(findCredentials(env, noKeychain), { issuer: 'user:3:4', secret: 's2' });
});

test('falls back to the Keychain entries', () => {
  const asked = [];
  const keychain = (service) => {
    asked.push(service);
    return { [KEYCHAIN_ISSUER]: 'user:5:6', [KEYCHAIN_SECRET]: 's3' }[service];
  };
  assert.deepEqual(findCredentials({}, keychain), { issuer: 'user:5:6', secret: 's3' });
  assert.deepEqual(asked, [KEYCHAIN_ISSUER, KEYCHAIN_SECRET]);
});

test('missing credentials come back empty', () => {
  assert.deepEqual(findCredentials({}, noKeychain), { issuer: '', secret: '' });
});

test('Firefox looks for updates where the signing workflow writes them', async () => {
  const { readFile } = await import('node:fs/promises');
  const manifest = JSON.parse(await readFile(new URL('../../extension/manifest.json', import.meta.url), 'utf8'));
  const workflow = await readFile(new URL('../../.github/workflows/firefox-sign.yml', import.meta.url), 'utf8');
  const { id, update_url: updateUrl } = manifest.browser_specific_settings.gecko;
  assert.equal(updateUrl, 'https://raw.githubusercontent.com/andrewdarmawan/route-planner/data/firefox-updates.json');
  assert.match(workflow, /> firefox-updates\.json/);
  assert.match(id, /@/);
});
