// Saved routes: the only code that changes the recent list. Background only.
//
// Every change runs through one queue, so a save and a rename that arrive
// together cannot overwrite each other's version of the list.

import { ext, RECENT_KEY, ROUTE_PREFIX, routeKey } from './store.js';

const MAX_RECENT = 10;

let queue = Promise.resolve();

/** Run `task` after every earlier task has finished, whatever its outcome. */
function inTurn(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

function newId() {
  const random = Math.random().toString(36).slice(2, 8);
  return `${Date.now().toString(36)}-${random}`;
}

async function readRecent() {
  const { [RECENT_KEY]: recent = [] } = await ext.storage.local.get(RECENT_KEY);
  return Array.isArray(recent) ? recent : [];
}

async function storedRouteKeys() {
  const keys = ext.storage.local.getKeys
    ? await ext.storage.local.getKeys()
    : Object.keys(await ext.storage.local.get(null));
  return keys.filter((key) => key.startsWith(ROUTE_PREFIX));
}

/** Delete saved routes that are not on the recent list. */
async function sweep(recent) {
  const listed = new Set(recent.map((r) => routeKey(r.id)));
  const orphans = (await storedRouteKeys()).filter((key) => !listed.has(key));
  if (orphans.length) await ext.storage.local.remove(orphans);
  return orphans.length;
}

/**
 * Save a route and put it at the top of the recent list.
 * @param {{text: string, fileName: string|null, source?: string|null, downloadId?: number|null, downloadPath?: string|null}} route
 * @returns {Promise<string>} the id to open it with
 */
export function saveRoute({ text, fileName, source = null, downloadId = null, downloadPath = null }) {
  return inTurn(async () => {
    const id = newId();
    const savedAt = Date.now();
    const recent = [{ id, fileName, savedAt }, ...(await readRecent())].slice(0, MAX_RECENT);
    await ext.storage.local.set({
      [routeKey(id)]: { text, fileName, source, downloadId, downloadPath, savedAt },
      [RECENT_KEY]: recent,
    });
    await sweep(recent);
    return id;
  });
}

/** Remember the title and length shown in the recent list. */
export function describeRoute(id, { title, distance }) {
  return inTurn(async () => {
    const recent = await readRecent();
    const entry = recent.find((r) => r.id === id);
    if (!entry) return false;
    entry.title = typeof title === 'string' ? title.slice(0, 300) : null;
    entry.distance = Number.isFinite(distance) ? distance : null;
    await ext.storage.local.set({ [RECENT_KEY]: recent });
    return true;
  });
}

/** Clear out routes left behind by earlier versions or interrupted saves. */
export function sweepRoutes() {
  return inTurn(async () => sweep(await readRecent()));
}
