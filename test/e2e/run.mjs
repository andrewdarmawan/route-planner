// End-to-end test: loads the extension into a real Firefox, downloads GPX
// files in the ways websites offer them, and checks the viewer opens.
//
//   npm run test:e2e
//
// Set FIREFOX_BIN and GECKODRIVER to use specific binaries. Otherwise
// Selenium finds or downloads them. Set HEADED=1 to watch it run.

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { crc32, deflateSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Builder, By, until } from 'selenium-webdriver';
import firefox from 'selenium-webdriver/firefox.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const extensionDir = join(root, 'extension');
const fixture = join(root, 'test', 'fixtures', 'loop.gpx');
const artifacts = join(here, '.tmp');

const gpx = await readFile(fixture);

// The same route as a Japanese tool would write it: named 秩父ループ and
// encoded as Shift_JIS, which reads as garbage if taken for UTF-8.
const JAPANESE_NAME = '秩父ループ';
const shiftJisGpx = (() => {
  const text = gpx.toString('latin1').replace('encoding="UTF-8"', 'encoding="Shift_JIS"');
  const [before, after] = text.split('Chichibu test loop');
  const name = Buffer.from([0x92, 0x81, 0x95, 0x83, 0x83, 0x8b, 0x81, 0x5b, 0x83, 0x76]);
  return Buffer.concat([Buffer.from(before, 'latin1'), name, Buffer.from(after, 'latin1')]);
})();
const page = await readFile(join(here, 'site', 'index.html'));
// Made-up traffic tiles with the real ones' layer and property names.
const trafficTiles = await readFile(join(root, 'test', 'fixtures', 'traffic-sample.pmtiles'));
// A stand-in for the weather agency's rain pictures: a time list every five
// minutes and a tile that is one disc, a different colour for each time.
// Like the real site, it has pictures at even zoom levels only, and answers
// for any other tile with "200 OK" and a blank picture. The forecast for 30
// minutes ahead is slow to arrive, to test a picture that lands late.
const png = (size, colour) => {
  const [r, g, b] = colour ?? [0, 0, 0];
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const inside = colour !== null && Math.hypot(x - size / 2, y - size / 2) < size * 0.42;
      rows.set(inside ? [r, g, b, 255] : [0, 0, 0, 0], y * (size * 4 + 1) + 1 + x * 4);
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
};
const RAIN_COLOURS = [[160, 210, 255], [33, 140, 255], [0, 65, 255], [250, 245, 0], [255, 153, 0], [255, 40, 0]];
const rainTiles = RAIN_COLOURS.map((colour) => png(256, colour));
const blankRainTile = png(256, null);
const SLOW_RAIN_MINUTES = 30;
const SLOW_RAIN_MS = 1500;
const jmaTime = (ms) => new Date(ms).toISOString().replace(/\D/g, '').slice(0, 14);
const FIVE_MINUTES = 5 * 60000;
const rainNow = Math.floor(Date.now() / FIVE_MINUTES) * FIVE_MINUTES;
const rainPast = Array.from({ length: 37 }, (_, i) => {
  const time = jmaTime(rainNow - i * FIVE_MINUTES);
  return { basetime: time, validtime: time, elements: ['hrpns', 'hrpns_nd'] };
});
const rainForecast = Array.from({ length: 12 }, (_, i) => ({
  basetime: jmaTime(rainNow),
  validtime: jmaTime(rainNow + (12 - i) * FIVE_MINUTES),
  elements: ['hrpns', 'hrpns_nd'],
}));
const rainRequests = { lists: 0, tiles: 0, odd: 0, slow: 0 };

const stravaPage = await readFile(join(here, 'site', 'strava.html'));
const pageImport = await readFile(join(extensionDir, 'content', 'strava', 'page-import.js'), 'utf8');

// ------------------------------------------------------------ test website

