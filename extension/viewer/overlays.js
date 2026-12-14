// What the map offers beyond the route: the road traffic layer, the rain
// layer (wired up in rain-layer.js), the wind layer (wind-layer.js), the shops layer (shops-layer.js), the
// seasons layer (seasons-layer.js), and a popup for the spot that was
// clicked, with a link to Street View and, when those layers are on, the
// shop or the trees there and the numbers of the road there. This file is
// the part that touches the page and the map; what the traffic layer is and
// how it is drawn lives in traffic.js.

import * as maplibregl from '../vendor/maplibre/maplibre-gl.mjs';

import { $, element, setting, showLegendSection } from './dom.js';
import { initRain } from './rain-layer.js';
import { initReports, reportPopupContent } from './reports-layer.js';
import { initSeasons, seasonPopupContent } from './seasons-layer.js';
import { initShops, shopPopupContent } from './shops-layer.js';
import { initWind } from './wind-layer.js';
import { googleMapsUrl, googleZoom } from '../lib/google-maps.js';
import { RangeSource, forgetfulCache } from '../lib/range-fetch.js';
import { streetViewUrl } from './streetview.js';
import {
  TRAFFIC_COLOURS,
  TRAFFIC_HIT_LAYERS,
  TRAFFIC_MIN_ZOOM,
  TRAFFIC_MOTORWAY,
  TRAFFIC_NO_COUNT,
  TRAFFIC_SOURCE_ID,
  TRAFFIC_TILES_URL,
  describeRoad,
  trafficClasses,
  trafficColour,
  trafficLayers,
  trafficSource,
} from './traffic.js';

const number = (value, digits = 0) =>
  value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

// ------------------------------------------------------------------ legend

function legendRow({ color, width, label, note }, { dashed = false } = {}) {
  const row = element('li');
  const swatch = element('span', 'swatch');
  const line = element('i');
  line.style.borderTopWidth = `${Math.round(width * 1.3)}px`;
  line.style.borderTopColor = color;
  if (dashed) line.style.borderTopStyle = 'dashed';
  swatch.append(line);
  row.append(swatch, element('span', null, label));
  if (note) row.append(element('small', null, note));
  return row;
}

function buildLegend(colour) {
  const list = $('legend-list');
  list.replaceChildren(
    ...trafficClasses(colour).map((c) => legendRow(c)),
    legendRow(TRAFFIC_NO_COUNT),
    legendRow(TRAFFIC_MOTORWAY, { dashed: true }),
  );
  for (const button of $('traffic-colours').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.colour === trafficColour(colour).id));
  }
}

/** The buttons that choose the roads' colour, under the legend. */
function buildColourButtons(onPick) {
  const box = $('traffic-colours');
  box.replaceChildren(element('span', null, 'Colour'));
  for (const colour of TRAFFIC_COLOURS) {
    const button = element('button');
    button.type = 'button';
    button.title = colour.label;
    button.setAttribute('aria-label', colour.label);
    button.dataset.colour = colour.id;
    button.style.background = colour.ramp[2];
    button.addEventListener('click', () => onPick(colour.id));
    box.append(button);
  }
}

// ------------------------------------------------------------- road details

function roadPopupContent(road) {
  const box = element('div', 'road-popup');
  box.append(element('strong', null, road.name ?? road.type ?? 'Road'));
  if (road.name && road.type) box.append(element('span', 'kind', road.type));

  const facts = element('dl');
  const add = (label, value) => facts.append(element('dt', null, label), element('dd', null, value));
  if (road.vehicles !== null) {
    add('Vehicles a day', number(road.vehicles));
    if (road.largeVehicles !== null) {
      const share = Math.round((road.largeVehicles / road.vehicles) * 100);
      add('Trucks and buses', `${number(road.largeVehicles)} (${share}%)`);
    } else if (road.largeShare !== null) {
      add('Trucks and buses', `${number(road.largeShare, 1)}% in the daytime`);
    }
  } else {
    add('Vehicles a day', 'not counted');
  }
  if (road.lanes !== null) add('Lanes', number(road.lanes));
  box.append(facts);

  const verdict = road.motorway
    ? 'Bicycles are not allowed on expressways.'
    : road.class
      ? `${road.class.label} vehicles a day${road.class.note ? `: ${road.class.note}` : ''}.`
      : null;
  if (verdict) box.append(element('p', null, verdict));
  box.append(element('p', 'source', 'Road Traffic Census, autumn 2021'));
  return box;
}

// -------------------------------------------------------------- Street View

/** How long a click waits before it counts as a single click. */
const DOUBLE_CLICK_MS = 250;

function outLink(className, text, url) {
  if (!url) return null;
  const link = element('a', className, text);
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener';
  link.title = 'Opens Google Maps in a new tab';
  return link;
}

