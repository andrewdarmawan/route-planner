// End-to-end test for Chrome: loads the Chrome build into Chromium, downloads
// GPX files in the ways websites offer them, and checks the parts that differ
// from Firefox: the background service worker (and that stopping it loses
// nothing), messages to it, reading other sites without CORS, and the
// OpenStreetMap User-Agent rule.
//
//   npm run test:e2e:chrome
//
// It needs a Chromium that still accepts --load-extension, which Google
// Chrome itself no longer does. `npx playwright install chromium` gets one;
// set CHROME_BIN to use another. Set HEADED=1 to watch it run.

import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

import { fixture, gpx, JAPANESE_NAME, jmaTime, rainNow, requests, root, server, site, stravaMapPage, stravaPage, WIND_SPEED } from './site.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const artifacts = join(here, '.tmp');
const sitePort = new URL(site).port;

// Chrome's question for a permission asked for at run time cannot be answered
// from a test. So the extension under test is a copy of the Chrome build that
// asks for everything at install, as if each question had been answered yes.
// (The Firefox test answers the real questions.)
const extensionDir = await mkdtemp(join(tmpdir(), 'route-planner-chrome-extension-'));
await cp(join(root, 'dist', 'chrome'), extensionDir, { recursive: true });
{
  const manifestPath = join(extensionDir, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.permissions = [...manifest.permissions, ...(manifest.optional_permissions ?? [])];
  manifest.host_permissions = [...manifest.host_permissions, ...(manifest.optional_host_permissions ?? [])];
  delete manifest.optional_permissions;
  delete manifest.optional_host_permissions;
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
}

const profile = await mkdtemp(join(tmpdir(), 'route-planner-chrome-'));
const downloads = await mkdtemp(join(tmpdir(), 'route-planner-downloads-'));
await mkdir(artifacts, { recursive: true });

const context = await chromium.launchPersistentContext(profile, {
  // The full browser in its headless mode; the old headless shell has no extensions.
  channel: process.env.CHROME_BIN ? undefined : 'chromium',
  executablePath: process.env.CHROME_BIN || undefined,
  headless: !process.env.HEADED,
  viewport: { width: 1280, height: 800 },
  args: [
    `--disable-extensions-except=${extensionDir}`,
    `--load-extension=${extensionDir}`,
    // Only the test website is used. OpenStreetMap's tile host name is
    // pointed at it, to see the User-Agent that host would be sent.
    '--no-proxy-server',
    `--host-resolver-rules=MAP tile.openstreetmap.org 127.0.0.1:${sitePort}`,
  ],
});

// ----------------------------------------------------------------- helpers

const results = [];
let lastPage = null;
async function step(name, fn) {
  // STEPS=<pattern> runs only the steps whose names match, for working on one.
  if (process.env.STEPS && !new RegExp(process.env.STEPS, 'i').test(name)) return;
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`ok      ${name}`);
  } catch (error) {
    results.push({ name, ok: false });
    console.log(`FAILED  ${name}\n        ${String(error.message).split('\n').slice(0, 6).join('\n        ')}`);
    await lastPage?.screenshot({ path: join(artifacts, `chrome-failed-${results.length}.png`) }).catch(() => {});
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, message, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(message);
    await sleep(100);
  }
}

/** Run `action` and return the tab it opens. */
async function newTabAfter(action) {
  const opened = context.waitForEvent('page', { timeout: 15000 }).catch(() => null);
  await action();
  const page = await opened;
  assert.ok(page, 'no tab opened');
  lastPage = page;
  return page;
}

async function noNewTabAfter(action, waitMs = 4000) {
  const before = context.pages().length;
  await action();
  await sleep(waitMs);
  assert.equal(context.pages().length, before, 'a tab opened unexpectedly');
}

async function expectRoute(viewer, { fileName, name = 'Chichibu test loop' }) {
  await viewer.waitForSelector('body[data-route="ready"]', { timeout: 15000 });
  assert.match(viewer.url(), /^chrome-extension:\/\/[a-p]{32}\/viewer\/index\.html\?id=/);
  assert.equal(await viewer.locator('#route-name').textContent(), name);
  assert.match(await viewer.locator('#route-source').textContent(), new RegExp(fileName));
  const stats = (await viewer.locator('#stats').textContent()).replace(/\s+/g, ' ');
  assert.match(stats, /37\.3 ?km/i);
  assert.match(stats, /499 ?m/);
}

const data = (page, name) => page.evaluate((key) => document.body.dataset[key], name);

const extensionWorker = () => context.serviceWorkers().find((w) => w.url().startsWith('chrome-extension://')) ?? null;

/**
 * Stop the service worker, as Chrome does after half a minute with nothing
 * to do. `extensionPage` is any open page of the extension.
 */
async function stopWorker(extensionPage) {
  const session = await context.newCDPSession(extensionPage);
  const stopped = new Promise((resolve) => {
    session.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
      if (versions.some((v) => v.runningStatus === 'stopped')) resolve(true);
    });
  });
  await session.send('ServiceWorker.enable');
  await session.send('ServiceWorker.stopAllWorkers');
  assert.ok(await Promise.race([stopped, sleep(10000).then(() => false)]), 'the service worker did not stop');
  await session.detach();
}

// -------------------------------------------------------------------- tests

