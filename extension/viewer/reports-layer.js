// The autumn colours layer of the viewer: what the places report today,
// read from tenki.jp for the prefecture in the middle of the map, and a
// maple leaf in the colour of its state for each place found. What tenki.jp's pages
// say is read in lib/autumn-reports.js; lib/autumn-reports-loader.js asks
// for them, slowly, and remembers them on this computer.

import { $, element, setting, showLegendSection } from './dom.js';
import { ext, hasStorage } from '../lib/store.js';
import { REPORT_STATUSES, REPORTS_ATTRIBUTION, REPORTS_MIN_ZOOM, REPORTS_SITE, describeReading, describeReport, reportFeatures, reportLeaves, reportsLayers } from '../lib/autumn-reports.js';
import { drawMapleLeaf, mapleLeafIcon } from '../lib/maple-leaf.js';
import { REPORTS_STORE_KEY, createAutumnReports } from '../lib/autumn-reports-loader.js';
import { hasPermissions, reportsPermissions, requestPermissions } from '../lib/permissions.js';

const SOURCE = 'autumn-reports';
const LAYER = 'autumn-reports';
/** The map has to stay still this long before its middle is read. */
const SETTLE_MS = 700;

/** What the popup says about a clicked report. */
export function reportPopupContent(report) {
  const box = element('div', 'road-popup season-popup report-popup');
  box.append(element('strong', null, report.title));
  if (report.city) box.append(element('span', 'kind', report.city));
  const stage = element('p', 'stage');
  const words = element('span');
  words.append(element('b', null, report.status), ` (${report.word})`);
  stage.append(mapleLeafIcon(report.color, 18), words);
  box.append(stage);
  if (report.usual) box.append(element('p', 'dates', report.usual));
  const source = element('p', 'source');
  const link = element('a', null, 'tenki.jp');
  link.href = report.url;
  link.target = '_blank';
  link.rel = 'noopener';
  source.append(`${report.when} by the place itself, on `, link, '.');
  box.append(source);
  return box;
}

/**
 * Wire up the autumn colours switch. Nothing is read from tenki.jp until it
 * is switched on.
 *
 * @param {Promise<import('../vendor/maplibre/maplibre-gl.mjs').Map>} mapReady
 * @param {object} options
 * @param {(message: string) => void} options.toast
 * @param {() => void} [options.onChange] called when reports leave the map, so a popup about one can be closed
 * @returns {{at: (map: object, point: {x: number, y: number}) => object|null}}
 */
