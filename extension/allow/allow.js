// Asks for a permission a page on Strava cannot ask for itself: content
// scripts have no way to put the browser's question up. Opened by the
// background script (see 'allow-reports' there) with ?for=reports.

import { hasPermissions, reportsPermissions, requestPermissions } from '../lib/permissions.js';
import { ext } from '../lib/store.js';
import { LAYER_URLS_KEY, layerUrls } from '../lib/strava-layers.js';

const button = document.getElementById('allow');
const result = document.getElementById('result');

const { [LAYER_URLS_KEY]: stored } = await ext.storage.local.get(LAYER_URLS_KEY);
const wanted = reportsPermissions(layerUrls(stored).reports);

function done() {
  button.hidden = true;
  result.hidden = false;
  result.classList.remove('problem');
  result.textContent = 'Done. Go back to Strava: the autumn leaves appear when the map next moves.';
  document.body.dataset.allowed = 'yes';
  // Closes this tab after a moment, if the browser lets it.
  setTimeout(() => ext.tabs.getCurrent().then((tab) => tab && ext.tabs.remove(tab.id)).catch(() => {}), 1500);
}

if (await hasPermissions(wanted)) done();

button.addEventListener('click', () => {
  // Straight from the click, or the browser will not ask.
  requestPermissions(wanted).then((granted) => {
    if (granted) return done();
    result.hidden = false;
    result.classList.add('problem');
    result.textContent = 'Not allowed. The autumn layer stays empty until tenki.jp is allowed.';
  });
});
document.body.dataset.ready = 'yes';
