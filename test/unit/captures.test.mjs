import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import { installFakeBrowser } from './helpers/fake-browser.mjs';

// Room for two of the test captures below, not three.
const fake = installFakeBrowser({ sessionQuotaBytes: 3000 });
const { clearCaptures, findCapture, rememberCapture } = await import('../../extension/lib/captures.js');

const url = (n) => `blob:https://example.org/${n}`;
const text = (n, length = 100) => `<gpx>${n}</gpx>`.padEnd(length, ' ');
const PREFIX = 'blob-capture:';
const stored = () =>
  [...fake.session.keys()]
    .filter((key) => key.startsWith(PREFIX))
    .map((key) => key.slice(PREFIX.length))
    .sort();
const once = { attempts: 1 };

beforeEach(() => fake.reset());

test('a capture can be read more than once', async () => {
  await rememberCapture(url(1), text(1));
  assert.equal(await findCapture(url(1), once), text(1));
  assert.equal(await findCapture(url(1), once), text(1));
  assert.deepEqual(stored(), [url(1)]);
});

test('a capture that arrives a moment after the download is still found', async () => {
  const found = findCapture(url(1), { attempts: 20, waitMs: 5 });
  setTimeout(() => rememberCapture(url(1), text(1)), 20);
  assert.equal(await found, text(1));
});

test('an unknown blob URL gives null', async () => {
  await rememberCapture(url(1), text(1));
  assert.equal(await findCapture(url(2), once), null);
});

test('only the newest three captures are kept', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  for (let n = 1; n <= 5; n++) {
    await rememberCapture(url(n), text(n));
    t.mock.timers.setTime(1_000_000 + n * 1000);
  }
  assert.deepEqual(stored(), [url(3), url(4), url(5)]);

  // Capturing the same URL again replaces it instead of pushing one out.
  await rememberCapture(url(4), text('4b'));
  assert.deepEqual(stored(), [url(3), url(4), url(5)]);
  assert.equal(await findCapture(url(4), once), text('4b'));
});

test('captures made together are all counted', async () => {
  await Promise.all([1, 2, 3, 4, 5, 6].map((n) => rememberCapture(url(n), text(n))));
  assert.equal(stored().length, 3);
});

test('a capture has no time limit', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  await rememberCapture(url(1), text(1));

  t.mock.timers.setTime(1_000_000 + 6 * 60 * 60 * 1000);
  assert.equal(await findCapture(url(1), once), text(1));

  // Later captures do not push it out until there are three newer ones.
  await rememberCapture(url(2), text(2));
  await rememberCapture(url(3), text(3));
  assert.deepEqual(stored(), [url(1), url(2), url(3)]);
});

test('when storage is full, older captures make way for the new one', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  await rememberCapture(url(1), text(1, 1200));
  t.mock.timers.setTime(1_001_000);
  await rememberCapture(url(2), text(2, 1200));
  t.mock.timers.setTime(1_002_000);
  await rememberCapture(url(3), text(3, 1200));
  assert.deepEqual(stored(), [url(3)]);
  assert.equal(await findCapture(url(3), once), text(3, 1200));
});

test('a capture too large to store is reported and leaves storage usable', async () => {
  await assert.rejects(rememberCapture(url(1), text(1, 5000)));
  assert.deepEqual(stored(), []);
  await rememberCapture(url(2), text(2));
  assert.equal(await findCapture(url(2), once), text(2));
});

test('tidying up never reads the captured files themselves', async () => {
  await rememberCapture(url(1), text(1));
  await rememberCapture(url(2), text(2));
  const read = [];
  const realGet = fake.browser.storage.session.get;
  fake.browser.storage.session.get = (keys) => {
    read.push(keys);
    return realGet(keys);
  };
  try {
    await rememberCapture(url(3), text(3));
    await rememberCapture(url(4), text(4));
  } finally {
    fake.browser.storage.session.get = realGet;
  }
  assert.deepEqual(read, ['blob-captures', 'blob-captures']);
  assert.deepEqual(stored(), [url(2), url(3), url(4)]);
});

test('clearing forgets every capture', async () => {
  await rememberCapture(url(1), text(1));
  await rememberCapture(url(2), text(2));
  await clearCaptures();
  assert.equal(fake.session.size, 0);
  assert.equal(await findCapture(url(1), once), null);

  await rememberCapture(url(3), text(3));
  assert.deepEqual(stored(), [url(3)]);
});
