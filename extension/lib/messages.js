// Answering messages in the background script.
//
// Firefox lets a listener answer by returning a promise. Chrome does not: it
// wants `sendResponse` called and `true` returned meanwhile, and it has no
// way to pass a failure back. So every answer travels in an envelope,
// {ok: true, value} or {ok: false, error}, which works the same in both.
// Pages open the envelope with `ask` in store.js. content/strava/handoff.js
// opens it by hand, because content scripts cannot import modules.

import { ext } from './store.js';

/**
 * Answer messages in the background script.
 * @param {(message: any, sender: object) => any} handler returns undefined
 *     for a message that is not its to answer, or the answer, or a promise
 *     of it
 */
export function answerMessages(handler) {
  ext.runtime.onMessage.addListener((message, sender, sendResponse) => {
    let result;
    try {
      result = handler(message, sender);
    } catch (error) {
      result = Promise.reject(error);
    }
    if (result === undefined) return undefined;
    Promise.resolve(result).then(
      (value) => sendResponse({ ok: true, value }),
      (error) => sendResponse({ ok: false, error: String(error?.message ?? error) }),
    );
    // Tells the browser the answer comes later.
    return true;
  });
}