let onceServed = false;
let trafficRequests = 0;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const attachment = (name) => ({
    'content-type': 'application/gpx+xml',
    'content-disposition': `attachment; filename="${name}"`,
  });
  if (url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html' }).end(page);
  } else if (url.pathname === '/strava.html') {
    res.writeHead(200, { 'content-type': 'text/html' }).end(stravaPage);
  } else if (url.pathname === '/route.gpx') {
    res.writeHead(200, url.searchParams.has('raw') ? { 'content-type': 'text/plain' } : attachment('route.gpx'));
    res.end(gpx);
  } else if (url.pathname === '/sjis.gpx') {
    res.writeHead(200, url.searchParams.has('raw') ? { 'content-type': 'application/octet-stream' } : attachment('sjis.gpx'));
    res.end(shiftJisGpx);
  } else if (url.pathname === '/once.gpx') {
    if (onceServed) {
      res.writeHead(410, { 'content-type': 'text/plain' }).end('gone');
    } else {
      onceServed = true;
      res.writeHead(200, attachment('once.gpx')).end(gpx);
    }
  } else if (url.pathname === '/traffic.pmtiles') {
    // Answers byte ranges, as a PMTiles host must, and sends no CORS headers:
    // the viewer has to reach it through the extension's own permissions.
    trafficRequests++;
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    if (range) {
      const start = Number(range[1]);
      const end = Math.min(range[2] ? Number(range[2]) : Infinity, trafficTiles.length - 1);
      res.writeHead(206, {
        'content-type': 'application/octet-stream',
        'content-range': `bytes ${start}-${end}/${trafficTiles.length}`,
        'accept-ranges': 'bytes',
      });
      res.end(trafficTiles.subarray(start, end + 1));
    } else {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'accept-ranges': 'bytes' }).end(trafficTiles);
    }
  } else if (url.pathname === '/jma/targetTimes_N1.json' || url.pathname === '/jma/targetTimes_N2.json') {
    // No CORS headers here either.
    rainRequests.lists++;
    const list = url.pathname.endsWith('N1.json') ? rainPast : rainForecast;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(list));
  } else if (url.pathname.startsWith('/jma/')) {
    const tile = /^\/jma\/(\d{14})\/none\/(\d{14})\/surf\/hrpns\/(\d+)\/\d+\/\d+\.png$/.exec(url.pathname);
    rainRequests.tiles++;
    if (!tile) {
      res.writeHead(400).end('not a rain tile');
    } else if (Number(tile[3]) % 2 === 1) {
      rainRequests.odd++;
      res.writeHead(200, { 'content-type': 'image/png' }).end(blankRainTile);
    } else {
      const minute = Number(tile[2].slice(10, 12));
      const send = () => res.writeHead(200, { 'content-type': 'image/png' }).end(rainTiles[(minute / 5) % rainTiles.length]);
      if (tile[2] === jmaTime(rainNow + SLOW_RAIN_MINUTES * 60000)) {
        setTimeout(() => {
          rainRequests.slow++;
          send();
        }, SLOW_RAIN_MS);
      } else {
        send();
      }
    }
  } else if (url.pathname === '/notes.txt') {
    res.writeHead(200, {
      'content-type': 'text/plain',
      'content-disposition': 'attachment; filename="notes.txt"',
    });
    res.end('not a route');
  } else {
    res.writeHead(404).end('not found');
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const site = `http://127.0.0.1:${server.address().port}/`;

// ----------------------------------------------------------------- Firefox

const downloads = await mkdtemp(join(tmpdir(), 'route-planner-downloads-'));
await mkdir(artifacts, { recursive: true });

const options = new firefox.Options();
if (!process.env.HEADED) options.addArguments('-headless');
if (process.env.FIREFOX_BIN) options.setBinary(process.env.FIREFOX_BIN);
options.windowSize({ width: 1280, height: 800 });
options.setPreference('browser.download.folderList', 2);
options.setPreference('browser.download.dir', downloads);
options.setPreference('browser.download.useDownloadDir', true);
options.setPreference('browser.download.alwaysOpenPanel', false);
options.setPreference('browser.download.always_ask_before_handling_new_types', false);
options.setPreference('browser.helperApps.neverAsk.saveToDisk', 'application/gpx+xml,text/plain');

// Extension pages count as privileged, and Firefox refuses to automate those
// unless geckodriver is started with this flag.
const service = new firefox.ServiceBuilder(process.env.GECKODRIVER).addArguments('--allow-system-access');
const driver = await new Builder()
  .forBrowser('firefox')
  .setFirefoxOptions(options)
  .setFirefoxService(service)
  .build();

// ----------------------------------------------------------------- helpers

const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`ok      ${name}`);
  } catch (error) {
    results.push({ name, ok: false });
    console.log(`FAILED  ${name}\n        ${String(error.message).split('\n')[0]}`);
    await screenshot(`failed-${results.length}`).catch(() => {});
  }
}

async function screenshot(name) {
  await writeFile(join(artifacts, `${name}.png`), await driver.takeScreenshot(), 'base64');
}

