// "Google Maps here": the links, working out where a map page is looking,
// and the one tab kept for Google Maps, run against a fake browser.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { beforeEach, test } from 'node:test';

import { EXTENSION_ID, installFakeBrowser } from './helpers/fake-browser.mjs';

const fake = installFakeBrowser();
await import('../../extension/background.js');
const { googleMapsUrl, googleZoom, mapView, tileInAddress, viewFromHash, viewFromTiles } = await import(
  '../../extension/lib/google-maps.js'
);

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

beforeEach(async () => {
  await settle();
  fake.reset();
});

// ------------------------------------------------------------------ links

test('a link is in Google\'s documented Maps URLs format', () => {
  assert.equal(
    googleMapsUrl({ lat: 35.9917, lon: 139.0855, zoom: 14 }),
    'https://www.google.com/maps/@?api=1&map_action=map&center=35.991700%2C139.085500&zoom=14',
  );
  // Without a zoom, Google picks one.
  assert.equal(googleMapsUrl({ lat: 35, lon: 139 }), 'https://www.google.com/maps/@?api=1&map_action=map&center=35.000000%2C139.000000');
});

test('the zoom is a whole number Google accepts, and the longitude is wrapped', () => {
  const zoomOf = (zoom) => new URL(googleMapsUrl({ lat: 35, lon: 139, zoom })).searchParams.get('zoom');
  assert.equal(zoomOf(13.4), '13');
  assert.equal(zoomOf(13.5), '14');
  assert.equal(zoomOf(30), '21');
  assert.equal(zoomOf(-2), '0');
  assert.equal(new URL(googleMapsUrl({ lat: 35, lon: 499 })).searchParams.get('center'), '35.000000,139.000000');
});

test('there is no link for a position that is not a place', () => {
  assert.equal(googleMapsUrl({ lat: 91, lon: 139 }), null);
  assert.equal(googleMapsUrl({ lat: NaN, lon: 139 }), null);
  assert.equal(googleMapsUrl({ lat: 35, lon: undefined }), null);
});

test('Google counts zoom one level higher than a GL map', () => {
  assert.equal(googleZoom(12.5), 13.5);
  assert.equal(googleZoom(undefined), null);
});

// ---------------------------------------------- where a map page is looking

test('the position is read from the end of a page address', () => {
  assert.deepEqual(viewFromHash('#12.5/35.99/139.08'), { zoom: 12.5, lat: 35.99, lon: 139.08 });
  assert.deepEqual(viewFromHash('#12.5/35.99/139.08/0/45'), { zoom: 12.5, lat: 35.99, lon: 139.08 });
  assert.deepEqual(viewFromHash('#map=9/35.99/139.08'), { zoom: 9, lat: 35.99, lon: 139.08 });
  // The southern and western halves of the world.
  assert.deepEqual(viewFromHash('#11/-33.86/-70.65'), { zoom: 11, lat: -33.86, lon: -70.65 });
});

test('longitude before latitude is recognised where it cannot be a latitude', () => {
  assert.deepEqual(viewFromHash('#12.5/139.08/35.99'), { zoom: 12.5, lat: 35.99, lon: 139.08 });
});

test('an address that holds no position gives none', () => {
  for (const hash of ['', '#', '#routes', '#12.5/35.99', '#99/35.99/139.08', '#12/139.08/139.08', '#12/abc/139', null, undefined]) {
    assert.equal(viewFromHash(hash), null, String(hash));
  }
});

test('a tile address gives its z, x and y', () => {
  assert.deepEqual(tileInAddress('https://tiles.example/heat/ride/hot/12/3631/1608.png'), { z: 12, x: 3631, y: 1608, vector: false });
  assert.deepEqual(tileInAddress('https://tiles.example/v4/a.b/12/3631/1608@2x.png'), { z: 12, x: 3631, y: 1608, vector: false });
  assert.deepEqual(tileInAddress('https://tiles.example/v4/a.b/12/3631/1608.vector.pbf'), { z: 12, x: 3631, y: 1608, vector: true });
  assert.deepEqual(tileInAddress('https://tiles.example/12/3631/1608'), { z: 12, x: 3631, y: 1608, vector: false });
  // Numbers that cannot be a tile.
  assert.equal(tileInAddress('https://example.com/2026/12/01.png'), null);
  assert.equal(tileInAddress('https://example.com/3/9/1.png'), null);
  assert.equal(tileInAddress('https://example.com/app.js'), null);
});

// The 3 by 2 block of zoom 12 tiles around Yorii, Saitama.
const block = (time, ext = '.png', z = 12, x0 = 3630, y0 = 1607) =>
  [0, 1, 2].flatMap((dx) => [0, 1].map((dy) => ({ url: `https://tiles.example/${z}/${x0 + dx}/${y0 + dy}${ext}`, time })));

test('the tiles loaded last give the middle of what the map shows', () => {
  const view = viewFromTiles(block(50_000));
  // Columns 3630 to 3632 span 139.043 to 139.307 east. Rows 1607 and 1608
  // meet at 36.031 north.
  assert.ok(Math.abs(view.lon - 139.175) < 0.001, String(view.lon));
  assert.ok(Math.abs(view.lat - 36.031) < 0.001, String(view.lat));
  // Picture tiles of zoom 12 fill the screen at a GL zoom of about 11.
  assert.equal(view.zoom, 11);
  // Tiles of vector data are drawn at their own zoom.
  assert.equal(viewFromTiles(block(50_000, '.vector.pbf')).zoom, 12);
});

