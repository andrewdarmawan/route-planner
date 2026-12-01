// "Open in Strava", run against a fake browser: the viewer asks for a route
// to be sent, and only the Strava tab opened for it gets the route, once.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { beforeEach, test } from 'node:test';

import { EXTENSION_ID, OWN_ORIGIN, installFakeBrowser } from './helpers/fake-browser.mjs';

const fake = installFakeBrowser();
await import('../../extension/background.js');
const { HANDOFF_TTL_MS, ROUTE_BUILDER } = await import('../../extension/lib/strava.js');

const gpx = await readFile(new URL('../fixtures/loop.gpx', import.meta.url), 'utf8');

const viewerSender = {
  id: EXTENSION_ID,
  url: `${OWN_ORIGIN}/viewer/index.html?id=x`,
  tab: { id: 7, index: 3, incognito: false },
};
const stravaSender = (tabId, url = ROUTE_BUILDER, frameId = 0) => ({
  id: EXTENSION_ID,
  url,
  frameId,
  tab: { id: tabId, url, incognito: false },
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

async function savedRoute() {
  return fake.send({ type: 'save-route', route: { text: gpx, fileName: 'loop.gpx' } }, viewerSender);
}

async function openInStrava(routeId) {
  return fake.send({ type: 'open-in-strava', id: routeId }, viewerSender);
}

beforeEach(async () => {
  await settle();
  fake.reset();
});

test('the route builder opens next to the viewer and gets the route once', async () => {
  const id = await savedRoute();
  const tabId = await openInStrava(id);

  assert.equal(fake.tabs.length, 1);
  const tab = fake.tabs[0];
  assert.equal(tab.id, tabId);
  assert.equal(tab.url, ROUTE_BUILDER);
  assert.equal(tab.index, 4);
  assert.equal(tab.openerTabId, 7);

  const route = await fake.send({ type: 'strava-take-handoff' }, stravaSender(tabId));
  assert.deepEqual(route, { text: gpx, fileName: 'loop.gpx' });
  assert.equal(await fake.send({ type: 'strava-handoff-done' }, stravaSender(tabId)), true);

  // A reload of the same tab does not import it a second time.
  assert.equal(await fake.send({ type: 'strava-take-handoff' }, stravaSender(tabId)), null);
});

test('a route that could not load, say behind a sign-in, waits for the next load', async () => {
  const tabId = await openInStrava(await savedRoute());
  assert.ok(await fake.send({ type: 'strava-take-handoff' }, stravaSender(tabId)));
  // No "done": the page could not load it.
  assert.ok(await fake.send({ type: 'strava-take-handoff' }, stravaSender(tabId)));
});

test('only the Strava tab it was meant for can mark a route loaded', async () => {
  const tabId = await openInStrava(await savedRoute());
  assert.equal(await fake.send({ type: 'strava-handoff-done' }, stravaSender(tabId + 1)), true);
  assert.equal(await fake.send({ type: 'strava-handoff-done' }, stravaSender(tabId, 'https://evil.example/maps/create')), false);
  assert.equal(fake.send({ type: 'strava-handoff-done' }, viewerSender), undefined);
  assert.ok(await fake.send({ type: 'strava-take-handoff' }, stravaSender(tabId)));
});

test('only the tab that was opened for it gets the route', async () => {
  const tabId = await openInStrava(await savedRoute());
  assert.equal(await fake.send({ type: 'strava-take-handoff' }, stravaSender(tabId + 1)), null);
  assert.equal(await fake.send({ type: 'strava-take-handoff' }, stravaSender(tabId, ROUTE_BUILDER, 2)), null);
  assert.equal(
    await fake.send({ type: 'strava-take-handoff' }, stravaSender(tabId, 'https://evil.example/maps/create')),
    null,
  );
  // Still waiting for the real thing.
  assert.ok(await fake.send({ type: 'strava-take-handoff' }, stravaSender(tabId)));
});

test('only the route builder gets the route, not other Strava map pages in that tab', async () => {
  const tabId = await openInStrava(await savedRoute());
  for (const url of [
    'https://www.strava.com/maps/global-heatmap',
    'https://www.strava.com/maps/created',
    'https://www.strava.com/dashboard',
  ]) {
    assert.equal(await fake.send({ type: 'strava-take-handoff' }, stravaSender(tabId, url)), null, url);
    assert.equal(await fake.send({ type: 'strava-handoff-done' }, stravaSender(tabId, url)), false, url);
  }
  assert.ok(await fake.send({ type: 'strava-take-handoff' }, stravaSender(tabId, `${ROUTE_BUILDER}?sport=ride`)));
});

test('a Strava page with nothing waiting gets nothing', async () => {
  assert.equal(await fake.send({ type: 'strava-take-handoff' }, stravaSender(55)), null);
});

test('a route left waiting too long is not imported', async () => {
  const tabId = await openInStrava(await savedRoute());
  const key = `strava-handoff:${tabId}`;
  fake.session.get(key).at -= HANDOFF_TTL_MS + 1;
  assert.equal(await fake.send({ type: 'strava-take-handoff' }, stravaSender(tabId)), null);
  assert.equal(fake.session.has(key), false);
});

test('closing the tab before Strava loads drops the waiting route', async () => {
  const tabId = await openInStrava(await savedRoute());
  assert.ok(fake.session.has(`strava-handoff:${tabId}`));
  fake.closeTab(tabId);
  await settle();
  assert.equal(fake.session.has(`strava-handoff:${tabId}`), false);
});

test('only the viewer can send a route, and only one that is saved', async () => {
  const id = await savedRoute();
  assert.equal(fake.send({ type: 'open-in-strava', id }, stravaSender(9)), undefined);
  assert.equal(fake.tabs.length, 0);
  await assert.rejects(openInStrava('no-such-route'), /no longer saved/);
  assert.equal(fake.tabs.length, 0);
});
