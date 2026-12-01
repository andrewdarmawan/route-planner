// GPX files that pages built in memory, kept in case a download of that
// blob: URL follows. Background only.
//
// They live in session storage, which survives the background script being
// unloaded between the page creating the blob and the download finishing,
// and is cleared when Firefox closes. Session storage holds about 10 MB in
// total, so captures are capped in size and only the newest few are kept.
// There is no time limit: a page can offer a download long after it built
// the file, and the cap on their number already bounds what is held.

import { ext } from './store.js';

const PREFIX = 'blob-capture:';
const MAX_CAPTURES = 3;

/**
 * The largest file captured from a page. Keep in step with MAX_BYTES in
 * content/blob-hook.js. Larger blob downloads fall back to "drop it in".
 */
export const MAX_CAPTURE_CHARS = 8 * 1024 * 1024;

let queue = Promise.resolve();

function inTurn(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

async function readAll() {
  const all = await ext.storage.session.get(null);
  return Object.entries(all)
    .filter(([key]) => key.startsWith(PREFIX))
    .map(([key, value]) => ({ key, at: value?.at ?? 0 }));
}

/** Keep `text` for the blob: URL `url`, dropping the oldest captures beyond the cap. */
export function rememberCapture(url, text) {
  return inTurn(async () => {
    const now = Date.now();
    const key = PREFIX + url;
    const others = (await readAll()).filter((c) => c.key !== key).sort((a, b) => b.at - a.at);
    const drop = others.slice(MAX_CAPTURES - 1);
    if (drop.length) await ext.storage.session.remove(drop.map((c) => c.key));
    try {
      await ext.storage.session.set({ [key]: { text, at: now } });
    } catch {
      // Most likely the storage limit: make room and try once more.
      const rest = others.slice(0, MAX_CAPTURES - 1).map((c) => c.key);
      if (rest.length) await ext.storage.session.remove(rest);
      await ext.storage.session.set({ [key]: { text, at: now } });
    }
  });
}

/**
 * The captured contents for a blob: URL, or null.
 *
 * The capture is left in place, because a page can offer the same blob: URL
 * for download more than once.
 */
export async function findCapture(url, { attempts = 15, waitMs = 200 } = {}) {
  const key = PREFIX + url;
  // The page reads the blob asynchronously, so a small file can finish
  // downloading a moment before its contents arrive here.
  for (let attempt = 0; attempt < attempts; attempt++) {
    const { [key]: hit } = await ext.storage.session.get(key);
    if (hit) return hit.text;
    if (attempt < attempts - 1) await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  return null;
}
