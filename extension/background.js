// Watches downloads. When a .gpx file finishes downloading, it gets the
// file's contents and opens the viewer on it.
//
// Firefox does not let an extension read a downloaded file from disk, so the
// contents come from one of three places:
//   - blob: URLs  -> captured in the page by content/blob-hook.js
//   - data: URLs  -> decoded directly
//   - http(s)     -> fetched again with the browser's cookies
// If none of those works, the viewer opens and asks for the file to be
// dropped in.
//
// It is also the only place that changes the list of saved routes; viewer
// pages send their saves here (see lib/store.js).

import { clearCaptures, findCapture, MAX_CAPTURE_CHARS, rememberCapture } from './lib/captures.js';
import { describeRoute, saveRoute, sweepRoutes } from './lib/routes.js';
import { baseName, ext, getAutoOpen, MAX_GPX_BYTES } from './lib/store.js';
import { listenForStravaHandoffs } from './lib/strava.js';
import { decodeGpxBytes, looksLikeGpx } from './viewer/gpx.js';

const VIEWER = 'viewer/index.html';
const OWN_PAGES = ext.runtime.getURL('');

function isGpxDownload(item) {
  return /\.gpx$/i.test(baseName(item.filename)) || /gpx/i.test(item.mime ?? '');
}

// ----------------------------------------------------------------- messages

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

ext.runtime.onMessage.addListener((message, sender) => {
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
    case 'describe-route':
      if (!fromOwnPage(sender) || typeof message.id !== 'string') return undefined;
      return describeRoute(message.id, { title: message.title, distance: message.distance });
    default:
      return undefined;
  }
});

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
  if (/^(data|https?):/i.test(url)) return fetchText(url);
  return null;
}

async function handleFinishedDownload(id) {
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

ext.downloads.onChanged.addListener((delta) => {
  if (delta.state?.current !== 'complete') return;
  handleFinishedDownload(delta.id).catch((error) => console.error('Could not open GPX download', error));
});

// ------------------------------------------- identifying the viewer to OSM

// OpenStreetMap's tile servers refuse requests they cannot attribute to an
// app. Web pages are identified by their Referer, but an extension page has
// none, so its requests are answered with "403 Access blocked". The tile
// usage policy asks apps without a Referer to send a User-Agent that names
// the app and a contact address, which is what this does. It applies only to
// requests made by this extension's own pages; OpenStreetMap tiles loaded by
// websites are left alone.
// https://operations.osmfoundation.org/policies/tiles/
const OSM_TILES = ['https://tile.openstreetmap.org/*'];
const APP_USER_AGENT = `RoutePlannerTools/${ext.runtime.getManifest().version} (+https://github.com/andrewdarmawan/route-planner)`;

ext.webRequest.onBeforeSendHeaders.addListener(
  (details) => {
    const from = details.originUrl ?? details.documentUrl ?? '';
    if (!from.startsWith(OWN_PAGES)) return {};
    const requestHeaders = details.requestHeaders.filter((h) => h.name.toLowerCase() !== 'user-agent');
    requestHeaders.push({ name: 'User-Agent', value: APP_USER_AGENT });
    return { requestHeaders };
  },
  { urls: OSM_TILES },
  ['blocking', 'requestHeaders'],
);

ext.action.onClicked.addListener(() => {
  ext.tabs.create({ url: ext.runtime.getURL(VIEWER) });
});

// "Open in Strava" in the viewer (see lib/strava.js).
listenForStravaHandoffs({ fromOwnPage });

// Clear out saved routes that no list entry points at any more.
sweepRoutes().catch((error) => console.error('Could not tidy saved routes', error));
