// "Open in Strava": hands a saved route to Strava's route builder.
// Background only.
//
// The viewer asks for a route to be sent. A new tab is opened, the route is
// set aside for that tab, and the tab is pointed at the route builder. When
// the builder loads, content/strava/handoff.js asks for the route set aside
// for its tab and feeds it to Strava's own GPX upload. Strava keeps nothing
// until Save is clicked there.
//
// The route waits in session storage, which content scripts cannot read, and
// is handed out once, only to the tab it was meant for.

import { ext, loadRoute } from './store.js';

export const ROUTE_BUILDER = 'https://www.strava.com/maps/create';
const STRAVA_PAGES = /^https:\/\/www\.strava\.com\//;

const HANDOFF_PREFIX = 'strava-handoff:';
/** Long enough to sign in to Strava first. */
export const HANDOFF_TTL_MS = 10 * 60 * 1000;

const handoffKey = (tabId) => `${HANDOFF_PREFIX}${tabId}`;

/**
 * Open the route builder in a new tab, next to the viewer, with the route
 * waiting for it.
 * @param {string} routeId a saved route
 * @param {object} [viewerTab] the tab that asked
 */
export async function openInStrava(routeId, viewerTab = null) {
  if (!(await loadRoute(routeId))) throw new Error('That route is no longer saved');
  // Open a blank tab first so the route is waiting before Strava's page can ask.
  const tab = await ext.tabs.create({
    url: 'about:blank',
    ...(viewerTab ? { index: viewerTab.index + 1, openerTabId: viewerTab.id } : {}),
  });
  await ext.storage.session.set({ [handoffKey(tab.id)]: { routeId, at: Date.now() } });
  await ext.tabs.update(tab.id, { url: ROUTE_BUILDER });
  return tab.id;
}

/**
 * The route waiting for the Strava tab that asks, or null. Each route is
 * handed out once.
 * @returns {Promise<{text: string, fileName: string|null}|null>}
 */
export async function takeHandoff(sender) {
  const tabId = sender.tab?.id;
  if (tabId === undefined || sender.frameId !== 0 || !STRAVA_PAGES.test(sender.url ?? '')) return null;
  const key = handoffKey(tabId);
  const { [key]: handoff = null } = await ext.storage.session.get(key);
  if (!handoff) return null;
  await ext.storage.session.remove(key);
  if (Date.now() - handoff.at > HANDOFF_TTL_MS) return null;
  const route = await loadRoute(handoff.routeId);
  if (!route) return null;
  return { text: route.text, fileName: route.fileName ?? null };
}

/** Answer the viewer's and Strava pages' messages about handoffs. */
export function listenForStravaHandoffs({ fromOwnPage }) {
  ext.runtime.onMessage.addListener((message, sender) => {
    switch (message?.type) {
      case 'open-in-strava':
        if (!fromOwnPage(sender) || typeof message.id !== 'string') return undefined;
        return openInStrava(message.id, sender.tab ?? null);
      case 'strava-take-handoff':
        if (fromOwnPage(sender)) return undefined;
        return takeHandoff(sender);
      default:
        return undefined;
    }
  });
  // A tab that closed before Strava loaded leaves its route waiting.
  ext.tabs.onRemoved?.addListener((tabId) => {
    ext.storage.session.remove(handoffKey(tabId)).catch(() => {});
  });
}
