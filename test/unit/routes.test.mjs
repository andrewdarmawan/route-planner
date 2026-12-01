import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import { installFakeBrowser } from './helpers/fake-browser.mjs';

const fake = installFakeBrowser();
const { describeRoute, saveRoute, sweepRoutes } = await import('../../extension/lib/routes.js');
const { findDownload, listRecent, loadRoute } = await import('../../extension/lib/store.js');

const routeKeys = () => [...fake.local.keys()].filter((key) => key.startsWith('route:')).sort();

beforeEach(() => fake.reset());

test('saves and descriptions that arrive together all end up on the list', async () => {
  const first = await saveRoute({ text: '<gpx>0</gpx>', fileName: 'first.gpx' });

  // Started in the same turn, as when several downloads finish at once while
  // a viewer tab is still naming the route it just opened.
  const saves = [1, 2, 3, 4, 5].map((n) => saveRoute({ text: `<gpx>${n}</gpx>`, fileName: `${n}.gpx` }));
  const described = describeRoute(first, { title: 'First route', distance: 1234 });
  const ids = await Promise.all(saves);
  assert.equal(await described, true);

  const recent = await listRecent();
  assert.deepEqual(recent.map((r) => r.id).sort(), [first, ...ids].sort());
  assert.equal(new Set(ids).size, 5);
  assert.deepEqual(
    recent.find((r) => r.id === first),
    { id: first, fileName: 'first.gpx', savedAt: recent.find((r) => r.id === first).savedAt, title: 'First route', distance: 1234 },
  );
  assert.deepEqual(routeKeys(), [first, ...ids].map((id) => `route:${id}`).sort());
  for (const [i, id] of ids.entries()) assert.equal((await loadRoute(id)).text, `<gpx>${i + 1}</gpx>`);
});

test('the newest route comes first and the download it came from is recorded', async () => {
  await saveRoute({ text: '<gpx>a</gpx>', fileName: 'a.gpx' });
  const id = await saveRoute({
    text: '<gpx>b</gpx>',
    fileName: 'b.gpx',
    source: 'download',
    downloadId: 7,
    downloadPath: '/Users/me/Downloads/b.gpx',
  });
  assert.equal((await listRecent())[0].id, id);
  const route = await loadRoute(id);
  assert.equal(route.downloadId, 7);
  assert.equal(route.downloadPath, '/Users/me/Downloads/b.gpx');
});

test('only the ten newest routes are kept, and older ones are deleted', async () => {
  const ids = [];
  for (let n = 0; n < 13; n++) ids.push(await saveRoute({ text: `<gpx>${n}</gpx>`, fileName: null }));
  const recent = await listRecent();
  assert.deepEqual(recent.map((r) => r.id), ids.slice(3).reverse());
  assert.deepEqual(routeKeys(), ids.slice(3).map((id) => `route:${id}`).sort());
});

test('routes that no list entry points at are swept away, and nothing else is', async () => {
  const kept = await saveRoute({ text: '<gpx>kept</gpx>', fileName: 'kept.gpx' });
  fake.local.set('route:left-behind', { text: '<gpx>old</gpx>' });
  fake.local.set('autoOpen', false);

  assert.equal(await sweepRoutes(), 1);
  assert.deepEqual(routeKeys(), [`route:${kept}`]);
  assert.equal(fake.local.get('autoOpen'), false);
  assert.equal(await sweepRoutes(), 0);
});

test('a save also clears routes left behind earlier', async () => {
  fake.local.set('route:left-behind', { text: '<gpx>old</gpx>' });
  const id = await saveRoute({ text: '<gpx>new</gpx>', fileName: null });
  assert.deepEqual(routeKeys(), [`route:${id}`]);
});

test('describing a route that is no longer listed changes nothing', async () => {
  const id = await saveRoute({ text: '<gpx>a</gpx>', fileName: 'a.gpx' });
  assert.equal(await describeRoute('gone', { title: 'x', distance: 1 }), false);
  assert.deepEqual((await listRecent()).map((r) => r.id), [id]);
});

test('a failed write does not block later ones', async () => {
  const realSet = fake.browser.storage.local.set;
  fake.browser.storage.local.set = async () => {
    throw new Error('disk full');
  };
  await assert.rejects(saveRoute({ text: '<gpx>a</gpx>', fileName: null }), /disk full/);
  fake.browser.storage.local.set = realSet;
  const id = await saveRoute({ text: '<gpx>b</gpx>', fileName: null });
  assert.deepEqual((await listRecent()).map((r) => r.id), [id]);
});

// ------------------------------------------------------------ findDownload

test('a download id is trusted only while it still points at the recorded file', async () => {
  const path = '/Users/me/Downloads/ride.gpx';
  fake.downloads.set(3, { id: 3, filename: path, exists: true });

  assert.equal((await findDownload(3, { path })).id, 3);
  assert.equal((await findDownload(3, { name: 'ride.gpx' })).id, 3);

  // After a restart Firefox hands the same id to a different download.
  fake.downloads.set(3, { id: 3, filename: '/Users/me/Downloads/statement.pdf', exists: true });
  assert.equal(await findDownload(3, { path }), null);
  assert.equal(await findDownload(3, { name: 'ride.gpx' }), null);
});

test('a download is not offered when the file is gone, unknown or unrecorded', async () => {
  const path = 'C:\\Users\\me\\Downloads\\ride.gpx';
  fake.downloads.set(4, { id: 4, filename: path, exists: false });
  assert.equal(await findDownload(4, { path }), null);
  assert.equal(await findDownload(99, { path }), null);
  assert.equal(await findDownload(null, { path }), null);

  fake.downloads.set(4, { id: 4, filename: path, exists: true });
  assert.equal(await findDownload(4, {}), null);
  assert.equal((await findDownload(4, { name: 'ride.gpx' })).id, 4);
});
