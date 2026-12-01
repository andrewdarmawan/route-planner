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

import { ext, getAutoOpen, MAX_GPX_BYTES, saveRoute } from './lib/store.js';
import { looksLikeGpx } from './viewer/gpx.js';

const BLOB_PREFIX = 'blob-capture:';
const BLOB_TTL_MS = 10 * 60 * 1000;
const VIEWER = 'viewer/index.html';

const baseName = (path) => String(path ?? '').split(/[\\/]/).pop();

function isGpxDownload(item) {
  return /\.gpx$/i.test(baseName(item.filename)) || /gpx/i.test(item.mime ?? '');
}

// ------------------------------------------------- blob: URL captures

async function rememberBlob(url, text) {
  const now = Date.now();
  const all = await ext.storage.session.get(null);
  const stale = Object.entries(all)
    .filter(([key, value]) => key.startsWith(BLOB_PREFIX) && now - value.at > BLOB_TTL_MS)
    .map(([key]) => key);
  if (stale.length) await ext.storage.session.remove(stale);
  await ext.storage.session.set({ [BLOB_PREFIX + url]: { text, at: now } });
}

async function takeBlob(url) {
  const key = BLOB_PREFIX + url;
  // The page reads the blob asynchronously, so a small file can finish
  // downloading a moment before its contents arrive here.
  for (let attempt = 0; attempt < 15; attempt++) {
    const { [key]: hit } = await ext.storage.session.get(key);
    if (hit) {
      await ext.storage.session.remove(key);
      return hit.text;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return null;
}

ext.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== 'gpx-blob' || !sender.tab) return;
  const { url, text } = message;
  if (typeof url !== 'string' || !url.startsWith('blob:')) return;
  if (typeof text !== 'string' || text.length > MAX_GPX_BYTES || !looksLikeGpx(text)) return;
  rememberBlob(url, text).catch((error) => console.error('Could not keep GPX blob', error));
});

// ------------------------------------------------------ reading a download

async function fetchText(url) {
  try {
    const response = await fetch(url, { credentials: 'include' });
    if (!response.ok) return null;
    const length = Number(response.headers.get('content-length'));
    if (length > MAX_GPX_BYTES) return null;
    const text = await response.text();
    return text.length <= MAX_GPX_BYTES && looksLikeGpx(text) ? text : null;
  } catch {
    return null;
  }
}

async function readDownload(item) {
  const url = item.url ?? '';
  if (url.startsWith('blob:')) return takeBlob(url);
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
    const routeId = await saveRoute({ text, fileName, source: 'download', downloadId: id });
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
const OWN_PAGES = ext.runtime.getURL('');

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