try {
  const started = extensionWorker() ?? (await context.waitForEvent('serviceworker', { timeout: 15000 }));
  // Not `new URL(…).origin`: Node gives "null" for this scheme.
  const viewerUrl = started.url().replace(/background\.js$/, 'viewer/index.html');

  // The GPX blob watchers are registered by the service worker as it starts
  // (see lib/permissions.js); a page loaded before that would not have them.
  await started.evaluate(async () => {
    for (let i = 0; i < 100 && (await chrome.scripting.getRegisteredContentScripts()).length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 50));
  });
  const sitePage = context.pages()[0] ?? (await context.newPage());
  // Playwright renames downloads by default; keep the names websites give them.
  const browserSession = await context.newCDPSession(sitePage);
  await browserSession.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  await sitePage.goto(site);
  await sitePage.waitForSelector('body[data-ready="yes"]');

  const openViewer = async () => {
    const page = await context.newPage();
    lastPage = page;
    await page.goto(viewerUrl);
    return page;
  };
  const openFixture = async (page) => {
    await page.setInputFiles('#file-input', fixture);
    await page.waitForSelector('body[data-route="ready"]', { timeout: 10000 });
    await page.waitForSelector('body[data-map="ready"]', { timeout: 15000 });
  };

  await step('the Chrome build loads, with its background script as a service worker', async () => {
    assert.match(started.url(), /^chrome-extension:\/\/[a-p]{32}\/background\.js$/);
    const manifest = await started.evaluate(() => chrome.runtime.getManifest());
    assert.equal(manifest.background.service_worker, 'background.js');
    assert.ok(!manifest.permissions.includes('webRequestBlocking'));
  });

  await step('a direct link to a .gpx file opens the viewer', async () => {
    const viewer = await newTabAfter(() => sitePage.click('#direct'));
    await expectRoute(viewer, { fileName: 'route.*\\.gpx' });
    // "Show in folder" appears once the download has been checked.
    await viewer.waitForSelector('#show-file:not([hidden])', { timeout: 5000 });
    await viewer.close();
  });

  await step('a blob: download built in the page opens the viewer', async () => {
    const viewer = await newTabAfter(() => sitePage.click('#blob'));
    await expectRoute(viewer, { fileName: 'blob-route.*\\.gpx' });
    await viewer.close();
  });

  await step('with the service worker stopped, the same blob: URL still opens the viewer', async () => {
    // What was noticed in the page has to outlive the worker that noted it.
    const page = await openViewer();
    await stopWorker(page);
    await page.close();
    const viewer = await newTabAfter(() => sitePage.click('#blob-again'));
    await expectRoute(viewer, { fileName: 'blob-route.*\\.gpx' });
    await viewer.close();
  });

  await step('a Shift_JIS file keeps its Japanese name, from a link and from a blob', async () => {
    let viewer = await newTabAfter(() => sitePage.click('#sjis'));
    await expectRoute(viewer, { fileName: 'sjis.*\\.gpx', name: JAPANESE_NAME });
    await viewer.close();
    viewer = await newTabAfter(() => sitePage.click('#blob-sjis'));
    await expectRoute(viewer, { fileName: 'blob-sjis.*\\.gpx', name: JAPANESE_NAME });
    await viewer.close();
  });

  await step('a data: URL download, which Chrome reports cut short, asks for the file instead of showing part of it', async () => {
    const viewer = await newTabAfter(() => sitePage.click('#data'));
    await viewer.waitForURL(/missing=data-route/, { timeout: 10000 });
    const message = viewer.locator('#empty-message');
    await message.waitFor({ state: 'visible', timeout: 10000 });
    assert.match(await message.textContent(), /data-route.*could not be read automatically/);
    await viewer.close();
  });

  await step('a file that cannot be read back asks for it to be dropped in', async () => {
    const viewer = await newTabAfter(() => sitePage.click('#once'));
    await viewer.waitForURL(/missing=once/, { timeout: 10000 });
    const message = viewer.locator('#empty-message');
    await message.waitFor({ state: 'visible', timeout: 10000 });
    assert.match(await message.textContent(), /once.*could not be read automatically/);
    await viewer.waitForSelector('#empty-show:not([hidden])', { timeout: 5000 });
    await viewer.close();
  });

  await step('a download that is not GPX is ignored', async () => {
    await noNewTabAfter(() => sitePage.click('#other'));
  });

  await step('the viewer draws the map, markers and profile inside the extension', async () => {
    const viewer = await newTabAfter(() => sitePage.click('#direct'));
    await expectRoute(viewer, { fileName: 'route.*\\.gpx' });
    assert.ok(await viewer.locator('#profile-panel').isVisible());
    await viewer.waitForSelector('body[data-map="ready"]', { timeout: 15000 });
    await until(async () => (await viewer.locator('.maplibregl-marker').count()) >= 3, 'the map never added its markers');
    await sleep(1000);
    await viewer.screenshot({ path: join(artifacts, 'chrome-viewer-map.png') });
    await viewer.close();
  });

  await step('a file opened in the viewer is saved by the service worker, even from a cold start', async () => {
    const page = await openViewer();
    await page.waitForSelector('#recent-list a', { timeout: 10000 });
    // direct, blob, blob again, Shift_JIS twice, direct again
    assert.equal(await page.locator('#recent-list a').count(), 6);
    await stopWorker(page);
    await page.setInputFiles('#file-input', join(root, 'test', 'fixtures', 'route-no-elevation.gpx'));
    await page.waitForSelector('body[data-route="ready"]', { timeout: 10000 });
    assert.equal(await page.locator('#route-name').textContent(), 'Flat route without elevation');
    await page.waitForURL(/\?id=/, { timeout: 5000 });
    await page.reload();
    await page.waitForSelector('body[data-route="ready"]', { timeout: 10000 });
    assert.equal(await page.locator('#route-name').textContent(), 'Flat route without elevation');
    await page.close();
  });

  await step('clicking the map offers Street View at that spot', async () => {
    const page = await openViewer();
    await openFixture(page);
    await sleep(500);
    await page.mouse.click(640, 400);
    const link = page.locator('.spot-popup a.street-view');
    await link.waitFor({ timeout: 5000 });
    const url = new URL(await link.getAttribute('href'));
    assert.equal(`${url.origin}${url.pathname}`, 'https://www.google.com/maps/@');
    assert.equal(url.searchParams.get('map_action'), 'pano');
    // And Google Maps itself, at the same spot and zoom.
    const mapUrl = new URL(await page.locator('.spot-popup a.google-maps').getAttribute('href'));
    assert.equal(`${mapUrl.origin}${mapUrl.pathname}`, 'https://www.google.com/maps/@');
    assert.equal(mapUrl.searchParams.get('map_action'), 'map');
    assert.equal(mapUrl.searchParams.get('center'), url.searchParams.get('viewpoint'));
    assert.match(mapUrl.searchParams.get('zoom'), /^1[0-4]$/);
    await page.close();
  });

  await step('the traffic layer reads tiles from a host that sends no CORS headers', async () => {
    const page = await openViewer();
    await page.evaluate((url) => localStorage.setItem('traffic-url', url), `${site}traffic.pmtiles`);
    await page.reload();
    try {
      await openFixture(page);
      await sleep(500);
      assert.equal(requests.traffic, 0, 'the tile host was contacted before the layer was switched on');
      await page.click('#traffic-toggle');
      await until(async () => Number(await data(page, 'trafficRoads')) > 0, 'no roads from the traffic tiles reached the map');
      assert.match(await page.locator('.maplibregl-ctrl-attrib').innerText(), /国土交通省/);
      await sleep(500);
      await page.screenshot({ path: join(artifacts, 'chrome-viewer-traffic.png') });
      // The roads' colour can be chosen, and is kept.
      const firstSwatch = () => page.evaluate(() => getComputedStyle(document.querySelector('#legend-list li .swatch i')).borderTopColor);
      assert.equal(await firstSwatch(), 'rgb(245, 154, 200)');
      await page.getByRole('button', { name: 'Brown' }).click();
      assert.equal(await firstSwatch(), 'rgb(226, 189, 140)');
      assert.equal(await page.evaluate(() => localStorage.getItem('traffic-colour')), 'brown');
      await sleep(500);
      assert.ok(Number(await data(page, 'trafficRoads')) > 0);
    } finally {
      await page.evaluate(() => {
        localStorage.removeItem('traffic-url');
        localStorage.removeItem('traffic-colour');
        localStorage.removeItem('traffic');
      });
    }
    await page.close();
  });

  await step('the rain layer loads its times and pictures, and steps to the forecast', async () => {
    const page = await openViewer();
    await page.evaluate((url) => localStorage.setItem('rain-url', url), `${site}jma`);
    await page.reload();
    try {
      await openFixture(page);
      await sleep(500);
      assert.deepEqual(requests.rain, { lists: 0, tiles: 0, odd: 0, slow: 0 }, 'the rain site was contacted before the layer was switched on');
      await page.click('#rain-toggle');
      await page.waitForSelector('body[data-rain="on"]', { timeout: 10000 });
      assert.equal(await data(page, 'rainFrame'), jmaTime(rainNow));
      await until(async () => Number(await data(page, 'rainTiles')) > 0, 'no rain picture reached the map');
      assert.match(await page.locator('.maplibregl-ctrl-attrib').innerText(), /気象庁/);
      const before = Number(await data(page, 'rainTiles'));
      await page.locator('#rain-slider').fill('24');
      await until(async () => (await data(page, 'rainFrame')) === jmaTime(rainNow + 60 * 60000), 'the slider did not reach the forecast', 5000);
      assert.match(await page.locator('#rain-label').textContent(), /60 min later, forecast$/);
      await until(async () => Number(await data(page, 'rainTiles')) > before, 'the forecast picture never loaded');
      // Zoomed out to a level the site has no pictures for, they are cut from the level above.
      for (let i = 0; i < 6 && Number(await data(page, 'rainTileZoom')) % 2 === 0; i++) {
        await page.click('.maplibregl-ctrl-zoom-out');
        await sleep(1000);
      }
      assert.equal(Number(await data(page, 'rainTileZoom')) % 2, 1, 'zooming out never reached an odd zoom level');
      assert.equal(requests.rain.odd, 0, 'a zoom level the site has no pictures for was asked for');
      await page.screenshot({ path: join(artifacts, 'chrome-viewer-rain.png') });
    } finally {
      await page.evaluate(() => {
        localStorage.removeItem('rain-url');
        localStorage.removeItem('rain');
      });
    }
    await page.close();
  });

  await step('the wind layer draws arrows from the forecast, a time slider, and the headwind and tailwind along the route', async () => {
    const page = await openViewer();
    await page.evaluate((url) => localStorage.setItem('wind-url', url), `${site}open-meteo/v1/forecast`);
    await page.reload();
    try {
      await openFixture(page);
      await sleep(500);
      const asked = requests.wind.calls;
      assert.equal(await page.locator('#wind-route').isVisible(), false);
      await page.click('#wind-toggle');
      await page.waitForSelector('body[data-wind="on"]', { timeout: 10000 });
      await until(async () => Number(await data(page, 'windArrows')) > 0, 'no wind arrows reached the map');
      assert.ok(requests.wind.calls > asked, 'Open-Meteo was not asked');
      assert.ok(requests.wind.places <= 400, `${requests.wind.places} places asked about`);
      assert.ok(Number(await data(page, 'windArrows')) > 3);
      // The wind flows over the map: streaks on a wash of colour.
      await until(async () => Number(await data(page, 'windStreaks')) > 100, 'no wind streaks on the map');
      assert.ok(await page.evaluate(() => document.querySelectorAll('#map .route-planner-wind-wash, #map .route-planner-wind-streaks').length === 2));
      // The route shows through the wind, so its headwind and tailwind colours match the legend:
      // nothing of the wash or streaks where a distance marker sits on it.
      await sleep(300);
      const overRoute = await page.evaluate(() => {
        const marker = document.querySelector('.marker-km');
        const out = [];
        for (const canvas of document.querySelectorAll('#map .route-planner-wind-wash, #map .route-planner-wind-streaks')) {
          const box = marker.getBoundingClientRect();
          const area = canvas.getBoundingClientRect();
          const scale = canvas.width / area.width;
          const x = Math.round((box.left + box.width / 2 - area.left) * scale);
          const y = Math.round((box.top + box.height / 2 - area.top) * scale);
          out.push(canvas.getContext('2d').getImageData(x, y, 1, 1).data[3]);
        }
        return out;
      });
      assert.deepEqual(overRoute, [0, 0], 'the wind is drawn over the route');
      // Let go of a drag and start another at once: the wind stays hidden until the map stops.
      {
        const box = await page.locator('#map').boundingBox();
        const x = box.x + box.width * 0.3;
        const y = box.y + box.height * 0.6;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 60, y, { steps: 5 });
        await page.mouse.up();
        await sleep(100);
        await page.mouse.down();
        const seen = [];
        for (let i = 0; i < 12; i++) {
          await page.mouse.move(x + 60 + i * 8, y + i * 3);
          await sleep(80);
          seen.push(await page.evaluate(() => document.querySelector('#map .route-planner-wind-streaks').style.opacity));
        }
        await page.mouse.up();
        assert.ok(seen.every((o) => o === '0'), `the wind showed mid-drag: ${seen}`);
        await until(async () => (await page.evaluate(() => document.querySelector('#map .route-planner-wind-streaks').style.opacity)) === '1', 'the wind did not come back once the map stopped');
      }
      assert.match(await page.locator('.maplibregl-ctrl-attrib').innerText(), /Open-Meteo/);
      assert.match(await page.locator('#wind-label').textContent(), /now$/);
      assert.equal(await page.locator('#wind-scale li').count(), 6);

      // Along the route: into the north wind on the way up, with it behind on the way down.
      await page.waitForSelector('body[data-wind-route="ready"]', { timeout: 10000 });
      assert.equal(await page.locator('#wind-route').isVisible(), true);
      const summary = await page.locator('#wind-route-summary').textContent();
      const head = Number(/Headwind (\d+)%/.exec(summary)?.[1]);
      const tail = Number(/tailwind (\d+)%/.exec(summary)?.[1]);
      assert.ok(head > 10 && tail > 10, summary);
      assert.match(summary, new RegExp(`Strongest headwind [3-5]\\.\\d m/s`));
      assert.match(summary, /Gusts up to 9 m\/s/);
      // The readout under the profile says what the wind does there.
      const profile = await page.locator('#profile').boundingBox();
      await page.mouse.move(profile.x + profile.width * 0.1, profile.y + profile.height / 2);
      await until(async () => /Wind (Headwind|Tailwind|Little)/.test(await page.locator('#profile-readout').textContent()), 'the readout says nothing about the wind');

      // A later start moves the arrows to that hour, and finishes later.
      const finish = /Finish about (.+?)\./.exec(summary)[1];
      const start = await page.locator('#wind-start').inputValue();
      const later = new Date(new Date(start).getTime() + 5 * 3600000);
      const pad = (n) => String(n).padStart(2, '0');
      await page.locator('#wind-start').fill(`${later.getFullYear()}-${pad(later.getMonth() + 1)}-${pad(later.getDate())}T${pad(later.getHours())}:00`);
      await page.locator('#wind-start').blur();
      await until(async () => !(await page.locator('#wind-route-summary').textContent()).includes(finish), 'a later start did not change the finish');
      assert.match(await page.locator('#wind-label').textContent(), /in [56] h$/);
      // A slower speed is kept for next time.
      await page.locator('#wind-speed').fill('15');
      await page.locator('#wind-speed').blur();
      await until(async () => (await page.evaluate(() => localStorage.getItem('wind-speed'))) === '15', 'the speed was not kept');

      // The slider goes up to three days ahead, and Now comes back.
      await page.locator('#wind-slider').fill('72');
      assert.match(await page.locator('#wind-label').textContent(), /in 3 days$/);
      await page.click('#wind-now');
      assert.match(await page.locator('#wind-label').textContent(), /now$/);

      // A click on the map tells the wind there.
      const map = await page.locator('#map').boundingBox();
      await page.mouse.click(map.x + map.width / 2 + 120, map.y + map.height / 2 + 120);
      const popup = page.locator('.wind-popup');
      await popup.waitFor({ timeout: 5000 });
      assert.match(await popup.textContent(), new RegExp(`${WIND_SPEED}\\.0 m/s \\(18 km/h\\) from the N, gusts 9 m/s`));
      await page.screenshot({ path: join(artifacts, 'chrome-viewer-wind.png') });
      await page.keyboard.press('Escape');

      // Moving the map back where it was asks for nothing new.
      const calls = requests.wind.calls;
      await page.click('.maplibregl-ctrl-zoom-out');
      await sleep(1200);
      await page.click('.maplibregl-ctrl-zoom-in');
      await sleep(1200);
      const afterBack = requests.wind.calls;
      assert.ok(afterBack - calls <= 2, `${afterBack - calls} requests for two zooms`);
      await page.click('.maplibregl-ctrl-zoom-out');
      await sleep(1200);
      assert.equal(requests.wind.calls, afterBack, 'a view already seen was asked for again');

      // Switched off, it goes, with the route back to blue.
      await page.click('#wind-toggle');
      await page.waitForSelector('body[data-wind="off"]', { timeout: 5000 });
      assert.equal(await page.locator('#legend-wind').isVisible(), false);
    } finally {
      await page.evaluate(() => {
        localStorage.removeItem('wind-url');
        localStorage.removeItem('wind');
        localStorage.removeItem('wind-speed');
      });
    }
    await page.close();
  });

  await step("the wind layer says when Open-Meteo's allowance for the day is used up", async () => {
    const page = await openViewer();
    await page.evaluate((url) => {
      localStorage.setItem('wind-url', url);
      localStorage.setItem('wind', 'on');
    }, `${site}open-meteo-used-up/v1/forecast`);
    await page.reload();
    try {
      await page.waitForSelector('body[data-wind="failed"]', { timeout: 15000 });
      assert.match(await page.locator('#wind-problem').textContent(), /allowance for today is used up/);
    } finally {
      await page.evaluate(() => {
        localStorage.removeItem('wind-url');
        localStorage.removeItem('wind');
      });
    }
    await page.close();
  });

  await step('the shops layer downloads its data once and a clicked badge says what it is', async () => {
    const page = await openViewer();
    await page.evaluate((url) => localStorage.setItem('shops-url', url), `${site}shops-japan.json`);
    await page.reload();
    try {
      await openFixture(page);
      await sleep(500);
      assert.equal(requests.shops, 0, 'the shops data was downloaded before the layer was switched on');
      await page.click('#shops-toggle');
      await page.waitForSelector('body[data-shops="on"]', { timeout: 10000 });
      assert.equal(await data(page, 'shopsCount'), '5');
      await until(async () => Number(await data(page, 'shopsDrawn')) === 5, 'the badges never reached the map');
      await page.screenshot({ path: join(artifacts, 'chrome-viewer-shops.png') });
      const start = await page.locator('.marker-start').boundingBox();
      await page.mouse.click(start.x + start.width / 2, start.y + start.height / 2);
      const popup = page.locator('.spot-popup .shop-popup');
      await popup.waitFor({ timeout: 5000 });
      assert.match(await popup.innerText(), /セブン-イレブン 秩父テスト店[\s\S]*7-Eleven[\s\S]*Open 24 hours/);
      assert.equal(await popup.locator('a').getAttribute('href'), 'https://www.openstreetmap.org/node/101');
      assert.equal(requests.shops, 1);
      // Switching the layer off takes the shop's popup with it.
      await page.click('#shops-toggle');
      await page.waitForSelector('body[data-shops="off"]', { timeout: 5000 });
      assert.equal(await page.locator('.spot-popup').count(), 0);
    } finally {
      await page.evaluate(() => {
        localStorage.removeItem('shops-url');
        localStorage.removeItem('shops');
      });
    }
    await page.close();
  });

  await step('the blossom layer shows its spots as they look on a chosen day, and a clicked spot gives its dates', async () => {
    const page = await openViewer();
    await page.evaluate(
      ([spots, dates]) => {
        localStorage.setItem('seasons-spots-url', spots);
        localStorage.setItem('seasons-dates-url', dates);
      },
      [`${site}seasons-spots-japan.json`, `${site}seasons-dates-japan.json`],
    );
    await page.reload();
    try {
      await openFixture(page);
      await sleep(500);
      assert.deepEqual(requests.seasons, { spots: 0, dates: 0 }, 'the seasons data was downloaded before a layer was switched on');

      // The toolbar is wide with two more switches. The route's card keeps
      // clear of it, however long the route's name and with every button showing.
      const cardGap = () =>
        page.evaluate(() => document.getElementById('toolbar').getBoundingClientRect().left - document.getElementById('summary').getBoundingClientRect().right);
      const shortName = await page.evaluate(() => {
        const name = document.getElementById('route-name');
        const was = name.textContent;
        name.textContent = '箱根の椿ラインと芦ノ湖スカイラインをまわる長い名前のルート'.repeat(3);
        for (const id of ['show-file', 'open-in-strava']) document.getElementById(id).hidden = false;
        return was;
      });
      await until(async () => (await cardGap()) >= 8, 'the toolbar covers the route card');
      await page.evaluate((was) => {
        document.getElementById('route-name').textContent = was;
        for (const id of ['show-file', 'open-in-strava']) document.getElementById(id).hidden = true;
      }, shortName);

      await page.click('#blossom-toggle');
      await page.waitForSelector('body[data-blossom="on"]', { timeout: 10000 });
      // Three cherry spots; the ginkgos and the maples belong to the other layer.
      assert.equal(await data(page, 'blossomCount'), '3');
      await until(async () => Number(await data(page, 'blossomDrawn')) === 3, 'the cherry spots never reached the map');
      assert.deepEqual(requests.seasons, { spots: 1, dates: 1 });
      assert.equal(await page.locator('#legend-autumn').isVisible(), false);

      // 2 April 2027: the tree and the park are in full bloom; the hill, 600 m up, is not yet.
      await page.fill('#blossom-day', '2027-04-02');
      await page.waitForSelector('body[data-blossom-day="2027-04-02"]', { timeout: 5000 });
      assert.equal(await data(page, 'blossomBest'), '2');
      await until(async () => Number(await data(page, 'blossomDrawn')) === 3, 'the spots never came back after the day was changed');
      const start = await page.locator('.marker-start').boundingBox();
      await page.mouse.click(start.x + start.width / 2, start.y + start.height / 2);
      const popup = page.locator('.spot-popup .season-popup');
      await popup.waitFor({ timeout: 5000 });
      assert.match(await popup.innerText(), /試験の一本桜[\s\S]*Full bloom on 2 Apr[\s\S]*Blooms about 2\d Mar[\s\S]*Worked out from 熊谷[\s\S]*3 days early[\s\S]*Reports from the places themselves: tenki\.jp/);
      assert.deepEqual(await popup.locator('a').evaluateAll((links) => links.map((link) => link.href)), ['https://www.openstreetmap.org/node/201', 'https://tenki.jp/sakura/']);

      await until(async () => Number(await data(page, 'blossomDrawn')) === 3, 'the spots never came back');
      await page.screenshot({ path: join(artifacts, 'chrome-viewer-blossom.png') });

      // Another day takes a popup, which was about the day before, with it.
      await page.locator('.maplibregl-popup-close-button').click();
      await page.mouse.click(start.x + start.width / 2, start.y + start.height / 2);
      await popup.waitFor({ timeout: 5000 });
      await page.fill('#blossom-day', '2026-11-22');
      await page.waitForSelector('body[data-blossom-day="2026-11-22"]', { timeout: 5000 });
      assert.equal(await page.locator('.spot-popup').count(), 0);
      assert.equal(await data(page, 'blossomBest'), '0');
      await page.click('#blossom-today');
      await until(async () => (await page.locator('#blossom-today').isDisabled()), '"Today" did not go back to today');

      // The credits show while the layer does, once, and go with it.
      const credit = () => page.locator('.maplibregl-ctrl-attrib').innerText();
      assert.match(await credit(), /出典：気象庁ホームページ[\s\S]*国土地理院 標高タイル/);
      assert.equal((await credit()).match(/気象庁/g).length, 1, await credit());
      // On the OpenStreetMap base map its credit is shown once, not once for the map and once for each layer.
      await page.selectOption('#basemap', 'osm');
      await until(async () => /OpenStreetMap contributors/.test(await credit()), 'the OpenStreetMap credit never showed');
      await sleep(500);
      assert.equal((await credit()).match(/OpenStreetMap contributors/g).length, 1, await credit());
      await page.selectOption('#basemap', 'gsi-pale');
      await page.click('#blossom-toggle');
      await page.waitForSelector('body[data-blossom="off"]', { timeout: 5000 });
      await until(async () => !/気象庁/.test(await credit()), 'the credit stayed after the layer was switched off');
    } finally {
      await page.evaluate(() => {
        for (const key of ['seasons-spots-url', 'seasons-dates-url', 'seasons', 'blossom', 'autumn']) localStorage.removeItem(key);
      });
    }
    await page.close();
  });

  await step('OpenStreetMap tile requests from the viewer name the app, and no others do', async () => {
    // The rule is kept by the browser, so it applies with the worker asleep.
    const page = await openViewer();
    await stopWorker(page);
    requests.osmAgents.length = 0;
    const tile = 'http://tile.openstreetmap.org/0/0/0.png';
    assert.equal(await page.evaluate((url) => fetch(url).then((r) => r.text()), tile), 'tile');
    await page.evaluate((url) => new Promise((resolve) => {
      const image = new Image();
      image.onload = image.onerror = resolve;
      image.src = `${url}?image`;
    }), tile);
    assert.equal(requests.osmAgents.length, 2, 'the stand-in tile host was not reached');
    for (const agent of requests.osmAgents) {
      assert.match(agent, /^RoutePlannerTools\/[\d.]+ \(\+https:\/\/github\.com\/andrewdarmawan\/route-planner\)$/);
    }
    requests.osmAgents.length = 0;
    await sitePage.evaluate((url) => fetch(url).then((r) => r.text()), tile);
    assert.equal(requests.osmAgents.length, 1);
    assert.match(requests.osmAgents[0], /Chrome\//);
    await page.close();
  });

  await step('"Open in Strava" hands the route to the route builder tab, which uploads it', async () => {
    // A stand-in for Strava's route builder at Strava's address, so the
    // extension's own scripts run on it as they would on the real page.
    const standIn = stravaPage.toString('utf8').replace(".get('variant')", ".get('variant') ?? 'input'");
    assert.notEqual(standIn, stravaPage.toString('utf8'));
    await context.route('https://www.strava.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: standIn }),
    );
    const page = await openViewer();
    await page.setInputFiles('#file-input', fixture);
    await page.waitForSelector('body[data-route="ready"]', { timeout: 10000 });
    await page.waitForURL(/\?id=/, { timeout: 5000 });
    await stopWorker(page);
    const strava = await newTabAfter(() => page.click('#open-in-strava'));
    await strava.waitForURL('https://www.strava.com/maps/create', { timeout: 10000 });
    const received = await until(async () => JSON.parse((await data(strava, 'received')) ?? 'null'), 'the route never reached the upload', 20000);
    assert.equal(received.name, 'loop.gpx');
    assert.equal(received.text, gpx.toString('utf8'));
    assert.equal(await data(strava, 'wrongButton'), undefined);
    // Loaded once: a reload does not load it again.
    await sleep(500);
    await strava.reload();
    await sleep(3000);
    assert.equal(await data(strava, 'received'), undefined, 'the route was loaded a second time');
    await strava.close();
    await page.close();
    await context.unroute('https://www.strava.com/**');
  });

  await step('"Google Maps here" on a Strava map page opens Google Maps at the same place, in one tab', async () => {
    // Stand-ins at Strava's and Google's addresses: the extension's own
    // script runs on the first as it would on the real page, and nothing is
    // sent to the second.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    const html = (title) => ({ status: 200, contentType: 'text/html', body: `<!doctype html><title>${title}</title><div id="map"></div>` });
    await context.route('https://www.strava.com/**', (route) =>
      /\/tiles\//.test(route.request().url()) ? route.fulfill({ status: 200, contentType: 'image/png', body: png }) : route.fulfill(html('Map stand-in')),
    );
    await context.route('https://www.google.com/**', (route) => route.fulfill(html('Google Maps stand-in')));
    await context.route('https://shop.example/**', (route) => route.fulfill(html('A shop')));
    const viewer = await openViewer();
    const strava = await context.newPage();
    // Strava's main Maps page: no slash after "maps".
    await strava.goto('https://www.strava.com/maps?sport=Ride#12.4/35.9917/139.0855');
    // Playwright looks inside the button's shadow root, which keeps Strava's styles off it.
    const button = strava.locator('[data-route-planner="google-maps"] button');
    await button.waitFor({ timeout: 10000 });
    assert.equal(await button.textContent(), 'Google Maps here');
    // Bottom right, clear of Strava's controls on the left.
    const box = await button.boundingBox();
    const size = strava.viewportSize();
    assert.ok(box.x > size.width / 2 && box.y > size.height / 2, `the button is at ${box.x}, ${box.y}`);

    // Where the map does not fill the window, as in the route builder with
    // the route's numbers under it, the button keeps to the map's corner.
    await strava.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.style.cssText = 'position: fixed; left: 0; top: 0; width: 900px; height: 500px;';
      document.body.append(canvas);
    });
    await until(async () => {
      const b = await button.boundingBox();
      return b.x + b.width <= 900 && b.y + b.height <= 500 && b.x + b.width > 850 && b.y + b.height > 430;
    }, 'the button did not move into the corner of the map', 5000);

    // GL zoom 12.4 is Google's 13.4.
    const google = await newTabAfter(() => button.click());
    await google.waitForURL('https://www.google.com/maps/@?api=1&map_action=map&center=35.991700%2C139.085500&zoom=13', { timeout: 10000 });

    // Strava moves to the route builder without loading a page, and the map
    // moves; the same tab follows, even after the service worker has slept.
    await stopWorker(viewer);
    await strava.bringToFront();
    await strava.evaluate(() => {
      history.pushState(null, '', '/maps/create?sport=Ride');
      location.hash = '#14/35.1000/139.2000';
    });
    assert.equal(await button.isVisible(), true);
    await noNewTabAfter(() => button.click(), 1500);
    await google.waitForURL('https://www.google.com/maps/@?api=1&map_action=map&center=35.100000%2C139.200000&zoom=15', { timeout: 10000 });

    // When Strava moves on to a page that is not a map, the button goes, and comes back with the map.
    await strava.evaluate(() => history.pushState(null, '', '/dashboard'));
    await button.waitFor({ state: 'hidden', timeout: 5000 });
    await strava.evaluate(() => history.pushState(null, '', '/maps/create#14/35.1000/139.2000'));
    await button.waitFor({ state: 'visible', timeout: 5000 });

    // The Google Maps tab goes on to a shop's own site. That page is left
    // alone: the next click opens a new tab, and that one is moved from then on.
    await google.goto('https://shop.example/opening-hours');
    await strava.bringToFront();
    const second = await newTabAfter(() => button.click());
    await second.waitForURL(/center=35\.100000%2C139\.200000/, { timeout: 10000 });
    assert.equal(google.url(), 'https://shop.example/opening-hours');
    await google.close();

    // With the Google Maps tab closed, the next click opens a new one.
    await second.close();
    await strava.bringToFront();
    const third = await newTabAfter(() => button.click());
    await third.waitForURL(/center=35\.100000%2C139\.200000/, { timeout: 10000 });

    // No position in the address and no tiles yet: nothing to go on, so it says so and opens nothing.
    await strava.bringToFront();
    await strava.goto('https://www.strava.com/maps/create');
    await button.waitFor({ timeout: 10000 });
    await noNewTabAfter(() => button.click(), 1500);
    const problem = strava.locator('[data-route-planner="google-maps"] p');
    await problem.waitFor({ state: 'visible', timeout: 5000 });
    assert.match(await problem.textContent(), /could not tell where this map is looking/);
    assert.match(third.url(), /center=35\.100000%2C139\.200000/);

    // Then the map loads picture tiles, and their addresses say where it is.
    await strava.evaluate(async () => {
      const loads = [];
      for (const x of [3630, 3631, 3632]) {
        for (const y of [1607, 1608]) {
          const img = new Image();
          loads.push(new Promise((resolve) => (img.onload = img.onerror = resolve)));
          img.src = `https://www.strava.com/tiles/ride/12/${x}/${y}.png?token=secret`;
        }
      }
      await Promise.all(loads);
    });
    await sleep(500);
    await noNewTabAfter(() => button.click(), 1500);
    await third.waitForURL('https://www.google.com/maps/@?api=1&map_action=map&center=36.031300%2C139.174805&zoom=12', { timeout: 10000 });
    assert.equal(await problem.isVisible(), false);

    await third.close();
    await strava.close();
    await viewer.close();
    await context.unroute('https://www.strava.com/**');
    await context.unroute('https://www.google.com/**');
    await context.unroute('https://shop.example/**');
  });

  await step('the autumn layer shows what the places near the middle of the map report today, as maple leaves', async () => {
    const page = await openViewer();
    await page.evaluate(
      async ([site]) => {
        localStorage.setItem('seasons-spots-url', `${site}seasons-spots-japan.json`);
        localStorage.setItem('seasons-dates-url', `${site}seasons-dates-japan.json`);
        // Before version 0.13 the reports had a switch of their own; it is forgotten.
        localStorage.setItem('autumn-reports', 'on');
        // Stand-ins for tenki.jp and the two lookups.
        localStorage.setItem('reports-url', `${site}tenki`);
        localStorage.setItem('geocoder-url', `${site}gsi/search`);
        localStorage.setItem('reverse-geocoder-url', `${site}gsi/reverse`);
        await chrome.storage.local.remove('autumnReports');
      },
      [site],
    );
    await page.reload();
    try {
      await openFixture(page);
      const before = { ...requests.reports };
      const seasonsBefore = { ...requests.seasons };
      const since = () => Object.fromEntries(Object.entries(requests.reports).map(([key, value]) => [key, value - before[key]]));
      await sleep(1500);
      assert.equal(await page.locator('#autumn-toggle').isChecked(), false, 'the layer starts switched off');
      assert.equal(await page.locator('#legend-autumn').isVisible(), false);
      assert.deepEqual(since(), { listings: 0, places: 0, searches: 0, reverse: 0 }, 'tenki.jp was read before the layer was switched on');

      // Switched on: the prefecture in the middle of the map is asked for, its
      // two listing pages are read. The place on tenki.jp's map needs nothing
      // more; the two that are not have their own page read once, and the one
      // with an address is looked up. No OpenStreetMap spots are downloaded.
      await page.click('#autumn-toggle');
      await page.waitForSelector('body[data-autumn-reports="on"]', { timeout: 30000 });
      assert.deepEqual(requests.seasons, seasonsBefore, 'the OpenStreetMap spots were downloaded for autumn');
      assert.deepEqual(since(), { listings: 2, places: 2, searches: 1, reverse: 1 });
      assert.equal(await data(page, 'autumnReportsPlaced'), '2');
      await until(async () => Number(await data(page, 'autumnReportsDrawn')) === 2, 'the reports never reached the map');
      assert.match(await page.locator('#autumn-note').innerText(), /^埼玉県: 3 places, reported \d{1,2} [A-Z][a-z]{2}, 15:00\. 1 could not be found on the map\.$/);
      // A key of five leaves, one for each state; and leaves, not discs, on the map.
      assert.equal(await page.locator('#autumn-list li svg.maple-leaf').count(), 5);
      assert.deepEqual(
        await page.evaluate(() => [...document.querySelectorAll('#autumn-list li')].map((row) => row.querySelector('path').getAttribute('fill'))),
        ['#5c9e3f', '#f0b400', '#e03131', '#a8623a', '#868e96'],
      );
      assert.match(await page.locator('.maplibregl-ctrl-attrib').innerText(), /tenki\.jp（日本気象協会）[\s\S]*国土地理院 住所検索/);
      await page.screenshot({ path: join(artifacts, 'chrome-viewer-autumn-reports.png') });

      // The first place is on the route's start: a click says what it reported, and links to its page.
      const start = await page.locator('.marker-start').boundingBox();
      const clickStart = () => page.mouse.click(start.x + start.width / 2, start.y + start.height / 2);
      await clickStart();
      const popup = page.locator('.spot-popup .report-popup');
      await popup.waitFor({ timeout: 5000 });
      assert.match(
        await popup.innerText(),
        /長瀞[\s\S]*長瀞町[\s\S]*At its best \(紅葉見頃\)[\s\S]*Usually at its best 11月上旬～11月下旬[\s\S]*Reported \d{1,2} [A-Z][a-z]{2}, 15:00 by the place itself, on tenki\.jp\./,
      );
      assert.equal(await popup.locator('a').getAttribute('href'), `${site}tenki/kouyou/3/14/90001.html`);
      await page.screenshot({ path: join(artifacts, 'chrome-viewer-autumn-report-popup.png') });

      // The choice is kept, and so is what was read: a new visit asks tenki.jp nothing.
      await page.reload();
      await openFixture(page);
      await page.waitForSelector('body[data-autumn-reports="on"]', { timeout: 20000 });
      assert.equal(await page.locator('#autumn-toggle').isChecked(), true);
      assert.equal(await page.evaluate(() => localStorage.getItem('autumn-reports')), null);
      assert.equal(await data(page, 'autumnReportsPlaced'), '2');
      assert.deepEqual(since(), { listings: 2, places: 2, searches: 1, reverse: 1 });

      // Switched off, they leave the map, their popup and the credits.
      await clickStart();
      await popup.waitFor({ timeout: 5000 });
      await page.click('#autumn-toggle');
      await page.waitForSelector('body[data-autumn-reports="off"]', { timeout: 5000 });
      assert.equal(await page.locator('.spot-popup').count(), 0);
      await until(async () => !/tenki\.jp/.test(await page.locator('.maplibregl-ctrl-attrib').innerText()), 'the credit stayed after the reports were switched off');
      assert.equal(await page.locator('#legend-autumn').isVisible(), false);
      assert.equal(await page.evaluate(() => localStorage.getItem('autumn')), null);
    } finally {
      await page.evaluate(async () => {
        for (const key of ['seasons-spots-url', 'seasons-dates-url', 'reports-url', 'geocoder-url', 'reverse-geocoder-url', 'autumn', 'autumn-reports']) localStorage.removeItem(key);
        await chrome.storage.local.remove('autumnReports');
      });
    }
    await page.close();
  });

  await step('the layers on a Strava map page: shops, traffic, blossom, autumn colours and rain, read through the extension', async () => {
    // Strava's map page stands in at its own address, with the add-on map
    // its real page offers. The layers' data comes from the test website,
    // which sends no CORS headers, through the background script.
    const vendor = join(root, 'extension', 'vendor', 'maplibre');
    await context.route('https://www.strava.com/**', (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.startsWith('/__route-planner-test/')) {
        return route.fulfill({ path: join(vendor, pathname.split('/').pop()), contentType: 'text/javascript' });
      }
      return route.fulfill({ status: 200, contentType: 'text/html', body: stravaMapPage });
    });
    const worker = extensionWorker() ?? (await context.waitForEvent('serviceworker'));
    await worker.evaluate(
      (urls) => chrome.storage.local.set({ stravaLayerUrls: urls, stravaLayers: { open: false } }),
      {
        traffic: `${site}traffic.pmtiles`,
        rain: `${site}jma`,
        shops: `${site}shops-japan.json`,
        seasonsSpots: `${site}seasons-spots-japan.json`,
        seasonsDates: `${site}seasons-dates-japan.json`,
        reports: `${site}tenki`,
        geocoder: `${site}gsi/search`,
        reverseGeocoder: `${site}gsi/reverse`,
      },
    );
    await worker.evaluate(() => chrome.storage.local.remove('autumnReports'));
    const before = { shops: requests.shops, traffic: requests.traffic, rainTiles: requests.rain.tiles };
    const reportsBefore = { ...requests.reports };
    const reportsSince = () => Object.fromEntries(Object.entries(requests.reports).map(([key, value]) => [key, value - reportsBefore[key]]));
    const strava = await context.newPage();
    lastPage = strava;
    const onMap = () =>
      strava.evaluate(() => {
        const map = window.strava?.maps?.getMap();
        if (!map) return null;
        const count = (id) => (map.getLayer(id) ? map.queryRenderedFeatures({ layers: [id] }).length : -1);
        return {
          layers: map.getStyle().layers.map((l) => l.id),
          zoom: map.getZoom(),
          center: map.getCenter(),
          shops: count('route-planner-shops'),
          roads: count('route-planner-traffic-roads'),
          blossom: count('route-planner-blossom'),
          autumn: count('route-planner-autumn-reports'),
          rainTiles: map.getSource('route-planner-rain')?.tiles?.[0] ?? null,
        };
      });
    try {
      await strava.goto('https://www.strava.com/maps/create?sport=Ride#12/35.9917/139.0855');
      const panel = strava.locator('[data-route-planner="layers"]');
      const opener = panel.locator('button', { hasText: 'Layers' });
      await opener.waitFor({ timeout: 15000 });
      // Over the map's top right corner.
      const box = await opener.boundingBox();
      assert.ok(box.x + box.width <= 1200 && box.x + box.width > 1150 && box.y >= 60 && box.y < 120, `the button is at ${box.x}, ${box.y}`);
      // The add-on map moved to where Strava's map is looking.
      await until(async () => Math.abs((await onMap())?.zoom - 12) < 0.01, 'the add-on map did not follow the page address');
      await sleep(500);
      assert.deepEqual({ shops: requests.shops, traffic: requests.traffic }, { shops: before.shops, traffic: before.traffic }, 'data was fetched before a layer was switched on');

      await opener.click();
      await panel.getByLabel('Shops').check();
      await until(async () => (await onMap())?.shops > 0, 'no shops reached the map');
      assert.equal(requests.shops, before.shops + 1);

      await panel.getByLabel('Road traffic').check();
      await until(async () => (await onMap())?.roads > 0, 'no roads from the traffic tiles reached the map');
      // Drawn beside the road and see-through, and the strength slider changes how much.
      const roadPaint = () =>
        strava.evaluate(() => {
          const map = window.strava.maps.getMap();
          return {
            opacity: map.getPaintProperty('route-planner-traffic-roads', 'line-opacity'),
            offset: map.getPaintProperty('route-planner-traffic-roads', 'line-offset'),
            dashes: map.getPaintProperty('route-planner-traffic-roads', 'line-dasharray'),
            colour: JSON.stringify(map.getPaintProperty('route-planner-traffic-roads', 'line-color')),
            pair: map.getLayoutProperty('route-planner-traffic-roads-pair', 'visibility'),
          };
        });
      // Round dots down the road's middle at first, in pink.
      assert.equal((await roadPaint()).opacity, 0.7);
      assert.equal((await roadPaint()).dashes?.[0], 0);
      assert.equal((await roadPaint()).pair, 'none');
      assert.match((await roadPaint()).colour, /#b8166f/);
      // A pair of lines beside the road, as before, when asked for.
      await panel.getByLabel('Draw traffic as').selectOption('pair');
      await until(async () => (await roadPaint()).pair === 'visible', 'the look did not change to a pair of lines');
      assert.ok((await roadPaint()).offset);
      assert.equal((await roadPaint()).dashes, undefined);
      // Another colour, on the map and in the legend.
      await panel.getByRole('button', { name: 'Green' }).click();
      await until(async () => /#237a2b/.test((await roadPaint()).colour), 'the colour buttons did not change the lines');
      assert.equal(await panel.getByRole('button', { name: 'Green' }).getAttribute('aria-pressed'), 'true');
      // Both kept for next time.
      const kept = await worker.evaluate(() => chrome.storage.local.get('stravaLayers'));
      assert.equal(kept.stravaLayers.trafficLook, 'pair');
      assert.equal(kept.stravaLayers.trafficColour, 'green');
      await panel.getByLabel('Traffic line strength').fill('40');
      await until(async () => (await roadPaint()).opacity === 0.4, 'the strength slider did not change the lines');
      await until(async () => (await onMap())?.roads > 0, 'the roads did not come back after the strength changed');
      assert.ok(requests.traffic > before.traffic);

      // Blossom, on a day in cherry blossom season: the named tree at the
      // route's start is in full bloom then. Autumn colours stay off the map.
      const seasonsBefore = { ...requests.seasons };
      await panel.getByLabel('Cherry blossom').check();
      await until(async () => (await onMap())?.blossom > 0, 'no cherry spots reached the map');
      assert.equal((await onMap()).autumn, -1, 'the autumn layer came on with the blossom');
      const blossom = panel.locator('section', { hasText: 'Cherry blossom' });
      await blossom.locator('input[type=date]').fill('2027-04-02');
      await until(async () => /^2 in full bloom/.test((await blossom.locator('li small').first().textContent()) ?? ''), 'the day did not change the spots');
      assert.equal(await blossom.locator('.note a').getAttribute('href'), 'https://tenki.jp/sakura/');

      // Autumn colours: what the places report today, from tenki.jp, as maple
      // leaves. The pages are read through the background script; nothing more
      // is downloaded for OpenStreetMap's trees.
      await panel.getByLabel('Autumn colours').check();
      const autumn = panel.locator('section', { hasText: 'Autumn colours' });
      await until(async () => (await onMap())?.autumn === 2, 'the reports never reached the map', 40000);
      await until(async () => /could not be found/.test((await autumn.locator('p[role=status]').last().textContent()) ?? ''), 'the reading never finished', 20000);
      assert.match(await autumn.locator('p[role=status]').last().textContent(), /^埼玉県: 3 places, reported \d{1,2} [A-Z][a-z]{2}, 15:00\. 1 could not be found on the map\.$/);
      assert.deepEqual(reportsSince(), { listings: 2, places: 2, searches: 1, reverse: 1 });
      assert.deepEqual(requests.seasons, { spots: seasonsBefore.spots + 1, dates: seasonsBefore.dates + 1 });
      assert.equal(await autumn.locator('input[type=date]').count(), 0, 'the reports are only for today');
      assert.equal(await autumn.locator('li svg.maple-leaf').count(), 5);
      assert.deepEqual(
        await strava.evaluate(() => {
          const map = window.strava.maps.getMap();
          return [map.getLayer('route-planner-autumn-reports').type, ['green', 'turning', 'peak', 'fading', 'fallen'].every((id) => map.hasImage(`autumn-leaf-${id}`))];
        }),
        ['symbol', true],
      );
      assert.match((await autumn.locator('.credit').allTextContents()).join(' '), /tenki\.jp（日本気象協会）[\s\S]*国土地理院 住所検索/);
      // The mouse over a place says what it reported. The place is under the open panel: close that first.
      {
        await opener.click();
        const at = await strava.evaluate(() => {
          const map = window.strava.maps.getMap();
          const p = map.project([139.16, 36.005]);
          const r = map.getContainer().getBoundingClientRect();
          return { x: r.left + p.x, y: r.top + p.y };
        });
        await strava.mouse.move(at.x - 30, at.y - 30);
        await strava.mouse.move(at.x, at.y, { steps: 3 });
        const tip = panel.locator('.tip');
        await tip.waitFor({ state: 'visible', timeout: 5000 });
        assert.match(await tip.textContent(), /三峯神社秩父市Starting to fade \(色あせ始め\)Reported \d{1,2} [A-Z][a-z]{2}, 15:00 by the place itself, on tenki\.jpUsually at its best 10月下旬～11月上旬/);
        await strava.screenshot({ path: join(artifacts, 'chrome-strava-autumn-reports.png') });
        await strava.mouse.move(at.x - 60, at.y - 60);
        await opener.click();
      }

      await panel.getByLabel('Rain radar').check();
      await until(async () => requests.rain.tiles > before.rainTiles && (await onMap())?.rainTiles, 'no rain pictures were asked for');
      const state = await onMap();
      // Rain at the bottom, then the roads, the shops on top.
      const ours = state.layers.filter((id) => id.startsWith('route-planner-'));
      assert.equal(ours[0], 'route-planner-rain');
      assert.equal(ours.at(-1), 'route-planner-shops');
      // The leaves over the blossom dots.
      assert.deepEqual(ours.slice(-3, -1), ['route-planner-blossom', 'route-planner-autumn-reports']);
      assert.match(state.rainTiles, new RegExp(`^routeplanner://rain/\\d{14}/${jmaTime(rainNow)}/`));
      const slider = panel.getByLabel('Rain picture time');
      await slider.fill(await slider.getAttribute('max'));
      await until(async () => !(await onMap()).rainTiles.includes(`/${jmaTime(rainNow)}/{z}/`), 'the slider did not change the rain picture');
      assert.match(await panel.locator('.rain-label').textContent(), /forecast/i);
      assert.match((await panel.locator('.credit').allTextContents()).join(' '), /気象庁.*OpenStreetMap|国土交通省.*気象庁/s);

      // The 7-Eleven and the cherry tree share the route's start; the shop is on top.
      // The mouse over the 7-Eleven at the route's start names it.
      const spot = await strava.evaluate(() => {
        const map = window.strava.maps.getMap();
        const p = map.project([139.0855, 35.9917]);
        const r = map.getContainer().getBoundingClientRect();
        return { x: r.left + p.x, y: r.top + p.y };
      });
      await strava.mouse.move(spot.x - 30, spot.y - 30);
      await strava.mouse.move(spot.x, spot.y, { steps: 3 });
      const tip = panel.locator('.tip');
      await tip.waitFor({ state: 'visible', timeout: 5000 });
      assert.match(await tip.textContent(), /セブン-イレブン 秩父テスト店/);
      await strava.screenshot({ path: join(artifacts, 'chrome-strava-layers.png') });

      // Alt-click: links to Street View and Google Maps there, and Strava's map never sees the click.
      await strava.evaluate(() => {
        window.mapClicks = 0;
        document.addEventListener('click', () => window.mapClicks++);
        document.addEventListener('pointerdown', () => window.mapClicks++);
      });
      await strava.mouse.move(spot.x + 40, spot.y + 40);
      await strava.keyboard.down('Alt');
      await strava.mouse.down();
      await strava.mouse.up();
      await strava.keyboard.up('Alt');
      const streetView = panel.locator('.spot a', { hasText: 'Street View here' });
      await streetView.waitFor({ timeout: 5000 });
      const at = await strava.evaluate(([x, y]) => {
        const map = window.strava.maps.getMap();
        const r = map.getContainer().getBoundingClientRect();
        return map.unproject([x - r.left, y - r.top]);
      }, [spot.x + 40, spot.y + 40]);
      const href = new URL(await streetView.getAttribute('href'));
      assert.equal(href.searchParams.get('map_action'), 'pano');
      assert.equal(href.searchParams.get('viewpoint'), `${at.lat.toFixed(6)},${at.lng.toFixed(6)}`);
      assert.match(await panel.locator('.spot a', { hasText: 'Google Maps here' }).getAttribute('href'), /map_action=map/);
      assert.equal(await strava.evaluate(() => window.mapClicks), 0, "Strava's page saw the Alt-click");
      await strava.keyboard.press('Escape');
      await panel.locator('.spot').waitFor({ state: 'hidden', timeout: 5000 });
      // Option let go before the button: the whole press is still kept from Strava.
      await strava.keyboard.down('Alt');
      await strava.mouse.down();
      await strava.keyboard.up('Alt');
      await strava.mouse.up();
      assert.equal(await strava.evaluate(() => window.mapClicks), 0, 'half of an Option-click reached the page');
      // The links come a moment after the click: wait for them, so Escape closes them and not nothing.
      await panel.locator('.spot').waitFor({ state: 'visible', timeout: 5000 });
      await strava.keyboard.press('Escape');
      await panel.locator('.spot').waitFor({ state: 'hidden', timeout: 5000 });
      // A plain click is still Strava's.
      await strava.mouse.click(spot.x + 40, spot.y + 40);
      assert.ok((await strava.evaluate(() => window.mapClicks)) > 0, 'a plain click did not reach the page');
      assert.equal(await panel.locator('.spot').isVisible(), false);

      // The choices are kept: after a reload the same layers come back.
      await strava.reload();
      await until(async () => {
        const s = await onMap();
        return s && s.shops > 0 && s.roads > 0 && s.blossom > 0 && s.autumn > 0 && s.rainTiles;
      }, 'the layers did not come back after a reload');
      // The reports come back from what was kept: tenki.jp is asked nothing.
      assert.equal((await onMap()).autumn, 2);
      assert.deepEqual(reportsSince(), { listings: 2, places: 2, searches: 1, reverse: 1 });

      // Switched off, they leave the map.
      await panel.getByLabel('Shops').uncheck();
      await panel.getByLabel('Road traffic').uncheck();
      await panel.getByLabel('Rain radar').uncheck();
      await panel.getByLabel('Cherry blossom').uncheck();
      await until(async () => (await onMap()).autumn > 0 && (await onMap()).blossom === -1, 'switching blossom off did not leave autumn colours alone');
      await panel.getByLabel('Autumn colours').uncheck();
      await until(async () => !(await onMap()).layers.some((id) => id.startsWith('route-planner-')), 'the layers stayed on the map');

      // Someone who had the old single "seasons" layer on gets the blossom;
      // autumn colours, which now read tenki.jp, wait to be asked for.
      await worker.evaluate(() => chrome.storage.local.set({ stravaLayers: { seasons: true, open: true } }));
      await strava.reload();
      await until(async () => (await onMap())?.blossom > 0, 'the old seasons choice did not switch the blossom on');
      assert.equal((await onMap()).autumn, -1);
      assert.equal(await panel.getByLabel('Autumn colours').isChecked(), false);
      await panel.getByLabel('Cherry blossom').uncheck();
      await until(async () => !(await onMap()).layers.some((id) => id.startsWith('route-planner-')), 'the layers stayed on the map');

      // The page cannot use the extension to fetch other files.
      const answer = await strava.evaluate(
        () =>
          new Promise((resolve) => {
            addEventListener('message', (event) => {
              if (event.data?.['route-planner-layers'] === 'to-page' && event.data.op === 'tile' && event.data.id === 999) resolve(event.data);
            });
            postMessage({ 'route-planner-layers': 'to-extension', op: 'tile', id: 999, url: 'https://example.com/secret' }, location.origin);
          }),
      );
      assert.match(answer.error, /Not a layer tile address/);
    } finally {
      await worker.evaluate(() => chrome.storage.local.remove(['stravaLayerUrls', 'stravaLayers', 'autumnReports'])).catch(() => {});
      await strava.close();
      await context.unroute('https://www.strava.com/**');
    }
  });

  await step("the wind arrows on a Strava map page, with their time slider, read through the extension", async () => {
    const vendor = join(root, 'extension', 'vendor', 'maplibre');
    await context.route('https://www.strava.com/**', (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.startsWith('/__route-planner-test/')) {
        return route.fulfill({ path: join(vendor, pathname.split('/').pop()), contentType: 'text/javascript' });
      }
      return route.fulfill({ status: 200, contentType: 'text/html', body: stravaMapPage });
    });
    const worker = extensionWorker() ?? (await context.waitForEvent('serviceworker'));
    await worker.evaluate((urls) => chrome.storage.local.set({ stravaLayerUrls: urls, stravaLayers: { open: true } }), { wind: `${site}open-meteo/v1/forecast` });
    const strava = await context.newPage();
    lastPage = strava;
    const arrows = () =>
      strava.evaluate(() => {
        const map = window.strava?.maps?.getMap();
        if (!map?.getLayer('route-planner-wind')) return -1;
        return map.queryRenderedFeatures({ layers: ['route-planner-wind'] }).length;
      });
    try {
      await strava.goto('https://www.strava.com/maps/create?sport=Ride#10/35.9917/139.0855');
      const panel = strava.locator('[data-route-planner="layers"]');
      await panel.getByLabel('Wind forecast', { exact: true }).waitFor({ timeout: 15000 });
      const before = requests.wind.calls;
      await sleep(500);
      assert.equal(requests.wind.calls, before, 'Open-Meteo was asked before the layer was switched on');
      await panel.getByLabel('Wind forecast', { exact: true }).check();
      await until(async () => (await arrows()) > 3, 'no wind arrows reached the map');
      assert.ok(requests.wind.calls > before);
      assert.match(await panel.locator('.wind-label').textContent(), /now$/);
      assert.match((await panel.locator('.credit').allTextContents()).join(' '), /Open-Meteo/);
      // The arrows point south, where a north wind blows.
      const rotate = await strava.evaluate(() => window.strava.maps.getMap().queryRenderedFeatures({ layers: ['route-planner-wind'] })[0].properties.to);
      assert.equal(rotate, 180);
      // The wind flows over Strava's map: the wash and the streaks, drawn by the content script.
      const flowDrawn = () =>
        strava.evaluate(() => {
          const canvas = document.querySelector('[data-route-planner-map] .route-planner-wind-streaks');
          if (!canvas || canvas.style.opacity !== '1') return 0;
          const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
          let lit = 0;
          for (let i = 3; i < data.length; i += 4) if (data[i] > 0) lit++;
          return lit;
        });
      await until(async () => (await flowDrawn()) > 500, 'no wind streaks on Strava\'s map');

      // The mouse over an arrow says the wind there.
      const spot = await strava.evaluate(() => {
        const map = window.strava.maps.getMap();
        const [feature] = map.queryRenderedFeatures({ layers: ['route-planner-wind'] });
        const p = map.project(feature.geometry.coordinates);
        const r = map.getContainer().getBoundingClientRect();
        return { x: r.left + p.x, y: r.top + p.y };
      });
      await strava.mouse.move(spot.x - 30, spot.y - 30);
      await strava.mouse.move(spot.x, spot.y, { steps: 3 });
      const tip = panel.locator('.tip');
      await tip.waitFor({ state: 'visible', timeout: 5000 });
      assert.match(await tip.textContent(), /5\.0 m\/s \(18 km\/h\) from the N, gusts 9 m\/s/);
      await strava.screenshot({ path: join(artifacts, 'chrome-strava-wind.png') });

      const slider = panel.getByLabel('Wind forecast time');
      await slider.fill('30');
      assert.match(await panel.locator('.wind-label').textContent(), /in 1 day 6 h$/);

      // Moving the map asks about the new area.
      const asked = requests.wind.calls;
      await strava.evaluate(() => window.strava.maps.getMap().jumpTo({ center: [135.75, 35.0], zoom: 10 }));
      await until(async () => requests.wind.calls > asked, 'moving the map did not ask about the new area');

      await panel.getByLabel('Wind forecast', { exact: true }).uncheck();
      await until(async () => (await arrows()) === -1, 'the arrows stayed on the map');
      assert.equal(await strava.evaluate(() => document.querySelectorAll('.route-planner-wind-streaks').length), 0, 'the streaks stayed on the map');
    } finally {
      await worker.evaluate(() => chrome.storage.local.remove(['stravaLayerUrls', 'stravaLayers'])).catch(() => {});
      await strava.close();
      await context.unroute('https://www.strava.com/**');
    }
  });

  await step('turning automatic opening off stops new tabs', async () => {
    const page = await openViewer();
    const box = page.locator('#auto-open');
    await box.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await box.isChecked(), true);
    await box.click();
    await sleep(500);
    await page.close();
    await noNewTabAfter(() => sitePage.click('#direct'));
  });
} finally {
  await context.close().catch(() => {});
  server.close();
  await rm(downloads, { recursive: true, force: true });
  await rm(extensionDir, { recursive: true, force: true });
  // The browser can still be writing its profile for a moment after it closes.
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} of ${results.length} passed`);
process.exit(failed === 0 && results.length > 0 ? 0 : 1);
