// The viewer's map layers on Strava's map pages: road traffic, the rain
// radar with its time slider, the wind forecast, shops, and cherry blossom and autumn colours. Loaded by layers.js in the
// extension's content-script world.
//
// How it fits together:
//   - Strava's page has a see-through MapLibre map on top of its own map,
//     kept in step with it, for add-ons to draw on. layers-page.js runs in
//     the page's own world, where that map is, and puts on it the sources and
//     layers this module sends it.
//   - The map asks for tiles at routeplanner:// addresses. layers-page.js
//     passes those requests here, and this module answers them with data the
//     background script fetched (lib/strava-layers.js). So the data hosts see
//     the extension, not Strava, and Strava's page never talks to them.
//   - This module also draws a small panel over the map's top right corner
//     with a switch for each layer, and a note about what is under the mouse.
//     Clicks on the map stay Strava's: they place the route's points.
//
// The layers are drawn over Strava's map, route included, so they are kept
// see-through.

import {
  LAYER_CHOICES_KEY,
  LAYER_PREFIX,
  LAYER_URLS_KEY,
  forStravaMap,
  fromBase64,
  layerUrls,
  parseLayerAddress,
  rainTileTemplateFor,
  trafficTileTemplate,
} from '../../lib/strava-layers.js';
import { REPORT_STATUSES, REPORTS_ATTRIBUTION, REPORTS_MIN_ZOOM, describeReading, describeReport, reportFeatures, reportLeaves, reportsLayers } from '../../lib/autumn-reports.js';
import { drawMapleLeaf, mapleLeafIcon } from '../../lib/maple-leaf.js';
import { REPORTS_STORE_KEY, createAutumnReports } from '../../lib/autumn-reports-loader.js';
import { googleMapsUrl, googleZoom } from '../../lib/google-maps.js';
import { forgetfulCache } from '../../lib/range-fetch.js';
import { streetViewUrl } from '../../viewer/streetview.js';
import {
  RAIN_ATTRIBUTION,
  RAIN_BOUNDS,
  RAIN_MAX_ZOOM,
  RAIN_MIN_ZOOM,
  RAIN_SCALE,
  describeFrame,
  parentTile,
  rainFrames,
  rainTileUrl,
  rainTimesUrls,
} from '../../viewer/rain.js';
import { bestCount, readSeasonData, seasonFeatures, seasonSpotShown, seasonsLayer, todayInJapan } from '../../viewer/seasons-layer.js';
import { SEASON_KINDS, SEASON_LAYERS, SEASONS_ATTRIBUTION, aboutDay, describeSpot, formatDay, parseDay, stageColor } from '../../viewer/seasons.js';
import { SHOPS_MIN_ZOOM, drawBadge, iconName, shopsLayer } from '../../viewer/shops-layer.js';
import { SHOPS_ATTRIBUTION, describeShop, readShops, shopBadges, shopsDataDate } from '../../viewer/shops.js';
import {
  WIND_ATTRIBUTION,
  WIND_BANDS,
  WIND_SLIDER_HOURS,
  createWindForecast,
  describeAhead,
  describeWind,
  sliderTime,
  windArrowFeatures,
  windAtSpot,
  windGrid,
  windHitLayer,
} from '../../viewer/wind.js';
import { cameraView, createWindFlow } from '../../lib/wind-flow.js';
import { windSwatch } from '../../lib/wind-swatch.js';
import {
  TRAFFIC_ATTRIBUTION,
  TRAFFIC_BESIDE_HIT_LAYERS,
  TRAFFIC_COLOURS,
  TRAFFIC_DEFAULT_LOOK,
  TRAFFIC_LOOKS,
  TRAFFIC_MIN_ZOOM,
  TRAFFIC_MOTORWAY,
  TRAFFIC_NO_COUNT,
  TRAFFIC_SOURCE_ID,
  describeRoad,
  trafficBesideLayers,
  trafficClasses,
  trafficColour,
} from '../../viewer/traffic.js';

const ext = globalThis.browser ?? globalThis.chrome;
const TAG = 'route-planner-layers';

const SOURCES = {
  traffic: `${LAYER_PREFIX}traffic`,
  rain: `${LAYER_PREFIX}rain`,
  shops: `${LAYER_PREFIX}shops`,
  blossom: `${LAYER_PREFIX}blossom`,
  wind: `${LAYER_PREFIX}wind`,
};
/** The wind's grid points, drawn as nothing, for the mouse: their layer has their source's name. */
const WIND_LAYER = SOURCES.wind;
/** Wait for the map to stop this long before asking about the wind for a new area. */
const WIND_SETTLE_MS = 400;
/** How often to look again while the wind is on: a stale forecast is read again, and "now" moves on. */
const WIND_REFRESH_MS = 10 * 60 * 1000;
const RAIN_LAYER = `${LAYER_PREFIX}rain`;
/** Autumn colours, what the places report today (tenki.jp): its source and its layer. */
const REPORTS_LAYER = `${LAYER_PREFIX}autumn-reports`;
/** The map has to stay still this long before the reports for its middle are read. */
const REPORTS_SETTLE_MS = 700;
const SHOPS_LAYER = `${LAYER_PREFIX}shops`;
/** The blossom layer, by the name of their map layer (the same as their source's). */
const SEASON_LAYER_IDS = new Map(SEASON_LAYERS.map((layer) => [`${LAYER_PREFIX}${layer.id}`, layer]));
const TRAFFIC_HITS = TRAFFIC_BESIDE_HIT_LAYERS.map((id) => LAYER_PREFIX + id);
/** How often to look for a newer rain picture while the layer is on. */
const RAIN_REFRESH_MS = 150 * 1000;
/** See-through enough to read Strava's map and route underneath. */
const RAIN_OPACITY = 0.6;
const TILE = 256;

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
const windWhen = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
const number = (value, digits = 0) => value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** A 1×1 see-through PNG, the answer where there is no rain picture. */
const BLANK_PNG = fromBase64('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=');

// ------------------------------------------------------------------ helpers

function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** A credit line written as HTML in the viewer's modules, as text and links only. */
function credit(html) {
  const out = element('p', 'credit');
  const parsed = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  for (const node of parsed.body.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      out.append(node.textContent);
    } else if (node.nodeName === 'A' && /^https:\/\//.test(node.getAttribute('href') ?? '')) {
      const link = element('a', null, node.textContent);
      link.href = node.getAttribute('href');
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      out.append(link);
    } else {
      out.append(node.textContent ?? '');
    }
  }
  return out;
}

/** Ask the background script for layer data. */
async function fetchLayer(request) {
  const reply = await ext.runtime.sendMessage({ type: 'layer-fetch', ...request });
  if (reply?.ok !== true) throw new Error(reply?.error ?? 'The extension did not answer');
  return { status: reply.value.status, data: fromBase64(reply.value.data), etag: reply.value.etag };
}

/** The PMTiles reader's way of getting bytes: through the background script. */
class BackgroundSource {
  constructor(url) {
    this.url = url;
  }

  getKey() {
    return this.url;
  }

  async getBytes(offset, length) {
    const answer = await fetchLayer({ url: this.url, offset, length });
    if (answer.status === 206) return { data: answer.data, etag: answer.etag ?? undefined };
    if (answer.status === 200) {
      // A server that ignores ranges sends the whole file.
      return { data: answer.data.slice(offset, offset + length), etag: answer.etag ?? undefined };
    }
    throw new Error(`Traffic tiles request failed: ${answer.status}`);
  }
}

