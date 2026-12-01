// Extra map layers that can be switched on over the base map. For now there
// is one: road traffic. This file is the part that touches the page and the
// map; what the layer is and how it is drawn lives in traffic.js.

import * as maplibregl from '../vendor/maplibre/maplibre-gl.mjs';

import {
  TRAFFIC_CLASSES,
  TRAFFIC_HIT_LAYERS,
  TRAFFIC_MOTORWAY,
  TRAFFIC_NO_COUNT,
  TRAFFIC_SOURCE_ID,
  TRAFFIC_TILES_URL,
  describeRoad,
  trafficLayers,
  trafficSource,
} from './traffic.js';

const $ = (id) => document.getElementById(id);

/** A setting kept between visits. Private windows may refuse storage. */
const setting = {
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      // The choice still applies to this visit.
    }
  },
};

const number = (value, digits = 0) =>
  value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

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

function buildLegend() {
  const list = $('legend-list');
  list.replaceChildren(
    ...TRAFFIC_CLASSES.map((c) => legendRow(c)),
    legendRow(TRAFFIC_NO_COUNT),
    legendRow(TRAFFIC_MOTORWAY, { dashed: true }),
  );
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

// --------------------------------------------------------------- the layer

/**
 * Wire up the traffic switch.
 *
 * Nothing is requested from the traffic tile server until the layer is first
 * switched on.
 *
 * @param {Promise<import('../vendor/maplibre/maplibre-gl.mjs').Map>} mapReady resolves once the style has loaded
 * @param {{toast: (message: string) => void, below?: string}} options `below` is the id of the layer the roads go under
 */
export function initOverlays(mapReady, { toast, below = 'route-casing' }) {
  const toggle = $('traffic-toggle');
  const legend = $('legend');
  buildLegend();

  let added = false;
  let failed = false;
  let popup = null;

  function addToMap(map) {
    if (added) return;
    added = true;

    // PMTiles packs every tile into one file; this teaches the map to read
    // "pmtiles://" addresses by asking the server for the byte ranges it needs.
    const protocol = new globalThis.pmtiles.Protocol();
    maplibregl.addProtocol('pmtiles', protocol.tile);

    // For development and for anyone hosting their own copy of the tiles.
    const url = setting.get('traffic-url') || TRAFFIC_TILES_URL;
    map.addSource(TRAFFIC_SOURCE_ID, trafficSource(url));
    const before = map.getLayer(below) ? below : undefined;
    for (const layer of trafficLayers()) map.addLayer(layer, before);

    map.on('error', (event) => {
      const about = `${event.sourceId ?? ''} ${event.error?.message ?? ''}`;
      if (failed || !(event.sourceId === TRAFFIC_SOURCE_ID || about.includes(url))) return;
      failed = true;
      document.body.dataset.traffic = 'failed';
      toast('The traffic data could not be loaded. Check the connection, then switch Traffic off and on.');
    });

    // Tells the tests, and anyone looking with the page inspector, that roads
    // from the tiles have reached the screen.
    map.on('idle', () => {
      if (!toggle.checked || !map.isSourceLoaded(TRAFFIC_SOURCE_ID)) return;
      document.body.dataset.trafficRoads = String(map.queryRenderedFeatures({ layers: TRAFFIC_HIT_LAYERS }).length);
    });

    const roadsAt = (point) => {
      const reach = 5;
      return map.queryRenderedFeatures(
        [
          [point.x - reach, point.y - reach],
          [point.x + reach, point.y + reach],
        ],
        { layers: TRAFFIC_HIT_LAYERS },
      );
    };

    map.on('click', (event) => {
      if (!toggle.checked) return;
      const [feature] = roadsAt(event.point);
      if (!feature) return;
      popup?.remove();
      popup = new maplibregl.Popup({ offset: 8, maxWidth: '280px' })
        .setLngLat(event.lngLat)
        .setDOMContent(roadPopupContent(describeRoad(feature.properties)))
        .addTo(map);
    });

    let pending = null;
    map.on('mousemove', (event) => {
      if (!toggle.checked) return;
      pending = event;
      requestAnimationFrame(() => {
        if (!pending) return;
        map.getCanvas().style.cursor = roadsAt(pending.point).length ? 'pointer' : '';
        pending = null;
      });
    });
  }

  async function apply() {
    const on = toggle.checked;
    legend.hidden = !on;
    setting.set('traffic', on ? 'on' : null);
    const map = await mapReady;
    if (on) {
      failed = false;
      try {
        addToMap(map);
      } catch (error) {
        console.error('Could not add the traffic layer', error);
        toast('The traffic layer could not be added to the map.');
        return;
      }
    }
    if (!added) return;
    for (const { id } of trafficLayers()) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    if (!on) {
      popup?.remove();
      map.getCanvas().style.cursor = '';
      delete document.body.dataset.trafficRoads;
    }
    document.body.dataset.traffic = on ? 'on' : 'off';
  }

  toggle.addEventListener('change', apply);
  toggle.checked = setting.get('traffic') === 'on';
  if (toggle.checked) apply();
}
