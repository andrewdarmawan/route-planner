// What differs for Chrome: its manifest, made from the Firefox one, and the
// rule that names the app to OpenStreetMap where requests cannot be changed
// as they leave.

import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { chromeManifest } from '../../scripts/chrome-manifest.mjs';
import { EXTENSION_ID, OWN_ORIGIN, installFakeBrowser } from './helpers/fake-browser.mjs';

const extension = new URL('../../extension/', import.meta.url);
const firefox = JSON.parse(await readFile(new URL('manifest.json', extension), 'utf8'));

// A browser like Chrome: no webRequest, and rules instead.
const fake = installFakeBrowser();
delete fake.browser.webRequest;
const ruleUpdates = [];
fake.browser.declarativeNetRequest = {
  async updateDynamicRules(update) {
    ruleUpdates.push(update);
  },
};
const { appUserAgent, identifyToOsm, osmRule } = await import('../../extension/lib/osm-identity.js');

test('the Chrome manifest runs the same scripts as a service worker', () => {
  const before = JSON.stringify(firefox);
  const chrome = chromeManifest(firefox);
  assert.equal(JSON.stringify(firefox), before, 'the Firefox manifest was changed in passing');

  assert.deepEqual(chrome.background, { service_worker: 'background.js', type: 'module' });
  assert.equal(chrome.browser_specific_settings, undefined);
  assert.equal(chrome.version, firefox.version);
  assert.deepEqual(chrome.content_scripts, firefox.content_scripts);
  assert.deepEqual(chrome.host_permissions, firefox.host_permissions);
});

test('the Chrome manifest swaps blocking webRequest for a rule permission, and keeps the rest', () => {
  const chrome = chromeManifest(firefox);
  assert.ok(!chrome.permissions.includes('webRequest'));
  assert.ok(!chrome.permissions.includes('webRequestBlocking'));
  assert.ok(chrome.permissions.includes('declarativeNetRequestWithHostAccess'));
  // Saved routes outgrow Chrome's 10 MB storage.local cap otherwise.
  assert.ok(chrome.permissions.includes('unlimitedStorage'));
  for (const permission of firefox.permissions) {
    if (!permission.startsWith('webRequest')) assert.ok(chrome.permissions.includes(permission), permission);
  }
});

test('every icon the Chrome manifest names is a PNG that exists', async () => {
  const chrome = chromeManifest(firefox);
  const icons = [...Object.values(chrome.icons), ...Object.values(chrome.action.default_icon)];
  assert.ok(icons.length >= 4);
  for (const icon of icons) {
    assert.match(icon, /\.png$/);
    await access(new URL(icon, extension));
  }
});

test('without webRequest, the app is named to OpenStreetMap by a rule for its own pages only', async () => {
  await identifyToOsm({ ownPages: `${OWN_ORIGIN}/` });
  assert.equal(ruleUpdates.length, 1);
  const [{ removeRuleIds, addRules }] = ruleUpdates;
  assert.deepEqual(removeRuleIds, [addRules[0].id], 'the old rule is replaced, not added to');
  assert.deepEqual(addRules, [osmRule()]);

  const rule = addRules[0];
  assert.deepEqual(rule.action.requestHeaders, [{ header: 'User-Agent', operation: 'set', value: appUserAgent() }]);
  assert.match(appUserAgent(), /^RoutePlannerTools\/[\d.]+ \(\+https:\/\/github\.com\/andrewdarmawan\/route-planner\)$/);
  assert.deepEqual(rule.condition.requestDomains, ['tile.openstreetmap.org']);
  assert.deepEqual(rule.condition.initiatorDomains, [EXTENSION_ID]);
});
