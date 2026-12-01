// Runs in the extension's isolated world on every site. It forwards GPX file
// contents found by blob-hook.js to the background script, which keeps them
// briefly in case a download of that blob: URL follows.
(() => {
  const EVENT = 'route-planner-gpx-blob';
  // Keep in step with MAX_CAPTURE_CHARS in lib/captures.js.
  const MAX_CHARS = 8 * 1024 * 1024;
  const api = globalThis.browser ?? globalThis.chrome;

  document.addEventListener(EVENT, async (event) => {
    let message;
    try {
      message = JSON.parse(event.detail);
    } catch {
      return;
    }
    const { url, text } = message ?? {};
    if (typeof url !== 'string' || !url.startsWith('blob:')) return;
    if (typeof text !== 'string' || text.length > MAX_CHARS) return;
    try {
      // Nothing is captured while automatic opening is switched off.
      const { autoOpen = true } = await api.storage.local.get('autoOpen');
      if (autoOpen === false) return;
      await api.runtime.sendMessage({ type: 'gpx-blob', url, text });
    } catch {
      // The extension was reloaded or removed while this page stayed open.
    }
  });
})();
