// Runs on Strava's route builder, in the extension's own content-script world.
//
// When the viewer's "Open in Strava" opened this tab, the background script
// has a route waiting for it. This fetches the route and passes it to
// page-import.js, which runs in the page's own world so that it can work
// Strava's upload control the way a click would. If Strava's upload cannot be
// found, a small note on the page says what to do instead.
//
// Later layers on the route builder (traffic, seasonal spots) belong in this
// folder too, with the same split: extension work here, page work in the
// page's world.

(() => {
  const ext = globalThis.browser ?? globalThis.chrome;
  const TAG = 'routePlanner';
  const ORIGIN = location.origin;

  // Ask a few times: page-import.js may load just after this script.
  function whenPageReady() {
    return new Promise((resolve) => {
      let tries = 0;
      const ping = () => window.postMessage({ [TAG]: 'extension', type: 'ping' }, ORIGIN);
      const timer = setInterval(() => {
        if (++tries > 40) {
          clearInterval(timer);
          window.removeEventListener('message', onMessage);
          resolve(false);
        } else {
          ping();
        }
      }, 250);
      function onMessage(event) {
        if (event.source !== window || event.data?.[TAG] !== 'page' || event.data.type !== 'ready') return;
        clearInterval(timer);
        window.removeEventListener('message', onMessage);
        resolve(true);
      }
      window.addEventListener('message', onMessage);
      ping();
    });
  }

  function importIntoPage(route) {
    return new Promise((resolve) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      function onMessage(event) {
        const data = event.data;
        if (event.source !== window || data?.[TAG] !== 'page' || data.type !== 'import-result' || data.id !== id) return;
        window.removeEventListener('message', onMessage);
        resolve({ ok: data.ok === true, reason: typeof data.reason === 'string' ? data.reason : '' });
      }
      window.addEventListener('message', onMessage);
      window.postMessage(
        { [TAG]: 'extension', type: 'import', id, text: route.text, fileName: route.fileName },
        ORIGIN,
      );
    });
  }

  // ------------------------------------------------------------ the note

  let note = null;

  function showNote(message, { tone = 'info', retry = null, hideAfterMs = 0 } = {}) {
    note?.remove();
    const host = document.createElement('div');
    host.setAttribute('data-route-planner', 'note');
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `
      .note { position: fixed; z-index: 2147483647; top: 72px; left: 50%; transform: translateX(-50%);
        max-width: min(520px, calc(100vw - 32px)); display: flex; gap: 12px; align-items: center;
        padding: 10px 12px 10px 14px; border-radius: 8px; font: 14px/1.4 system-ui, sans-serif;
        color: #1d1f21; background: #fff; box-shadow: 0 4px 18px rgba(0,0,0,.22);
        border-left: 4px solid ${tone === 'error' ? '#c0392b' : '#1c6fd4'}; }
      p { margin: 0; flex: 1; }
      b { font-weight: 600; }
      button { font: inherit; padding: 4px 10px; border-radius: 6px; border: 1px solid #c8ccd0;
        background: #f4f5f6; color: inherit; cursor: pointer; }
      button:hover { background: #e9ebed; }`;
    const box = document.createElement('div');
    box.className = 'note';
    box.setAttribute('role', 'status');
    const text = document.createElement('p');
    const title = document.createElement('b');
    title.textContent = 'Route planner: ';
    text.append(title, message);
    box.append(text);
    if (retry) {
      const again = document.createElement('button');
      again.type = 'button';
      again.textContent = 'Try again';
      again.addEventListener('click', retry);
      box.append(again);
    }
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = 'Close';
    close.addEventListener('click', () => host.remove());
    box.append(close);
    shadow.append(style, box);
    document.documentElement.append(host);
    note = host;
    if (hideAfterMs) {
      setTimeout(() => {
        if (note === host) host.remove();
      }, hideAfterMs);
    }
  }

  // ------------------------------------------------------------- hand-off

  async function send(route) {
    const name = route.fileName || 'the route';
    showNote(`Loading ${name} into the route builder…`);
    const ready = await whenPageReady();
    const result = ready ? await importIntoPage(route) : { ok: false, reason: 'no-page-script' };
    if (result.ok) {
      ext.runtime.sendMessage({ type: 'strava-handoff-done' }).catch(() => {});
      showNote(`Loaded ${name}. Strava keeps it only if you click Save.`, { hideAfterMs: 8000 });
    } else {
      showNote(
        `Could not find Strava's GPX upload on this page. Use the upload button in the route builder and choose ${name}.`,
        { tone: 'error', retry: () => send(route) },
      );
    }
  }

  ext.runtime
    .sendMessage({ type: 'strava-take-handoff' })
    .then((reply) => {
      // Answers come in an envelope; see lib/messages.js.
      const route = reply?.ok === true ? reply.value : null;
      if (route && typeof route.text === 'string') return send(route);
      return undefined;
    })
    .catch((error) => console.error('Route planner: could not hand the route to Strava', error));
})();
