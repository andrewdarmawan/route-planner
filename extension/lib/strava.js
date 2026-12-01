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
// is handed only to the tab it was meant for. It stays there until the page
// reports it loaded, so a route builder that first asks for a sign-in gets it
// after the sign-in; once loaded, a reload does not load it again.

import { answerMessages } from './messages.js';
import { ext, loadRoute } from './store.js';

export const ROUTE_BUILDER = 'https://www.strava.com/maps/create';
// Only the route builder itself gets the route: not the heatmap or other
// pages under /maps/ the tab may wander to while the route waits.
const ROUTE_BUILDER_PAGES = /^https:\/\/www\.strava\.com\/maps\/create(?:[/?#]|$)/;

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

const fromStravaTab = (sender) =>
  sender.tab?.id !== undefined && sender.frameId === 0 && ROUTE_BUILDER_PAGES.test(sender.url ?? '');

/**
 * The route waiting for the Strava tab that asks, or null.
 * @returns {Promise<{text: string, fileName: string|null}|null>}
 */
export async function takeHandoff(sender) {
  if (!fromStravaTab(sender)) return null;
  const key = handoffKey(sender.tab.id);
  const { [key]: handoff = null } = await ext.storage.session.get(key);
  if (!handoff) return null;
  const route = Date.now() - handoff.at > HANDOFF_TTL_MS ? null : await loadRoute(handoff.routeId);
  if (!route) {
    await ext.storage.session.remove(key);
    return null;
  }
  return { text: route.text, fileName: route.fileName ?? null };
}

/** The route builder loaded the route: do not hand it out again. */
export async function finishHandoff(sender) {
  if (!fromStravaTab(sender)) return false;
  await ext.storage.session.remove(handoffKey(sender.tab.id));
  return true;
}

/** Answer the viewer's and Strava pages' messages about handoffs. */
export function listenForStravaHandoffs({ fromOwnPage }) {
  answerMessages((message, sender) => {
    switch (message?.type) {
      case 'open-in-strava':
        if (!fromOwnPage(sender) || typeof message.id !== 'string') return undefined;
        return openInStrava(message.id, sender.tab ?? null);
      case 'strava-take-handoff':
        if (fromOwnPage(sender)) return undefined;
        return takeHandoff(sender);
      case 'strava-handoff-done':
        if (fromOwnPage(sender)) return undefined;
        return finishHandoff(sender);
      default:
        return undefined;
    }
  });
  // A tab that closed before Strava loaded leaves its route waiting.
  ext.tabs.onRemoved?.addListener((tabId) => {
    ext.storage.session.remove(handoffKey(tabId)).catch(() => {});
  });
}
