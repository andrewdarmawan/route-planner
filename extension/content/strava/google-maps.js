// Runs on Strava's map pages (www.strava.com/maps, /maps?…, /maps/create and
// the rest; they are one app that moves between them without a page load), in
// the extension's own content-script world. It adds one small button, "Google
// Maps here", which opens Google Maps in a tab beside this one at the place
// this map is showing, to check shops and other places and flip back.
//
// Google does not allow its map inside another map, so a link out is the way
// this can be offered. Nothing is sent to Google until the button is clicked.
//
// Two things are passed to the background script, which works the place out
// (see lib/google-maps.js): the end of the page address, where Strava keeps
// the map's position (#zoom/lat/lng, seen on the live pages), and the
// addresses of the map tiles the page loaded last, for the few seconds
// after a load before the address has it. Only tiles the page itself
// fetches show up here: a GL map fetches its vector tiles from a worker.
// Nothing is read from Strava's own data.

(() => {
  if (window.top !== window) return;
  const ext = globalThis.browser ?? globalThis.chrome;

  // The last tile-like requests the page made, newest last.
  const TILE = /\/\d{1,2}\/\d+\/\d+(?:@\dx)?(?:\.[a-z0-9.]+)?(?:[?#]|$)/i;
  const MAX_TILES = 120;
  const tiles = [];
  const note = (entries) => {
    for (const entry of entries) {
      if (!TILE.test(entry.name)) continue;
      // Without the part after "?", which can hold access tokens.
      tiles.push({ url: entry.name.split('?')[0], time: Math.round(performance.timeOrigin + entry.responseEnd) });
    }
    if (tiles.length > MAX_TILES) tiles.splice(0, tiles.length - MAX_TILES);
  };
  try {
    note(performance.getEntriesByType('resource'));
    new PerformanceObserver((list) => note(list.getEntries())).observe({ type: 'resource', buffered: false });
  } catch {
    // Without it, only the page address can say where the map is.
  }

  const host = document.createElement('div');
  host.setAttribute('data-route-planner', 'google-maps');
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = `
    /* Bottom right, above the map's small "i" button: Strava keeps its own
       controls (layers, 3D, the scale, the route builder's panel) on the left. */
    .box { position: fixed; z-index: 2147483646; right: 12px; bottom: 48px; display: flex; flex-direction: column;
      align-items: flex-end; gap: 6px; font: 13px/1.3 system-ui, sans-serif; }
    button { font: inherit; font-weight: 600; padding: 6px 10px; border-radius: 6px; border: 1px solid #c8ccd0;
      background: #fff; color: #1d1f21; cursor: pointer; box-shadow: 0 1px 5px rgba(0,0,0,.25); }
    button:hover { background: #f1f3f4; }
    button:disabled { opacity: .6; cursor: default; }
    p { margin: 0; max-width: 260px; padding: 6px 10px; border-radius: 6px; background: #fff; color: #1d1f21;
      box-shadow: 0 1px 5px rgba(0,0,0,.25); border-left: 3px solid #c0392b; }`;
  const box = document.createElement('div');
  box.className = 'box';
  const problem = document.createElement('p');
  problem.setAttribute('role', 'status');
  problem.hidden = true;
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Google Maps here';
  button.title = 'Open Google Maps beside this tab, at the place this map is showing (added by Route planner tools)';
  box.append(problem, button);
  shadow.append(style, box);

  button.addEventListener('click', async (event) => {
    // A click by the person, not one made up by the page's scripts.
    if (!event.isTrusted) return;
    button.disabled = true;
    problem.hidden = true;
    try {
      const reply = await ext.runtime.sendMessage({ type: 'open-google-maps', hash: location.hash, tiles });
      // Answers come in an envelope; see lib/messages.js.
      const result = reply?.ok === true ? reply.value : null;
      if (!result?.ok) {
        problem.textContent =
          result?.reason === 'no-view'
            ? 'Route planner: could not tell where this map is looking. Move the map a little and try again.'
            : 'Route planner: Google Maps could not be opened. Reload this page and try again.';
        problem.hidden = false;
      }
    } catch {
      problem.textContent = 'Route planner: the extension was reloaded. Reload this page and try again.';
      problem.hidden = false;
    } finally {
      button.disabled = false;
    }
  });

  document.documentElement.append(host);

  // Strava moves between its pages without loading a new one, and scripts
  // here are not told. So look now and then, and keep the button to the map
  // pages.
  const onMapPage = () => /^\/maps(?:\/|$)/.test(location.pathname);
  // Keep the button in the map's own bottom right corner, just above its
  // small "i" button. The map does not always reach the bottom of the window:
  // in the route builder the route's numbers and elevation sit below it.
  const mapCanvas = () => {
    let best = null;
    let bestArea = 0;
    for (const canvas of document.querySelectorAll('canvas')) {
      const r = canvas.getBoundingClientRect();
      if (r.width * r.height > bestArea) {
        best = r;
        bestArea = r.width * r.height;
      }
    }
    return bestArea > 0 ? best : null;
  };
  const place = () => {
    const r = mapCanvas();
    const right = r ? Math.max(0, innerWidth - r.right) + 12 : 12;
    const bottom = r ? Math.max(0, innerHeight - r.bottom) + 48 : 48;
    box.style.right = `${right}px`;
    box.style.bottom = `${bottom}px`;
  };
  const showOrHide = () => {
    const show = onMapPage();
    host.style.setProperty('display', show ? 'block' : 'none', 'important');
    if (!show) problem.hidden = true;
    else place();
  };
  showOrHide();
  window.addEventListener('popstate', showOrHide);
  window.addEventListener('resize', showOrHide);
  setInterval(showOrHide, 1000);
})();
