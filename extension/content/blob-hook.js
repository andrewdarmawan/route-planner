// Runs in the page's own JavaScript world on every site.
//
// Web apps (AI chats in particular) often build a download in memory and hand
// Firefox a blob: URL. An extension cannot read the downloaded file from disk
// and cannot fetch another page's blob: URL, so the only place to see such a
// file's contents is here, at the moment the page creates the URL.
//
// This wraps URL.createObjectURL, peeks at the start of text-like blobs, and
// passes on only those that are GPX files. Everything else is left untouched.
(() => {
  const EVENT = 'route-planner-gpx-blob';
  const MAX_BYTES = 30 * 1024 * 1024;
  const SKIP_TYPE = /^(image|video|audio|font)\/|^application\/(pdf|zip|wasm|json)/i;

  const original = URL.createObjectURL;
  if (typeof original !== 'function' || original.__routePlannerHook) return;

  function inspect(blob, url) {
    blob
      .slice(0, 4096)
      .text()
      .then((head) => (/<gpx[\s>]/i.test(head) ? blob.text() : null))
      .then((text) => {
        if (text === null) return;
        document.dispatchEvent(new CustomEvent(EVENT, { detail: JSON.stringify({ url, text }) }));
      })
      .catch(() => {});
  }

  function createObjectURL(object) {
    const url = original.apply(this, arguments);
    try {
      if (
        object instanceof Blob &&
        object.size > 0 &&
        object.size <= MAX_BYTES &&
        !SKIP_TYPE.test(object.type)
      ) {
        inspect(object, url);
      }
    } catch {
      // Never let the viewer break a page's own download.
    }
    return url;
  }
  createObjectURL.__routePlannerHook = true;

  URL.createObjectURL = createObjectURL;
})();
