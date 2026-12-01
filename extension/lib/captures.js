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
/** The blob: URLs of the captures held, newest first. */
const INDEX_KEY = 'blob-captures';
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

// The list is kept on its own so that tidying up never has to read the
// captured files themselves, which can be megabytes each.
async function readIndex() {
  const { [INDEX_KEY]: index = [] } = await ext.storage.session.get(INDEX_KEY);
  return Array.isArray(index) ? index.filter((url) => typeof url === 'string') : [];
}

const keysOf = (urls) => urls.map((url) => PREFIX + url);

/** Keep `text` for the blob: URL `url`, dropping the oldest captures beyond the cap. */
export function rememberCapture(url, text) {
  return inTurn(async () => {
    const others = (await readIndex()).filter((other) => other !== url);
    const keep = others.slice(0, MAX_CAPTURES - 1);
    const drop = others.slice(MAX_CAPTURES - 1);
    if (drop.length) await ext.storage.session.remove(keysOf(drop));
    try {
      await ext.storage.session.set({ [PREFIX + url]: text, [INDEX_KEY]: [url, ...keep] });
    } catch {
      // Most likely the storage limit: make room and try once more.
      await ext.storage.session.remove([...keysOf(keep), INDEX_KEY]);
      await ext.storage.session.set({ [PREFIX + url]: text, [INDEX_KEY]: [url] });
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
    const { [key]: text } = await ext.storage.session.get(key);
    if (typeof text === 'string') return text;
    if (attempt < attempts - 1) await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  return null;
}

/** Forget every capture, as when automatic opening is switched off. */
export function clearCaptures() {
  return inTurn(async () => {
    await ext.storage.session.remove([...keysOf(await readIndex()), INDEX_KEY]);
  });
}
