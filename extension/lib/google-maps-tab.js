// "Google Maps here" on Strava's map pages: opens Google Maps at the place
// the page is showing, in a tab beside it. Background only.
//
// content/strava/google-maps.js puts the button on the page and sends what it
// knows about where the map is looking. The place is worked out here, and
// one tab is kept for Google Maps: a second click moves that tab instead of
// opening another, so it works as a side view to flip to and back from.

import { googleMapsUrl, googleZoom, mapView } from './google-maps.js';
import { answerMessages } from './messages.js';
import { ext } from './store.js';

const STRAVA_MAPS = /^https:\/\/www\.strava\.com\/maps(?:[/?#]|$)/;
const TAB_KEY = 'google-maps-tab';

const fromStravaMap = (sender) => sender.tab?.id !== undefined && sender.frameId === 0 && STRAVA_MAPS.test(sender.url ?? '');

/**
 * Open Google Maps where the sender's map is looking.
 * @returns {Promise<{ok: true, from: string}|{ok: false, reason: 'no-view'}>}
 */
export async function openGoogleMaps(message, sender) {
  const tiles = Array.isArray(message.tiles) ? message.tiles.slice(-200) : [];
  const view = mapView({ hash: typeof message.hash === 'string' ? message.hash.slice(0, 200) : '', tiles });
  const url = view && googleMapsUrl({ lat: view.lat, lon: view.lon, zoom: googleZoom(view.zoom) });
  if (!url) return { ok: false, reason: 'no-view' };

  const { [TAB_KEY]: known = null } = await ext.storage.session.get(TAB_KEY);
  if (known !== null) {
    try {
      const tab = await ext.tabs.update(known, { url, active: true });
      // It may be in another window, when it was dragged out to sit side by side.
      if (tab?.windowId !== undefined && tab.windowId !== sender.tab.windowId) {
        await ext.windows?.update(tab.windowId, { focused: true }).catch(() => {});
      }
      return { ok: true, from: view.from };
    } catch {
      // That tab was closed. Open a new one.
    }
  }
  const tab = await ext.tabs.create({ url, index: sender.tab.index + 1, openerTabId: sender.tab.id });
  await ext.storage.session.set({ [TAB_KEY]: tab.id });
  return { ok: true, from: view.from };
}

/** Answer the Strava pages' "Google Maps here" button. */
export function listenForGoogleMaps() {
  answerMessages((message, sender) => {
    if (message?.type !== 'open-google-maps') return undefined;
    // Only Strava's map pages may ask; this opens and moves tabs.
    if (!fromStravaMap(sender)) return undefined;
    return openGoogleMaps(message, sender);
  });
  ext.tabs.onRemoved?.addListener(async (tabId) => {
    try {
      const { [TAB_KEY]: known = null } = await ext.storage.session.get(TAB_KEY);
      if (known === tabId) await ext.storage.session.remove(TAB_KEY);
    } catch {
      // Nothing to tidy.
    }
  });
}