export function initReports(mapReady, { toast, onChange = () => {} }) {
  const toggle = $('autumn-toggle');
  const list = $('autumn-list');
  const note = $('autumn-note');
  const flag = (name, value) => {
    if (value === null) delete document.body.dataset[`autumnReports${name}`];
    else document.body.dataset[`autumnReports${name}`] = value;
  };

  // A key to the five states.
  list.replaceChildren(
    ...REPORT_STATUSES.map((status) => {
      const row = element('li');
      row.append(mapleLeafIcon(status.color, 16), element('span', null, status.label), element('small', null, status.word));
      return row;
    }),
  );

  const fetchText = async (url) => {
    // No cookies and no word of where the request comes from: only the page asked for.
    const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!response.ok) throw Object.assign(new Error(`${response.status} for ${url}`), { status: response.status });
    return response.text();
  };
  const reports = createAutumnReports({
    fetchText,
    store: {
      get: async () => (hasStorage ? (await ext.storage.local.get(REPORTS_STORE_KEY))[REPORTS_STORE_KEY] : null),
      set: async (value) => {
        if (hasStorage) await ext.storage.local.set({ [REPORTS_STORE_KEY]: value });
      },
    },
    // For the tests.
    urls: { reports: setting.get('reports-url'), geocoder: setting.get('geocoder-url'), reverseGeocoder: setting.get('reverse-geocoder-url') },
  });

  /** What has been read this visit, by prefecture. */
  const read = new Map();
  /** Counts up with every change of mind, so a reading under way knows to stop. */
  let turn = 0;
  let wired = false;
  let timer = null;
  let failed = false;

  const active = () => toggle.checked;
  const spots = () => [...read.values()].flatMap((state) => state.spots.map((spot) => ({ ...spot, state })));

  function say(text) {
    note.textContent = text;
    note.hidden = !text;
  }

  function draw(map) {
    const data = reportFeatures(spots());
    if (!map.getSource(SOURCE)) {
      for (const leaf of reportLeaves()) {
        const { image, ratio } = drawMapleLeaf(leaf.color);
        if (!map.hasImage(leaf.name)) map.addImage(leaf.name, image, { pixelRatio: ratio });
      }
      map.addSource(SOURCE, { type: 'geojson', data, attribution: REPORTS_ATTRIBUTION });
      for (const layer of reportsLayers(LAYER, SOURCE)) map.addLayer(layer);
    } else {
      map.getSource(SOURCE).setData(data);
    }
    // Over the blossom dots, whichever was switched on last.
    for (const layer of reportsLayers(LAYER, SOURCE)) map.moveLayer(layer.id);
    flag('Placed', String(data.features.length));
    flag('Drawn', null);
  }

  async function look() {
    const map = await mapReady;
    const mine = ++turn;
    if (!active()) return;
    if (map.getZoom() < REPORTS_MIN_ZOOM) {
      say(read.size ? '' : 'Zoom in to read the reports for the prefecture in the middle of the map.');
      flag('', read.size ? 'on' : 'far');
      return;
    }
    const { lng, lat } = map.getCenter();
    flag('', 'loading');
    try {
      const state = await reports.load(
        { lon: lng, lat },
        {
          cancelled: () => mine !== turn || !active(),
          onUpdate: (update) => {
            if (!active()) return;
            read.set(update.code, update);
            draw(map);
            if (mine === turn) say(describeReading(update));
          },
        },
      );
      if (mine !== turn || !active()) return;
      failed = false;
      if (!state) {
        say(read.size ? '' : 'No reports for this part of the map.');
        flag('', read.size ? 'on' : 'none');
        return;
      }
      read.set(state.code, state);
      draw(map);
      say(describeReading(state));
      flag('', state.done ? 'on' : 'loading');
    } catch (error) {
      if (mine !== turn || !active()) return;
      console.error('Could not read the autumn colour reports', error);
      say('tenki.jp could not be read. It is tried again when the map moves.');
      flag('', 'failed');
      // Once, not at every move of the map.
      if (!failed) toast('The autumn colour reports could not be read from tenki.jp.');
      failed = true;
    }
  }

  function wire(map) {
    if (wired) return;
    wired = true;
    map.on('moveend', () => {
      if (!active()) return;
      clearTimeout(timer);
      timer = setTimeout(look, SETTLE_MS);
    });
    // Tells the tests that leaves have reached the screen.
    map.on('idle', () => {
      if (!active() || !map.getLayer(LAYER)) return;
      flag('Drawn', String(map.queryRenderedFeatures({ layers: [LAYER] }).length));
    });
  }

  async function apply() {
    const on = active();
    showLegendSection('legend-autumn', on);
    setting.set('autumn', on ? 'on' : null);
    // Up to version 0.12 the reports had a switch of their own, inside the autumn layer.
    setting.set('autumn-reports', null);
    const map = await mapReady;
    wire(map);
    for (const layer of reportsLayers(LAYER, SOURCE)) {
      if (map.getLayer(layer.id)) map.setLayoutProperty(layer.id, 'visibility', on ? 'visible' : 'none');
    }
    if (!on) {
      turn += 1;
      clearTimeout(timer);
      onChange();
      flag('Drawn', null);
      flag('', 'off');
      say('');
      return;
    }
    if (read.size) draw(map);
    look();
  }

  // tenki.jp is read only with the browser's leave, asked for when the layer
  // is switched on (see lib/permissions.js). A plain web page (the tests in
  // other browsers) has no permissions to ask for.
  const wanted = reportsPermissions(setting.get('reports-url') || REPORTS_SITE);
  const canAsk = Boolean(ext?.permissions);
  toggle.addEventListener('change', () => {
    if (!toggle.checked || !canAsk) return apply();
    // Asked straight from the click, or the browser will not show the question.
    requestPermissions(wanted).then((granted) => {
      if (!granted) {
        toggle.checked = false;
        toast('The autumn colour reports need your leave to read tenki.jp.');
      }
      apply();
    });
  });
  toggle.checked = setting.get('autumn') === 'on';
  if (toggle.checked) {
    if (!canAsk) apply();
    else
      hasPermissions(wanted).then((granted) => {
        // Switched on before, but the leave has been taken back since: off until asked again.
        toggle.checked = granted;
        apply();
      });
  }

  return {
    at(map, point) {
      if (!active() || !map.getLayer(LAYER)) return null;
      const reach = 8;
      const [feature] = map.queryRenderedFeatures(
        [
          [point.x - reach, point.y - reach],
          [point.x + reach, point.y + reach],
        ],
        { layers: [LAYER] },
      );
      const spot = feature && spots().find((one) => one.id === feature.properties.id);
      if (!spot) return null;
      return { report: describeReport(spot, { issued: spot.state.issued, read: spot.state.read, site: spot.state.site }) };
    },
  };
}
