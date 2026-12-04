import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import * as pmtiles from 'pmtiles';

import { RangeSource, fetchRange, forgetfulCache } from '../../extension/lib/range-fetch.js';

const FILE = new Uint8Array(readFileSync(new URL('../fixtures/traffic-sample.pmtiles', import.meta.url)));
const BIG = 690 * 1024 * 1024;
const waits = [0];

/**
 * A stand-in for shi-works.com: serves FILE, but answers the requests named in
 * `whole` with the whole file, as Cloudflare does for a file a server has not
 * seen lately (a 200 claiming 690 MB whose body is never read).
 */
function server({ whole = () => false, fail = () => false } = {}) {
  const log = [];
  const fetch = async (url, init) => {
    const n = log.length;
    const range = /bytes=(\d+)-(\d+)/.exec(init.headers.Range);
    const entry = { url, range: init.headers.Range, cache: init.cache, aborted: false, status: 0 };
    log.push(entry);
    init.signal.addEventListener('abort', () => (entry.aborted = true));
    if (fail(n)) {
      entry.status = 'network';
      throw new TypeError('NetworkError when attempting to fetch resource.');
    }
    if (whole(n)) {
      entry.status = 200;
      return {
        status: 200,
        headers: new Headers({ 'content-length': String(BIG), etag: '"v1"' }),
        arrayBuffer: () => assert.fail('the whole file was read'),
      };
    }
    const first = Number(range[1]);
    const last = Math.min(Number(range[2]), FILE.length - 1);
    entry.status = 206;
    return new Response(FILE.slice(first, last + 1), {
      status: 206,
      headers: { etag: '"v1"', 'content-range': `bytes ${first}-${last}/${FILE.length}` },
    });
  };
  return { fetch, log };
}

test('a range is read with one request when the server behaves', async () => {
  const { fetch, log } = server();
  const part = await fetchRange('https://tiles.test/t.pmtiles', 10, 20, { fetch, waits });
  assert.deepEqual(new Uint8Array(part.data), FILE.slice(10, 30));
  assert.equal(part.etag, '"v1"');
  assert.equal(log.length, 1);
  assert.equal(log[0].range, 'bytes=10-29');
});

test('a whole-file answer is stopped at once and the range asked for again', async () => {
  const { fetch, log } = server({ whole: (n) => n === 0 });
  const part = await fetchRange('https://tiles.test/t.pmtiles', 0, 127, { fetch, waits });
  assert.deepEqual(new Uint8Array(part.data), FILE.slice(0, 127));
  assert.equal(log.length, 2);
  assert.equal(log[0].aborted, true, 'the 690 MB download is stopped');
  assert.equal(log[1].cache, 'no-store', 'the retry goes past the browser cache');
});

test('dropped connections and server errors are retried, a few times only', async () => {
  const flaky = server({ fail: (n) => n < 2 });
  const part = await fetchRange('https://tiles.test/t.pmtiles', 5, 5, { fetch: flaky.fetch, waits });
  assert.deepEqual(new Uint8Array(part.data), FILE.slice(5, 10));

  const broken = server({ whole: () => true });
  await assert.rejects(fetchRange('https://tiles.test/t.pmtiles', 5, 5, { fetch: broken.fetch, waits }), /whole file/);
  assert.equal(broken.log.length, 4);

  let calls = 0;
  const missing = async () => {
    calls += 1;
    return new Response('no', { status: 404 });
  };
  await assert.rejects(fetchRange('https://tiles.test/t.pmtiles', 5, 5, { fetch: missing, waits }), /404/);
  assert.equal(calls, 1, 'a wrong address is not asked for again');
});

test('a small file sent whole gives the part asked for', async () => {
  const fetch = async () => new Response(FILE.slice(0, 50), { status: 200, headers: { 'content-length': '50' } });
  const part = await fetchRange('https://tiles.test/t.pmtiles', 10, 100, { fetch, waits });
  assert.deepEqual(new Uint8Array(part.data), FILE.slice(10, 50));
});

test('the caller can still cancel', async () => {
  const { fetch } = server({ whole: () => true });
  const controller = new AbortController();
  const pending = fetchRange('https://tiles.test/t.pmtiles', 0, 10, { fetch, waits: [50], signal: controller.signal });
  controller.abort(new DOMException('gone', 'AbortError'));
  await assert.rejects(pending, /gone/);
});

