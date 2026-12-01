// Storage helpers shared by the background script and the viewer page.
//
// Routes live in the extension's local storage so a viewer tab survives a
// reload, and so recent files can be reopened. Nothing leaves the computer.
//
// Reading is safe from anywhere. Changing the list of saved routes is not:
// two pages that each read the list, change it and write it back can undo
// each other's change. So only the background script writes it (see
// lib/routes.js), and pages ask it to through requestSaveRoute and
// requestDescribeRoute.

export const ext = globalThis.browser ?? globalThis.chrome ?? null;
export const hasStorage = Boolean(ext?.storage?.local);

export const RECENT_KEY = 'recent';
export const ROUTE_PREFIX = 'route:';
const AUTO_OPEN_KEY = 'autoOpen';

/** Files larger than this are not opened or stored. */
export const MAX_GPX_BYTES = 30 * 1024 * 1024;

export const routeKey = (id) => `${ROUTE_PREFIX}${id}`;

export const baseName = (path) => String(path ?? '').split(/[\\/]/).pop();

// ------------------------------------------------------------------ reading

export async function loadRoute(id) {
  const key = routeKey(id);
  const { [key]: route = null } = await ext.storage.local.get(key);
  return route;
}

export async function listRecent() {
  const { [RECENT_KEY]: recent = [] } = await ext.storage.local.get(RECENT_KEY);
  return recent;
}

export async function getAutoOpen() {
  const { [AUTO_OPEN_KEY]: value = true } = await ext.storage.local.get(AUTO_OPEN_KEY);
  return value !== false;
}

/** A single value, so the last write simply wins. */
export async function setAutoOpen(value) {
  await ext.storage.local.set({ [AUTO_OPEN_KEY]: Boolean(value) });
}

// ------------------------------------------- asking the background to write

/**
 * Send a message to the background script and wait for its answer. Answers
 * come in an envelope; see lib/messages.js.
 */
export async function ask(message) {
  const reply = await ext.runtime.sendMessage(message);
  if (!reply || reply.ok !== true) throw new Error(reply?.error ?? 'The extension did not answer');
  return reply.value;
}

/**
 * Save a route opened in a page and put it at the top of the recent list.
 * @param {{text: string, fileName: string|null}} route
 * @returns {Promise<string>} the id to open it with
 */
export function requestSaveRoute({ text, fileName }) {
  return ask({ type: 'save-route', route: { text, fileName } });
}

/** Remember the title and length shown in the recent list. */
export function requestDescribeRoute(id, { title, distance }) {
  return ask({ type: 'describe-route', id, title, distance });
}

// ---------------------------------------------------------------- downloads

/**
 * The download a saved route came from, or null when it cannot be trusted.
 *
 * Firefox numbers downloads from scratch each time it starts, so a stored id
 * can later belong to a different file. (Chrome keeps its numbers, and the
 * same check does no harm there.) The id is only used when the file it
 * points at is still the one that was recorded.
 *
 * @param {number|null} id
 * @param {{path?: string|null, name?: string|null}} expected full path, or
 *     just the file name when the path is not known
 */
export async function findDownload(id, { path = null, name = null } = {}) {
  if (id === null || id === undefined || !ext?.downloads) return null;
  if (!path && !name) return null;
  try {
    const [item] = await ext.downloads.search({ id });
    if (!item || item.exists === false) return null;
    if (path ? item.filename !== path : baseName(item.filename) !== name) return null;
    return item;
  } catch {
    return null;
  }
}
