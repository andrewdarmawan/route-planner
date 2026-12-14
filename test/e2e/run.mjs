// End-to-end test: loads the extension into a real Firefox, downloads GPX
// files in the ways websites offer them, and checks the viewer opens.
//
//   npm run test:e2e
//
// Set FIREFOX_BIN and GECKODRIVER to use specific binaries. Otherwise
// Selenium finds or downloads them. Set HEADED=1 to watch it run.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Builder, By, until } from 'selenium-webdriver';
import firefox from 'selenium-webdriver/firefox.js';

import { extensionDir, fixture, gpx, JAPANESE_NAME, jmaTime, pageImport, rainNow, requests, root, seasonsSpotCount, server, site } from './site.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const artifacts = join(here, '.tmp');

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
// Answers yes to the extension's run-time permission questions (automatic
// opening, tenki.jp), which a test cannot click.
options.setPreference('extensions.webextOptionalPermissionPrompts', false);

// Stand-ins for Strava's map page and Open-Meteo at their real addresses,
// so the extension's content scripts run on them: an https server on port
// 443 of this machine, with a certificate made here, and Firefox told that
// both names are this machine. Where port 443 or openssl is not to be had,
// the step that needs it says so and is skipped.
const vendor = join(extensionDir, 'vendor', 'maplibre');
const stravaMapPage = await readFile(join(dirname(fileURLToPath(import.meta.url)), 'site', 'strava-map.html'));
const windRequests = { calls: 0 };
let stravaServer = null;
try {
  const certs = await mkdtemp(join(tmpdir(), 'route-planner-certs-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(certs, 'key.pem'), '-out', join(certs, 'cert.pem'), '-days', '2', '-subj', '/CN=www.strava.com', '-addext', 'subjectAltName=DNS:www.strava.com,DNS:api.open-meteo.com'], { stdio: 'ignore' });
  const server443 = https.createServer({ key: await readFile(join(certs, 'key.pem')), cert: await readFile(join(certs, 'cert.pem')) }, async (req, res) => {
    const url = new URL(req.url, `https://${req.headers.host}`);
    if (url.host === 'api.open-meteo.com') {
      // A north-west wind everywhere, as Open-Meteo would send it.
      windRequests.calls++;
      const lats = (url.searchParams.get('latitude') ?? '').split(',');
      const hour = Math.floor(Date.now() / 3600000) * 3600;
      const time = Array.from({ length: 98 }, (_, i) => hour + (i - 2) * 3600);
      const one = () => ({ hourly: { time, wind_speed_10m: time.map(() => 6), wind_direction_10m: time.map(() => 315), wind_gusts_10m: time.map(() => 10) } });
      res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }).end(JSON.stringify(lats.length === 1 ? one() : lats.map(one)));
    } else if (url.pathname.startsWith('/__route-planner-test/')) {
      res.writeHead(200, { 'content-type': 'text/javascript' }).end(await readFile(join(vendor, url.pathname.split('/').pop())));
    } else {
      res.writeHead(200, { 'content-type': 'text/html' }).end(stravaMapPage);
    }
  });
  await new Promise((resolve, reject) => {
    server443.once('error', reject);
    server443.listen(443, '127.0.0.1', resolve);
  });
  stravaServer = server443;
  options.setPreference('network.dns.localDomains', 'www.strava.com,api.open-meteo.com');
  // Straight to this machine: a proxy would look the names up for real.
  options.setPreference('network.proxy.type', 0);
  options.setAcceptInsecureCerts(true);
} catch (error) {
  console.log(`        (no stand-in for Strava's page at its real address: ${error.message.split('\n')[0]})`);
}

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
  // STEPS=<pattern> runs only the steps whose names match, for working on one.
  if (process.env.STEPS && !new RegExp(process.env.STEPS, 'i').test(name)) return;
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

  await step('a new install opens the viewer with automatic opening off, and ticking it grants what it needs', async () => {
    let welcome = null;
    await driver.wait(async () => {
      for (const handle of await driver.getAllWindowHandles()) {
        await driver.switchTo().window(handle);
        if ((await driver.getCurrentUrl()).includes('/viewer/index.html?welcome=1')) {
          welcome = handle;
          return true;
        }
      }
      return false;
    }, 10000, 'the viewer did not open on install');
    const box = await driver.wait(until.elementLocated(By.id('auto-open')), 10000);
    await driver.wait(until.elementIsVisible(box), 10000);
    assert.equal(await box.isSelected(), false, 'automatic opening was on before it was asked for');
    await box.click();
    await driver.wait(until.elementLocated(By.css('body[data-auto-open="on"]')), 10000, 'the permissions were not granted');
    const registered = await driver.executeAsyncScript(
      'const done = arguments[arguments.length - 1]; browser.scripting.getRegisteredContentScripts().then((s) => done(s.map((x) => x.id)), (e) => done(String(e)))',
    );
    await driver.wait(async () => {
      const ids = await driver.executeAsyncScript('const done = arguments[arguments.length - 1]; browser.scripting.getRegisteredContentScripts().then((s) => done(s.map((x) => x.id)))');
      return ids.length === 2;
    }, 5000, `the GPX watchers were not registered (${registered})`);
    assert.ok(welcome);
  });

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

        // Under it, a link to Google Maps itself: same spot, same zoom.
        const mapLink = await driver.findElement(By.css('.spot-popup a.google-maps'));
        assert.equal(await mapLink.getText(), 'Google Maps here');
        assert.equal(await mapLink.getAttribute('target'), '_blank');
        const mapUrl = new URL(await mapLink.getAttribute('href'));
        assert.equal(`${mapUrl.origin}${mapUrl.pathname}`, 'https://www.google.com/maps/@');
        assert.equal(mapUrl.searchParams.get('api'), '1');
        assert.equal(mapUrl.searchParams.get('map_action'), 'map');
        assert.equal(mapUrl.searchParams.get('center'), url.searchParams.get('viewpoint'));
        // The whole 37 km loop is on screen, which is Google's zoom 11 or so.
        assert.match(mapUrl.searchParams.get('zoom'), /^1[0-4]$/);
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
      // One that the toolbar and the cards do not cover, now the map is zoomed in.
      const marker = await driver.executeScript(
        `for (const one of document.querySelectorAll('.marker-km')) {
           const r = one.getBoundingClientRect();
           const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
           const top = document.elementFromPoint(x, y);
           if (top && (one.contains(top) || top.tagName === 'CANVAS')) return [x, y];
         }
         return null;`,
      );
      assert.ok(marker, 'no distance marker is in the open');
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
      assert.equal(requests.traffic, 0, 'the tile host was contacted before the layer was switched on');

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
        assert.ok(requests.traffic > 0);
        assert.match(await driver.findElement(By.css('.maplibregl-ctrl-attrib')).getText(), /国土交通省/);
        await driver.sleep(1000);
        await screenshot('viewer-traffic');

        // The roads' colour can be chosen, and is kept.
        await driver.findElement(By.css('#traffic-colours button[data-colour="green"]')).click();
        assert.equal(await driver.executeScript("return localStorage.getItem('traffic-colour')"), 'green');
        assert.equal(
          await driver.executeScript("return getComputedStyle(document.querySelector('#legend-list li .swatch i')).borderTopColor"),
          'rgb(158, 217, 154)',
        );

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
      await driver.executeScript("localStorage.removeItem('traffic-url'); localStorage.removeItem('traffic'); localStorage.removeItem('traffic-colour');");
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
      assert.deepEqual(requests.rain, { lists: 0, tiles: 0, odd: 0, slow: 0 }, 'the rain site was contacted before the layer was switched on');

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
        const slowBefore = requests.rain.slow;
        await move(12 + 6);
        await driver.sleep(200);
        await latest.click();
        await driver.wait(async () => requests.rain.slow > slowBefore, 10000, 'the slow forecast picture was never asked for');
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
        assert.equal(requests.rain.odd, 0, 'a zoom level the site has no pictures for was asked for');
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

  await step('the wind layer asks Open-Meteo only when switched on, draws arrows, and colours the route by headwind and tailwind', async () => {
    await driver.switchTo().newWindow('tab');
    await driver.get(`${viewerOrigin}/viewer/index.html`);
    // Point the layer at the test website instead of Open-Meteo.
    await driver.executeScript("localStorage.setItem('wind-url', arguments[0])", `${site}open-meteo/v1/forecast`);
    await driver.navigate().refresh();
    try {
      await driver.findElement(By.id('file-input')).sendKeys(fixture);
      await driver.wait(until.elementLocated(By.css('body[data-route="ready"]')), 10000);
      const data = (name) => driver.executeScript('return document.body.dataset[arguments[0]]', name);
      const asked = requests.wind.calls;
      await driver.sleep(1000);
      assert.equal(requests.wind.calls, asked, 'Open-Meteo was asked before the layer was switched on');
      const webgl = await driver.executeScript("return Boolean(document.createElement('canvas').getContext('webgl2'))");
      if (!webgl) {
        console.log('        (this Firefox has no WebGL, so the wind layer was not checked; try HEADED=1)');
        return;
      }
      await driver.wait(until.elementLocated(By.css('body[data-map="ready"]')), 15000);
      await driver.findElement(By.id('wind-toggle')).click();
      await driver.wait(until.elementLocated(By.css('body[data-wind="on"]')), 10000);
      await driver.wait(async () => Number(await data('windArrows')) > 3, 10000, 'no wind arrows reached the map');
      await driver.wait(until.elementLocated(By.css('body[data-wind-route="ready"]')), 10000);
      const summary = await driver.findElement(By.id('wind-route-summary')).getText();
      assert.match(summary, /Headwind [1-9]\d%.*tailwind [1-9]\d%/, summary);
      assert.match(await driver.findElement(By.css('.maplibregl-ctrl-attrib')).getText(), /Open-Meteo/);
      await screenshot('viewer-wind');

      // Switched on, it stays on for the next route.
      await driver.navigate().refresh();
      await driver.wait(until.elementLocated(By.css('body[data-wind="on"]')), 10000);
      await driver.findElement(By.id('wind-toggle')).click();
      await driver.wait(until.elementLocated(By.css('body[data-wind="off"]')), 5000);
    } finally {
      await driver.executeScript("localStorage.removeItem('wind-url'); localStorage.removeItem('wind');");
    }
    await closeTabAndReturn(siteHandle);
  });

  await step('the shops layer downloads its data only when switched on, and a clicked badge says what it is', async () => {
    await driver.switchTo().newWindow('tab');
    await driver.get(`${viewerOrigin}/viewer/index.html`);
    // Point the layer at the test website instead of the real data file.
    await driver.executeScript("localStorage.setItem('shops-url', arguments[0])", `${site}shops-japan.json`);
    await driver.navigate().refresh();
    try {
      await driver.findElement(By.id('file-input')).sendKeys(fixture);
      await driver.wait(until.elementLocated(By.css('body[data-route="ready"]')), 10000);
      const toggle = await driver.findElement(By.id('shops-toggle'));
      const section = await driver.findElement(By.id('legend-shops'));
      const data = (name) => driver.executeScript('return document.body.dataset[arguments[0]]', name);
      assert.equal(await toggle.isSelected(), false, 'the layer starts switched off');
      assert.equal(await section.isDisplayed(), false);
      await driver.sleep(1000);
      assert.equal(requests.shops, 0, 'the shops data was downloaded before the layer was switched on');

      const webgl = await driver.executeScript(
        "return Boolean(document.createElement('canvas').getContext('webgl2'))",
      );
      if (webgl) await driver.wait(until.elementLocated(By.css('body[data-map="ready"]')), 15000);

      await toggle.click();
      await driver.wait(until.elementIsVisible(section), 5000);
      // Two kinds of place and nine chains.
      assert.equal((await driver.findElements(By.css('#shops-list li'))).length, 11);

      if (!webgl) {
        console.log('        (this Firefox has no WebGL, so the badges themselves were not checked; try HEADED=1)');
      } else {
        await driver.wait(until.elementLocated(By.css('body[data-shops="on"]')), 10000);
        assert.equal(requests.shops, 1);
        // Five of the six made-up places are kinds the layer shows.
        assert.equal(await data('shopsCount'), '5');
        await driver.wait(async () => Number(await data('shopsDrawn')) === 5, 15000, 'the badges never reached the map');
        assert.match(await driver.findElement(By.id('shops-data-note')).getText(), /OpenStreetMap data from 30 Nov 2026/);
        assert.match(await driver.findElement(By.css('.maplibregl-ctrl-attrib')).getText(), /OpenStreetMap contributors/);
        await driver.sleep(500);
        await screenshot('viewer-shops');

        // The made-up 7-Eleven is on the route's start. The start dot lets clicks through.
        const [x, y] = await driver.executeScript(
          `const r = document.querySelector('.marker-start').getBoundingClientRect();
           return [r.left + r.width / 2, r.top + r.height / 2];`,
        );
        await driver.actions().move({ x: Math.round(x), y: Math.round(y) }).click().perform();
        const popup = await driver.wait(until.elementLocated(By.css('.spot-popup .shop-popup')), 5000);
        const text = await popup.getText();
        assert.match(text, /セブン-イレブン 秩父テスト店/);
        assert.match(text, /7-Eleven/);
        assert.match(text, /Open 24 hours/);
        const link = await popup.findElement(By.css('a'));
        assert.equal(await link.getAttribute('href'), 'https://www.openstreetmap.org/node/101');
        // Street View is still offered for the same spot.
        assert.equal((await driver.findElements(By.css('.spot-popup a.street-view'))).length, 1);
        await screenshot('viewer-shops-popup');

        // Switching the layer off takes the shop's popup with it.
        await driver.findElement(By.id('shops-toggle')).click();
        await driver.wait(until.elementLocated(By.css('body[data-shops="off"]')), 5000);
        assert.equal((await driver.findElements(By.css('.spot-popup'))).length, 0, 'the shop popup stayed after the layer was switched off');
        await driver.findElement(By.id('shops-toggle')).click();
        await driver.wait(until.elementLocated(By.css('body[data-shops="on"]')), 5000);

        // Switched on, it stays on for the next route, and off and on again does not download twice.
        await driver.navigate().refresh();
        await driver.wait(until.elementLocated(By.css('body[data-shops="on"]')), 10000);
        assert.equal(await driver.findElement(By.id('shops-toggle')).isSelected(), true);
        const downloads = requests.shops;
        await driver.findElement(By.id('shops-toggle')).click();
        await driver.wait(until.elementLocated(By.css('body[data-shops="off"]')), 5000);
        await driver.findElement(By.id('shops-toggle')).click();
        await driver.wait(until.elementLocated(By.css('body[data-shops="on"]')), 5000);
        assert.equal(requests.shops, downloads, 'the data was downloaded again for a second switch-on');
      }

      await driver.findElement(By.id('shops-toggle')).click();
      await driver.wait(until.elementLocated(By.css('body[data-shops="off"]')), 5000);
      assert.equal(await driver.findElement(By.id('legend')).isDisplayed(), false);
    } finally {
      await driver.executeScript("localStorage.removeItem('shops-url'); localStorage.removeItem('shops');");
    }
    await closeTabAndReturn(siteHandle);
  });

  await step('the blossom layer shows its spots as they look on a chosen day, and a clicked spot gives its dates', async () => {
    await driver.switchTo().newWindow('tab');
    await driver.get(`${viewerOrigin}/viewer/index.html`);
    // Point the layers at the test website instead of the real data files.
    await driver.executeScript(
      "localStorage.setItem('seasons-spots-url', arguments[0]); localStorage.setItem('seasons-dates-url', arguments[1]);",
      `${site}seasons-spots-japan.json`,
      `${site}seasons-dates-japan.json`,
    );
    await driver.navigate().refresh();
    try {
      await driver.findElement(By.id('file-input')).sendKeys(fixture);
      await driver.wait(until.elementLocated(By.css('body[data-route="ready"]')), 10000);
      const byId = (id) => driver.findElement(By.id(id));
      const data = (name) => driver.executeScript('return document.body.dataset[arguments[0]]', name);
      const showDay = async (layer, iso) => {
        await driver.executeScript(
          "const box = document.getElementById(arguments[0] + '-day'); box.value = arguments[1]; box.dispatchEvent(new Event('change', { bubbles: true }));",
          layer,
          iso,
        );
        await driver.wait(until.elementLocated(By.css(`body[data-${layer}-day="${iso}"]`)), 5000);
      };
      const switched = (layer, state) => driver.wait(until.elementLocated(By.css(`body[data-${layer}="${state}"]`)), 10000);
      for (const layer of ['blossom', 'autumn']) {
        assert.equal(await (await byId(`${layer}-toggle`)).isSelected(), false, `the ${layer} layer starts switched off`);
        assert.equal(await (await byId(`legend-${layer}`)).isDisplayed(), false);
      }
      await driver.sleep(1000);
      assert.deepEqual(requests.seasons, { spots: 0, dates: 0 }, 'the seasons data was downloaded before a layer was switched on');

      const webgl = await driver.executeScript(
        "return Boolean(document.createElement('canvas').getContext('webgl2'))",
      );
      if (webgl) await driver.wait(until.elementLocated(By.css('body[data-map="ready"]')), 15000);

      // Blossom alone: its own legend, with cherry trees only.
      await (await byId('blossom-toggle')).click();
      await driver.wait(until.elementIsVisible(await byId('legend-blossom')), 5000);
      assert.equal(await (await byId('legend-autumn')).isDisplayed(), false);
      assert.equal((await driver.findElements(By.css('#blossom-list li'))).length, 1);
      assert.equal(await driver.findElement(By.css('#legend-blossom a')).getAttribute('href'), 'https://tenki.jp/sakura/');
      // The day shown starts at today, in Japan.
      const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
      assert.equal(await (await byId('blossom-day')).getAttribute('value'), today);
      assert.equal(await (await byId('blossom-today')).isEnabled(), false);

      if (!webgl) {
        console.log('        (this Firefox has no WebGL, so the spots themselves were not checked; try HEADED=1)');
      } else {
        await switched('blossom', 'on');
        assert.deepEqual(requests.seasons, { spots: 1, dates: 1 });
        // A hill of cherry trees, a named tree, a park, a row of ginkgos and a maple valley.
        assert.equal(seasonsSpotCount, 5);
        assert.equal(await data('blossomCount'), '3');
        await driver.wait(async () => Number(await data('blossomDrawn')) === 3, 15000, 'the cherry spots never reached the map');
        assert.equal((await data('autumn')) ?? null, null, 'the autumn layer came on with the blossom');
        assert.match(await (await byId('blossom-data-note')).getText(), /Trees from OpenStreetMap, 30 Nov 2026/);
        const credit = await driver.findElement(By.css('.maplibregl-ctrl-attrib')).getText();
        assert.match(credit, /OpenStreetMap contributors/);
        assert.match(credit, /出典：気象庁ホームページ/);
        assert.match(credit, /国土地理院/);

        // 2 April 2027: the city nearby bloomed three days early. The tree
        // and the park down here are in full bloom; the hill, 600 m up, is not yet.
        await showDay('blossom', '2027-04-02');
        assert.equal(await data('blossomBest'), '2');
        assert.match(await driver.findElement(By.css('#blossom-list li:first-child')).getText(), /Cherry blossom\s*2 in full bloom/);
        assert.equal(await (await byId('blossom-today')).isEnabled(), true);
        await driver.wait(async () => Number(await data('blossomDrawn')) === 3, 15000);
        await driver.sleep(500);
        await screenshot('viewer-blossom');

        // The made-up named cherry tree is on the route's start. The start dot lets clicks through.
        const [x, y] = await driver.executeScript(
          `const r = document.querySelector('.marker-start').getBoundingClientRect();
           return [r.left + r.width / 2, r.top + r.height / 2];`,
        );
        const clickStart = () => driver.actions().move({ x: Math.round(x), y: Math.round(y) }).click().perform();
        await clickStart();
        const popup = await driver.wait(until.elementLocated(By.css('.spot-popup .season-popup')), 5000);
        const text = await popup.getText();
        assert.match(text, /試験の一本桜/);
        assert.match(text, /Cherry blossom/);
        assert.match(text, /Full bloom on 2 Apr/);
        assert.match(text, /Blooms about 2\d Mar/);
        assert.match(text, /Worked out from 熊谷, 3\d km away\. The cities nearby that have reported are running 3 days early this season\./);
        assert.match(text, /A single tree with a name of its own/);
        assert.match(text, /Reports from the places themselves: tenki\.jp/);
        const links = await popup.findElements(By.css('a'));
        assert.deepEqual(await Promise.all(links.map((link) => link.getAttribute('href'))), ['https://www.openstreetmap.org/node/201', 'https://tenki.jp/sakura/']);
        // Street View and Google Maps are still offered for the same spot.
        assert.equal((await driver.findElements(By.css('.spot-popup a.street-view'))).length, 1);
        assert.equal((await driver.findElements(By.css('.spot-popup a.google-maps'))).length, 1);
        await screenshot('viewer-blossom-popup');

        // Another day for the blossom: a popup about the day before goes. In
        // late November the cherries are grey.
        await driver.executeScript("document.querySelector('.maplibregl-popup-close-button').click()");
        await clickStart();
        await driver.wait(until.elementLocated(By.css('.spot-popup .season-popup')), 5000);
        await showDay('blossom', '2026-11-22');
        assert.equal((await driver.findElements(By.css('.spot-popup'))).length, 0, 'the popup stayed after the day was changed');
        assert.equal(await data('blossomBest'), '0');
        await driver.wait(async () => Number(await data('blossomDrawn')) === 3, 15000);
        await clickStart();
        const later = await driver.wait(until.elementLocated(By.css('.spot-popup .season-popup')), 5000);
        // The cherry tree is grey, and its popup looks ahead to the coming spring.
        assert.match(await later.getText(), /Out of season on 22 Nov[\s\S]*Blooms about 2\d Mar/);

        // "Today" goes back, for the one layer.
        await (await byId('blossom-today')).click();
        await driver.wait(until.elementLocated(By.css(`body[data-blossom-day="${today}"]`)), 5000);
        assert.equal(await (await byId('blossom-today')).isEnabled(), false);

        // Switching the layer off takes a spot's popup with it.
        await clickStart();
        await driver.wait(until.elementLocated(By.css('.spot-popup .season-popup')), 5000);
        await (await byId('blossom-toggle')).click();
        await switched('blossom', 'off');
        assert.equal((await driver.findElements(By.css('.spot-popup'))).length, 0, 'the popup stayed after the layer was switched off');
        assert.equal(await (await byId('legend-blossom')).isDisplayed(), false);
        // With blossom off, a click on the cherry tree finds nothing of the seasons.
        await clickStart();
        await driver.sleep(600);
        assert.equal((await driver.findElements(By.css('.spot-popup .season-popup'))).length, 0, 'a switched-off layer still answered a click');
        await driver.actions().sendKeys('').perform();
        await (await byId('blossom-toggle')).click();
        await switched('blossom', 'on');

        // Switched on, they stay on for the next route, and off and on again does not download twice.
        await driver.navigate().refresh();
        await switched('blossom', 'on');
        assert.equal(await (await byId('blossom-toggle')).isSelected(), true);
        const downloads = { ...requests.seasons };
        await (await byId('blossom-toggle')).click();
        await switched('blossom', 'off');
        await (await byId('blossom-toggle')).click();
        await switched('blossom', 'on');
        assert.deepEqual(requests.seasons, downloads, 'the data was downloaded again for a second switch-on');

        // Someone who had the old single "Seasons" layer on gets the blossom;
        // autumn colours, which now read tenki.jp, wait to be asked for.
        await driver.executeScript("localStorage.removeItem('blossom'); localStorage.removeItem('autumn'); localStorage.setItem('seasons', 'on');");
        await driver.navigate().refresh();
        await switched('blossom', 'on');
        assert.deepEqual(await driver.executeScript("return ['seasons', 'blossom', 'autumn'].map((key) => localStorage.getItem(key))"), [null, 'on', null]);
        assert.equal(await (await byId('autumn-toggle')).isSelected(), false);
      }

      await (await byId('blossom-toggle')).click();
      if (webgl) await switched('blossom', 'off');
      assert.equal(await (await byId('legend')).isDisplayed(), false);
    } finally {
      await driver.executeScript(
        "for (const key of ['seasons-spots-url', 'seasons-dates-url', 'seasons', 'blossom', 'autumn']) localStorage.removeItem(key);",
      );
    }
    await closeTabAndReturn(siteHandle);
  });

  await step('the autumn layer shows what the places near the middle of the map report today, read from tenki.jp, as maple leaves', async () => {
    await driver.switchTo().newWindow('tab');
    await driver.get(`${viewerOrigin}/viewer/index.html`);
    // Stand-ins for tenki.jp and the two lookups, on the test website.
    await driver.executeScript(
      `localStorage.setItem('seasons-spots-url', arguments[0] + 'seasons-spots-japan.json');
       localStorage.setItem('seasons-dates-url', arguments[0] + 'seasons-dates-japan.json');
       localStorage.setItem('reports-url', arguments[0] + 'tenki');
       // Before version 0.13 the reports had a switch of their own; it is forgotten.
       localStorage.setItem('autumn-reports', 'on');
       localStorage.setItem('geocoder-url', arguments[0] + 'gsi/search');
       localStorage.setItem('reverse-geocoder-url', arguments[0] + 'gsi/reverse');`,
      site,
    );
    await driver.executeAsyncScript('browser.storage.local.remove("autumnReports").then(arguments[arguments.length - 1])');
    await driver.navigate().refresh();
    const data = (name) => driver.executeScript('return document.body.dataset[arguments[0]]', name);
    const state = (value) => driver.wait(until.elementLocated(By.css(`body[data-autumn-reports="${value}"]`)), 30000);
    const before = { ...requests.reports };
    const seasonsBefore = { ...requests.seasons };
    const since = () => Object.fromEntries(Object.entries(requests.reports).map(([key, value]) => [key, value - before[key]]));
    try {
      await driver.findElement(By.id('file-input')).sendKeys(fixture);
      await driver.wait(until.elementLocated(By.css('body[data-route="ready"]')), 10000);
      const webgl = await driver.executeScript("return Boolean(document.createElement('canvas').getContext('webgl2'))");
      if (!webgl) {
        console.log('        (this Firefox has no WebGL, so the reports were not checked; try HEADED=1)');
        return;
      }
      await driver.wait(until.elementLocated(By.css('body[data-map="ready"]')), 15000);
      await driver.sleep(1500);
      assert.equal(await driver.findElement(By.id('autumn-toggle')).isSelected(), false, 'the layer starts switched off');
      assert.deepEqual(since(), { listings: 0, places: 0, searches: 0, reverse: 0 }, 'tenki.jp was read before the layer was switched on');

      // Switched on: the prefecture in the middle of the map, its two pages,
      // and each place looked up once. OpenStreetMap's trees are not downloaded.
      await driver.findElement(By.id('autumn-toggle')).click();
      await state('on');
      assert.deepEqual(since(), { listings: 2, places: 2, searches: 1, reverse: 1 });
      assert.deepEqual(requests.seasons, seasonsBefore, 'the OpenStreetMap spots were downloaded for autumn');
      assert.equal(await data('autumnReportsPlaced'), '2');
      await driver.wait(async () => Number(await data('autumnReportsDrawn')) === 2, 15000, 'the reports never reached the map');
      // A key of five maple leaves, and leaves on the map.
      assert.equal((await driver.findElements(By.css('#autumn-list li svg.maple-leaf'))).length, 5);
      assert.match(await driver.findElement(By.id('autumn-note')).getText(), /^埼玉県: 3 places, reported \d{1,2} [A-Z][a-z]{2}, 15:00\. 1 could not be found on the map\.$/);
      assert.match(await driver.findElement(By.css('.maplibregl-ctrl-attrib')).getText(), /tenki\.jp（日本気象協会）[\s\S]*国土地理院 住所検索/);
      await screenshot('viewer-autumn-reports');

      // The first place is on the route's start: a click says what it reported.
      const [x, y] = await driver.executeScript(
        `const r = document.querySelector('.marker-start').getBoundingClientRect();
         return [r.left + r.width / 2, r.top + r.height / 2];`,
      );
      await driver.actions().move({ x: Math.round(x), y: Math.round(y) }).click().perform();
      const popup = await driver.wait(until.elementLocated(By.css('.spot-popup .report-popup')), 5000);
      assert.match(await popup.getText(), /長瀞[\s\S]*長瀞町[\s\S]*At its best \(紅葉見頃\)[\s\S]*Reported \d{1,2} [A-Z][a-z]{2}, 15:00 by the place itself, on tenki\.jp\./);
      assert.equal(await popup.findElement(By.css('a')).getAttribute('href'), `${site}tenki/kouyou/3/14/90001.html`);

      // A new visit brings them back from what was kept.
      await driver.navigate().refresh();
      await driver.findElement(By.id('file-input')).sendKeys(fixture);
      await state('on');
      await driver.wait(async () => Number(await data('autumnReportsDrawn')) === 2, 15000, 'the reports did not come back');
      assert.deepEqual(since(), { listings: 2, places: 2, searches: 1, reverse: 1 }, 'tenki.jp was asked again for what was kept');
      assert.equal(await driver.executeScript("return localStorage.getItem('autumn-reports')"), null);
      // Switched off, they leave the map with their popup.
      const [x2, y2] = await driver.executeScript(
        `const r = document.querySelector('.marker-start').getBoundingClientRect();
         return [r.left + r.width / 2, r.top + r.height / 2];`,
      );
      await driver.actions().move({ x: Math.round(x2), y: Math.round(y2) }).click().perform();
      await driver.wait(until.elementLocated(By.css('.spot-popup .report-popup')), 5000);
      await driver.findElement(By.id('autumn-toggle')).click();
      await state('off');
      assert.equal((await driver.findElements(By.css('.spot-popup'))).length, 0);
      assert.equal(await driver.findElement(By.id('legend-autumn')).isDisplayed(), false);
    } finally {
      await driver.executeScript(
        "for (const key of ['seasons-spots-url', 'seasons-dates-url', 'reports-url', 'geocoder-url', 'reverse-geocoder-url', 'autumn', 'autumn-reports']) localStorage.removeItem(key);",
      );
      await driver.executeAsyncScript('browser.storage.local.remove("autumnReports").then(arguments[arguments.length - 1])');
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

  await step('without all-sites access, the viewer offers to allow OpenStreetMap\'s tiles when that is missing', async () => {
    await driver.switchTo().newWindow('tab');
    await driver.get(`${viewerOrigin}/viewer/index.html`);
    await driver.wait(until.elementLocated(By.css('body[data-osm-access="ok"]')), 10000, 'a fresh install should have the tile host');
    const granted = () => driver.executeAsyncScript('const done = arguments[arguments.length - 1]; browser.permissions.getAll().then((p) => done(p.origins))');
    assert.ok(!(await granted()).includes('<all_urls>'), 'unticking left all-sites access');
    // As on a copy updated from 0.15.0, where Firefox never stored the tile host on its own.
    await driver.executeAsyncScript('const done = arguments[arguments.length - 1]; browser.permissions.remove({origins: ["https://tile.openstreetmap.org/*"]}).then(() => done(), () => done())');
    await driver.wait(until.elementLocated(By.css('body[data-osm-access="missing"]')), 5000, 'the missing host was not noticed');
    const allow = await driver.findElement(By.id('osm-allow-button'));
    await driver.wait(until.elementIsVisible(allow), 5000);
    await allow.click();
    await driver.wait(until.elementLocated(By.css('body[data-osm-access="ok"]')), 10000, 'the tile host was not granted again');
    assert.ok((await granted()).includes('https://tile.openstreetmap.org/*'));
    assert.equal(await driver.findElement(By.id('osm-allow')).isDisplayed(), false);
    await closeTabAndReturn(siteHandle);
  });

  await step("the wind layer draws on a Strava map page, in the content script's world", async () => {
    if (!stravaServer) {
      console.log('        (skipped: no stand-in for Strava at its real address)');
      return;
    }
    await driver.switchTo().newWindow('tab');
    await driver.get('https://www.strava.com/maps/create?sport=Ride#11/35.05/135.77');
    const host = await driver.wait(until.elementLocated(By.css('[data-route-planner="layers"]')), 15000);
    await driver.wait(async () => driver.executeScript('return getComputedStyle(arguments[0]).display !== "none"', host), 15000, 'the Layers button never appeared');
    const panel = () =>
      driver.executeScript(
        `const root = arguments[0].shadowRoot;
         const box = root.querySelector('input[name=wind]');
         return { on: box.checked, open: !root.querySelector('.panel').hidden, problems: [...root.querySelectorAll('.problem')].filter((p) => !p.hidden).map((p) => p.textContent) };`,
        host,
      );
    if (!(await panel()).open) await driver.executeScript('arguments[0].shadowRoot.querySelector("button").click()', host);
    await driver.executeScript('arguments[0].shadowRoot.querySelector("input[name=wind]").click()', host);
    try {
      // The colour wash and the streaks are drawn: in Firefox a content script
      // may not write the page's ImageData, which once broke the whole layer.
      const painted = () =>
        driver.executeScript(`
          const count = (canvas) => {
            if (!canvas) return 0;
            const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
            let n = 0;
            for (let i = 3; i < data.length; i += 4) if (data[i]) n++;
            return n;
          };
          return [count(document.querySelector('canvas.route-planner-wind-wash')), count(document.querySelector('canvas.route-planner-wind-streaks'))];
        `);
      await driver.wait(async () => {
        const [wash, streaks] = await painted();
        return wash > 0 && streaks > 0;
      }, 15000, 'the wind was not drawn');
      assert.deepEqual((await panel()).problems, []);
      assert.ok(windRequests.calls > 0, 'Open-Meteo was not asked');
      await screenshot('strava-wind');
    } finally {
      await driver.executeScript('const box = arguments[0].shadowRoot.querySelector("input[name=wind]"); if (box.checked) box.click();', host).catch(() => {});
    }
    await closeTabAndReturn(siteHandle);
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
  stravaServer?.close();
  await rm(downloads, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} of ${results.length} passed`);
process.exit(failed === 0 && results.length > 0 ? 0 : 1);