/** Every tile of the sample file, as z/x/y. */
async function allTiles(reader) {
  const header = await reader.getHeader();
  const tiles = [];
  for (let z = header.minZoom; z <= header.maxZoom; z++) {
    const [x0, y0] = [lngToX(header.minLon, z), latToY(header.maxLat, z)];
    const [x1, y1] = [lngToX(header.maxLon, z), latToY(header.minLat, z)];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) tiles.push([z, x, y]);
  }
  return tiles;
}
const lngToX = (lng, z) => Math.floor(((lng + 180) / 360) * 2 ** z);
const latToY = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};

test('the PMTiles reader gets every tile through a server that sometimes sends the whole file', async () => {
  const good = new pmtiles.PMTiles(new RangeSource('https://tiles.test/t.pmtiles', { fetch: server().fetch, waits }));
  const tiles = await allTiles(good);
  const expected = await Promise.all(tiles.map(([z, x, y]) => good.getZxy(z, x, y)));
  assert.ok(expected.some(Boolean), 'the sample has tiles');

  // Every third request answered with the whole file.
  const { fetch, log } = server({ whole: (n) => n % 3 === 0 });
  const reader = new pmtiles.PMTiles(new RangeSource('https://tiles.test/t.pmtiles', { fetch, waits }), forgetfulCache(pmtiles));
  for (const [i, [z, x, y]] of tiles.entries()) {
    const tile = await reader.getZxy(z, x, y);
    assert.deepEqual(tile && new Uint8Array(tile.data), expected[i] && new Uint8Array(expected[i].data), `tile ${z}/${x}/${y}`);
  }
  assert.ok(log.some((entry) => entry.status === 200));
});

test('a failed directory read is forgotten, so the next tile asks again', async () => {
  let down = false;
  const { fetch } = server({ fail: () => down });
  const source = new RangeSource('https://tiles.test/t.pmtiles', { fetch, waits: [0], tries: 1 });
  const make = (cache) => new pmtiles.PMTiles(source, cache);
  const plain = make();
  const tiles = await allTiles(plain);
  const found = await Promise.all(tiles.map(([z, x, y]) => plain.getZxy(z, x, y)));
  const [z, x, y] = tiles[found.findLastIndex(Boolean)];

  for (const [name, cache, recovers] of [
    ['library cache', new pmtiles.SharedPromiseCache(), false],
    ['forgetful cache', forgetfulCache(pmtiles), true],
  ]) {
    const reader = make(cache);
    down = true;
    await assert.rejects(reader.getZxy(z, x, y));
    down = false;
    if (recovers) assert.ok(await reader.getZxy(z, x, y), name);
    else await assert.rejects(reader.getZxy(z, x, y), undefined, `${name} keeps the failure (why forgetfulCache exists)`);
  }
});

test('after the file changes, the old header in the browser cache is not used again', async () => {
  // The browser cache still has the header of the old file ("v0"); the
  // server has the new one ("v1"), and every part not cached comes from it.
  const { fetch: serve } = server();
  const log = [];
  const fetch = async (url, init) => {
    log.push({ range: init.headers.Range, cache: init.cache });
    if (init.cache === 'default' && init.headers.Range === 'bytes=0-16383') {
      const response = await serve(url, init);
      return new Response(await response.arrayBuffer(), { status: 206, headers: { etag: '"v0"', 'content-range': response.headers.get('content-range') } });
    }
    return serve(url, init);
  };
  const reader = new pmtiles.PMTiles(new RangeSource('https://tiles.test/t.pmtiles', { fetch, waits, EtagMismatch: pmtiles.EtagMismatch }), forgetfulCache(pmtiles));
  const plain = new pmtiles.PMTiles(new RangeSource('https://tiles.test/t.pmtiles', { fetch: server().fetch, waits }));
  const tiles = await allTiles(plain);
  const found = await Promise.all(tiles.map(([z, x, y]) => plain.getZxy(z, x, y)));
  const [z, x, y] = tiles[found.findLastIndex(Boolean)];
  assert.ok(await reader.getZxy(z, x, y), 'the tile comes through after one mismatch');
  assert.equal(log.filter((entry) => entry.range === 'bytes=0-16383').at(-1).cache, 'no-store');
});