const streetViewLink = (lngLat, heading) =>
  outLink('street-view', 'Street View here', streetViewUrl({ lat: lngLat.lat, lon: lngLat.lng, heading }));

/** Google Maps centred on the spot, at the zoom this map is at. */
const googleMapsLink = (lngLat, zoom) =>
  outLink('google-maps', 'Google Maps here', googleMapsUrl({ lat: lngLat.lat, lon: lngLat.lng, zoom: googleZoom(zoom) }));

// ------------------------------------------------------------------ wiring

/**
 * Wire up the traffic switch and the popup for a clicked spot.
 *
 * Nothing is requested from the traffic tile server until the layer is first
 * switched on.
 *
 * @param {Promise<import('../vendor/maplibre/maplibre-gl.mjs').Map>} mapReady resolves once the style has loaded
 * @param {object} options
 * @param {(message: string) => void} options.toast
 * @param {(event: object) => number|null} [options.routeHeadingAt] the direction the route runs under a map click, if it is on the route
 * @param {string} [options.below] the id of the layer the roads go under
 */
export function initOverlays(mapReady, { toast, routeHeadingAt = () => null, below = 'route-casing' }) {
  const toggle = $('traffic-toggle');
  const zoomHint = $('traffic-zoom-hint');
  // The roads' colour, kept between visits.
  let colour = trafficColour(setting.get('traffic-colour')).id;
  buildColourButtons(async (id) => {
    colour = id;
    setting.set('traffic-colour', id);
    buildLegend(colour);
    const map = await mapReady;
    if (!onMap(map)) return;
    const roads = trafficLayers({ colour }).find((layer) => layer.id === 'traffic-roads');
    map.setPaintProperty('traffic-roads', 'line-color', roads.paint['line-color']);
  });
  buildLegend(colour);
  initRain(mapReady, { toast });
  const wind = initWind(mapReady, { toast });
  const shops = initShops(mapReady, {
    toast,
    // A popup about a shop goes when the shops do.
    onOff: () => {
      if (popup?.getElement()?.querySelector('.shop-popup')) popup.remove();
    },
  });
  // A popup about a spot goes when the layer does, or shows another day.
  const closePopupOf = (selector) => () => {
    if (popup?.getElement()?.querySelector(selector)) popup.remove();
  };
  const seasons = initSeasons(mapReady, { toast, onChange: closePopupOf('.season-popup:not(.report-popup)') });
  // Autumn colours: what the places themselves report today.
  const reports = initReports(mapReady, { toast, onChange: closePopupOf('.report-popup') });
  /** The autumn report or, failing that, the blossom spot at a place on the screen. */
  const seasonAt = (map, point) => reports.at(map, point) ?? seasons.at(map, point);

  // For development and for anyone hosting their own copy of the tiles.
  const url = setting.get('traffic-url') || TRAFFIC_TILES_URL;
  const layerIds = trafficLayers().map((layer) => layer.id);

  let wired = false;
  let failed = false;
  let popup = null;

  const onMap = (map) => Boolean(map.getSource(TRAFFIC_SOURCE_ID));

  function addLayers(map) {
    // PMTiles packs every tile into one file; this teaches the map to read
    // "pmtiles://" addresses by asking the server for the byte ranges it needs.
    // It gets a new reader each time, because a reader remembers a failed
    // first request for as long as it lives. The reader asks again when the
    // server sends the whole file instead of a part, and forgets failed
    // reads (see range-fetch.js).
    const { pmtiles } = globalThis;
    const protocol = new pmtiles.Protocol();
    protocol.add(new pmtiles.PMTiles(new RangeSource(url, { EtagMismatch: pmtiles.EtagMismatch }), forgetfulCache(pmtiles)));
    maplibregl.removeProtocol('pmtiles');
    maplibregl.addProtocol('pmtiles', protocol.tile);

    map.addSource(TRAFFIC_SOURCE_ID, trafficSource(url));
    const before = map.getLayer(below) ? below : undefined;
    for (const layer of trafficLayers({ colour })) map.addLayer(layer, before);
  }

  function removeLayers(map) {
    for (const id of layerIds) if (map.getLayer(id)) map.removeLayer(id);
    if (onMap(map)) map.removeSource(TRAFFIC_SOURCE_ID);
  }

  const roadsAt = (map, point) => {
    if (!toggle.checked || !onMap(map)) return [];
    const reach = 5;
    return map.queryRenderedFeatures(
      [
        [point.x - reach, point.y - reach],
        [point.x + reach, point.y + reach],
      ],
      { layers: TRAFFIC_HIT_LAYERS },
    );
  };

  // A single click on the map opens a small popup for that spot.
  mapReady.then((map) => {
    let waiting = null;

    function openPopup(lngLat, feature, heading, shop, season) {
      const box = element('div', 'spot-popup');
      const windHere = wind.popupContent(lngLat);
      if (windHere) box.append(windHere);
      if (shop) box.append(shopPopupContent(shop));
      if (season) box.append(season.report ? reportPopupContent(season.report) : seasonPopupContent(season));
      if (feature) box.append(roadPopupContent(describeRoad(feature.properties)));
      const links = element('div', 'out-links');
      for (const link of [streetViewLink(lngLat, heading), googleMapsLink(lngLat, map.getZoom())]) {
        if (link) links.append(link);
      }
      if (links.childElementCount) box.append(links);
      if (!box.childElementCount) return;
      popup?.remove();
      popup = new maplibregl.Popup({ offset: 8, maxWidth: '280px' }).setLngLat(lngLat).setDOMContent(box).addTo(map);
    }

    map.on('click', (event) => {
      clearTimeout(waiting);
      const dom = event.originalEvent;
      // The second click of a double-click, which zooms the map.
      if (dom?.detail > 1) return;
      // Waypoints have a popup of their own.
      if (dom?.target?.closest?.('.marker-waypoint')) return;
      // With a popup open, this one or a waypoint's name, a click on the
      // map only closes it. The popup does that itself; opening another
      // here would make it impossible to click a popup away.
      if (popup?.isOpen() || map.getContainer().querySelector('.maplibregl-popup')) return;

      // Looked up now, while the map is as it was when clicked.
      const [feature] = roadsAt(map, event.point);
      const shop = shops.at(map, event.point);
      const season = seasonAt(map, event.point);
      const heading = routeHeadingAt(event);
      const { lngLat } = event;
      // Wait to see whether this turns out to be a double-click.
      waiting = setTimeout(() => openPopup(lngLat, feature, heading, shop, season), DOUBLE_CLICK_MS);
    });
    map.on('dblclick', () => clearTimeout(waiting));

    // A hand over anything that has details to show.
    let pending = null;
    map.on('mousemove', (event) => {
      if (pending) {
        pending = event;
        return;
      }
      pending = event;
      requestAnimationFrame(() => {
        const { point } = pending;
        pending = null;
        map.getCanvas().style.cursor = roadsAt(map, point).length || shops.at(map, point) || seasonAt(map, point) ? 'pointer' : '';
      });
    });
  });

  /** Listen to the map for the traffic layer. Done once, the first time it is switched on. */
  function wire(map) {
    if (wired) return;
    wired = true;

    map.on('error', (event) => {
      const about = `${event.sourceId ?? ''} ${event.error?.message ?? ''}`;
      if (failed || !toggle.checked) return;
      if (!(event.sourceId === TRAFFIC_SOURCE_ID || about.includes(url))) return;
      failed = true;
      document.body.dataset.traffic = 'failed';
      toast('The traffic data could not be loaded. Check the connection, then switch Traffic off and on to try again.');
    });

    // Tells the tests, and anyone looking with the page inspector, that roads
    // from the tiles have reached the screen. It stops looking once they have.
    map.on('idle', () => {
      if (!toggle.checked || Number(document.body.dataset.trafficRoads) > 0) return;
      if (!onMap(map) || !map.isSourceLoaded(TRAFFIC_SOURCE_ID)) return;
      document.body.dataset.trafficRoads = String(map.queryRenderedFeatures({ layers: TRAFFIC_HIT_LAYERS }).length);
    });

    map.on('zoom', () => {
      zoomHint.hidden = map.getZoom() >= TRAFFIC_MIN_ZOOM;
    });
  }

  async function apply() {
    const on = toggle.checked;
    showLegendSection('legend-traffic', on);
    setting.set('traffic', on ? 'on' : null);
    const map = await mapReady;
    if (on) {
      try {
        wire(map);
        // After a failed load, start again from nothing so the tiles are
        // really asked for a second time.
        if (failed) removeLayers(map);
        failed = false;
        if (!onMap(map)) addLayers(map);
      } catch (error) {
        console.error('Could not add the traffic layer', error);
        toast('The traffic layer could not be added to the map.');
        return;
      }
      zoomHint.hidden = map.getZoom() >= TRAFFIC_MIN_ZOOM;
    }
    if (!onMap(map)) return;
    for (const id of layerIds) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    if (!on && popup?.getElement()?.querySelector('.road-popup:not(.shop-popup):not(.season-popup)')) popup.remove();
    delete document.body.dataset.trafficRoads;
    document.body.dataset.traffic = on ? 'on' : 'off';
  }

  toggle.addEventListener('change', apply);
  toggle.checked = setting.get('traffic') === 'on';
  if (toggle.checked) apply();

  return {
    /** The route shown changed (null for none). */
    setRoute: (points) => wind.setRoute(points),
    /** What the wind does at a distance along the route, or null. */
    windAt: (d) => wind.feltAt(d),
  };
}