/** Run `action` on the test site and return the handle of the tab it opens. */
async function newTabAfter(action, timeout = 15000) {
  const before = new Set(await driver.getAllWindowHandles());
  await action();
  let opened = null;
  await driver.wait(async () => {
    opened = (await driver.getAllWindowHandles()).find((h) => !before.has(h)) ?? null;
    return opened !== null;
  }, timeout, 'no viewer tab opened');
  return opened;
}

async function noNewTabAfter(action, waitMs = 4000) {
  const before = (await driver.getAllWindowHandles()).length;
  await action();
  await driver.sleep(waitMs);
  assert.equal((await driver.getAllWindowHandles()).length, before, 'a tab opened unexpectedly');
}

async function expectRoute({ fileName, name = 'Chichibu test loop' }) {
  await driver.wait(until.elementLocated(By.css('body[data-route="ready"]')), 15000, 'route never loaded');
  const url = await driver.getCurrentUrl();
  assert.match(url, /^moz-extension:\/\/[^/]+\/viewer\/index\.html\?id=/);
  assert.equal(await driver.findElement(By.id('route-name')).getText(), name);
  assert.match(await driver.findElement(By.id('route-source')).getText(), new RegExp(fileName));
  const stats = (await driver.findElement(By.id('stats')).getText()).replace(/\s+/g, ' ');
  assert.match(stats, /37\.3 ?km/i);
  assert.match(stats, /499 ?m/);
  return url;
}

/** Wait for a button that only appears once its download has been checked. */
async function expectShown(id) {
  const button = await driver.findElement(By.id(id));
  await driver.wait(until.elementIsVisible(button), 5000, `#${id} never appeared`);
}

async function expectStaysHidden(id, waitMs = 1500) {
  await driver.sleep(waitMs);
  assert.equal(await driver.findElement(By.id(id)).isDisplayed(), false, `#${id} should not be offered`);
}

async function closeOthers(keep) {
  for (const handle of await driver.getAllWindowHandles()) {
    if (handle === keep) continue;
    await driver.switchTo().window(handle);
    await driver.close();
  }
  await driver.switchTo().window(keep);
}

async function closeTabAndReturn(siteHandle) {
  await driver.close();
  await driver.switchTo().window(siteHandle);
}

// ------------------------------------------------------------------- tests

