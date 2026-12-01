// Runs in the page's own JavaScript world on every site.
//
// Web apps (AI chats in particular) often build a download in memory and hand
// Firefox a blob: URL. An extension cannot read the downloaded file from disk
// and cannot fetch another page's blob: URL, so the only place to see such a
// file's contents is here, at the moment the page creates the URL.
//
// This wraps URL.createObjectURL, peeks at the start of text-like blobs, and
// passes on only those that are GPX files. Everything else is left untouched.
// It adds nothing a page can look for to tell that the extension is there.
(() => {
  const EVENT = 'route-planner-gpx-blob';
  // Keep in step with MAX_CAPTURE_CHARS in lib/captures.js.
  const MAX_BYTES = 8 * 1024 * 1024;
  const SKIP_TYPE = /^(image|video|audio|font)\/|^application\/(pdf|zip|wasm|json)/i;

  const original = URL.createObjectURL;
  if (typeof original !== 'function') return;

  // Same rules as decodeGpxBytes in viewer/gpx.js: honour a byte order mark
  // or the encoding the XML declaration names, otherwise UTF-8.
  function decode(buffer) {
    const data = new Uint8Array(buffer);
    let label = 'utf-8';
    if (data[0] === 0xff && data[1] === 0xfe) label = 'utf-16le';
    else if (data[0] === 0xfe && data[1] === 0xff) label = 'utf-16be';
    else if (!(data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf)) {
      let head = '';
      for (let i = 0; i < Math.min(data.length, 200); i++) head += String.fromCharCode(data[i]);
      label = /^\s*<\?xml[^>]*\bencoding\s*=\s*["']([\w.:-]+)["']/i.exec(head)?.[1] ?? 'utf-8';
    }
    try {
      return new TextDecoder(label).decode(data);
    } catch {
      return new TextDecoder('utf-8').decode(data);
    }
  }

  function inspect(blob, url) {
    blob
      .slice(0, 4096)
      .arrayBuffer()
      .then((head) => (/<gpx[\s>]/i.test(decode(head)) ? blob.arrayBuffer() : null))
      .then((buffer) => {
        if (buffer === null) return;
        const detail = JSON.stringify({ url, text: decode(buffer) });
        document.dispatchEvent(new CustomEvent(EVENT, { detail }));
      })
      .catch(() => {});
  }

  URL.createObjectURL = function createObjectURL(object) {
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
  };
})();
