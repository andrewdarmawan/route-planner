// The permissions the extension asks for only when a feature needs them.
//
// Installing it asks for Strava's site (the route builder buttons and map
// layers) and OpenStreetMap's tile server (the viewer names itself there,
// see osm-identity.js). The map data hosts (GSI, JMA, shi-works.com, the
// project's data branch on GitHub, GSI's address lookups) all answer any
// site's requests, so they need no permission at all.
//
// Two features need more, and each asks when it is switched on:
//   - opening GPX downloads automatically: seeing downloads, and reading the
//     file again from whichever site it came from (see background.js)
//   - the autumn colour reports: reading tenki.jp's pages
// Switching either off gives its permission back.

import { ext } from './store.js';

/** Asked for at install; the viewer offers to ask again if it goes missing (see viewer.js). */
export const OSM_PERMISSIONS = Object.freeze({ origins: ['https://tile.openstreetmap.org/*'] });

/** Opening GPX downloads automatically. */
export const AUTO_OPEN_PERMISSIONS = Object.freeze({ permissions: ['downloads'], origins: ['<all_urls>'] });

/** The sites the autumn colour reports read, given the reports site in use (tenki.jp, or a stand-in in the tests). */
export function reportsPermissions(reportsSite) {
  let origin;
  try {
    origin = new URL(reportsSite).origin;
  } catch {
    origin = 'https://tenki.jp';
  }
  return { origins: [`${origin}/*`] };
}

/** Whether the browser has granted these. False where it cannot say. */
export async function hasPermissions(wanted) {
  try {
    return Boolean(await ext?.permissions?.contains(wanted));
  } catch {
    return false;
  }
}

/**
 * Ask for permissions. Browsers only show the question in answer to a click,
 * so call this straight from the click's handler, before anything is awaited.
 * @returns {Promise<boolean>} whether they were granted
 */
export async function requestPermissions(wanted) {
  try {
    return Boolean(await ext.permissions.request(wanted));
  } catch (error) {
    console.error('Could not ask for permissions', error);
    return false;
  }
}

/** Give permissions back. */
export async function removePermissions(wanted) {
  try {
    await ext.permissions.remove(wanted);
  } catch (error) {
    console.error('Could not give permissions back', error);
  }
}

// --------------------------------------------- the blob: download watchers

/**
 * The scripts that see GPX files built inside a page (content/blob-hook.js
 * and blob-bridge.js). They run on every site, so they are only registered
 * while automatic opening has its permissions.
 */
export const BLOB_SCRIPTS = [
  {
    id: 'gpx-blob-hook',
    matches: ['<all_urls>'],
    js: ['content/blob-hook.js'],
    runAt: 'document_start',
    allFrames: true,
    matchOriginAsFallback: true,
    world: 'MAIN',
  },
  {
    id: 'gpx-blob-bridge',
    matches: ['<all_urls>'],
    js: ['content/blob-bridge.js'],
    runAt: 'document_start',
    allFrames: true,
    matchOriginAsFallback: true,
  },
];

let syncing = Promise.resolve();

/**
 * Register the blob: watchers when automatic opening may run, and take them
 * away when it may not. One change at a time, so two calls never register
 * the same script twice.
 * @param {{scripting?: object}} [api]
 */
export function syncBlobScripts(api = ext) {
  syncing = syncing.then(async () => {
    if (!api?.scripting?.registerContentScripts) return;
    const granted = await hasPermissions(AUTO_OPEN_PERMISSIONS);
    const ids = BLOB_SCRIPTS.map((script) => script.id);
    const registered = new Set((await api.scripting.getRegisteredContentScripts({ ids })).map((script) => script.id));
    if (granted) {
      const missing = BLOB_SCRIPTS.filter((script) => !registered.has(script.id));
      if (missing.length) await api.scripting.registerContentScripts(missing);
    } else if (registered.size) {
      await api.scripting.unregisterContentScripts({ ids: [...registered] });
    }
  });
  syncing = syncing.catch((error) => console.error('Could not set up the GPX download watchers', error));
  return syncing;
}