// ------------------------------------------------------------------- start

/**
 * @param {{pmtiles: object|null}} libraries the vendored PMTiles reader, loaded as a content script
 */
export async function startLayers({ pmtiles }) {
  const stored = await ext.storage.local.get([LAYER_CHOICES_KEY, LAYER_URLS_KEY]);
  const urls = layerUrls(stored[LAYER_URLS_KEY]);
  const choices = { traffic: false, rain: false, wind: false, shops: false, blossom: false, autumn: false, open: false, ...(stored[LAYER_CHOICES_KEY] ?? {}) };
  // Up to version 0.9 blossom and autumn colours were one layer, "seasons".
  // Autumn is left off: it now reads tenki.jp, which should only start when asked for.
  if (choices.seasons) choices.blossom = true;
  delete choices.seasons;
  // Up to version 0.12 the autumn reports had a switch of their own, inside the autumn layer.
  delete choices.autumnReports;
  const saveChoices = () => ext.storage.local.set({ [LAYER_CHOICES_KEY]: { ...choices } }).catch(() => {});

  // ------------------------------------------------- talking to the page

  const toPage = (message) => window.postMessage({ [TAG]: 'to-page', ...message }, location.origin);

  let mapPresent = false;
  let zoom = null;
  /** The edges of the view, [west, south, east, north], once the page has said. */
  let viewBounds = null;
  /** What the page has been sent, to send again if its script starts late. */
  const sent = { sources: new Map(), images: new Map(), layers: null };
  let revision = 0;

  const sendSource = (id, spec) => {
    const message = { op: 'source', id, spec, rev: ++revision };
    sent.sources.set(id, message);
    toPage(message);
  };
  const sendImage = (name, image) => {
    const message = { op: 'image', name, image };
    sent.images.set(name, message);
    toPage(message);
  };
  const resendAll = () => {
    for (const message of sent.images.values()) toPage(message);
    for (const message of sent.sources.values()) toPage(message);
    if (sent.layers) toPage(sent.layers);
  };

  // ------------------------------------------------------------ the panel

  const host = document.createElement('div');
  host.setAttribute('data-route-planner', 'layers');
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = `
    :host { all: initial; }
    .box { position: fixed; z-index: 1000; top: 90px; right: 12px; display: flex; flex-direction: column;
      align-items: flex-end; gap: 6px; font: 13px/1.35 system-ui, -apple-system, sans-serif; color: #1d1f21; }
    button { font: inherit; font-weight: 600; padding: 6px 10px; border-radius: 6px; border: 1px solid #c8ccd0;
      background: #fff; color: #1d1f21; cursor: pointer; box-shadow: 0 1px 5px rgba(0,0,0,.25); }
    button:hover { background: #f1f3f4; }
    button:disabled { opacity: .55; cursor: default; }
    .panel { width: 260px; max-height: calc(100vh - 180px); overflow: auto; background: #fff; border-radius: 8px;
      box-shadow: 0 2px 10px rgba(0,0,0,.3); padding: 10px 12px; box-sizing: border-box; }
    section + section { border-top: 1px solid #e6e8ea; margin-top: 8px; padding-top: 8px; }
    label.switch { display: flex; align-items: center; gap: 8px; font-weight: 600; cursor: pointer; }
    label.switch.sub { font-weight: 500; font-size: 12px; margin-top: 6px; align-items: flex-start; gap: 6px; }
    label.switch.sub input { width: 13px; height: 13px; margin-top: 2px; flex: none; }
    input[type=checkbox] { margin: 0; width: 15px; height: 15px; accent-color: #fc5200; }
    .detail { margin: 6px 0 0 23px; }
    .detail[hidden], [hidden] { display: none !important; }
    .note { color: #5f666d; font-size: 12px; margin: 4px 0 0; }
    .note.problem { color: #b42318; }
    .note a { color: inherit; }
    ul { list-style: none; margin: 4px 0 0; padding: 0; display: grid; gap: 2px; font-size: 12px; }
    li { display: flex; align-items: center; gap: 6px; }
    li small { color: #5f666d; }
    .line { display: inline-block; flex: none; width: 18px; border-top: 3px solid; }
    .badge { display: inline-grid; place-items: center; width: 16px; height: 16px; border-radius: 50%; font-size: 10px;
      font-weight: 700; border: 1px solid #fff; box-shadow: 0 0 0 1px #c8ccd0; }
    .lines, .badges { grid-template-columns: 1fr 1fr; font-size: 11px; gap: 3px 6px; }
    .badges li { gap: 4px; min-width: 0; }
    .badges li span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .scale { display: flex; gap: 0; margin-top: 6px; }
    .scale span { flex: 1; text-align: center; font-size: 10px; color: #5f666d; }
    .scale i { display: block; height: 8px; }
    .rain-time { display: flex; align-items: center; gap: 6px; margin-top: 4px; }
    .rain-time input { flex: 1; min-width: 0; accent-color: #0041ff; font: inherit; }
    .rain-time button { padding: 2px 6px; font-size: 12px; box-shadow: none; }
    .rain-label { font-size: 12px; font-variant-numeric: tabular-nums; }
    .rain-label.forecast { color: #0041ff; }
    .wind-label { font-size: 12px; font-variant-numeric: tabular-nums; }
    .wind-key { grid-template-columns: 1fr 1fr; font-size: 11px; gap: 2px 6px; }
    .wind-key li { gap: 4px; white-space: nowrap; }
    .wind-key svg { flex: none; }
    .strength { display: flex; align-items: center; gap: 8px; margin-top: 6px; font-size: 12px; color: #5f666d; }
    .strength input { flex: 1; min-width: 0; accent-color: var(--traffic, #b8166f); }
    .strength select { flex: 1; min-width: 0; font: inherit; font-size: 12px; }
    .line.dots { border-top-style: dotted; border-top-width: 4px; }
    .colours { display: flex; gap: 6px; margin-top: 6px; align-items: center; font-size: 12px; color: #5f666d; }
    .colours span { margin-right: 2px; }
    .colours button { width: 18px; height: 18px; padding: 0; border-radius: 50%; border: 2px solid #fff;
      box-shadow: 0 0 0 1px #c8ccd0; }
    .colours button[aria-pressed=true] { box-shadow: 0 0 0 2px #1d1f21; }
    .credit { color: #5f666d; font-size: 11px; margin: 6px 0 0; }
    .credit a { color: inherit; }
    .tip { position: fixed; z-index: 1001; pointer-events: none; max-width: 260px; background: #fff; border-radius: 6px;
      box-shadow: 0 1px 6px rgba(0,0,0,.3); padding: 6px 9px; font: 12px/1.35 system-ui, -apple-system, sans-serif; color: #1d1f21; }
    .tip strong { display: block; font-size: 13px; }
    .spot { position: fixed; z-index: 1002; display: flex; flex-direction: column; gap: 4px; background: #fff; border-radius: 6px;
      box-shadow: 0 1px 8px rgba(0,0,0,.35); padding: 8px 10px; font: 13px/1.35 system-ui, -apple-system, sans-serif; color: #1d1f21; }
    .spot a { color: #1a5fb4; font-weight: 600; text-decoration: none; }
    .spot a:hover { text-decoration: underline; }
    .spot small { color: #5f666d; font-size: 11px; }
    .hint { color: #5f666d; font-size: 11px; margin: 8px 0 0; border-top: 1px solid #e6e8ea; padding-top: 6px; }
    .tip span { color: #5f666d; }
  `;

  const box = element('div', 'box');
  const opener = element('button', null, 'Layers');
  opener.type = 'button';
  opener.title = 'Road traffic, rain radar, wind forecast, shops, and cherry blossom and autumn leaves on this map. Alt-click the map for Street View (added by Route planner tools)';
  opener.setAttribute('aria-expanded', 'false');
  const panel = element('div', 'panel');
  panel.hidden = true;
  box.append(opener, panel);
  const tip = element('div', 'tip');
  tip.hidden = true;
  const spotBox = element('div', 'spot');
  spotBox.hidden = true;
  shadow.append(style, box, tip, spotBox);

  function layerSection(key, title) {
    const section = element('section');
    const label = element('label', 'switch');
    const toggle = element('input');
    toggle.type = 'checkbox';
    toggle.name = key;
    label.append(toggle, title);
    const detail = element('div', 'detail');
    detail.hidden = true;
    const hint = element('p', 'note');
    hint.hidden = true;
    const problem = element('p', 'note problem');
    problem.setAttribute('role', 'status');
    problem.hidden = true;
    section.append(label, detail);
    detail.append(hint, problem);
    panel.append(section);
    return { section, toggle, detail, hint, problem };
  }

  // Traffic legend, and how and in which colour the roads are drawn.
  const traffic = layerSection('traffic', 'Road traffic');
  // How strongly the traffic lines are drawn over Strava's map.
  const trafficStrength = element('input');
  trafficStrength.type = 'range';
  trafficStrength.min = '20';
  trafficStrength.max = '100';
  trafficStrength.step = '5';
  trafficStrength.value = String(Math.round((Number(choices.trafficStrength) || 0.7) * 100));
  trafficStrength.setAttribute('aria-label', 'Traffic line strength');
  const trafficLook = element('select');
  trafficLook.setAttribute('aria-label', 'Draw traffic as');
  for (const look of TRAFFIC_LOOKS) {
    const option = element('option', null, look.label);
    option.value = look.id;
    trafficLook.append(option);
  }
  trafficLook.value = TRAFFIC_LOOKS.some((l) => l.id === choices.trafficLook) ? choices.trafficLook : TRAFFIC_DEFAULT_LOOK;
  const trafficColours = element('div', 'colours');
  trafficColours.setAttribute('role', 'group');
  trafficColours.setAttribute('aria-label', 'Traffic colour');
  trafficColours.append(element('span', null, 'Colour'));
  for (const colour of TRAFFIC_COLOURS) {
    const button = element('button');
    button.type = 'button';
    button.title = colour.label;
    button.setAttribute('aria-label', colour.label);
    button.dataset.colour = colour.id;
    button.style.background = colour.ramp[2];
    trafficColours.append(button);
  }
  const trafficLines = element('ul', 'lines');
  /** The legend and the controls, in the chosen colour and look. */
  function drawTrafficLegend() {
    const colour = trafficColour(choices.trafficColour);
    panel.style.setProperty('--traffic', colour.ramp[2]);
    for (const button of trafficColours.querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.colour === colour.id));
    const dotted = trafficLook.value !== 'pair';
    trafficLines.replaceChildren(
      ...[...trafficClasses(colour.id), TRAFFIC_NO_COUNT, TRAFFIC_MOTORWAY].map((c) => {
        const row = element('li');
        const line = element('span', c !== TRAFFIC_MOTORWAY && dotted ? 'line dots' : 'line');
        line.style.borderTopColor = c.color;
        if (c === TRAFFIC_MOTORWAY) line.style.borderTopStyle = 'dashed';
        row.append(line, element('span', null, c === TRAFFIC_NO_COUNT ? 'No count' : c === TRAFFIC_MOTORWAY ? 'Expressway' : c.label));
        return row;
      }),
    );
  }
  {
    traffic.detail.prepend(
      element('p', 'note', 'Vehicles a day (2021 census), drawn see-through so the road, your route and the heatmap stay in sight. Bicycles are not allowed on expressways.'),
      trafficLines,
    );
    const look = element('label', 'strength');
    look.append('Draw as', trafficLook);
    const row = element('label', 'strength');
    row.append('Strength', trafficStrength);
    trafficLines.after(look, row, trafficColours);
    traffic.detail.append(credit(TRAFFIC_ATTRIBUTION));
    drawTrafficLegend();
  }

  // Rain slider and scale.
  const rain = layerSection('rain', 'Rain radar');
  const rainSlider = element('input');
  rainSlider.type = 'range';
  rainSlider.min = '0';
  rainSlider.max = '0';
  rainSlider.disabled = true;
  rainSlider.setAttribute('aria-label', 'Rain picture time');
  const rainLatest = element('button', null, 'Now');
  rainLatest.type = 'button';
  rainLatest.title = 'Show the newest picture';
  const rainLabel = element('div', 'rain-label', '');
  {
    const row = element('div', 'rain-time');
    row.append(rainSlider, rainLatest);
    const scale = element('div', 'scale');
    for (const step of RAIN_SCALE) {
      const cell = element('span');
      const swatch = element('i');
      swatch.style.background = step.color;
      cell.append(swatch, String(step.from));
      scale.append(cell);
    }
    rain.detail.prepend(rainLabel, row, scale, element('p', 'note', 'mm an hour. The past hour, then a one-hour forecast.'));
    rain.detail.append(credit(RAIN_ATTRIBUTION));
  }

  // Wind: a time slider over the next three days, and the speed bands.
  const wind = layerSection('wind', 'Wind forecast');
  const windSlider = element('input');
  windSlider.type = 'range';
  windSlider.min = '0';
  windSlider.max = String(WIND_SLIDER_HOURS);
  windSlider.value = '0';
  windSlider.setAttribute('aria-label', 'Wind forecast time');
  const windNow = element('button', null, 'Now');
  windNow.type = 'button';
  windNow.title = 'Show the wind now';
  windNow.disabled = true;
  const windLabel = element('div', 'wind-label', '');
  {
    const row = element('div', 'rain-time');
    row.append(windSlider, windNow);
    const key = element('ul', 'wind-key');
    WIND_BANDS.forEach((band) => {
      const item = element('li');
      item.append(windSwatch(band.color), element('span', null, band.label), element('small', null, band.note));
      key.append(item);
    });
    wind.detail.prepend(windLabel, row, key, element('p', 'note', 'Streaks flow where the wind blows, faster and on a stronger colour as it gets up; 10 m above the ground, from the weather agency\'s 5 km model.'));
    wind.detail.append(credit(WIND_ATTRIBUTION));
  }

  // Shops legend.
  const shops = layerSection('shops', 'Shops');
  const shopsDate = element('p', 'note');
  {
    const list = element('ul', 'badges');
    for (const b of shopBadges()) {
      const row = element('li');
      const mark = element('span', 'badge', b.badge);
      mark.style.background = b.color;
      mark.style.color = b.ink;
      row.append(mark, element('span', null, b.label));
      list.append(row);
    }
    shops.detail.prepend(list, shopsDate);
    shops.detail.append(credit(SHOPS_ATTRIBUTION));
  }

  // Blossom: a legend and a day.
  const seasonParts = {};
  for (const layer of SEASON_LAYERS) {
    const section = layerSection(layer.id, layer.title);
    const day = element('input');
    day.type = 'date';
    day.value = todayInJapan();
    day.setAttribute('aria-label', 'Day to show');
    const today = element('button', null, 'Today');
    today.type = 'button';
    today.disabled = true;
    const note = element('p', 'note');
    const counts = {};
    const row = element('div', 'rain-time');
    row.append(day, today);
    const list = element('ul');
    for (const kind of SEASON_KINDS.filter((one) => layer.kinds.includes(one.id))) {
      const item = element('li');
      const dot = element('span', 'badge');
      dot.style.background = stageColor(kind.id, 'peak');
      dot.style.borderColor = kind.color;
      counts[kind.id] = element('small');
      item.append(dot, element('span', null, kind.label), counts[kind.id]);
      list.append(item);
    }
    const reports = element('p', 'note', 'Estimates, not reports. What the places say today: ');
    const link = element('a', null, layer.reports.name);
    link.href = layer.reports.url;
    link.target = '_blank';
    link.rel = 'noopener';
    reports.append(link, '.');
    section.detail.prepend(row, list, note, element('p', 'note', 'Bigger, brighter dots are nearer their best.'), reports);
    section.detail.append(credit(SEASONS_ATTRIBUTION));
    seasonParts[layer.id] = { layer, section, day, today, note, counts, today0: day.value };
  }

  // Autumn colours: what the places report today, read from tenki.jp.
  const autumn = layerSection('autumn', 'Autumn colours');
  autumn.toggle.parentElement.title = "Your browser reads tenki.jp's autumn colour pages for the prefecture in the middle of the map. What it reads stays on this computer.";
  const reportsNote = element('p', 'note');
  reportsNote.setAttribute('role', 'status');
  // tenki.jp is read only with the browser's leave (see lib/permissions.js),
  // which a page on Strava cannot ask for: the button opens one of the
  // extension's own pages that asks.
  const reportsAllow = element('p', 'note allow-reports');
  const allowButton = element('button', null, 'Allow tenki.jp');
  allowButton.type = 'button';
  reportsAllow.append('Your browser needs your leave to read tenki.jp first. ', allowButton);
  reportsAllow.hidden = true;
  allowButton.addEventListener('click', () => {
    ext.runtime.sendMessage({ type: 'allow-reports' }).catch(() => {});
  });
  {
    const key = element('ul');
    for (const status of REPORT_STATUSES) {
      const item = element('li');
      item.append(mapleLeafIcon(status.color, 15), element('span', null, status.label), element('small', null, status.word));
      key.append(item);
    }
    const about = element('p', 'note', 'What the places report today, for the prefecture in the middle of the map.');
    autumn.detail.prepend(key, about);
    autumn.detail.append(reportsAllow, reportsNote, credit(REPORTS_ATTRIBUTION));
  }

  const sections = { traffic, rain, wind, shops, ...Object.fromEntries(SEASON_LAYERS.map((layer) => [layer.id, seasonParts[layer.id].section])), autumn };
  const altKey = /Mac/i.test(navigator.platform) ? 'Option' : 'Alt';
  panel.append(element('p', 'hint', `${altKey}-click the map for Street View or Google Maps at that spot, without adding a route point.`));

  const setOpen = (open) => {
    choices.open = open;
    panel.hidden = !open;
    opener.setAttribute('aria-expanded', String(open));
    const on = Object.keys(sections).filter((key) => choices[key]).length;
    opener.textContent = on ? `Layers (${on})` : 'Layers';
  };
  opener.addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    setOpen(panel.hidden);
    saveChoices();
  });

  // Over the map's top right corner. The map does not fill the window: the
  // site's bar is above it, and the route builder's panel and numbers beside
  // and below it.
  const mapRect = () => {
    let best = null;
    let bestArea = 0;
    for (const canvas of document.querySelectorAll('canvas')) {
      const r = canvas.getBoundingClientRect();
      if (r.width * r.height > bestArea) {
        best = r;
        bestArea = r.width * r.height;
      }
    }
    return best;
  };
  const place = () => {
    const r = mapRect();
    if (!r) return;
    box.style.right = `${Math.max(0, innerWidth - r.right) + 12}px`;
    box.style.top = `${Math.max(0, r.top) + 12}px`;
    // Clear of the "Google Maps here" button in the bottom corner.
    panel.style.maxHeight = `${Math.max(160, r.height - 140)}px`;
  };
  const showOrHide = () => {
    host.style.setProperty('display', mapPresent ? 'block' : 'none', 'important');
    if (mapPresent) place();
    else tip.hidden = true;
  };
  host.style.setProperty('display', 'none', 'important');
  document.documentElement.append(host);
  window.addEventListener('resize', showOrHide);
  setInterval(showOrHide, 1000);

  const showHints = () => {
    traffic.hint.textContent = 'Zoom in to see the roads.';
    traffic.hint.hidden = !(zoom !== null && zoom < TRAFFIC_MIN_ZOOM);
    shops.hint.textContent = 'Zoom in to see the shops.';
    shops.hint.hidden = !(zoom !== null && zoom < SHOPS_MIN_ZOOM);
    wind.hint.textContent = 'Move the map over Japan to see the wind.';
    wind.hint.hidden = !(windShown && windShown.arrows.length === 0);
  };

  // ----------------------------------------------------------- the layers

  /** Layer definitions per layer, bottom first; sent together. */
  const onMap = { rain: [], traffic: [], wind: [], blossom: [], autumn: [], shops: [] };
  const sendLayers = () => {
    sent.layers = {
      op: 'layers',
      // The wind's layer draws nothing and is at the bottom, so anything else under the mouse is found first.
      layers: [...onMap.wind, ...onMap.rain, ...onMap.traffic, ...onMap.blossom, ...onMap.autumn, ...onMap.shops],
      hit: [
        ...(onMap.traffic.length ? TRAFFIC_HITS : []),
        ...(onMap.wind.length ? [WIND_LAYER] : []),
        ...onMap.blossom.map((layer) => layer.id),
        ...(onMap.autumn.length ? [REPORTS_LAYER] : []),
        ...(onMap.shops.length ? [SHOPS_LAYER] : []),
      ],
    };
    toPage(sent.layers);
  };

  // Road traffic: one PMTiles file, read in pieces.
  let trafficReader = null;
  async function startTraffic() {
    if (!pmtiles) throw new Error('The PMTiles reader did not load');
    // A new reader each time: one remembers a failed first request for as long as it lives.
    // Its cache forgets failed reads, so one failure does not blank an area for good.
    trafficReader = new pmtiles.PMTiles(new BackgroundSource(urls.traffic), forgetfulCache(pmtiles));
    const header = await trafficReader.getHeader();
    sendSource(SOURCES.traffic, {
      type: 'vector',
      tiles: [trafficTileTemplate()],
      minzoom: header.minZoom,
      maxzoom: header.maxZoom,
      attribution: TRAFFIC_ATTRIBUTION,
    });
    sendTrafficLayers();
    sendLayers();
  }

  function sendTrafficLayers() {
    onMap.traffic = forStravaMap(trafficBesideLayers({ opacity: Number(trafficStrength.value) / 100, look: trafficLook.value, colour: choices.trafficColour }), { [TRAFFIC_SOURCE_ID]: SOURCES.traffic });
  }
  trafficStrength.addEventListener('input', () => {
    choices.trafficStrength = Number(trafficStrength.value) / 100;
    if (!onMap.traffic.length) return;
    sendTrafficLayers();
    sendLayers();
  });
  trafficStrength.addEventListener('change', saveChoices);
  const redrawTraffic = () => {
    drawTrafficLegend();
    saveChoices();
    if (!onMap.traffic.length) return;
    sendTrafficLayers();
    sendLayers();
  };
  trafficLook.addEventListener('change', () => {
    choices.trafficLook = trafficLook.value;
    redrawTraffic();
  });
  trafficColours.addEventListener('click', (event) => {
    const colour = event.target.closest?.('button')?.dataset.colour;
    if (!colour) return;
    choices.trafficColour = colour;
    redrawTraffic();
  });

  async function trafficTile({ z, x, y }) {
    if (!trafficReader) return new ArrayBuffer(0);
    const tile = await trafficReader.getZxy(z, x, y);
    return tile?.data ?? new ArrayBuffer(0);
  }

  // Rain: JMA's pictures, one set every five minutes.
  let frames = [];
  let latest = -1;
  let index = -1;
  let following = true;
  /** The frame on the map. */
  let shown = null;
  let rainTimer = null;
  let refreshes = 0;
  const parents = new Map();

  async function rainFile(frame, z, x, y) {
    const answer = await fetchLayer({ url: rainTileUrl(urls.rain, frame, z, x, y) });
    if (answer.status === 404) return null;
    if (answer.status !== 200) throw new Error(`Rain tile request failed: ${answer.status}`);
    return answer.data;
  }

  function rainParent(frame, z, x, y) {
    const key = rainTileUrl(urls.rain, frame, z, x, y);
    let pending = parents.get(key);
    if (!pending) {
      pending = rainFile(frame, z, x, y).finally(() => setTimeout(() => parents.delete(key), 5000));
      parents.set(key, pending);
    }
    return pending;
  }

  /** One frame's picture for tile z/x/y as a PNG, or null where there is none. */
  async function rainPicture(frame, z, x, y) {
    // JMA publishes even zoom levels only, and a blank picture (200, not 404)
    // for odd ones, so those are cut out of their parent.
    if (z % 2 === 0) return rainFile(frame, z, x, y);
    if (z <= RAIN_MIN_ZOOM) return null;
    const parent = parentTile(z, x, y);
    const file = await rainParent(frame, parent.z, parent.x, parent.y);
    if (!file) return null;
    const half = TILE / 2;
    const bitmap = await createImageBitmap(new Blob([file], { type: 'image/png' }), parent.left * half, parent.top * half, half, half, {
      resizeWidth: TILE,
      resizeHeight: TILE,
      resizeQuality: 'pixelated',
    });
    const canvas = new OffscreenCanvas(TILE, TILE);
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    bitmap.close?.();
    return (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
  }

  async function rainTile(address) {
    let frame = address;
    for (;;) {
      const picture = await rainPicture(frame, address.z, address.x, address.y);
      // The map does not cancel a tile's earlier request when the frame
      // changes, and keeps whichever answer comes last. Answer with the frame
      // shown now, so a slow earlier frame cannot paint over it.
      if (!shown || (shown.basetime === frame.basetime && shown.validtime === frame.validtime)) return picture ?? BLANK_PNG;
      frame = shown;
    }
  }

  function showFrame() {
    const frame = frames[index];
    if (!frame) return;
    rainSlider.max = String(frames.length - 1);
    rainSlider.value = String(index);
    rainSlider.disabled = frames.length < 2;
    rainLatest.disabled = index === latest;
    rainLabel.textContent = `${clock.format(frame.time)} · ${describeFrame(frame, frames[latest].time)}`;
    rainLabel.classList.toggle('forecast', frame.forecast);
    if (shown && shown.basetime === frame.basetime && shown.validtime === frame.validtime && onMap.rain.length) return;
    shown = frame;
    sendSource(SOURCES.rain, {
      type: 'raster',
      tiles: [rainTileTemplateFor(frame)],
      tileSize: TILE,
      minzoom: RAIN_MIN_ZOOM,
      maxzoom: RAIN_MAX_ZOOM,
      bounds: RAIN_BOUNDS,
      attribution: RAIN_ATTRIBUTION,
    });
    if (!onMap.rain.length) {
      onMap.rain = [
        {
          id: RAIN_LAYER,
          type: 'raster',
          source: SOURCES.rain,
          paint: { 'raster-opacity': RAIN_OPACITY, 'raster-resampling': 'nearest', 'raster-fade-duration': 0 },
        },
      ];
      sendLayers();
    }
  }

  async function readList(url) {
    const answer = await fetchLayer({ url, fresh: true });
    if (answer.status !== 200) throw new Error(`Rain times request failed: ${answer.status}`);
    return JSON.parse(new TextDecoder().decode(answer.data));
  }

  async function refreshRain() {
    if (document.hidden || !choices.rain) return;
    const run = ++refreshes;
    const lists = rainTimesUrls(urls.rain);
    try {
      const past = await readList(lists.past);
      const forecast = await readList(lists.forecast).catch(() => []);
      const next = rainFrames(past, forecast);
      if (next.latest < 0) throw new Error('JMA listed no rain pictures');
      if (!choices.rain || run !== refreshes) return;
      const shownTime = frames[index]?.time;
      frames = next.frames;
      latest = next.latest;
      const same = frames.findIndex((f) => f.time === shownTime);
      if (following || same < 0) {
        index = latest;
        following = true;
      } else {
        index = same;
      }
      rain.problem.hidden = true;
      showFrame();
    } catch (error) {
      console.error('Route planner: could not load the rain radar', error);
      if (!choices.rain || run !== refreshes) return;
      if (frames.length === 0) rainLabel.textContent = '';
      rain.problem.textContent = 'The rain radar could not be loaded. Switch it off and on to try again.';
      rain.problem.hidden = false;
    }
  }

  rainSlider.addEventListener('input', () => {
    index = Math.min(Math.max(Number(rainSlider.value), 0), frames.length - 1);
    following = index === latest;
    showFrame();
  });
  rainLatest.addEventListener('click', () => {
    index = latest;
    following = true;
    showFrame();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && choices.rain) refreshRain();
  });
  // Back from the page that asks for tenki.jp: read the reports now.
  const recheckReports = () => {
    if (!document.hidden && reportsShown() && !reportsAllow.hidden) readReports();
  };
  document.addEventListener('visibilitychange', recheckReports);
  addEventListener('focus', recheckReports);

  // Wind: Open-Meteo's forecast at points on a grid, read through the
  // background script and kept an hour (see viewer/wind.js).
  const windForecast = createWindForecast({
    base: urls.wind,
    fetchJson: async (url) => {
      const answer = await fetchLayer({ url });
      let json = null;
      try {
        json = JSON.parse(new TextDecoder().decode(answer.data));
      } catch {
        json = null;
      }
      return { status: answer.status, json };
    },
  });
  /** The hour shown, or null to follow the hour now. */
  let windChosen = null;
  /** The grid of points the wind is shown for. */
  let windShown = null;
  /** Where Strava's map is, from the page, for the flowing wind: null while it moves. */
  let camera = null;
  /** The flowing wind over the map, and what it was last drawn for. */
  let flow = null;
  let flowDrawn = '';
  let windTimer = null;
  let windSettle = null;
  /** A retry after Open-Meteo said too many were asked for just now. */
  let windRetry = null;
  const windTime = () => windChosen ?? sliderTime(Date.now(), 0);

  function showWindLabel() {
    const time = windTime();
    const now = Date.now();
    windSlider.value = String(Math.round((time - sliderTime(now, 0)) / 3600000));
    windNow.disabled = windChosen === null;
    windLabel.textContent = `${windWhen.format(time)} · ${describeAhead(time, now)}`;
  }

  function drawWind() {
    if (!choices.wind || !windShown) return;
    const time = windTime();
    sendSource(SOURCES.wind, { type: 'geojson', data: windArrowFeatures(windShown, windForecast.series, time), attribution: WIND_ATTRIBUTION });
    if (!onMap.wind.length) {
      onMap.wind = [windHitLayer(WIND_LAYER, SOURCES.wind)];
      sendLayers();
    }
    drawFlow();
  }

  /** The flowing wind, drawn again only when the view, the hour or what is known has changed. */
  function drawFlow() {
    if (!choices.wind || !windShown || !camera) return;
    const container = document.querySelector('[data-route-planner-map]');
    // A tilted map is not drawn for: the streaks would not sit on it.
    if (!container || camera.pitch > 1) {
      flow?.hide();
      flowDrawn = '';
      return;
    }
    const time = windTime();
    const { dataStep } = windShown;
    const key = JSON.stringify([camera, time, dataStep, windForecast.revision]);
    if (key === flowDrawn && flow) return;
    flowDrawn = key;
    // Over the map's picture, under anything after it in the same container.
    const holder = container.querySelector('.maplibregl-canvas-container') ?? container;
    const picture = holder.querySelector('canvas');
    if (flow && !flow.isIn(holder)) {
      flow.remove();
      flow = null;
    }
    flow ??= createWindFlow(holder, { before: picture?.parentNode === holder ? picture.nextSibling : container.querySelector('.maplibregl-control-container') });
    // The same view keeps the streaks going where they are: only the hour or the forecast changed.
    flow.draw({ ...cameraView(camera), key: JSON.stringify(camera) }, (lat, lon) => windAtSpot(windForecast.series, lat, lon, time, dataStep));
  }

  async function loadWind() {
    if (!choices.wind || !viewBounds) return;
    const grid = windGrid(viewBounds, zoom ?? 5);
    windShown = grid;
    showHints();
    drawWind();
    if (!grid.cells.length || windForecast.has(grid.cells)) return;
    try {
      await windForecast.load(grid.cells);
      wind.problem.hidden = true;
    } catch (error) {
      console.error('Route planner: could not load the wind forecast', error);
      if (!choices.wind) return;
      wind.problem.textContent = error?.limit
        ? "Open-Meteo's free allowance for today is used up. The wind comes back after 9:00 Japan time."
        : error?.busy
          ? 'Open-Meteo has had too many questions in the last minute. The wind is asked for again shortly.'
          : 'The wind forecast could not be loaded. It is tried again when the map moves.';
      wind.problem.hidden = false;
      if (error?.busy) {
        clearTimeout(windRetry);
        windRetry = setTimeout(loadWind, 61000);
      }
    }
    if (windShown === grid) drawWind();
  }

  async function startWind() {
    showWindLabel();
    await loadWind();
  }

  windSlider.addEventListener('input', () => {
    const hours = Math.min(Math.max(Number(windSlider.value), 0), WIND_SLIDER_HOURS);
    windChosen = hours === 0 ? null : sliderTime(Date.now(), hours);
    showWindLabel();
    drawWind();
  });
  windNow.addEventListener('click', () => {
    windChosen = null;
    showWindLabel();
    drawWind();
  });

  // Shops: one file for all of Japan, downloaded once a visit.
  let shopsLoading = null;
  async function startShops() {
    shopsLoading ??= (async () => {
      const answer = await fetchLayer({ url: urls.shops });
      if (answer.status !== 200) throw new Error(`Shops data request failed: ${answer.status}`);
      return readShops(JSON.parse(new TextDecoder().decode(answer.data)));
    })();
    let data;
    try {
      data = await shopsLoading;
    } catch (error) {
      shopsLoading = null;
      throw error;
    }
    for (const badge of shopBadges()) {
      const { image, ratio } = drawBadge(badge);
      sendImage(iconName(badge.icon), { width: image.width, height: image.height, data: image.data, pixelRatio: ratio });
    }
    if (!sent.sources.has(SOURCES.shops)) {
      sendSource(SOURCES.shops, { type: 'geojson', data: { type: 'FeatureCollection', features: data.features }, attribution: SHOPS_ATTRIBUTION });
    }
    const date = shopsDataDate(data.osm ?? data.generated);
    shopsDate.textContent = date ? `OpenStreetMap data from ${date}.` : 'From OpenStreetMap.';
    onMap.shops = [shopsLayer(SHOPS_LAYER, SOURCES.shops)];
    sendLayers();
  }

  // Blossom: two files for all of Japan, downloaded once a visit.
  let seasonsLoading = null;
  let seasonData = null;
  /** The day a layer shows, as a time. An emptied date box means today. */
  const seasonTime = (id) => parseDay(seasonParts[id].day.value) ?? parseDay(todayInJapan());

  function sendSeasons(id) {
    if (!seasonData) return;
    const { layer, counts, today } = seasonParts[id];
    const time = seasonTime(id);
    const { collection, best } = seasonFeatures(seasonData.spots, time, layer.kinds);
    for (const kind of layer.kinds) counts[kind].textContent = bestCount(best[kind], layer);
    today.disabled = formatDay(time) === todayInJapan();
    sendSource(SOURCES[id], { type: 'geojson', data: collection, attribution: SEASONS_ATTRIBUTION });
  }

  async function startSeasons(id) {
    seasonsLoading ??= (async () => {
      const read = async (url, what) => {
        const answer = await fetchLayer({ url });
        if (answer.status !== 200) throw new Error(`Seasons ${what} request failed: ${answer.status}`);
        return JSON.parse(new TextDecoder().decode(answer.data));
      };
      const [spotsFile, datesFile] = await Promise.all([read(urls.seasonsSpots, 'spots'), read(urls.seasonsDates, 'dates')]);
      return readSeasonData(spotsFile, datesFile);
    })();
    try {
      seasonData = await seasonsLoading;
    } catch (error) {
      seasonsLoading = null;
      throw error;
    }
    const date = shopsDataDate(seasonData.osm);
    seasonParts[id].note.textContent = date ? `Trees from OpenStreetMap, ${date}.` : 'Trees from OpenStreetMap.';
    if (!sent.sources.has(SOURCES[id])) sendSeasons(id);
    onMap[id] = [seasonsLayer(SOURCES[id], SOURCES[id])];
    sendLayers();
  }

  for (const [id, part] of Object.entries(seasonParts)) {
    part.day.addEventListener('change', () => sendSeasons(id));
    part.today.addEventListener('click', () => {
      part.day.value = todayInJapan();
      sendSeasons(id);
    });
  }
  // A page left open past midnight in Japan moves on with the day, if it was showing today.
  setInterval(() => {
    const now = todayInJapan();
    for (const [id, part] of Object.entries(seasonParts)) {
      if (now === part.today0) continue;
      if (part.day.value === part.today0) part.day.value = now;
      part.today0 = now;
      sendSeasons(id);
    }
  }, 60000);

  // Autumn colours: what the places report today. The pages are tenki.jp's, read
  // for the prefecture in the middle of the map, a page a second, through the
  // background script (no cookies, and no word of Strava), and kept in the
  // extension's storage on this computer. See lib/autumn-reports.js.
  const reports = createAutumnReports({
    fetchText: async (url) => {
      const answer = await fetchLayer({ url });
      if (answer.status !== 200) throw Object.assign(new Error(`${answer.status} for ${url}`), { status: answer.status });
      return new TextDecoder().decode(answer.data);
    },
    store: {
      get: async () => (await ext.storage.local.get(REPORTS_STORE_KEY))[REPORTS_STORE_KEY],
      set: (value) => ext.storage.local.set({ [REPORTS_STORE_KEY]: value }),
    },
    urls: { reports: urls.reports, geocoder: urls.geocoder, reverseGeocoder: urls.reverseGeocoder },
  });
  /** The middle of the map, to a tenth of a degree. */
  let centre = null;
  /** What has been read this visit, by prefecture. */
  const reportsRead = new Map();
  /** Counts up with every change of mind, so a reading under way knows to stop. */
  let reportsTurn = 0;
  let reportsTimer = null;
  const reportsShown = () => choices.autumn;
  const reportSpots = () => [...reportsRead.values()].flatMap((state) => state.spots.map((spot) => ({ ...spot, state })));

  function sayReports(text, problem = false) {
    reportsNote.textContent = text;
    reportsNote.hidden = !text;
    reportsNote.classList.toggle('problem', problem);
  }

  function drawReports() {
    for (const leaf of reportLeaves()) {
      if (sent.images.has(leaf.name)) continue;
      const { image, ratio } = drawMapleLeaf(leaf.color);
      sendImage(leaf.name, { width: image.width, height: image.height, data: image.data, pixelRatio: ratio });
    }
    sendSource(REPORTS_LAYER, { type: 'geojson', data: reportFeatures(reportSpots()), attribution: REPORTS_ATTRIBUTION });
    if (!onMap.autumn.length) {
      onMap.autumn = reportsLayers(REPORTS_LAYER, REPORTS_LAYER);
      sendLayers();
    }
  }

  /** Whether the browser lets the extension read tenki.jp. */
  async function reportsAllowed() {
    try {
      const reply = await ext.runtime.sendMessage({ type: 'reports-allowed' });
      return reply?.ok === true && reply.value === true;
    } catch {
      return false;
    }
  }

  async function readReports() {
    const mine = ++reportsTurn;
    if (!reportsShown()) return;
    const allowed = await reportsAllowed();
    if (mine !== reportsTurn || !reportsShown()) return;
    reportsAllow.hidden = allowed;
    if (!allowed) {
      sayReports('');
      return;
    }
    if (zoom === null || !centre) return;
    if (zoom < REPORTS_MIN_ZOOM) {
      sayReports(reportsRead.size ? '' : 'Zoom in to read the reports for the prefecture in the middle of the map.');
      return;
    }
    const current = () => mine === reportsTurn && reportsShown();
    try {
      const state = await reports.load(centre, {
        cancelled: () => !current(),
        onUpdate: (update) => {
          if (!reportsShown()) return;
          reportsRead.set(update.code, update);
          drawReports();
          if (mine === reportsTurn) sayReports(describeReading(update));
        },
      });
      if (!current()) return;
      if (!state) {
        sayReports(reportsRead.size ? '' : 'No reports for this part of the map.');
        return;
      }
      reportsRead.set(state.code, state);
      drawReports();
      sayReports(describeReading(state));
    } catch (error) {
      if (!current()) return;
      console.error('Route planner: could not read the autumn colour reports', error);
      sayReports('tenki.jp could not be read. It is tried again when the map moves.', true);
    }
  }

  /** The autumn layer switched on or off. */
  function applyReports() {
    if (!reportsShown()) {
      reportsTurn += 1;
      clearTimeout(reportsTimer);
      sayReports('');
      reportsAllow.hidden = true;
      return;
    }
    if (reportsRead.size) drawReports();
    readReports();
  }

  // ------------------------------------------------------------ switching

  const starters = {
    traffic: startTraffic,
    rain: refreshRain,
    wind: startWind,
    shops: startShops,
    ...Object.fromEntries(SEASON_LAYERS.map((layer) => [layer.id, () => startSeasons(layer.id)])),
    autumn: async () => {},
  };

  async function apply(key) {
    const on = choices[key];
    const section = sections[key];
    section.toggle.checked = on;
    section.detail.hidden = !on;
    section.problem.hidden = true;
    setOpen(choices.open);
    if (key === 'autumn') applyReports();
    if (!on) {
      onMap[key] = [];
      sendLayers();
      if (key === 'wind') {
        clearInterval(windTimer);
        windTimer = null;
        windShown = null;
        flow?.remove();
        flowDrawn = '';
        showHints();
      }
      if (key === 'rain') {
        clearInterval(rainTimer);
        rainTimer = null;
        refreshes++;
        frames = [];
        shown = null;
        rainLabel.textContent = '';
      }
      return;
    }
    try {
      await starters[key]();
      if (key === 'rain') {
        clearInterval(rainTimer);
        rainTimer = setInterval(refreshRain, RAIN_REFRESH_MS);
      }
      if (key === 'wind') {
        clearInterval(windTimer);
        windTimer = setInterval(() => {
          if (document.hidden || !choices.wind) return;
          // A chosen hour that has gone by gives way to now.
          if (windChosen !== null && windChosen < sliderTime(Date.now(), 0)) windChosen = null;
          showWindLabel();
          loadWind();
        }, WIND_REFRESH_MS);
      }
    } catch (error) {
      console.error(`Route planner: could not load the ${key} layer`, error);
      if (!choices[key]) return;
      section.problem.textContent = 'Could not be loaded. Check the connection, then switch it off and on.';
      section.problem.hidden = false;
    }
    if (!choices[key]) {
      onMap[key] = [];
      sendLayers();
    }
  }

  for (const [key, section] of Object.entries(sections)) {
    section.toggle.addEventListener('change', () => {
      choices[key] = section.toggle.checked;
      saveChoices();
      apply(key);
    });
  }

  // ---------------------------------------------------- what is under the mouse

  function showTip({ x, y, feature }) {
    tip.replaceChildren();
    if (!feature) {
      tip.hidden = true;
      return;
    }
    if (SEASON_LAYER_IDS.has(feature.layer)) {
      const entry = seasonData?.spots[feature.properties?.index];
      if (!entry || !seasonSpotShown(feature.properties, zoom ?? 0)) {
        tip.hidden = true;
        return;
      }
      const time = seasonTime(SEASON_LAYER_IDS.get(feature.layer).id);
      const spot = describeSpot(entry.spot, seasonData.dates.kinds[entry.spot.kind], time);
      tip.append(element('strong', null, spot.title));
      if (spot.kind) tip.append(element('span', null, spot.kind));
      tip.append(element('div', null, `${spot.stageLabel} on ${aboutDay(time)}`));
      for (const line of spot.lines) tip.append(element('div', null, line));
    } else if (feature.layer === REPORTS_LAYER) {
      const spot = reportSpots().find((one) => one.id === feature.properties?.id);
      if (!spot) {
        tip.hidden = true;
        return;
      }
      const report = describeReport(spot, { issued: spot.state.issued, read: spot.state.read, site: spot.state.site });
      tip.append(element('strong', null, report.title));
      if (report.city) tip.append(element('span', null, report.city));
      tip.append(element('div', null, `${report.status} (${report.word})`));
      tip.append(element('div', null, `${report.when} by the place itself, on tenki.jp`));
      if (report.usual) tip.append(element('div', null, report.usual));
    } else if (feature.layer === WIND_LAYER) {
      const { speed, from, gust } = feature.properties ?? {};
      if (!Number.isFinite(speed) || !Number.isFinite(from)) {
        tip.hidden = true;
        return;
      }
      tip.append(element('strong', null, `Wind, ${windWhen.format(windTime())}`));
      tip.append(element('div', null, describeWind({ speed, from, gust: Number.isFinite(gust) ? gust : null })));
    } else if (feature.layer === SHOPS_LAYER) {
      const shop = describeShop(feature.properties);
      tip.append(element('strong', null, shop.title));
      if (shop.kind) tip.append(element('span', null, shop.kind));
      if (shop.hours) tip.append(element('div', null, shop.hours));
    } else {
      const road = describeRoad(feature.properties);
      tip.append(element('strong', null, road.name ?? road.type ?? 'Road'));
      if (road.name && road.type) tip.append(element('span', null, road.type));
      let line;
      if (road.motorway) line = 'Expressway: no bicycles';
      else if (road.vehicles !== null) line = `${number(road.vehicles)} vehicles a day`;
      else line = 'Vehicles a day: not counted';
      tip.append(element('div', null, line));
      if (road.vehicles !== null && road.largeVehicles !== null) {
        tip.append(element('div', null, `Trucks and buses ${Math.round((road.largeVehicles / road.vehicles) * 100)}%`));
      }
    }
    tip.hidden = false;
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    tip.style.left = `${Math.min(x + 14, innerWidth - width - 4)}px`;
    tip.style.top = `${Math.min(y + 14, innerHeight - height - 4)}px`;
  }

  // ------------------------------------------------- Street View for an Alt-clicked spot

  function closeSpot() {
    spotBox.hidden = true;
    spotBox.replaceChildren();
  }

  function showSpot({ x, y, lat, lng, zoom: at }) {
    const links = [
      ['Street View here', streetViewUrl({ lat, lon: lng })],
      ['Google Maps here', googleMapsUrl({ lat, lon: lng, zoom: googleZoom(at) })],
    ].filter(([, url]) => url);
    if (!links.length) return;
    spotBox.replaceChildren();
    for (const [label, url] of links) {
      const link = element('a', null, label);
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.addEventListener('click', () => setTimeout(closeSpot, 0));
      spotBox.append(link);
    }
    spotBox.append(element('small', null, 'Opens Google Maps in a new tab.'));
    spotBox.hidden = false;
    tip.hidden = true;
    spotBox.style.left = `${Math.min(x + 8, innerWidth - spotBox.offsetWidth - 4)}px`;
    spotBox.style.top = `${Math.min(y + 8, innerHeight - spotBox.offsetHeight - 4)}px`;
  }

  // Any other click, Escape or a move of the map closes it.
  document.addEventListener('pointerdown', (event) => {
    if (!spotBox.hidden && !event.composedPath().includes(spotBox)) closeSpot();
  }, true);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeSpot();
  });

  // ------------------------------------------------------ messages from the page

  window.addEventListener('message', async (event) => {
    const message = event.data;
    if (event.source !== window || !message || message[TAG] !== 'to-extension') return;
    switch (message.op) {
      case 'map': {
        const was = mapPresent;
        mapPresent = Boolean(message.present);
        if (mapPresent && !was) {
          resendAll();
          // The layers left on last time, once there is a map to put them on.
          if (!savedStarted) {
            savedStarted = true;
            for (const key of Object.keys(sections)) if (choices[key]) apply(key);
          }
        }
        if (!mapPresent) {
          // The map has gone, and no camera follows: the streaks stop and go with it.
          flow?.remove();
          flow = null;
          camera = null;
          flowDrawn = '';
        }
        showOrHide();
        break;
      }
      case 'moving':
        camera = null;
        flowDrawn = '';
        flow?.hide();
        break;
      case 'camera': {
        const { lng, lat, zoom: z, bearing, pitch, width, height } = message;
        camera = [lng, lat, z, bearing, pitch, width, height].every(Number.isFinite) && width > 0 && height > 0 ? { lng, lat, zoom: z, bearing, pitch, width, height } : null;
        drawFlow();
        break;
      }
      case 'spot':
        if ([message.lat, message.lng, message.x, message.y].every(Number.isFinite)) showSpot(message);
        break;
      case 'view': {
        const next = typeof message.zoom === 'number' ? message.zoom : null;
        // The message also comes when the map pans; the links stay for that.
        if (next !== zoom) closeSpot();
        const nextCentre = Number.isFinite(message.lng) && Number.isFinite(message.lat) ? { lon: message.lng, lat: message.lat } : null;
        // The autumn reports care about the zoom and the middle, to a tenth of a degree, and nothing else.
        const reportsMoved = next !== zoom || nextCentre?.lon !== centre?.lon || nextCentre?.lat !== centre?.lat;
        zoom = next;
        centre = nextCentre;
        viewBounds = Array.isArray(message.bounds) && message.bounds.length === 4 && message.bounds.every(Number.isFinite) ? message.bounds : null;
        showHints();
        if (choices.wind) {
          clearTimeout(windSettle);
          windSettle = setTimeout(loadWind, WIND_SETTLE_MS);
        }
        if (reportsShown() && reportsMoved) {
          clearTimeout(reportsTimer);
          reportsTimer = setTimeout(readReports, REPORTS_SETTLE_MS);
        }
        break;
      }
      case 'hover':
        {
          // The top one that is really drawn: seasons spots out of season are see-through when zoomed out.
          const list = Array.isArray(message.features) ? message.features : [];
          const feature =
            list.find((f) => f && typeof f === 'object' && (!SEASON_LAYER_IDS.has(f.layer) || (seasonData?.spots[f.properties?.index] && seasonSpotShown(f.properties, zoom ?? 0)))) ?? null;
          showTip({ x: Number(message.x) || 0, y: Number(message.y) || 0, feature });
        }
        break;
      case 'tile': {
        const id = message.id;
        const address = parseLayerAddress(message.url);
        try {
          if (!address) throw new Error('Not a layer tile address');
          const data = address.kind === 'traffic' ? await trafficTile(address) : await rainTile(address);
          toPage({ op: 'tile', id, data });
        } catch (error) {
          toPage({ op: 'tile', id, error: String(error?.message ?? error) });
        }
        break;
      }
      default:
    }
  });

  let savedStarted = false;
  // The page's script may have started first, or not yet.
  toPage({ op: 'hello' });
  for (const key of Object.keys(sections)) sections[key].toggle.checked = choices[key];
  reportsNote.hidden = true;
  setOpen(choices.open);
}
