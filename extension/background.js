// Watches downloads. When a .gpx file finishes downloading, it gets the
// file's contents and opens the viewer on it. That needs permissions the
// extension only asks for when automatic opening is switched on in the
// viewer (see lib/permissions.js); without them it watches nothing.
//
// It runs as a background page in Firefox and as a service worker in Chrome,
// which stops when idle: everything it needs to remember is in storage, and
// every listener is added as the script starts.
//
// Browsers do not let an extension read a downloaded file from disk, so the
// contents come from one of three places:
//   - blob: URLs  -> captured in the page by content/blob-hook.js
//   - data: URLs  -> decoded directly (Firefox; Chrome cuts them short)
//   - http(s)     -> fetched again with the browser's cookies
// If none of those works, the viewer opens and asks for the file to be
// dropped in.
//
// It is also the only place that changes the list of saved routes; viewer
// pages send their saves here (see lib/store.js).

import { clearCaptures, findCapture, MAX_CAPTURE_CHARS, rememberCapture } from './lib/captures.js';
import { answerMessages } from './lib/messages.js';
import { identifyToOsm } from './lib/osm-identity.js';
import { describeRoute, saveRoute, sweepRoutes } from './lib/routes.js';
import { baseName, ext, getAutoOpen, MAX_GPX_BYTES } from './lib/store.js';
import { listenForGoogleMaps } from './lib/google-maps-tab.js';
import { listenForStravaHandoffs } from './lib/strava.js';
import { AUTO_OPEN_PERMISSIONS, hasPermissions, reportsPermissions, syncBlobScripts } from './lib/permissions.js';
import { fetchLayerData, LAYER_URLS_KEY, layerUrls } from './lib/strava-layers.js';
import { decodeGpxBytes, endsLikeGpx, looksLikeGpx } from './viewer/gpx.js';

const VIEWER = 'viewer/index.html';
const ALLOW_PAGE = 'allow/index.html';
const OWN_PAGES = ext.runtime.getURL('');

function isGpxDownload(item) {
  return /\.gpx$/i.test(baseName(item.filename)) || /gpx/i.test(item.mime ?? '');
}

// ----------------------------------------------------------------- messages

const STRAVA_PAGES = /^https:\/\/www\.strava\.com\//;

const fromOwnPage = (sender) => sender.id === ext.runtime.id && String(sender.url ?? '').startsWith(OWN_PAGES);

const originOf = (url) => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

/**
 * A blob: URL names the origin that created it (blob:https://example.org/…).
 * Only accept a capture from a frame or tab of that origin, so one site
 * cannot file contents under another site's URL. Sandboxed frames create
 * blob:null/… URLs, which carry no origin to compare.
 */
function blobBelongsToSender(url, sender) {
  const blobOrigin = originOf(url.slice('blob:'.length));
  if (url.startsWith('blob:null/')) return true;
  if (!blobOrigin || blobOrigin === 'null') return false;
  return [sender.origin, originOf(sender.url), originOf(sender.tab?.url)].includes(blobOrigin);
}

async function captureFromPage(message, sender) {
  if (!sender.tab || sender.tab.incognito || fromOwnPage(sender)) return;
  const { url, text } = message;
  if (typeof url !== 'string' || !url.startsWith('blob:')) return;
  if (typeof text !== 'string' || text.length > MAX_CAPTURE_CHARS || !looksLikeGpx(text)) return;
  if (!blobBelongsToSender(url, sender)) return;
  if (!(await getAutoOpen())) return;
  await rememberCapture(url, text);
}

answerMessages((message, sender) => {
  switch (message?.type) {
    case 'gpx-blob':
      captureFromPage(message, sender).catch((error) => console.error('Could not keep GPX blob', error));
      return undefined;
    case 'save-route': {
      if (!fromOwnPage(sender)) return undefined;
      const { text, fileName } = message.route ?? {};
      if (typeof text !== 'string' || text.length > MAX_GPX_BYTES || !looksLikeGpx(text)) {
        return Promise.reject(new Error('Not a GPX file'));
      }
      return saveRoute({ text, fileName: typeof fileName === 'string' ? fileName : null, source: 'file' });
    }
    case 'layer-fetch':
      // Map layers on Strava's map pages (see content/strava/layers.mjs).
      if (sender.id !== ext.runtime.id || !STRAVA_PAGES.test(String(sender.url ?? ''))) return undefined;
      return fetchLayerData(message, (key) => ext.storage.local.get(key));
    case 'reports-allowed':
      // The autumn layer on Strava's map, asking before it reads tenki.jp.
      if (sender.id !== ext.runtime.id || !STRAVA_PAGES.test(String(sender.url ?? ''))) return undefined;
      return reportsSitePermissions().then(hasPermissions);
    case 'allow-reports':
      // A content script cannot ask for a permission itself, so it opens a
      // page of the extension's that asks.
      if (sender.id !== ext.runtime.id || !STRAVA_PAGES.test(String(sender.url ?? ''))) return undefined;
      return ext.tabs.create({ url: ext.runtime.getURL(`${ALLOW_PAGE}?for=reports`), index: sender.tab ? sender.tab.index + 1 : undefined }).then(() => true);
    case 'describe-route':
      if (!fromOwnPage(sender) || typeof message.id !== 'string') return undefined;
      return describeRoute(message.id, { title: message.title, distance: message.distance });
    default:
      return undefined;
  }
});

