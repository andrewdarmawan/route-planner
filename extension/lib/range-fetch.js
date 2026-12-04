// Reading byte ranges of the traffic tiles file, for the viewer and for the
// background script (which reads them for the layers on Strava's map).
//
// The traffic tiles are one PMTiles file of about 690 MB on shi-works.com,
// behind Cloudflare. Checked on 2026-12-04: the first request for the file
// that a Cloudflare server has not seen lately is answered with the whole
// file (200, all 690 MB) instead of the part asked for (206); asking again a
// moment later gets the part. Which server answers, and how long it
// remembers, varies, so this can happen at any time: on the first request of
// the day, or for one tile while moving the map. Before version 0.17 such an
// answer failed the request (after downloading hundreds of MB), and the map
// showed nothing, or lost the roads of an area until the page was reloaded.
//
// So an answer with more than was asked for is cut off at once and the
// request is made again, and so are server errors and dropped connections.

/** How many times a range is asked for before giving up. */
export const RANGE_TRIES = 4;

/** Waits between tries, in milliseconds: the first retry comes quickly. */
const WAITS = [150, 600, 1500];

/** The byte range the server says it sent, from Content-Range, or null. */
function sentRange(header) {
  const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(String(header ?? '').trim());
  return match ? { first: Number(match[1]), last: Number(match[2]) } : null;
}

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

/**
 * Bytes offset to offset + length - 1 of a file on a web server.
 *
 * @param {string} url
 * @param {number} offset
 * @param {number} length
 * @param {{signal?: AbortSignal, credentials?: RequestCredentials, fresh?: boolean, fetch?: typeof fetch, tries?: number, waits?: number[]}} [options]
 *   `fresh` skips the browser cache from the first try; `fetch` and `waits` are for the tests
 * @returns {Promise<{data: ArrayBuffer, etag: string|null, cacheControl: string|null, expires: string|null}>}
 */
export async function fetchRange(url, offset, length, options = {}) {
  const { signal, credentials = 'omit', tries = RANGE_TRIES, waits = WAITS } = options;
  const get = options.fetch ?? globalThis.fetch.bind(globalThis);
  let problem = null;
  for (let attempt = 0; attempt < tries; attempt++) {
    if (attempt > 0) await sleep(waits[Math.min(attempt - 1, waits.length - 1)] ?? 0, signal);
    signal?.throwIfAborted?.();
    // Its own controller, so a whole-file answer can be stopped without
    // stopping the caller's later tries.
    const controller = new AbortController();
    const stop = () => controller.abort(signal.reason);
    signal?.addEventListener('abort', stop, { once: true });
    try {
      let response;
      try {
        response = await get(url, {
          headers: { Range: `bytes=${offset}-${offset + length - 1}` },
          credentials,
          // After a bad answer, past the browser's own cache too.
          cache: attempt === 0 && !options.fresh ? 'default' : 'no-store',
          referrerPolicy: 'no-referrer',
          signal: controller.signal,
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        problem = new Error(`Could not reach the server: ${error?.message ?? error}`);
        continue;
      }
      const meta = {
        etag: response.headers.get('etag'),
        cacheControl: response.headers.get('cache-control'),
        expires: response.headers.get('expires'),
      };
      if (response.status === 206) {
        const range = sentRange(response.headers.get('content-range'));
        if (range && range.first !== offset) {
          controller.abort();
          problem = new Error(`The server sent bytes from ${range.first}, not ${offset}`);
          continue;
        }
        const data = await response.arrayBuffer();
        // A short answer is the end of the file; a long one is cut to size.
        return { data: data.byteLength > length ? data.slice(0, length) : data, ...meta };
      }
      if (response.status === 200) {
        const size = Number(response.headers.get('content-length'));
        // A small file sent whole is fine: take the part asked for.
        if (response.headers.get('content-length') !== null && size <= offset + length) {
          const data = await response.arrayBuffer();
          return { data: data.slice(offset, offset + length), ...meta };
        }
        // The whole of a large file: stop the download and ask again.
        controller.abort();
        problem = new Error('The server sent the whole file instead of the part asked for');
        continue;
      }
      controller.abort();
      problem = new Error(`The server answered ${response.status}`);
      // Asking again helps with busy or failing servers, not with a wrong address.
      if (response.status !== 429 && response.status !== 408 && response.status < 500) break;
    } catch (error) {
      if (signal?.aborted) throw error;
      problem = error instanceof Error ? error : new Error(String(error));
    } finally {
      signal?.removeEventListener('abort', stop);
    }
  }
  throw problem ?? new Error('The server did not answer');
}

/**
 * A PMTiles source reading with fetchRange(), for `new pmtiles.PMTiles(source)`.
 * The reader passes the archive's ETag; a different one means the file was
 * replaced, which the reader handles when told with its own EtagMismatch.
 */
export class RangeSource {
  /**
   * @param {string} url
   * @param {{EtagMismatch?: typeof Error, fetch?: typeof fetch, waits?: number[]}} [options]
   */
  constructor(url, options = {}) {
    this.url = url;
    this.options = options;
    // Once the file is seen to have changed, the browser's cache may still
    // hold parts of the old one (the header above all), so skip it from then on.
    this.mustReload = false;
  }

  getKey() {
    return this.url;
  }

  async getBytes(offset, length, signal, etag) {
    const answer = await fetchRange(this.url, offset, length, { ...this.options, signal, fresh: this.mustReload });
    let got = answer.etag;
    if (got?.startsWith('W/')) got = null;
    if (etag && got && got !== etag) {
      this.mustReload = true;
      const Mismatch = this.options.EtagMismatch ?? Error;
      throw new Mismatch(`The tiles file changed (ETag ${got}, was ${etag})`);
    }
    return { data: answer.data, etag: got ?? undefined, cacheControl: answer.cacheControl ?? undefined, expires: answer.expires ?? undefined };
  }
}

/**
 * A PMTiles cache that forgets failures. The library's own cache keeps a
 * failed request's promise like any other, so after one failed directory
 * read every tile under that directory fails until the page is reloaded:
 * the roads of a whole area stay away. This one drops the entry instead, so
 * the next tile asks again.
 *
 * @param {{SharedPromiseCache: Function}} pmtiles the PMTiles library
 */
export function forgetfulCache(pmtiles) {
  const cache = new pmtiles.SharedPromiseCache();
  const forget = (key) => {
    cache.cache?.delete(key);
    cache.pendingFetches?.delete(key);
  };
  const getHeader = cache.getHeader.bind(cache);
  cache.getHeader = async (source, ...rest) => {
    try {
      return await getHeader(source, ...rest);
    } catch (error) {
      forget(source.getKey());
      throw error;
    }
  };
  const getDirectory = cache.getDirectory.bind(cache);
  cache.getDirectory = async (source, offset, length, header, ...rest) => {
    try {
      return await getDirectory(source, offset, length, header, ...rest);
    } catch (error) {
      // The library's own key for a directory (pmtiles 4).
      forget(`${source.getKey()}|${header.etag || ''}|${offset}|${length}`);
      throw error;
    }
  };
  return cache;
}