let viewerOrigin = null;
let staleDownload = null;
try {
  await driver.installWebExtension(extensionDir, { permanent: false });

  await driver.get(site);
  await driver.wait(until.elementLocated(By.css('body[data-ready="yes"]')), 10000);
  const siteHandle = await driver.getWindowHandle();
  const click = (id) => () => driver.findElement(By.id(id)).click();

  await step('a direct link to a .gpx file opens the viewer', async () => {
    await driver.switchTo().window(await newTabAfter(click('direct')));
    const url = await expectRoute({ fileName: 'route.*\\.gpx' });
    viewerOrigin = url.match(/^moz-extension:\/\/[^/]+/)[0];
    await expectShown('show-file');
    await driver.sleep(1500);
    await screenshot('viewer-direct');
    await closeTabAndReturn(siteHandle);
  });

  await step('a blob: download built in the page opens the viewer', async () => {
    await driver.switchTo().window(await newTabAfter(click('blob')));
    await expectRoute({ fileName: 'blob-route.*\\.gpx' });
    await expectShown('show-file');
    await closeTabAndReturn(siteHandle);
  });

  await step('downloading the same blob: URL a second time opens the viewer again', async () => {
    await driver.switchTo().window(await newTabAfter(click('blob-again')));
    await expectRoute({ fileName: 'blob-route.*\\.gpx' });
    await closeTabAndReturn(siteHandle);
  });

  await step('a Shift_JIS file keeps its Japanese name, from a link and from a blob', async () => {
    await driver.switchTo().window(await newTabAfter(click('sjis')));
    await expectRoute({ fileName: 'sjis.*\\.gpx', name: JAPANESE_NAME });
    await closeTabAndReturn(siteHandle);

    await driver.switchTo().window(await newTabAfter(click('blob-sjis')));
    await expectRoute({ fileName: 'blob-sjis.*\\.gpx', name: JAPANESE_NAME });
    await closeTabAndReturn(siteHandle);
  });

  await step('a data: URL download opens the viewer', async () => {
    await driver.switchTo().window(await newTabAfter(click('data')));
    await expectRoute({ fileName: 'data-route.*\\.gpx' });
    await closeTabAndReturn(siteHandle);
  });

  await step('a file that cannot be read back asks for it to be dropped in', async () => {
    await driver.switchTo().window(await newTabAfter(click('once')));
    await driver.wait(until.urlContains('missing=once'), 10000);
    const message = await driver.wait(until.elementLocated(By.id('empty-message')), 10000);
    await driver.wait(until.elementIsVisible(message), 10000);
    assert.match(await message.getText(), /once.*could not be read automatically/);
    await expectShown('empty-show');
    await screenshot('viewer-missing');
    staleDownload = new URL(await driver.getCurrentUrl()).searchParams.get('download');
    await closeTabAndReturn(siteHandle);
  });

  await step('"Show in folder" is not offered when the download id points at another file', async () => {
    assert.ok(viewerOrigin && staleDownload, 'no earlier download to reuse');
    // What a link saved before a restart looks like afterwards: the id is
    // real, but it now belongs to a different file.
    await driver.switchTo().newWindow('tab');
    await driver.get(`${viewerOrigin}/viewer/index.html?missing=another-ride.gpx&download=${staleDownload}`);
    const message = await driver.wait(until.elementLocated(By.id('empty-message')), 10000);
    await driver.wait(until.elementIsVisible(message), 10000);
    await expectStaysHidden('empty-show');
    await closeTabAndReturn(siteHandle);
  });

  await step('a download that is not GPX is ignored', async () => {
    await noNewTabAfter(click('other'));
  });

  await step('the viewer draws the map, markers and profile inside the extension', async () => {
    await driver.switchTo().window(await newTabAfter(click('direct')));
    await expectRoute({ fileName: 'route.*\\.gpx' });
    assert.ok(await driver.findElement(By.id('profile-panel')).isDisplayed());
    const webgl = await driver.executeScript(
      "return Boolean(document.createElement('canvas').getContext('webgl2'))",
    );
    if (!webgl) {
      console.log('        (this Firefox has no WebGL, so the map itself was not checked; try HEADED=1)');
    } else {
      await driver.wait(
        async () => (await driver.findElements(By.css('.maplibregl-marker'))).length >= 3,
        15000,
        'the map never added its markers',
      );
      assert.ok(await driver.executeScript("return document.body.dataset.map === 'ready'"));
      await driver.sleep(1500);
      await screenshot('viewer-map');
    }
    await closeTabAndReturn(siteHandle);
  });

  await step('the viewer page lists recent routes and opens a chosen file', async () => {
    assert.ok(viewerOrigin, 'no viewer was opened earlier');
    await driver.switchTo().newWindow('tab');
    await driver.get(`${viewerOrigin}/viewer/index.html`);
    await driver.wait(until.elementLocated(By.css('#recent-list a')), 10000);
    const recent = await driver.findElements(By.css('#recent-list a'));
    // direct, blob, blob again, Shift_JIS twice, data, direct again
    assert.equal(recent.length, 7);
    assert.match(await recent[0].getText(), /Chichibu test loop\s+37\.3 km · /);

    await driver.findElement(By.id('file-input')).sendKeys(join(root, 'test', 'fixtures', 'route-no-elevation.gpx'));
    await driver.wait(until.elementLocated(By.css('body[data-route="ready"]')), 10000);
    assert.equal(await driver.findElement(By.id('route-name')).getText(), 'Flat route without elevation');
    assert.match(await driver.findElement(By.id('route-source')).getText(), /no elevation data/);
    assert.equal(await driver.findElement(By.id('profile-panel')).isDisplayed(), false);
    await driver.wait(until.urlContains('?id='), 5000, 'the opened file was never saved');
    // A file chosen from disk has no download to show.
    await expectStaysHidden('show-file', 500);
    await closeTabAndReturn(siteHandle);
  });

  await step('clicking the map offers Street View at that spot, facing along the route on the route', async () => {
    await driver.switchTo().newWindow('tab');
    await driver.get(`${viewerOrigin}/viewer/index.html`);
    await driver.findElement(By.id('file-input')).sendKeys(fixture);
    await driver.wait(until.elementLocated(By.css('body[data-route="ready"]')), 10000);
    const webgl = await driver.executeScript(
      "return Boolean(document.createElement('canvas').getContext('webgl2'))",
    );
    if (!webgl) {
      console.log('        (this Firefox has no WebGL, so there is no map to click; try HEADED=1)');
    } else {
      await driver.wait(until.elementLocated(By.css('body[data-map="ready"]')), 15000);
      await driver.wait(async () => (await driver.findElements(By.css('.marker-km'))).length >= 3, 15000);
      await driver.sleep(500);
      const clickAt = async (x, y) => {
        await driver.actions().move({ x: Math.round(x), y: Math.round(y) }).click().perform();
        const link = await driver.wait(until.elementLocated(By.css('.spot-popup a.street-view')), 5000);
        const url = new URL(await link.getAttribute('href'));
        assert.equal(await link.getAttribute('target'), '_blank');
        assert.equal(`${url.origin}${url.pathname}`, 'https://www.google.com/maps/@');
        assert.equal(url.searchParams.get('api'), '1');
        assert.equal(url.searchParams.get('map_action'), 'pano');
        const [lat, lon] = url.searchParams.get('viewpoint').split(',').map(Number);
        return { lat, lon, heading: url.searchParams.get('heading') };
      };

      const popups = async () => (await driver.findElements(By.css('.spot-popup'))).length;
      const centreOf = (selector) =>
        driver.executeScript(
          `const r = document.querySelector(arguments[0]).getBoundingClientRect();
           return [r.left + r.width / 2, r.top + r.height / 2];`,
          selector,
        );

      // The middle of the window is inside the loop, away from the route.
      const size = await driver.executeScript('return [window.innerWidth, window.innerHeight]');
      const [midX, midY] = [size[0] / 2, size[1] / 2];
      const middle = await clickAt(midX, midY);
      assert.ok(middle.lat > 35.94 && middle.lat < 36.05, `latitude ${middle.lat}`);
      assert.ok(middle.lon > 139.08 && middle.lon < 139.23, `longitude ${middle.lon}`);
      assert.equal(middle.heading, null, 'no direction away from the route');

      // With a popup open, a click on the map closes it and opens no other.
      await driver.actions().move({ x: Math.round(midX + 60), y: Math.round(midY) }).click().perform();
      await driver.sleep(700);
      assert.equal(await popups(), 0, 'a click on the map should only close the popup');

      // A waypoint's name popup is clicked away the same way.
      const waypoint = await centreOf('.marker-waypoint');
      await driver.actions().move({ x: Math.round(waypoint[0]), y: Math.round(waypoint[1]) }).click().perform();
      const named = await driver.wait(until.elementLocated(By.css('.maplibregl-popup')), 5000);
      assert.equal(await named.getText(), 'Pass summit');
      await driver.sleep(500);
      assert.equal(await popups(), 0, 'a click on a waypoint opened the Street View popup');
      await driver.actions().move({ x: Math.round(midX), y: Math.round(midY) }).click().perform();
      await driver.sleep(700);
      assert.equal((await driver.findElements(By.css('.maplibregl-popup'))).length, 0, 'a click away from a waypoint name left a popup');

      // A double-click zooms the map and leaves no popup behind.
      await driver.actions().move({ x: Math.round(midX), y: Math.round(midY) }).doubleClick().perform();
      await driver.sleep(1200);
      assert.equal(await popups(), 0, 'a double-click left a popup open');

      // A distance marker sits on the route and lets clicks through.
      const marker = await centreOf('.marker-km');
      const onRoute = await clickAt(marker[0], marker[1]);
      assert.match(onRoute.heading ?? '', /^\d{1,3}$/, 'the link faces along the route');
      assert.equal(await popups(), 1);

      // The start dot is a marker too, and Street View at the start is a likely wish.
      await driver.actions().move({ x: Math.round(midX), y: Math.round(midY) }).click().perform();
      await driver.sleep(700);
      assert.equal(await popups(), 0);
      const start = await centreOf('.marker-start');
      const atStart = await clickAt(start[0], start[1]);
      assert.match(atStart.heading ?? '', /^\d{1,3}$/, 'the start faces along the route');
      await screenshot('viewer-street-view');
    }
    await closeTabAndReturn(siteHandle);
  });

  await step('the traffic layer loads only when switched on, and draws roads from the tiles', async () => {
    await driver.switchTo().newWindow('tab');
    await driver.get(`${viewerOrigin}/viewer/index.html`);
    // Point the layer at the test website instead of the real tile host.
    await driver.executeScript("localStorage.setItem('traffic-url', arguments[0])", `${site}traffic.pmtiles`);
    await driver.navigate().refresh();
    try {
      await driver.findElement(By.id('file-input')).sendKeys(fixture);
      await driver.wait(until.elementLocated(By.css('body[data-route="ready"]')), 10000);
      const toggle = await driver.findElement(By.id('traffic-toggle'));
      const legend = await driver.findElement(By.id('legend'));
      assert.equal(await toggle.isSelected(), false, 'the layer starts switched off');
      assert.equal(await legend.isDisplayed(), false);
      await driver.sleep(1000);
      assert.equal(trafficRequests, 0, 'the tile host was contacted before the layer was switched on');

      await toggle.click();
      await driver.wait(until.elementIsVisible(legend), 5000);
      assert.equal((await driver.findElements(By.css('#legend-list li'))).length, 6);

      const webgl = await driver.executeScript(
        "return Boolean(document.createElement('canvas').getContext('webgl2'))",
      );
      if (!webgl) {
        console.log('        (this Firefox has no WebGL, so the roads themselves were not checked; try HEADED=1)');
      } else {
        await driver.wait(
          async () => Number(await driver.executeScript('return document.body.dataset.trafficRoads')) > 0,
          15000,
          'no roads from the traffic tiles reached the map',
        );
        assert.ok(trafficRequests > 0);
        assert.match(await driver.findElement(By.css('.maplibregl-ctrl-attrib')).getText(), /国土交通省/);
        await driver.sleep(1000);
        await screenshot('viewer-traffic');

        // Switched on, it stays on for the next route.
        await driver.navigate().refresh();
        await driver.wait(until.elementLocated(By.css('body[data-traffic="on"]')), 10000);
        assert.equal(await driver.findElement(By.id('traffic-toggle')).isSelected(), true);
      }

      await driver.findElement(By.id('traffic-toggle')).click();
      await driver.wait(until.elementLocated(By.css('body[data-traffic="off"]')), 5000);
      assert.equal(await driver.findElement(By.id('legend')).isDisplayed(), false);
      assert.doesNotMatch(await driver.findElement(By.css('.maplibregl-ctrl-attrib')).getText(), /国土交通省/);
    } finally {
      await driver.executeScript("localStorage.removeItem('traffic-url'); localStorage.removeItem('traffic');");
    }
    await closeTabAndReturn(siteHandle);
  });

  await step('the rain layer loads only when switched on, and steps through the past hour and the forecast', async () => {
    await driver.switchTo().newWindow('tab');
    await driver.get(`${viewerOrigin}/viewer/index.html`);
    // Point the layer at the test website instead of the weather agency.
    await driver.executeScript("localStorage.setItem('rain-url', arguments[0])", `${site}jma`);
    await driver.navigate().refresh();
    try {
      await driver.findElement(By.id('file-input')).sendKeys(fixture);
      await driver.wait(until.elementLocated(By.css('body[data-route="ready"]')), 10000);
      const toggle = await driver.findElement(By.id('rain-toggle'));
      const section = await driver.findElement(By.id('legend-rain'));
      const label = await driver.findElement(By.id('rain-label'));
      const slider = await driver.findElement(By.id('rain-slider'));
      const latest = await driver.findElement(By.id('rain-latest'));
      const data = (name) => driver.executeScript('return document.body.dataset[arguments[0]]', name);
      assert.equal(await toggle.isSelected(), false, 'the layer starts switched off');
      assert.equal(await section.isDisplayed(), false);
      await driver.sleep(1000);
      assert.deepEqual(rainRequests, { lists: 0, tiles: 0, odd: 0, slow: 0 }, 'the rain site was contacted before the layer was switched on');

      const webgl = await driver.executeScript(
        "return Boolean(document.createElement('canvas').getContext('webgl2'))",
      );
      if (webgl) await driver.wait(until.elementLocated(By.css('body[data-map="ready"]')), 15000);

      await toggle.click();
      await driver.wait(until.elementIsVisible(section), 5000);
      assert.equal(await driver.findElement(By.id('legend-traffic')).isDisplayed(), false);
      assert.equal((await driver.findElements(By.css('#rain-scale li'))).length, 8);

      if (!webgl) {
        console.log('        (this Firefox has no WebGL, so the rain pictures themselves were not checked; try HEADED=1)');
      } else {
        await driver.wait(until.elementLocated(By.css('body[data-rain="on"]')), 10000);
        // The newest observed picture, out of the last hour and the next.
        assert.equal(await data('rainFrame'), jmaTime(rainNow));
        assert.match(await label.getText(), /^\d\d:\d\d · latest$/);
        assert.equal(await slider.getAttribute('max'), '24');
        assert.equal(await slider.getAttribute('value'), '12');
        assert.equal(await latest.isEnabled(), false);
        await driver.wait(async () => Number(await data('rainTiles')) > 0, 15000, 'no rain picture reached the map');
        assert.match(await driver.findElement(By.css('.maplibregl-ctrl-attrib')).getText(), /気象庁/);
        await driver.sleep(1000);
        await screenshot('viewer-rain');

        // The far end of the slider is the forecast an hour ahead.
        const move = (value) =>
          driver.executeScript(
            "arguments[0].value = arguments[1]; arguments[0].dispatchEvent(new Event('input', { bubbles: true }));",
            slider,
            String(value),
          );
        const before = Number(await data('rainTiles'));
        await move(24);
        await driver.wait(async () => (await data('rainFrame')) === jmaTime(rainNow + 60 * 60000), 5000);
        assert.match(await label.getText(), /^\d\d:\d\d · 60 min later, forecast$/);
        await driver.wait(async () => Number(await data('rainTiles')) > before, 15000, 'the forecast picture never loaded');
        await move(0);
        await driver.wait(async () => (await data('rainFrame')) === jmaTime(rainNow - 60 * 60000), 5000);
        assert.match(await label.getText(), /^\d\d:\d\d · 60 min earlier$/);
        await latest.click();
        await driver.wait(async () => (await data('rainFrame')) === jmaTime(rainNow), 5000);
        assert.match(await label.getText(), /latest$/);

        // A picture that arrives late must not cover the one the slider has
        // moved on to. The forecast for 30 minutes ahead is slow; ask for it,
        // go straight back to the latest, and wait for the slow one to land.
        const slowBefore = rainRequests.slow;
        await move(12 + 6);
        await driver.sleep(200);
        await latest.click();
        await driver.wait(async () => rainRequests.slow > slowBefore, 10000, 'the slow forecast picture was never asked for');
        await driver.sleep(1500);
        assert.equal(await data('rainFrame'), jmaTime(rainNow));
        assert.equal(await data('rainTileFrame'), jmaTime(rainNow), 'a late picture of another time reached the map last');

        // Zoomed out to a level the site has no pictures for, they are cut
        // out of the level above, and the missing level is never asked for.
        assert.equal(await data('rainTileZoom'), '10');
        const zoomOut = await driver.findElement(By.css('.maplibregl-ctrl-zoom-out'));
        for (let i = 0; i < 6 && Number(await data('rainTileZoom')) % 2 === 0; i++) {
          await zoomOut.click();
          await driver.sleep(1200);
        }
        assert.equal(Number(await data('rainTileZoom')) % 2, 1, 'zooming out never reached an odd zoom level');
        assert.equal(rainRequests.odd, 0, 'a zoom level the site has no pictures for was asked for');
        assert.equal(await data('rain'), 'on');
        await screenshot('viewer-rain-wide');

        // Switched on, it stays on for the next route.
        await driver.navigate().refresh();
        await driver.wait(until.elementLocated(By.css('body[data-rain="on"]')), 10000);
        assert.equal(await driver.findElement(By.id('rain-toggle')).isSelected(), true);
      }

      await driver.findElement(By.id('rain-toggle')).click();
      await driver.wait(until.elementLocated(By.css('body[data-rain="off"]')), 5000);
      assert.equal(await driver.findElement(By.id('legend')).isDisplayed(), false);
      assert.doesNotMatch(await driver.findElement(By.css('.maplibregl-ctrl-attrib')).getText(), /気象庁/);
    } finally {
      await driver.executeScript("localStorage.removeItem('rain-url'); localStorage.removeItem('rain');");
    }
    await closeTabAndReturn(siteHandle);
  });

  await step('OpenStreetMap tile requests from the viewer name the app, and no others do', async () => {
    const tile = 'https://tile.openstreetmap.org/0/0/0.png';
    await driver.switchTo().newWindow('tab');
    await driver.get(`${viewerOrigin}/viewer/index.html`);
    const viewerHandle = await driver.getWindowHandle();
    // Record the User-Agent of every OpenStreetMap tile request as it is sent.
    // The request itself may fail (no network in CI); the headers are still seen.
    await driver.executeScript(`
      window.__sent = [];
      browser.webRequest.onSendHeaders.addListener(
        (d) => window.__sent.push({
          own: (d.originUrl || '').startsWith(location.origin),
          agent: d.requestHeaders.find((h) => h.name.toLowerCase() === 'user-agent')?.value,
        }),
        { urls: ['https://tile.openstreetmap.org/*'] },
        ['requestHeaders'],
      );
      fetch(arguments[0]).catch(() => {});
    `, tile);
    await driver.switchTo().window(siteHandle);
    await driver.executeScript("fetch(arguments[0], { mode: 'no-cors' }).catch(() => {});", tile);
    await driver.switchTo().window(viewerHandle);
    let sent = [];
    await driver.wait(async () => {
      sent = await driver.executeScript('return window.__sent');
      return sent.some((r) => r.own) && sent.some((r) => !r.own);
    }, 10000, 'the tile requests were never seen');
    for (const request of sent) {
      if (request.own) {
        assert.match(request.agent, /^RoutePlannerTools\/[\d.]+ \(\+https:\/\/github\.com\/andrewdarmawan\/route-planner\)$/);
      } else {
        assert.match(request.agent, /Firefox/);
      }
    }
    await closeTabAndReturn(siteHandle);
  });

  await step('turning automatic opening off stops new tabs', async () => {
    await driver.switchTo().newWindow('tab');
    await driver.get(`${viewerOrigin}/viewer/index.html`);
    const box = await driver.wait(until.elementLocated(By.id('auto-open')), 10000);
    await driver.wait(until.elementIsVisible(box), 10000);
    assert.equal(await box.isSelected(), true);
    await box.click();
    await driver.sleep(500);
    await closeTabAndReturn(siteHandle);
    await noNewTabAfter(click('direct'));
  });

  await step('"Open in Strava" opens the route builder next to the viewer', async () => {
    await driver.switchTo().newWindow('tab');
    await driver.get(`${viewerOrigin}/viewer/index.html`);
    const recent = await driver.wait(until.elementLocated(By.css('#recent-list a')), 10000);
    await recent.click();
    await driver.wait(until.elementLocated(By.css('body[data-route="ready"]')), 10000);
    const strava = await driver.findElement(By.id('open-in-strava'));
    await driver.wait(until.elementIsVisible(strava), 5000, 'the button never appeared');
    await driver.switchTo().window(await newTabAfter(() => strava.click()));
    // Strava itself cannot be reached from the test, so only the address is checked.
    await driver.wait(until.urlContains('strava.com/maps/create'), 10000);
    await driver.close();
    await driver.switchTo().window(siteHandle);
    await closeOthers(siteHandle);
  });

  // The part that runs in Strava's page, on stand-ins for its route builder.
  const tryImport = async (variant) => {
    await driver.get(`${site}strava.html?variant=${variant}`);
    await driver.executeScript(pageImport);
    return driver.executeAsyncScript(`
      const [text, done] = [arguments[0], arguments[arguments.length - 1]];
      window.addEventListener('message', (e) => {
        if (e.data?.routePlanner === 'page' && e.data.type === 'import-result') done(e.data);
      });
      window.postMessage({ routePlanner: 'extension', type: 'import', id: 't', text, fileName: 'loop.gpx' }, location.origin);
    `, gpx.toString('utf8'));
  };
  const received = async () => JSON.parse(await driver.executeScript('return document.body.dataset.received || "null"'));

  for (const variant of ['input', 'detached', 'menu', 'decoys']) {
    await step(`the route builder's upload gets the file (${variant})`, async () => {
      await driver.manage().setTimeouts({ script: 30000 });
      const result = await tryImport(variant);
      assert.equal(result.ok, true, `import reported ${result.reason}`);
      await driver.wait(async () => (await received()) !== null, 5000, 'the page never got the file');
      const file = await received();
      assert.equal(file.name, 'loop.gpx');
      assert.equal(file.text, gpx.toString('utf8'));
      assert.equal(new URL(await driver.getCurrentUrl()).pathname, '/strava.html', 'the page navigated away');
      assert.equal(await driver.executeScript('return document.body.dataset.wrongButton || null'), null);
    });
  }

  await step('a click that turns the page into another page stops the import', async () => {
    const result = await tryImport('elsewhere');
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'left-page');
    assert.equal(await received(), null);
  });

  await step('a route builder without an upload control is reported, not guessed at', async () => {
    const result = await tryImport('none');
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'not-found');
    assert.equal(await driver.executeScript('return document.body.dataset.wrongButton || null'), null);
  });
} finally {
  await driver.quit();
  server.close();
  await rm(downloads, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} of ${results.length} passed`);
process.exit(failed === 0 && results.length > 0 ? 0 : 1);
