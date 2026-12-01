// Runs on Strava's route builder, in the page's own world.
//
// Feeds a GPX file to the route builder's own upload control, as if it had
// been chosen in the file picker. handoff.js sends the file here with
// window.postMessage. Strava's page is not ours, so this looks for the
// control in a few ways, in order:
//
//   1. a file input that takes GPX files is already on the page;
//   2. otherwise it clicks the control that looks like the upload button and
//      catches the file input that opens (in the page or not), feeding it
//      the file instead of showing the file picker;
//   3. a menu or dialog that opens may have its own upload entry, which gets
//      the same treatment.
//
// It gives up after a while and reports back, and handoff.js tells the user.
// If Strava redesigns the route builder, this is the file to update.

(() => {
  if (window.__routePlannerPageImport) return;
  window.__routePlannerPageImport = true;

  const TAG = 'routePlanner';
  const ORIGIN = location.origin;
  const GIVE_UP_MS = 20000;
  const STEP_MS = 250;
  const MAX_CLICKS = 3;

  const post = (message) => window.postMessage({ [TAG]: 'page', ...message }, ORIGIN);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * Whether a file input would take a GPX file: it accepts anything, or names
   * GPX or XML among its types. "image/*" and the like do not count.
   */
  function acceptsGpx(input) {
    const types = String(input.accept ?? '')
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    return types.length === 0 || types.some((t) => t === '*/*' || /gpx|xml/.test(t));
  }
  const fileInputs = () => [...document.querySelectorAll('input[type="file"]')].filter((i) => !i.disabled);

  /** The page's input that should get the file, if there is one yet. */
  function findInput({ anyFileInput }) {
    const inputs = fileInputs();
    const gpx = inputs.find((i) => /gpx/i.test(i.accept ?? '') && acceptsGpx(i));
    if (gpx) return gpx;
    if (!anyFileInput) return null;
    return inputs.find(acceptsGpx) ?? null;
  }

  const UPLOAD_WORDS = /\b(upload|import)\b|gpx/i;
  const NOT_UPLOAD_WORDS = /activit|photo|image|avatar|video|export|download|share|send|print/i;

  function describe(el) {
    return [
      el.getAttribute('aria-label'),
      el.getAttribute('title'),
      el.getAttribute('data-testid'),
      el.getAttribute('data-tooltip'),
      el.getAttribute('data-cy'),
      el.textContent,
    ]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .slice(0, 200);
  }

  function isShown(el) {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  }

  /** A control that looks like the route builder's upload button. */
  function findUploadControl(alreadyClicked) {
    const candidates = document.querySelectorAll('button, [role="button"], [role="menuitem"], a, label');
    for (const el of candidates) {
      if (alreadyClicked.has(el) || !isShown(el)) continue;
      if (el.closest('[data-route-planner]')) continue;
      // A link that goes to another page would take the route builder away.
      if (el.localName === 'a' && el.hasAttribute('href') && !/^(#|javascript:)/i.test(el.getAttribute('href'))) continue;
      // Leave "Upload activity", "Export GPX" and the like alone.
      const words = describe(el);
      if (UPLOAD_WORDS.test(words) && !NOT_UPLOAD_WORDS.test(words)) return el;
    }
    return null;
  }

  function feed(input, file) {
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /**
   * While `run` is going, a file input that would open the file picker gets
   * `file` instead. Calls `onFed` when that happens.
   */
  function catchFilePicker(file, onFed) {
    const proto = HTMLInputElement.prototype;
    const { click, showPicker } = proto;
    const intercept = (original) =>
      function intercepted(...args) {
        if (this.type === 'file' && acceptsGpx(this) && stillHere()) {
          feed(this, file);
          onFed();
          return undefined;
        }
        return original.apply(this, args);
      };
    proto.click = intercept(click);
    if (showPicker) proto.showPicker = intercept(showPicker);
    return () => {
      proto.click = click;
      if (showPicker) proto.showPicker = showPicker;
    };
  }

  let busy = false;
  // The page the import started on. A click that takes the page somewhere
  // else in place (an activity upload, say) ends the import there.
  let startPath = null;
  const stillHere = () => location.pathname === startPath;

  async function importGpx(text, fileName) {
    const name = /\.gpx$/i.test(fileName ?? '') ? fileName : `${fileName || 'route'}.gpx`;
    const file = new File([text], name, { type: 'application/gpx+xml' });
    startPath = location.pathname;

    let fed = false;
    const restore = catchFilePicker(file, () => {
      fed = true;
    });
    try {
      const clicked = new Set();
      const deadline = Date.now() + GIVE_UP_MS;
      while (Date.now() < deadline) {
        if (fed) return { ok: true, reason: 'picker' };
        if (!stillHere()) return { ok: false, reason: 'left-page' };
        const input = findInput({ anyFileInput: clicked.size > 0 });
        if (input) {
          feed(input, file);
          return { ok: true, reason: 'input' };
        }
        if (clicked.size < MAX_CLICKS) {
          const control = findUploadControl(clicked);
          if (control) {
            clicked.add(control);
            control.click();
            // Give a menu or dialog time to open before looking again.
            await sleep(STEP_MS * 2);
            continue;
          }
        }
        await sleep(STEP_MS);
      }
      return { ok: fed, reason: fed ? 'picker' : 'not-found' };
    } finally {
      restore();
    }
  }

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (event.source !== window || data?.[TAG] !== 'extension') return;
    if (data.type === 'ping') {
      post({ type: 'ready' });
    } else if (data.type === 'import' && typeof data.text === 'string') {
      if (busy) {
        post({ type: 'import-result', id: data.id, ok: false, reason: 'busy' });
        return;
      }
      busy = true;
      importGpx(data.text, typeof data.fileName === 'string' ? data.fileName : null)
        .catch((error) => ({ ok: false, reason: String(error?.message ?? error) }))
        .then((result) => {
          busy = false;
          post({ type: 'import-result', id: data.id, ...result });
        });
    }
  });

  post({ type: 'ready' });
})();
