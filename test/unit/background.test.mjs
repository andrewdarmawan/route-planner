// The background script, run against a fake browser: which messages it
// accepts from whom, and what happens when a download finishes.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { beforeEach, test } from 'node:test';

import { EXTENSION_ID, OWN_ORIGIN, installFakeBrowser, waitFor } from './helpers/fake-browser.mjs';

const fake = installFakeBrowser();
await import('../../extension/background.js');

const gpx = await readFile(new URL('../fixtures/loop.gpx', import.meta.url), 'utf8');

const BLOB = 'blob:https://example.org/3f6c1c4e';
const captureKey = `blob-capture:${BLOB}`;

const pageSender = (origin = 'https://example.org', tab = {}) => ({
  id: EXTENSION_ID,
  origin,
  url: `${origin}/chat`,
  tab: { id: 1, incognito: false, url: `${origin}/chat`, ...tab },
});
const viewerSender = { id: EXTENSION_ID, url: `${OWN_ORIGIN}/viewer/index.html`, tab: { id: 2, incognito: false } };

/** Let the background script finish whatever a message started. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

const routeKeys = () => [...fake.local.keys()].filter((key) => key.startsWith('route:'));

beforeEach(async () => {
  await settle();
  fake.reset();
});

test('a blob download opens the viewer, and so does a second download of the same blob', async () => {
  fake.send({ type: 'gpx-blob', url: BLOB, text: gpx }, pageSender());
  await waitFor(() => fake.session.has(captureKey));

  fake.downloads.set(1, { id: 1, url: BLOB, filename: '/Users/me/Downloads/ride.gpx', mime: '', exists: true });
  fake.finishDownload(1);
  await waitFor(() => fake.tabs.length === 1);

  fake.downloads.set(2, { id: 2, url: BLOB, filename: '/Users/me/Downloads/ride(1).gpx', mime: '', exists: true });
  fake.finishDownload(2);
  await waitFor(() => fake.tabs.length === 2);

  for (const [i, tab] of fake.tabs.entries()) {
    const id = new URL(tab.url).searchParams.get('id');
    assert.ok(id, `download ${i + 1} opened ${tab.url}`);
    const route = fake.local.get(`route:${id}`);
    assert.equal(route.text, gpx);
    assert.equal(route.downloadId, i + 1);
    assert.equal(route.downloadPath, i === 0 ? '/Users/me/Downloads/ride.gpx' : '/Users/me/Downloads/ride(1).gpx');
  }
  assert.equal(fake.local.get('recent').length, 2);
});

test('a page cannot file a capture under another site\'s blob URL', async () => {
  fake.send({ type: 'gpx-blob', url: BLOB, text: gpx }, pageSender('https://elsewhere.example'));
  await settle();
  assert.equal(fake.session.size, 0);
});

test('a frame of the blob\'s origin inside another site\'s tab is accepted', async () => {
  const sender = { ...pageSender('https://example.org'), tab: { id: 1, incognito: false, url: 'https://host.example/' } };
  fake.send({ type: 'gpx-blob', url: BLOB, text: gpx }, sender);
  await waitFor(() => fake.session.has(captureKey));
});

test('captures are refused from private windows, non-tab senders and non-GPX text', async () => {
  fake.send({ type: 'gpx-blob', url: BLOB, text: gpx }, pageSender('https://example.org', { incognito: true }));
  fake.send({ type: 'gpx-blob', url: BLOB, text: gpx }, { id: EXTENSION_ID, url: 'https://example.org/chat' });
  fake.send({ type: 'gpx-blob', url: BLOB, text: 'just some text' }, pageSender());
  fake.send({ type: 'gpx-blob', url: 'https://example.org/ride.gpx', text: gpx }, pageSender());
  fake.send({ type: 'gpx-blob', url: BLOB, text: gpx }, viewerSender);
  await settle();
  assert.equal(fake.session.size, 0);
});

test('nothing is captured while automatic opening is off', async () => {
  fake.local.set('autoOpen', false);
  fake.send({ type: 'gpx-blob', url: BLOB, text: gpx }, pageSender());
  await settle();
  assert.equal(fake.session.size, 0);

  fake.downloads.set(1, { id: 1, url: BLOB, filename: '/Users/me/Downloads/ride.gpx', mime: '', exists: true });
  fake.finishDownload(1);
  await settle();
  assert.equal(fake.tabs.length, 0);
});

test('switching automatic opening off forgets what was captured', async () => {
  fake.send({ type: 'gpx-blob', url: BLOB, text: gpx }, pageSender());
  await waitFor(() => fake.session.has(captureKey));

  await fake.browser.storage.local.set({ autoOpen: true });
  await settle();
  assert.ok(fake.session.has(captureKey), 'switching it on changes nothing');

  await fake.browser.storage.local.set({ autoOpen: false });
  await waitFor(() => fake.session.size === 0);
});

test('a blob download with no capture asks for the file instead', async () => {
  fake.downloads.set(5, { id: 5, url: 'blob:https://example.org/unknown', filename: '/tmp/ride.gpx', mime: '', exists: true });
  fake.finishDownload(5);
  await waitFor(() => fake.tabs.length === 1, { timeoutMs: 6000 });
  const params = new URL(fake.tabs[0].url).searchParams;
  assert.equal(params.get('missing'), 'ride.gpx');
  assert.equal(params.get('download'), '5');
  assert.deepEqual(routeKeys(), []);
});

test('a data: URL download opens the viewer, but not when the browser cut the URL short', async () => {
  const dataUrl = `data:application/gpx+xml;base64,${Buffer.from(gpx).toString('base64')}`;
  fake.downloads.set(6, { id: 6, url: dataUrl, filename: '/tmp/whole.gpx', mime: 'application/gpx+xml', exists: true });
  fake.finishDownload(6);
  await waitFor(() => fake.tabs.length === 1);
  assert.match(fake.tabs[0].url, /viewer\/index\.html\?id=/);
  assert.equal(routeKeys().length, 1);

  // Chrome hands over the first 8,192 characters only.
  fake.downloads.set(7, { id: 7, url: dataUrl.slice(0, 8192), filename: '/tmp/cut.gpx', mime: 'application/gpx+xml', exists: true });
  fake.finishDownload(7);
  await waitFor(() => fake.tabs.length === 2);
  const params = new URL(fake.tabs[1].url).searchParams;
  assert.equal(params.get('missing'), 'cut.gpx');
  assert.equal(routeKeys().length, 1, 'part of a route was saved as if it were whole');
});

test('downloads that are not GPX, or are private, are left alone', async () => {
  fake.downloads.set(1, { id: 1, url: BLOB, filename: '/tmp/notes.txt', mime: 'text/plain', exists: true });
  fake.downloads.set(2, { id: 2, url: BLOB, filename: '/tmp/ride.gpx', mime: '', exists: true, incognito: true });
  fake.finishDownload(1);
  fake.finishDownload(2);
  await settle();
  assert.equal(fake.tabs.length, 0);
});

test('only the viewer\'s own pages can save or rename routes', async () => {
  const fromWeb = fake.send({ type: 'save-route', route: { text: gpx, fileName: 'x.gpx' } }, pageSender());
  assert.equal(fromWeb, undefined);
  const otherExtension = { ...viewerSender, id: 'someone-else@example' };
  assert.equal(fake.send({ type: 'save-route', route: { text: gpx, fileName: 'x.gpx' } }, otherExtension), undefined);
  await settle();
  assert.deepEqual(routeKeys(), []);

  const id = await fake.send({ type: 'save-route', route: { text: gpx, fileName: 'mine.gpx' } }, viewerSender);
  assert.equal(fake.local.get(`route:${id}`).fileName, 'mine.gpx');

  assert.equal(fake.send({ type: 'describe-route', id, title: 'Hijacked', distance: 1 }, pageSender()), undefined);
  await settle();
  assert.equal(fake.local.get('recent')[0].title, undefined);

  assert.equal(await fake.send({ type: 'describe-route', id, title: 'Mine', distance: 37300 }, viewerSender), true);
  assert.deepEqual(
    fake.local.get('recent').map(({ title, distance }) => ({ title, distance })),
    [{ title: 'Mine', distance: 37300 }],
  );
});

test('the viewer cannot save something that is not GPX', async () => {
  await assert.rejects(fake.send({ type: 'save-route', route: { text: 'hello', fileName: 'x.gpx' } }, viewerSender));
  assert.deepEqual(routeKeys(), []);
});

test('saves from two viewer tabs at once both stay on the list', async () => {
  const ids = await Promise.all([
    fake.send({ type: 'save-route', route: { text: gpx, fileName: 'one.gpx' } }, viewerSender),
    fake.send({ type: 'save-route', route: { text: gpx, fileName: 'two.gpx' } }, viewerSender),
  ]);
  await Promise.all([
    fake.send({ type: 'describe-route', id: ids[0], title: 'One', distance: 1 }, viewerSender),
    fake.send({ type: 'describe-route', id: ids[1], title: 'Two', distance: 2 }, viewerSender),
  ]);
  const recent = fake.local.get('recent');
  assert.deepEqual(recent.map((r) => r.title).sort(), ['One', 'Two']);
  assert.equal(routeKeys().length, 2);
});

// ------------------------------------------------- asked-for permissions

test('without the automatic opening permissions a finished download opens nothing', async () => {
  await fake.browser.permissions.remove({ permissions: ['downloads'], origins: ['<all_urls>'] });
  fake.downloads.set(5, { id: 5, url: 'data:application/gpx+xml,x', filename: '/Users/me/Downloads/ride.gpx', mime: '', exists: true });
  fake.finishDownload(5);
  await settle();
  assert.equal(fake.tabs.length, 0);
});

test('the blob: watchers run on every site only while automatic opening is granted', async () => {
  await fake.browser.permissions.request({ permissions: ['downloads'], origins: ['<all_urls>'] });
  await waitFor(() => fake.registered.size === 2);
  const hook = fake.registered.get('gpx-blob-hook');
  assert.deepEqual(hook.matches, ['<all_urls>']);
  assert.equal(hook.world, 'MAIN');
  assert.equal(fake.registered.get('gpx-blob-bridge').world, undefined);

  await fake.browser.permissions.remove({ permissions: ['downloads'], origins: ['<all_urls>'] });
  await waitFor(() => fake.registered.size === 0);

  await fake.browser.permissions.request({ permissions: ['downloads'], origins: ['<all_urls>'] });
  await waitFor(() => fake.registered.size === 2);
});

test('a Strava page can ask whether tenki.jp may be read, and for a page that asks', async () => {
  const strava = { id: EXTENSION_ID, url: 'https://www.strava.com/maps/create', tab: { id: 7, index: 3, incognito: false } };
  fake.granted.clear();
  assert.equal(await fake.send({ type: 'reports-allowed' }, strava), false);
  fake.granted.add('https://tenki.jp/*');
  assert.equal(await fake.send({ type: 'reports-allowed' }, strava), true);

  assert.equal(fake.send({ type: 'reports-allowed' }, pageSender()), undefined, 'other sites get no answer');
  assert.equal(fake.send({ type: 'allow-reports' }, pageSender()), undefined);

  await fake.send({ type: 'allow-reports' }, strava);
  assert.equal(fake.tabs.length, 1);
  assert.equal(fake.tabs[0].url, `${OWN_ORIGIN}/allow/index.html?for=reports`);
  assert.equal(fake.tabs[0].index, 4);
});

test('a new install without the permissions opens the viewer, and an update does not', async () => {
  const installed = fake.browser.runtime.onInstalled.listeners;
  for (const fn of installed) fn({ reason: 'update' });
  await settle();
  assert.equal(fake.tabs.length, 0);

  fake.granted.clear();
  for (const fn of installed) fn({ reason: 'install' });
  await waitFor(() => fake.tabs.length === 1);
  assert.equal(fake.tabs[0].url, `${OWN_ORIGIN}/viewer/index.html?welcome=1`);
});
