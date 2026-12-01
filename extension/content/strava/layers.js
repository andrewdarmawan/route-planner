// Runs on Strava's map pages in the extension's content-script world, after
// vendor/pmtiles/pmtiles.js. It loads layers.mjs, which puts the viewer's map
// layers (road traffic, rain radar, shops) on Strava's map. Content scripts
// cannot be modules, but they can load one.

(() => {
  if (window.top !== window) return;
  const ext = globalThis.browser ?? globalThis.chrome;
  import(ext.runtime.getURL('content/strava/layers.mjs'))
    .then(({ startLayers }) => startLayers({ pmtiles: globalThis.pmtiles ?? (typeof pmtiles === 'undefined' ? null : pmtiles) }))
    .catch((error) => console.error('Route planner: the map layers could not start', error));
})();
