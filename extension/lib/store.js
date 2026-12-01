// Storage shared by the background script and the viewer page.
//
// Routes live in the extension's local storage so a viewer tab survives a
// reload, and so recent files can be reopened. Nothing leaves the computer.

export const ext = globalThis.browser ?? globalThis.chrome ?? null;
export const hasStorage = Boolean(ext?.storage?.local);

const RECENT_KEY = 'recent';
const AUTO_OPEN_KEY = 'autoOpen';
const MAX_RECENT = 10;

/** Files larger than this are not captured or stored. */
export const MAX_GPX_BYTES = 30 * 1024 * 1024;

const routeKey = (id) => `route:${id}`;

function newId() {
  const random = Math.random().toString(36).slice(2, 8);
  return `${Date.now().toString(36)}-${random}`;
}

/**
 * Save a route and put it at the top of the recent list.
 * @param {{text: string, fileName: string|null, source?: string|null, downloadId?: number|null}} route
 * @returns {Promise<string>} the id to open it with
 */
export async function saveRoute({ text, fileName, source = null, downloadId = null }) {
  const id = newId();
  const savedAt = Date.now();
  const { [RECENT_KEY]: recent = [] } = await ext.storage.local.get(RECENT_KEY);
  const next = [{ id, fileName, savedAt }, ...recent];
  const dropped = next.splice(MAX_RECENT);
  await ext.storage.local.set({
    [routeKey(id)]: { text, fileName, source, downloadId, savedAt },
    [RECENT_KEY]: next,
  });
  if (dropped.length) await ext.storage.local.remove(dropped.map((r) => routeKey(r.id)));
  return id;
}

export async function loadRoute(id) {
  const key = routeKey(id);
  const { [key]: route = null } = await ext.storage.local.get(key);
  return route;
}

/** Remember the title and length shown in the recent list. */
export async function describeRoute(id, { title, distance }) {
  const { [RECENT_KEY]: recent = [] } = await ext.storage.local.get(RECENT_KEY);
  const entry = recent.find((r) => r.id === id);
  if (!entry) return;
  entry.title = title;
  entry.distance = distance;
  await ext.storage.local.set({ [RECENT_KEY]: recent });
}

export async function listRecent() {
  const { [RECENT_KEY]: recent = [] } = await ext.storage.local.get(RECENT_KEY);
  return recent;
}

export async function getAutoOpen() {
  const { [AUTO_OPEN_KEY]: value = true } = await ext.storage.local.get(AUTO_OPEN_KEY);
  return value !== false;
}

export async function setAutoOpen(value) {
  await ext.storage.local.set({ [AUTO_OPEN_KEY]: Boolean(value) });
}
