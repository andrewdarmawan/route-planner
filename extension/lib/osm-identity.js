// Identifies the viewer to OpenStreetMap. Background only.
//
// OpenStreetMap's tile servers refuse requests they cannot attribute to an
// app. Web pages are identified by their Referer, but an extension page has
// none, so its requests are answered with "403 Access blocked". The tile
// usage policy asks apps without a Referer to send a User-Agent that names
// the app and a contact address, which is what this does. It applies only to
// requests made by this extension's own pages; OpenStreetMap tiles loaded by
// websites are left alone.
// https://operations.osmfoundation.org/policies/tiles/
//
// Firefox changes the header as each request leaves. Chrome no longer lets
// extensions do that, so there it is a standing rule the browser applies.

import { ext } from './store.js';

const OSM_TILE_HOST = 'tile.openstreetmap.org';
const OSM_RULE_ID = 1;

export const appUserAgent = () =>
  `RoutePlannerTools/${ext.runtime.getManifest().version} (+https://github.com/andrewdarmawan/route-planner)`;

/** The rule for Chrome: set the header on tile requests this extension's pages make. */
export const osmRule = () => ({
  id: OSM_RULE_ID,
  priority: 1,
  action: {
    type: 'modifyHeaders',
    requestHeaders: [{ header: 'User-Agent', operation: 'set', value: appUserAgent() }],
  },
  condition: {
    requestDomains: [OSM_TILE_HOST],
    // An extension page's requests are "initiated" by the extension's id.
    initiatorDomains: [ext.runtime.id],
    resourceTypes: ['xmlhttprequest', 'image', 'other'],
  },
});

/**
 * @param {{ownPages: string}} options the address every page of this extension starts with
 */
export async function identifyToOsm({ ownPages }) {
  if (ext.webRequest?.onBeforeSendHeaders) {
    ext.webRequest.onBeforeSendHeaders.addListener(
      (details) => {
        const from = details.originUrl ?? details.documentUrl ?? '';
        if (!from.startsWith(ownPages)) return {};
        const requestHeaders = details.requestHeaders.filter((h) => h.name.toLowerCase() !== 'user-agent');
        requestHeaders.push({ name: 'User-Agent', value: appUserAgent() });
        return { requestHeaders };
      },
      { urls: [`https://${OSM_TILE_HOST}/*`] },
      ['blocking', 'requestHeaders'],
    );
    return;
  }
  if (ext.declarativeNetRequest) {
    // Kept by the browser between runs, and replaced each time so the
    // version in it stays current.
    await ext.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [OSM_RULE_ID], addRules: [osmRule()] });
  }
}
