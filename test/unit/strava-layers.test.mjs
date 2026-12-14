import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_LAYER_URLS,
  LAYER_PREFIX,
  LAYER_URLS_KEY,
  fetchLayerData,
  forStravaMap,
  fromBase64,
  layerFetchAllowed,
  layerUrls,
  parseLayerAddress,
  rainTileTemplateFor,
  toBase64,
  trafficTileTemplate,
} from '../../extension/lib/strava-layers.js';
import { RAIN_BASE_URL } from '../../extension/viewer/rain.js';
import { SEASONS_DATES_URL, SEASONS_SPOTS_URL } from '../../extension/viewer/seasons.js';
import { SHOPS_DATA_URL } from '../../extension/viewer/shops.js';
import { TRAFFIC_SOURCE_ID, TRAFFIC_TILES_URL, trafficLayers } from '../../extension/viewer/traffic.js';

test('tile addresses the map asks for are read back exactly', () => {
  assert.deepEqual(parseLayerAddress('routeplanner://traffic/12/3637/1612'), { kind: 'traffic', z: 12, x: 3637, y: 1612 });
  assert.deepEqual(parseLayerAddress('routeplanner://rain/20261201083500/20261201084000/7/113/50'), {
    kind: 'rain',
    basetime: '20261201083500',
    validtime: '20261201084000',
    z: 7,
    x: 113,
    y: 50,
  });
  const frame = { basetime: '20261201083500', validtime: '20261201084000' };
  assert.equal(rainTileTemplateFor(frame).replace('{z}/{x}/{y}', '5/28/12'), 'routeplanner://rain/20261201083500/20261201084000/5/28/12');
  assert.equal(trafficTileTemplate(), 'routeplanner://traffic/{z}/{x}/{y}');
});

test('anything else is refused, so the page cannot ask for other files', () => {
  for (const url of [
    'routeplanner://traffic/12/3637',
    'routeplanner://traffic/2/4/1',
    'routeplanner://traffic/25/1/1',
    'routeplanner://traffic/-1/0/0',
    'routeplanner://traffic/1/0/0/0',
    'routeplanner://rain/2026/20261201084000/7/113/50',
    'routeplanner://rain/20261201083500/20261201084000/7/113',
    'routeplanner://shops/1/0/0',
    'routeplanner://traffic/1/0/0?x=https://example.com',
    'https://example.com/1/0/0',
    null,
  ]) {
    assert.equal(parseLayerAddress(url), null, String(url));
  }
});

test('the background fetches only the layers’ own files', () => {
  const urls = layerUrls(undefined);
  assert.deepEqual(urls, {
    traffic: TRAFFIC_TILES_URL,
    rain: RAIN_BASE_URL,
    shops: SHOPS_DATA_URL,
    seasonsSpots: SEASONS_SPOTS_URL,
    seasonsDates: SEASONS_DATES_URL,
    reports: 'https://tenki.jp',
    geocoder: 'https://msearch.gsi.go.jp/address-search/AddressSearch',
    reverseGeocoder: 'https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress',
    wind: 'https://api.open-meteo.com/v1/forecast',
  });
  // The wind forecast: its address with any question, and nothing else on that host.
  assert.ok(layerFetchAllowed('https://api.open-meteo.com/v1/forecast?latitude=35.7,35&longitude=139.75,135.75&hourly=wind_speed_10m', urls));
  assert.equal(layerFetchAllowed('https://api.open-meteo.com/v1/archive?latitude=35', urls), false);
  assert.equal(layerFetchAllowed('https://api.open-meteo.com/v1/forecast/../archive', urls), false);
  assert.equal(layerFetchAllowed('https://open-meteo.com/v1/forecast?latitude=35', urls), false);
  // The autumn colour reports: tenki.jp's listing and place pages and the two lookups, and nothing else there.
  assert.ok(layerFetchAllowed('https://tenki.jp/kouyou/3/16/', urls));
  assert.ok(layerFetchAllowed('https://tenki.jp/kouyou/3/16/34655.html', urls));
  assert.ok(layerFetchAllowed('https://msearch.gsi.go.jp/address-search/AddressSearch?q=%E6%9D%B1', urls));
  assert.ok(layerFetchAllowed('https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lat=35.65&lon=139.25', urls));
  assert.equal(layerFetchAllowed('https://tenki.jp/forecast/3/16/', urls), false);
  assert.equal(layerFetchAllowed('https://tenki.jp/', urls), false);
  assert.ok(layerFetchAllowed(SEASONS_SPOTS_URL, urls));
  assert.ok(layerFetchAllowed(SEASONS_DATES_URL, urls));
  assert.ok(layerFetchAllowed(TRAFFIC_TILES_URL, urls));
  assert.ok(layerFetchAllowed(SHOPS_DATA_URL, urls));
  assert.ok(layerFetchAllowed(`${RAIN_BASE_URL}/targetTimes_N1.json`, urls));
  assert.ok(layerFetchAllowed(`${RAIN_BASE_URL}/20261201083500/none/20261201084000/surf/hrpns/6/56/25.png`, urls));
  for (const url of [
    `${RAIN_BASE_URL}/../../../../index.html`,
    `${RAIN_BASE_URL}x/targetTimes_N1.json`,
    'https://www.jma.go.jp/bosai/forecast/data/forecast/130000.json',
    `${SHOPS_DATA_URL}?other`,
    'https://raw.githubusercontent.com/andrewdarmawan/route-planner/main/README.md',
    'https://shi-works.com/pmtiles/other.pmtiles',
    'https://user:pass@www.jma.go.jp/bosai/jmatile/data/nowc/targetTimes_N1.json',
    'file:///etc/passwd',
    'not a url',
    42,
  ]) {
    assert.equal(layerFetchAllowed(url, urls), false, String(url));
  }
});

