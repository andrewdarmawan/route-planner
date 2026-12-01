// Turns the Firefox manifest into the one Chrome wants. extension/manifest.json
// stays the single place where permissions and scripts are listed.

/** Chrome draws PNG icons only. These are made from icons/icon.svg by scripts/icons.mjs. */
export const CHROME_ICONS = {
  16: 'icons/icon-16.png',
  32: 'icons/icon-32.png',
  48: 'icons/icon-48.png',
  128: 'icons/icon-128.png',
};

/**
 * @param {object} firefox the contents of extension/manifest.json
 * @returns {object} the manifest for Chrome
 */
export function chromeManifest(firefox) {
  const { browser_specific_settings: _firefoxOnly, ...manifest } = structuredClone(firefox);

  // Chrome runs the background script as a service worker, and takes one file.
  if (firefox.background.scripts.length !== 1) {
    throw new Error('The Chrome build needs exactly one background script');
  }
  manifest.background = { service_worker: firefox.background.scripts[0], type: firefox.background.type };

  // Chrome has no blocking webRequest for ordinary extensions. The one use
  // of it, the OpenStreetMap User-Agent, is a declarativeNetRequest rule
  // there (see extension/lib/osm-identity.js).
  manifest.permissions = [
    ...firefox.permissions.filter((p) => p !== 'webRequest' && p !== 'webRequestBlocking'),
    'declarativeNetRequestWithHostAccess',
    // Chrome caps storage.local at 10 MB without this, which two or three
    // recorded rides fill; after that no further download opens. Chrome
    // shows no install warning for it.
    'unlimitedStorage',
  ];

  manifest.icons = { ...CHROME_ICONS };
  manifest.action = { ...firefox.action, default_icon: { ...CHROME_ICONS } };

  // Page-world content scripts in the manifest need Chrome 111. 120 is a
  // round number past that which every current Chrome is far beyond.
  manifest.minimum_chrome_version = '120';
  return manifest;
}