test('only the last burst of tiles counts, and only its main zoom level', () => {
  const earlier = block(10_000, '.png', 12, 3500, 1500);
  const stray = [{ url: 'https://tiles.example/11/1815/803.png', time: 50_100 }];
  const view = viewFromTiles([...earlier, ...block(50_000), ...stray]);
  assert.ok(Math.abs(view.lon - 139.175) < 0.001);
  assert.equal(view.zoom, 11);
  assert.equal(viewFromTiles([]), null);
  assert.equal(viewFromTiles([{ url: 'https://example.com/app.js', time: 1 }]), null);
  assert.equal(viewFromTiles('nonsense'), null);
});

test('the page address is believed before the tiles', () => {
  assert.equal(mapView({ hash: '#13/35.99/139.08', tiles: block(1) }).from, 'address');
  assert.equal(mapView({ hash: '', tiles: block(1) }).from, 'tiles');
  assert.equal(mapView({ hash: '', tiles: [] }), null);
});

// ------------------------------------------------- the button's background

const stravaSender = (tabId = 5, url = 'https://www.strava.com/maps/create', frameId = 0) => ({
  id: EXTENSION_ID,
  url,
  frameId,
  tab: { id: tabId, index: 2, url },
});
const open = (message, sender = stravaSender()) => fake.send({ type: 'open-google-maps', ...message }, sender);

test('Google Maps opens beside the Strava tab, at the place and zoom in its address', async () => {
  assert.deepEqual(await open({ hash: '#12.4/35.9917/139.0855', tiles: [] }), { ok: true, from: 'address' });
  assert.equal(fake.tabs.length, 1);
  const [tab] = fake.tabs;
  // GL zoom 12.4 is Google's 13.4, which rounds to 13.
  assert.equal(tab.url, 'https://www.google.com/maps/@?api=1&map_action=map&center=35.991700%2C139.085500&zoom=13');
  assert.equal(tab.index, 3);
  assert.equal(tab.openerTabId, 5);
});

test('a second click moves the same tab instead of opening another', async () => {
  await open({ hash: '#12/35.9917/139.0855' });
  await open({ hash: '#14/35.1000/139.2000' });
  assert.equal(fake.tabs.length, 1);
  assert.equal(fake.tabs[0].url, 'https://www.google.com/maps/@?api=1&map_action=map&center=35.100000%2C139.200000&zoom=15');
  assert.equal(fake.tabs[0].active, true);
});

test('after the Google Maps tab is closed, the next click opens a new one', async () => {
  await open({ hash: '#12/35.9917/139.0855' });
  const first = fake.tabs[0].id;
  fake.tabs.length = 0;
  fake.closeTab(first);
  await settle();
  assert.equal(fake.session.has('google-maps-tab'), false);
  await open({ hash: '#12/35.9917/139.0855' });
  assert.equal(fake.tabs.length, 1);

  // Also when the closing was never heard of, as after the background script slept.
  fake.tabs.length = 0;
  await open({ hash: '#12/35.9917/139.0855' });
  assert.equal(fake.tabs.length, 1);
});

test('without a position in the address, the tiles the page loaded are used', async () => {
  assert.deepEqual(await open({ hash: '', tiles: block(Date.now()) }), { ok: true, from: 'tiles' });
  const url = new URL(fake.tabs[0].url);
  assert.equal(url.searchParams.get('center'), '36.031300,139.174805');
  assert.equal(url.searchParams.get('zoom'), '12');
});

test('nothing opens when the page gives no clue where its map is', async () => {
  assert.deepEqual(await open({ hash: '#routes', tiles: [] }), { ok: false, reason: 'no-view' });
  assert.deepEqual(await open({ hash: 42, tiles: 'x' }), { ok: false, reason: 'no-view' });
  assert.equal(fake.tabs.length, 0);
});

test('only the top frame of a Strava map page may ask', async () => {
  const message = { hash: '#12/35.9917/139.0855' };
  assert.equal(open(message, stravaSender(5, 'https://www.strava.com/dashboard')), undefined);
  assert.equal(open(message, stravaSender(5, 'https://www.strava.com.evil.example/maps/create')), undefined);
  assert.equal(open(message, stravaSender(5, 'https://example.com/maps/create')), undefined);
  assert.equal(open(message, stravaSender(5, 'https://www.strava.com/maps/create', 3)), undefined);
  assert.equal(open(message, { id: EXTENSION_ID, url: 'https://www.strava.com/maps/create', frameId: 0 }), undefined);
  await settle();
  assert.equal(fake.tabs.length, 0);
});

test('the button is put on Strava\'s map pages only', async () => {
  const manifest = JSON.parse(await readFile(new URL('../../extension/manifest.json', import.meta.url), 'utf8'));
  const entry = manifest.content_scripts.find((script) => script.js.includes('content/strava/google-maps.js'));
  assert.deepEqual(entry.matches, ['https://www.strava.com/maps/*']);
  assert.equal(entry.world, undefined);
  assert.equal(entry.all_frames, undefined);
});
