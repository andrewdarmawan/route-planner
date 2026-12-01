// The shops layer on the page and the map: its switch, legend, badges and
// the details of a clicked place. Which places there are and how the data
// file is read lives in shops.js.

import { $, element, setting, showLegendSection } from './dom.js';
import { SHOPS_ATTRIBUTION, SHOPS_DATA_URL, describeShop, readShops, shopBadges, shopsDataDate } from './shops.js';

const SOURCE = 'shops';
const LAYER = 'shops';
/** Badges appear from this map zoom. Further out there are too many to tell apart. */
export const SHOPS_MIN_ZOOM = 9;
/** From this zoom every badge is drawn, even where they overlap. */
const SHOW_ALL_ZOOM = 14;

const BADGE_PX = 22;
export const iconName = (icon) => `shop-${icon}`;

/** A round badge with a letter on it, as a picture for the map. */
export function drawBadge({ badge, color, ink }, ratio = 2) {
  const size = BADGE_PX * ratio;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const middle = size / 2;
  // A white ring, so the badge shows on the aerial photo and on the route.
  ctx.beginPath();
  ctx.arc(middle, middle, middle - ratio * 0.5, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(middle, middle, middle - ratio * 2, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.fillStyle = ink;
  ctx.font = `700 ${12 * ratio}px system-ui, -apple-system, "Hiragino Sans", "Segoe UI", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(badge, middle, middle + ratio * 0.5);
  return { image: ctx.getImageData(0, 0, size, size), ratio };
}

/** The map layer that draws the badges. Strava's map pages use it too. */
export function shopsLayer(id, source) {
  return {
    id,
    type: 'symbol',
    source,
    minzoom: SHOPS_MIN_ZOOM,
    layout: {
      'icon-image': ['concat', 'shop-', ['get', 'icon']],
      'icon-size': ['interpolate', ['linear'], ['zoom'], SHOPS_MIN_ZOOM, 0.7, 13, 1],
      // Zoomed out, badges that would overlap give way: michi-no-eki first, then stores.
      'icon-allow-overlap': ['step', ['zoom'], false, SHOW_ALL_ZOOM, true],
      'icon-padding': 1,
      'symbol-sort-key': ['get', 'rank'],
    },
  };
}

function legendRow({ badge, color, ink, label, note }) {
  const row = element('li');
  const mark = element('span', 'badge', badge);
  mark.style.background = color;
  mark.style.color = ink;
  row.append(mark, element('span', null, label));
  if (note) row.append(element('small', null, note));
  return row;
}

/** What the popup says about a clicked place. */
export function shopPopupContent(shop) {
  const box = element('div', 'road-popup shop-popup');
  box.append(element('strong', null, shop.title));
  if (shop.kind) box.append(element('span', 'kind', shop.kind));
  if (shop.hours) box.append(element('p', null, shop.hours));
  const source = element('p', 'source');
  if (shop.osmUrl) {
    const link = element('a', null, 'OpenStreetMap');
    link.href = shop.osmUrl;
    link.target = '_blank';
    link.rel = 'noopener';
    source.append('From ', link, '. Hours and closures may be out of date.');
  } else {
    source.textContent = 'From OpenStreetMap. Hours and closures may be out of date.';
  }
  box.append(source);
  return box;
}

/**
 * Wire up the shops switch. Nothing is downloaded until the layer is first
 * switched on; then the data file for all of Japan is downloaded once.
 *
 * @param {Promise<import('../vendor/maplibre/maplibre-gl.mjs').Map>} mapReady resolves once the style has loaded
 * @param {{toast: (message: string) => void, onOff?: () => void}} options `onOff` is called when the layer is switched off
 * @returns {{at: (map: object, point: {x: number, y: number}) => object|null}} `at` gives the place drawn at a spot on the screen, described for the popup
 */
export function initShops(mapReady, { toast, onOff = () => {} }) {
  const toggle = $('shops-toggle');
  const zoomHint = $('shops-zoom-hint');
  const dataNote = $('shops-data-note');
  $('shops-list').replaceChildren(...shopBadges().map(legendRow));

  // For the tests, and for anyone keeping their own copy of the data file.
  const url = setting.get('shops-url') || SHOPS_DATA_URL;

  /** The data once downloaded, or the download on its way. */
  let loading = null;
  let wired = false;

  async function download() {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Shops data request failed: ${response.status}`);
    return readShops(await response.json());
  }

  function addToMap(map, shops) {
    for (const badge of shopBadges()) {
      const { image, ratio } = drawBadge(badge);
      if (!map.hasImage(iconName(badge.icon))) map.addImage(iconName(badge.icon), image, { pixelRatio: ratio });
    }
    map.addSource(SOURCE, {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: shops.features },
      attribution: SHOPS_ATTRIBUTION,
    });
    // On top of the route, so a shop on the route is not hidden under it.
    map.addLayer(shopsLayer(LAYER, SOURCE));
    const date = shopsDataDate(shops.osm ?? shops.generated);
    dataNote.textContent = date ? `OpenStreetMap data from ${date}.` : 'From OpenStreetMap.';
    document.body.dataset.shopsCount = String(shops.features.length);
  }

  function wire(map) {
    if (wired) return;
    wired = true;
    map.on('zoom', () => {
      zoomHint.hidden = map.getZoom() >= SHOPS_MIN_ZOOM;
    });
    // Tells the tests that badges have reached the screen.
    map.on('idle', () => {
      if (!toggle.checked || !map.getLayer(LAYER)) return;
      document.body.dataset.shopsDrawn = String(map.queryRenderedFeatures({ layers: [LAYER] }).length);
    });
  }

  async function apply() {
    const on = toggle.checked;
    showLegendSection('legend-shops', on);
    setting.set('shops', on ? 'on' : null);
    const map = await mapReady;
    if (on && !map.getSource(SOURCE)) {
      wire(map);
      dataNote.textContent = 'Loading…';
      try {
        loading ??= download();
        const shops = await loading;
        if (!map.getSource(SOURCE)) addToMap(map, shops);
      } catch (error) {
        // Forget the failure, so switching off and on tries again.
        loading = null;
        console.error('Could not load the shops data', error);
        dataNote.textContent = 'Not available.';
        if (toggle.checked) {
          document.body.dataset.shops = 'failed';
          toast('The shops data could not be loaded. Check the connection, then switch Shops off and on.');
        }
        return;
      }
    }
    if (map.getLayer(LAYER)) map.setLayoutProperty(LAYER, 'visibility', toggle.checked ? 'visible' : 'none');
    if (!toggle.checked) onOff();
    zoomHint.hidden = map.getZoom() >= SHOPS_MIN_ZOOM;
    delete document.body.dataset.shopsDrawn;
    document.body.dataset.shops = toggle.checked ? 'on' : 'off';
  }

  toggle.addEventListener('change', apply);
  toggle.checked = setting.get('shops') === 'on';
  if (toggle.checked) apply();

  return {
    at(map, point) {
      if (!toggle.checked || !map.getLayer(LAYER)) return null;
      const reach = 4;
      const [feature] = map.queryRenderedFeatures(
        [
          [point.x - reach, point.y - reach],
          [point.x + reach, point.y + reach],
        ],
        { layers: [LAYER] },
      );
      return feature ? describeShop(feature.properties) : null;
    },
  };
}
