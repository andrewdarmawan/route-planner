// What autumn colour spots report today, on the viewer's map: a switch in
// the autumn legend, the reading of tenki.jp for the prefecture in the
// middle of the map, and a disc for each place found. What tenki.jp's pages
// say is read in lib/autumn-reports.js; lib/autumn-reports-loader.js asks
// for them, slowly, and remembers them on this computer.

import { $, element, setting } from './dom.js';
import { ext, hasStorage } from '../lib/store.js';
import { REPORT_STATUSES, REPORTS_ATTRIBUTION, REPORTS_MIN_ZOOM, describeReading, describeReport, reportFeatures, reportsLayers } from '../lib/autumn-reports.js';
import { REPORTS_STORE_KEY, createAutumnReports } from '../lib/autumn-reports-loader.js';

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
  const dot = element('i');
  dot.style.background = report.color;
  dot.style.borderColor = '#343a40';
  const words = element('span');
  words.append(element('b', null, report.status), ` (${report.word})`);
  stage.append(dot, words);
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
 * Wire up the reports switch of the autumn layer.
 *
 * @param {Promise<import('../vendor/maplibre/maplibre-gl.mjs').Map>} mapReady
 * @param {object} options
 * @param {() => boolean} options.shown whether the autumn layer is on and showing today
 * @param {(listener: () => void) => void} options.onShownChange calls back when that may have changed
 * @param {(message: string) => void} options.toast
 * @param {() => void} [options.onChange] called when reports leave the map, so a popup about one can be closed
 * @returns {{at: (map: object, point: {x: number, y: number}) => object|null}}
 */
export function initReports(mapReady, { shown, onShownChange, toast, onChange = () => {} }) {
  const toggle = $('autumn-reports-toggle');
  const list = $('autumn-reports-list');
  const note = $('autumn-reports-note');
  const flag = (name, value) => {
    if (value === null) delete document.body.dataset[`autumnReports${name}`];
    else document.body.dataset[`autumnReports${name}`] = value;
  };

  // A key to the five states.
  list.replaceChildren(
    ...REPORT_STATUSES.map((status) => {
      const row = element('li');
      const dot = element('i', 'report-dot');
      dot.style.background = status.color;
      row.append(dot, element('span', null, status.label), element('small', null, status.word));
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

  const active = () => toggle.checked && shown();
  const spots = () => [...read.values()].flatMap((state) => state.spots.map((spot) => ({ ...spot, state })));

  function say(text) {
    note.textContent = text;
    note.hidden = !text;
  }

  function draw(map) {
    const data = reportFeatures(spots());
    if (!map.getSource(SOURCE)) {
      map.addSource(SOURCE, { type: 'geojson', data, attribution: REPORTS_ATTRIBUTION });
      for (const layer of reportsLayers(LAYER, SOURCE)) map.addLayer(layer);
    } else {
      map.getSource(SOURCE).setData(data);
    }
    // Over the estimated dots, whichever was switched on last.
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
    // Tells the tests that discs have reached the screen.
    map.on('idle', () => {
      if (!active() || !map.getLayer(LAYER)) return;
      flag('Drawn', String(map.queryRenderedFeatures({ layers: [LAYER] }).length));
    });
  }

  async function apply() {
    const on = active();
    list.hidden = !toggle.checked;
    setting.set('autumn-reports', toggle.checked ? 'on' : null);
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
      say(toggle.checked && $('autumn-toggle').checked ? 'The reports are today’s. Press Today to see them.' : '');
      return;
    }
    if (read.size) draw(map);
    look();
  }

  toggle.addEventListener('change', apply);
  onShownChange(apply);
  toggle.checked = setting.get('autumn-reports') === 'on';
  list.hidden = !toggle.checked;
  if (toggle.checked) apply();

  return {
    at(map, point) {
      if (!active() || !map.getLayer(LAYER)) return null;
      const reach = 5;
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