test('stand-in addresses from storage replace the real ones, and only http(s) ones', () => {
  const urls = layerUrls({ traffic: 'http://127.0.0.1:8080/traffic.pmtiles', rain: 'javascript:alert(1)', shops: 7 });
  assert.equal(urls.traffic, 'http://127.0.0.1:8080/traffic.pmtiles');
  assert.equal(urls.rain, DEFAULT_LAYER_URLS.rain);
  assert.equal(urls.shops, DEFAULT_LAYER_URLS.shops);
  assert.ok(layerFetchAllowed('http://127.0.0.1:8080/traffic.pmtiles', urls));
  assert.equal(layerFetchAllowed(TRAFFIC_TILES_URL, urls), false);
});

test('bytes survive the trip through a message', () => {
  const bytes = new Uint8Array(70000).map((_, i) => (i * 7) % 256);
  assert.deepEqual(new Uint8Array(fromBase64(toBase64(bytes.buffer))), bytes);
  assert.equal(fromBase64(toBase64(new ArrayBuffer(0))).byteLength, 0);
});

test('the viewer’s traffic layers are renamed for Strava’s map', () => {
  const layers = forStravaMap(trafficLayers(), { [TRAFFIC_SOURCE_ID]: `${LAYER_PREFIX}traffic` });
  assert.equal(layers.length, trafficLayers().length);
  for (const layer of layers) {
    assert.ok(layer.id.startsWith(`${LAYER_PREFIX}traffic-`), layer.id);
    assert.equal(layer.source, `${LAYER_PREFIX}traffic`);
  }
});

test('fetching sends a byte range when asked, no cookies, and refuses other hosts', async () => {
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    seen.push({ url, options });
    return new Response(new Uint8Array([1, 2, 3]), { status: 206, headers: { etag: '"v1"' } });
  };
  try {
    const storage = async (key) => ({ [key]: undefined });
    const answer = await fetchLayerData({ url: TRAFFIC_TILES_URL, offset: 10, length: 3 }, storage);
    assert.deepEqual(answer, { status: 206, data: toBase64(new Uint8Array([1, 2, 3]).buffer), etag: '"v1"' });
    assert.equal(seen[0].options.headers.Range, 'bytes=10-12');
    assert.equal(seen[0].options.credentials, 'omit');
    await assert.rejects(fetchLayerData({ url: 'https://example.com/' }, storage), /Not an address/);
    await assert.rejects(fetchLayerData({ url: TRAFFIC_TILES_URL, offset: -1, length: 3 }, storage), /Bad byte range/);
    const stored = async (key) => ({ [key]: key === LAYER_URLS_KEY ? { shops: 'http://127.0.0.1:1/shops.json' } : undefined });
    await fetchLayerData({ url: 'http://127.0.0.1:1/shops.json', fresh: true }, stored);
    assert.equal(seen.at(-1).options.cache, 'no-store');
    assert.equal(seen.length, 2);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('every module the Strava layers import may be loaded by the page (web_accessible_resources)', async () => {
  const { readFile } = await import('node:fs/promises');
  const root = new URL('../../extension/', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'));
  const allowed = new Set(manifest.web_accessible_resources.flatMap((entry) => entry.resources));
  const seen = new Set();
  const visit = async (path) => {
    if (seen.has(path)) return;
    seen.add(path);
    assert.ok(allowed.has(path), `${path} is listed in web_accessible_resources`);
    const text = await readFile(new URL(path, root), 'utf8');
    for (const [, spec] of text.matchAll(/^\s*(?:import|export)\s[^;]*?from\s+'(\.[^']+)'/gms)) {
      await visit(new URL(spec, new URL(path, root)).pathname.slice(root.pathname.length));
    }
  };
  await visit('content/strava/layers.mjs');
  assert.ok(seen.has('lib/range-fetch.js'));
});
