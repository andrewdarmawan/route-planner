// The viewer's "Open in Strava" button. It sends the route on screen to
// Strava's route builder, through the background script (lib/strava.js).
//
// Kept apart from viewer.js: it only needs to know when a saved route is on
// screen, which viewer.js shows through body[data-route] and the ?id= in the
// address.

import { ext, hasStorage } from '../lib/store.js';

const button = document.getElementById('open-in-strava');

const currentRouteId = () => new URLSearchParams(location.search).get('id');

function showProblem(message) {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.hidden = false;
  setTimeout(() => {
    if (toast.textContent === message) toast.hidden = true;
  }, 7000);
}

function update() {
  button.hidden = !(hasStorage && document.body.dataset.route === 'ready');
}

if (button && hasStorage) {
  new MutationObserver(update).observe(document.body, { attributes: true, attributeFilter: ['data-route'] });
  update();

  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      // A file just dropped in is still being saved, and gets its id then.
      let id = currentRouteId();
      for (let i = 0; !id && i < 20; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        id = currentRouteId();
      }
      if (!id) throw new Error('The route has not been saved yet');
      await ext.runtime.sendMessage({ type: 'open-in-strava', id });
    } catch (error) {
      console.error('Could not open the route in Strava', error);
      showProblem('This route could not be sent to Strava. Open the file again and retry.');
    } finally {
      button.disabled = false;
    }
  });
}