async function reportsSitePermissions() {
  const { [LAYER_URLS_KEY]: stored } = await ext.storage.local.get(LAYER_URLS_KEY);
  return reportsPermissions(layerUrls(stored).reports);
}

// Switching automatic opening off also forgets what was already captured.
ext.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.autoOpen?.newValue === false) {
    clearCaptures().catch((error) => console.error('Could not clear GPX blobs', error));
  }
});

// ------------------------------------------------------ reading a download

async function fetchText(url) {
  try {
    const response = await fetch(url, { credentials: 'include' });
    if (!response.ok) return null;
    if (Number(response.headers.get('content-length')) > MAX_GPX_BYTES) return null;
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > MAX_GPX_BYTES) return null;
    const text = decodeGpxBytes(bytes);
    return looksLikeGpx(text) ? text : null;
  } catch {
    return null;
  }
}

async function readDownload(item) {
  const url = item.url ?? '';
  if (url.startsWith('blob:')) return findCapture(url);
  if (/^https?:/i.test(url)) return fetchText(url);
  if (/^data:/i.test(url)) {
    // Chrome reports only the first 8,192 characters of a data: URL, so all
    // but the smallest files arrive cut short. Part of a route must not be
    // shown as the whole of it.
    const text = await fetchText(url);
    return text && endsLikeGpx(text) ? text : null;
  }
  return null;
}

async function handleFinishedDownload(id) {
  if (!(await hasPermissions(AUTO_OPEN_PERMISSIONS))) return;
  const [item] = await ext.downloads.search({ id });
  if (!item || item.incognito || !isGpxDownload(item)) return;
  if (!(await getAutoOpen())) return;

  const fileName = baseName(item.filename);
  const text = await readDownload(item);

  let page;
  if (text) {
    const routeId = await saveRoute({
      text,
      fileName,
      source: 'download',
      downloadId: id,
      downloadPath: item.filename,
    });
    page = `${VIEWER}?id=${encodeURIComponent(routeId)}`;
  } else {
    page = `${VIEWER}?missing=${encodeURIComponent(fileName)}&download=${id}`;
  }
  await ext.tabs.create({ url: ext.runtime.getURL(page) });
}

function onDownloadChanged(delta) {
  if (delta.state?.current !== 'complete') return;
  handleFinishedDownload(delta.id).catch((error) => console.error('Could not open GPX download', error));
}

// The downloads API is only there once its permission is granted. Chrome
// wakes its service worker only for listeners added as the script starts, so
// it is listened to at once where it is there, and as soon as it is granted
// otherwise.
let watchingDownloads = false;
function watchDownloads() {
  if (watchingDownloads || !ext.downloads?.onChanged) return;
  ext.downloads.onChanged.addListener(onDownloadChanged);
  watchingDownloads = true;
}
watchDownloads();

ext.permissions?.onAdded?.addListener(() => {
  watchDownloads();
  syncBlobScripts();
});
ext.permissions?.onRemoved?.addListener(() => {
  syncBlobScripts();
});
syncBlobScripts();

// A new install opens the viewer, where automatic opening is switched on.
ext.runtime.onInstalled?.addListener(({ reason }) => {
  if (reason !== 'install') return;
  hasPermissions(AUTO_OPEN_PERMISSIONS)
    .then((granted) => (granted ? null : ext.tabs.create({ url: ext.runtime.getURL(`${VIEWER}?welcome=1`) })))
    .catch((error) => console.error('Could not open the viewer', error));
});

// Tile requests from the viewer name this app to OpenStreetMap.
identifyToOsm({ ownPages: OWN_PAGES }).catch((error) => console.error('Could not set the OpenStreetMap User-Agent', error));

ext.action.onClicked.addListener(() => {
  ext.tabs.create({ url: ext.runtime.getURL(VIEWER) });
});

// "Open in Strava" in the viewer (see lib/strava.js).
listenForStravaHandoffs({ fromOwnPage });

// "Google Maps here" on Strava's map pages (see lib/google-maps-tab.js).
listenForGoogleMaps();

// Clear out saved routes that no list entry points at any more.
sweepRoutes().catch((error) => console.error('Could not tidy saved routes', error));
