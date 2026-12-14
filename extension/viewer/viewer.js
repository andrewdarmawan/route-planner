// The GPX viewer page: a map, the route, its totals and an elevation profile.
//
// It runs as an extension page. It also works as a plain web page (without
// saved routes), which is how the tests exercise it in other browsers.

import * as maplibregl from '../vendor/maplibre/maplibre-gl.mjs';

import {
  ext,
  findDownload,
  getAutoOpen,
  hasStorage,
  listRecent,
  loadRoute,
  MAX_GPX_BYTES,
  requestDescribeRoute,
  requestSaveRoute,
  setAutoOpen,
} from '../lib/store.js';
import { AUTO_OPEN_PERMISSIONS, OSM_PERMISSIONS, hasPermissions, removePermissions, requestPermissions } from '../lib/permissions.js';
import { OSM_ATTRIBUTION } from './credits.js';
import { GpxError, analyse, decodeGpxBytes, gradientAt, markerIntervalKm, nearestOnRoute, parseGpx } from './gpx.js';
import { initOverlays } from './overlays.js';
import { ElevationProfile } from './profile.js';

const $ = (id) => document.getElementById(id);

const GSI_ATTRIBUTION =
  '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">地理院タイル</a>';
// GSI's aerial photo tiles of zoom 9 to 13 are made from satellite images,
// and GSI asks for their sources to be named as well.
const GSI_PHOTO_WIDE_ATTRIBUTION = `${GSI_ATTRIBUTION}（データソース：Landsat8画像（GSI,TSIC,GEO Grid/AIST）, Landsat8画像（courtesy of the U.S. Geological Survey）, 海底地形（GEBCO））`;

const GSI_TILES = 'https://cyberjapandata.gsi.go.jp/xyz';

// Tile sources. `minzoom` and `maxzoom` here are tile zoom levels.
//
// GSI's tiles of zoom 8 and below are built from other organisations' data
// and each needs a long credit of its own, so the GSI sources start at zoom 9
// and OpenStreetMap is drawn when the map is zoomed further out than that.
const SOURCES = {
  'gsi-pale': { tiles: [`${GSI_TILES}/pale/{z}/{x}/{y}.png`], minzoom: 9, maxzoom: 18, attribution: GSI_ATTRIBUTION },
  'gsi-std': { tiles: [`${GSI_TILES}/std/{z}/{x}/{y}.png`], minzoom: 9, maxzoom: 18, attribution: GSI_ATTRIBUTION },
  'gsi-photo-wide': {
    tiles: [`${GSI_TILES}/seamlessphoto/{z}/{x}/{y}.jpg`],
    minzoom: 9,
    maxzoom: 13,
    attribution: GSI_PHOTO_WIDE_ATTRIBUTION,
  },
  'gsi-photo': {
    tiles: [`${GSI_TILES}/seamlessphoto/{z}/{x}/{y}.jpg`],
    minzoom: 14,
    maxzoom: 18,
    attribution: GSI_ATTRIBUTION,
  },
  osm: {
    tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
    minzoom: 0,
    maxzoom: 19,
    attribution: OSM_ATTRIBUTION,
  },
};

// A base map is one or more layers, each drawn over a range of map zoom.
// The map shows the credit of whichever sources are in use at the current
// zoom, so this is also what makes the credit follow the zoom.
//
// These are map zoom levels, and the map draws 256 px tiles one level
// deeper than its own zoom: tile zoom 9 starts at map zoom 8.
const GSI_FROM = 8;
const GSI_PHOTO_DETAIL_FROM = 13;
const zoomedOut = { source: 'osm', maxzoom: GSI_FROM };

const BASEMAPS = [
  { id: 'gsi-pale', label: 'GSI pale', layers: [zoomedOut, { source: 'gsi-pale', minzoom: GSI_FROM }] },
  { id: 'gsi-std', label: 'GSI standard', layers: [zoomedOut, { source: 'gsi-std', minzoom: GSI_FROM }] },
  {
    id: 'gsi-photo',
    label: 'GSI aerial photo',
    layers: [
      zoomedOut,
      { source: 'gsi-photo-wide', minzoom: GSI_FROM, maxzoom: GSI_PHOTO_DETAIL_FROM },
      { source: 'gsi-photo', minzoom: GSI_PHOTO_DETAIL_FROM },
    ],
  },
  { id: 'osm', label: 'OpenStreetMap', layers: [{ source: 'osm' }] },
];

const baseLayerIds = (basemap) => basemap.layers.map((_, i) => `base-${basemap.id}-${i}`);

// GSI tiles only have detail inside Japan.
const inJapan = ({ minLat, maxLat, minLon, maxLon }) =>
  minLat > 20 && maxLat < 46.5 && minLon > 122 && maxLon < 154.5;

const state = {
  map: null,
  mapReady: null,
  markers: [],
  cursorMarker: null,
  points: null,
  stats: null,
  profile: null,
  download: null,
  basemapChosen: false,
  /** The map's layers beyond the route, once they are set up. */
  overlays: null,
};

// ---------------------------------------------------------------- formatting

const number = (value, digits = 0) =>
  value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

const formatKm = (metres) => number(metres / 1000, metres < 100000 ? 1 : 0);

function formatDuration(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return h > 0 ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`;
}

// ------------------------------------------------------------------- the map

function buildStyle(visibleId) {
  const sources = {};
  for (const [id, source] of Object.entries(SOURCES)) {
    sources[id] = { type: 'raster', tileSize: 256, ...source };
  }
  const layers = [{ id: 'background', type: 'background', paint: { 'background-color': '#dde1e5' } }];
  for (const basemap of BASEMAPS) {
    const ids = baseLayerIds(basemap);
    basemap.layers.forEach(({ source, minzoom, maxzoom }, i) => {
      const layer = {
        id: ids[i],
        type: 'raster',
        source,
        layout: { visibility: basemap.id === visibleId ? 'visible' : 'none' },
      };
      if (minzoom !== undefined) layer.minzoom = minzoom;
      if (maxzoom !== undefined) layer.maxzoom = maxzoom;
      layers.push(layer);
    });
  }
  return { version: 8, sources, layers };
}

function arrowImage() {
  const size = 28;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(10, 7);
  ctx.lineTo(18, 14);
  ctx.lineTo(10, 21);
  ctx.stroke();
  return ctx.getImageData(0, 0, size, size);
}

function initMap(basemapId) {
  maplibregl.setWorkerUrl(new URL('../vendor/maplibre/maplibre-gl-worker.mjs', import.meta.url).href);

  const map = new maplibregl.Map({
    container: 'map',
    style: buildStyle(basemapId),
    center: [138.5, 36.2],
    zoom: 5,
    maxZoom: 19,
    dragRotate: false,
    pitchWithRotate: false,
    attributionControl: { compact: false },
  });
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');

  state.map = map;
  state.mapReady = new Promise((resolve) => {
    map.on('load', () => {
      map.addImage('route-arrow', arrowImage(), { pixelRatio: 2 });
      map.addSource('route', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      const line = { 'line-cap': 'round', 'line-join': 'round' };
      map.addLayer({
        id: 'route-casing',
        type: 'line',
        source: 'route',
        layout: line,
        paint: { 'line-color': '#ffffff', 'line-width': 8, 'line-opacity': 0.95 },
      });
      map.addLayer({
        id: 'route-line',
        type: 'line',
        source: 'route',
        layout: line,
        paint: { 'line-color': '#1c6fd4', 'line-width': 5 },
      });
      map.addLayer({
        id: 'route-arrows',
        type: 'symbol',
        source: 'route',
        minzoom: 9,
        layout: {
          'symbol-placement': 'line',
          'symbol-spacing': 110,
          'icon-image': 'route-arrow',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });
      document.body.dataset.map = 'ready';
      resolve(map);
    });
  });

  let pending = null;
  map.on('mousemove', (e) => {
    pending = e;
    requestAnimationFrame(() => {
      if (!pending) return;
      const event = pending;
      pending = null;
      hoverFromMap(event);
    });
  });
  map.on('mouseout', () => setCursor(null));
}

function setBasemap(id) {
  const chosen = BASEMAPS.find((b) => b.id === id) ?? BASEMAPS[0];
  $('basemap').value = chosen.id;
  // The style has to finish loading before its layers can be changed.
  state.mapReady?.then((map) => {
    for (const basemap of BASEMAPS) {
      const visibility = basemap.id === chosen.id ? 'visible' : 'none';
      for (const id of baseLayerIds(basemap)) map.setLayoutProperty(id, 'visibility', visibility);
    }
  });
}

function savedBasemap() {
  try {
    return localStorage.getItem('basemap');
  } catch {
    return null;
  }
}

function addMarker(className, point, text) {
  const el = document.createElement('div');
  el.className = className;
  if (text) el.textContent = text;
  const marker = new maplibregl.Marker({ element: el }).setLngLat([point.lon, point.lat]).addTo(state.map);
  state.markers.push(marker);
  return marker;
}

/** Position along the route at `d` metres, interpolated between points. */
function positionAt(points, d) {
  let i = 1;
  while (i < points.length - 1 && points[i].d < d) i++;
  const a = points[i - 1];
  const b = points[i];
  const t = b.d > a.d ? (d - a.d) / (b.d - a.d) : 0;
  return { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
}

async function drawRoute(gpx, points, stats) {
  const map = await state.mapReady;

  for (const m of state.markers) m.remove();
  state.markers = [];

  map.getSource('route').setData({
    type: 'Feature',
    properties: {},
    geometry: {
      type: 'MultiLineString',
      coordinates: gpx.lines.map((line) => line.map((p) => [p.lon, p.lat])),
    },
  });

  const stepKm = markerIntervalKm(stats.distance);
  for (let km = stepKm; km * 1000 < stats.distance - stepKm * 300; km += stepKm) {
    addMarker('marker-km', positionAt(points, km * 1000), `${km}`);
  }
  for (const w of gpx.waypoints) {
    const marker = addMarker('marker-waypoint', w);
    if (w.name) {
      marker.getElement().title = w.name;
      marker.setPopup(new maplibregl.Popup({ offset: 12, closeButton: false }).setText(w.name));
    }
  }
  addMarker('marker-end', points[points.length - 1]).getElement().title = 'Finish';
  addMarker('marker-start', points[0]).getElement().title = 'Start';

  if (!state.cursorMarker) {
    const el = document.createElement('div');
    el.className = 'marker-cursor';
    state.cursorMarker = new maplibregl.Marker({ element: el });
  }

  if (!state.basemapChosen) {
    setBasemap(savedBasemap() ?? (inJapan(stats.bounds) ? 'gsi-pale' : 'osm'));
  }

  const { minLat, minLon, maxLat, maxLon } = stats.bounds;
  const summary = $('summary').getBoundingClientRect();
  const panel = $('profile-panel');
  map.fitBounds(
    [
      [minLon, minLat],
      [maxLon, maxLat],
    ],
    {
      padding: {
        top: Math.min(summary.bottom + 28, window.innerHeight / 3),
        bottom: panel.hidden ? 60 : Math.min(panel.offsetHeight + 64, window.innerHeight / 3),
        left: 48,
        right: 48,
      },
      maxZoom: 16,
      animate: false,
    },
  );
}

// -------------------------------------------------------------- the cursor

function setCursor(index) {
  const { points, profile } = state;
  if (!points) return;
  profile?.setCursor(index);
  const readout = $('profile-readout');
  if (index === null) {
    state.cursorMarker?.remove();
    readout.textContent = state.stats?.hasElevation
      ? 'Move over the profile or the route to read distance, height and gradient.'
      : '';
    return;
  }
  const p = points[index];
  if (state.map) state.cursorMarker?.setLngLat([p.lon, p.lat]).addTo(state.map);

  readout.replaceChildren();
  const add = (label, value) => {
    const b = document.createElement('b');
    b.textContent = value;
    readout.append(label, b);
  };
  add('Distance ', `${formatKm(p.d)} km`);
  if (p.ele !== null) {
    add('Height ', `${number(Math.round(p.ele))} m`);
    const gradient = gradientAt(points, index);
    if (gradient !== null) add('Gradient ', `${gradient > 0 ? '+' : ''}${gradient.toFixed(1)}%`);
  }
  const wind = state.overlays?.windAt(p.d);
  if (wind) add('Wind ', wind);
}

/** The spot on the route under a map event, or null when the route is not there. */
function routeSpotAt(event) {
  const { points, map } = state;
  if (!points) return null;
  const spot = nearestOnRoute(points, { lat: event.lngLat.lat, lon: event.lngLat.lng });
  if (!spot) return null;
  const pixel = map.project([spot.lon, spot.lat]);
  const near = Math.hypot(pixel.x - event.point.x, pixel.y - event.point.y) <= 24;
  return near ? spot : null;
}

function hoverFromMap(event) {
  if (!state.points) return;
  setCursor(routeSpotAt(event)?.index ?? null);
}

/** The direction the route runs under a map click, or null away from the route. */
function routeHeadingAt(event) {
  return routeSpotAt(event)?.heading ?? null;
}

// ------------------------------------------------------------- the summary

function renderStats(stats) {
  const items = [['Distance', formatKm(stats.distance), 'km']];
  if (stats.hasElevation) {
    items.push(
      ['Climbing', number(Math.round(stats.gain)), 'm'],
      ['Descent', number(Math.round(stats.loss)), 'm'],
      ['High point', number(Math.round(stats.maxEle)), 'm'],
    );
  }
  if (stats.duration) items.push(['Recorded time', formatDuration(stats.duration), '']);

  const dl = $('stats');
  dl.replaceChildren();
  for (const [label, value, unit] of items) {
    const div = document.createElement('div');
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    if (unit) {
      const small = document.createElement('small');
      small.textContent = unit;
      dd.append(small);
    }
    div.append(dt, dd);
    dl.append(div);
  }
}

function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    el.hidden = true;
  }, 7000);
}

// ------------------------------------------------------- showing a route

/**
 * @param {string} text GPX file contents
 * @param {{fileName?: string|null, download?: {id: number|null, path?: string|null, name?: string|null}|null}} meta
 * @returns {{title: string, distance: number}}
 */
function showRoute(text, { fileName = null, download = null } = {}) {
  const gpx = parseGpx(text);
  const { points, stats } = analyse(gpx.lines);

  state.points = points;
  state.stats = stats;
  offerDownload($('show-file'), download);

  const title = gpx.name || fileName?.replace(/\.gpx$/i, '') || 'Untitled route';
  document.title = `${title} · GPX viewer`;
  $('route-name').textContent = title;

  const notes = [];
  if (fileName) notes.push(fileName);
  if (!stats.hasElevation) notes.push('no elevation data in this file');
  if (stats.lineCount > 1) notes.push(`${stats.lineCount} separate sections`);
  $('route-source').textContent = notes.join(' · ');

  renderStats(stats);
  $('summary').hidden = false;
  $('empty').hidden = true;
  $('profile-panel').hidden = !stats.hasElevation;
  state.profile.setData(stats.hasElevation ? points : null);
  setCursor(null);

  document.body.dataset.route = 'ready';
  document.body.dataset.distance = String(Math.round(stats.distance));

  if (state.map) {
    drawRoute(gpx, points, stats).catch((error) => console.error('Could not draw the route', error));
  }
  state.overlays?.setRoute(points).catch((error) => console.error('Could not work out the wind along the route', error));
  return { title, distance: stats.distance };
}

async function openText(text, fileName) {
  try {
    const shown = showRoute(text, { fileName });
    // The address names the route on screen. Until this one is saved, it
    // names none, so nothing acts on the previous route by mistake.
    history.replaceState(null, '', location.pathname);
    if (hasStorage) {
      const id = await requestSaveRoute({ text, fileName });
      await requestDescribeRoute(id, shown);
      history.replaceState(null, '', `?id=${encodeURIComponent(id)}`);
    }
  } catch (error) {
    if (!(error instanceof GpxError)) console.error(error);
    toast(error instanceof GpxError ? error.message : 'Something went wrong opening this file.');
  }
}

async function openFile(file) {
  if (!file) return;
  if (file.size > MAX_GPX_BYTES) {
    toast('This file is too large to open here.');
    return;
  }
  await openText(decodeGpxBytes(await file.arrayBuffer()), file.name);
}

// ------------------------------------------------- "show in folder"

/**
 * Show `button` only when the download the route came from can still be
 * found. Download ids restart with Firefox, so the id is checked against the
 * recorded file before it is trusted.
 */
async function offerDownload(button, download) {
  button.hidden = true;
  state.download = download;
  if (!hasStorage || !download) return;
  const item = await findDownload(download.id, download);
  if (state.download === download) button.hidden = !item;
}

async function showDownload() {
  const download = state.download;
  const item = download && (await findDownload(download.id, download));
  if (item) {
    await ext.downloads.show(item.id);
  } else {
    $('show-file').hidden = true;
    $('empty-show').hidden = true;
    toast('That download is no longer in the browser\'s list.');
  }
}

// ------------------------------------------------------- the empty state

async function showEmpty(message, { download = null } = {}) {
  $('summary').hidden = true;
  $('profile-panel').hidden = true;
  $('empty').hidden = false;
  if (message) $('empty-message').textContent = message;

  offerDownload($('empty-show'), download);

  if (!hasStorage) return;

  $('auto-open-row').hidden = false;
  $('auto-open-why').hidden = false;
  // On only when it is switched on and the browser has granted what it needs.
  $('auto-open').checked = (await getAutoOpen()) && (await hasPermissions(AUTO_OPEN_PERMISSIONS));
  document.body.dataset.autoOpen = $('auto-open').checked ? 'on' : 'off';

  const recent = await listRecent();
  $('recent').hidden = recent.length === 0;
  const list = $('recent-list');
  list.replaceChildren();
  for (const r of recent) {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = `?id=${encodeURIComponent(r.id)}`;
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = r.title || r.fileName || 'Untitled route';
    const meta = document.createElement('span');
    meta.className = 'meta';
    const when = new Date(r.savedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    meta.textContent = [r.distance ? `${formatKm(r.distance)} km` : null, when].filter(Boolean).join(' · ');
    if (r.fileName) a.title = r.fileName;
    a.append(name, meta);
    li.append(a);
    list.append(li);
  }
}

// ----------------------------------------------- OpenStreetMap's tile host

/**
 * Offer to allow OpenStreetMap's tile host when the browser has not granted
 * it. Installing grants it, but Firefox does not when it updates a copy that
 * already had access to all sites (it counts as covered), so giving all
 * sites back can take it away. It can also be switched off in the browser's
 * add-on settings. Without it, the tiles come back as "Access blocked".
 *
 * Firefox only, where the header is changed by webRequest, which needs the
 * host. Chrome's rule applies either way, and Chrome reports the host as
 * missing after all sites are given back, until it restarts.
 */
const osmAccessMatters = () => hasStorage && Boolean(ext?.permissions) && Boolean(ext?.webRequest);

async function checkOsmAccess() {
  if (!osmAccessMatters()) return;
  const missing = !(await hasPermissions(OSM_PERMISSIONS));
  $('osm-allow').hidden = !missing;
  document.body.dataset.osmAccess = missing ? 'missing' : 'ok';
}

function wireOsmAccess() {
  if (!osmAccessMatters()) return;
  $('osm-allow-button').addEventListener('click', () => {
    // Asked straight from the click, or the browser will not show the question.
    requestPermissions(OSM_PERMISSIONS).then(async (granted) => {
      await checkOsmAccess();
      if (!granted) return;
      // Tiles refused before are fetched again.
      const source = (await state.mapReady)?.getSource('osm');
      source?.setTiles([...SOURCES.osm.tiles]);
    });
  });
  ext.permissions.onAdded?.addListener(checkOsmAccess);
  ext.permissions.onRemoved?.addListener(checkOsmAccess);
  checkOsmAccess();
}

// ------------------------------------------------------------------ set-up

function wireUi() {
  const select = $('basemap');
  for (const b of BASEMAPS) select.add(new Option(b.label, b.id));
  select.addEventListener('change', () => {
    state.basemapChosen = true;
    try {
      localStorage.setItem('basemap', select.value);
    } catch {
      // Private windows may refuse storage; the choice still applies now.
    }
    setBasemap(select.value);
  });

  // The summary card keeps clear of the toolbar, which grows with its buttons (see #summary in viewer.css).
  const toolbar = $('toolbar');
  const makeRoom = () => document.body.style.setProperty('--toolbar-space', `${Math.max(0, Math.ceil(innerWidth - toolbar.getBoundingClientRect().left))}px`);
  new ResizeObserver(makeRoom).observe(toolbar);
  addEventListener('resize', makeRoom);
  makeRoom();

  const input = $('file-input');
  const choose = () => input.click();
  $('open-file').addEventListener('click', choose);
  $('empty-open').addEventListener('click', choose);
  input.addEventListener('change', () => {
    openFile(input.files[0]);
    input.value = '';
  });

  $('show-file').addEventListener('click', showDownload);
  $('empty-show').addEventListener('click', showDownload);
  $('auto-open').addEventListener('change', (e) => {
    const box = e.target;
    if (!box.checked) {
      document.body.dataset.autoOpen = 'off';
      setAutoOpen(false)
        .then(() => removePermissions(AUTO_OPEN_PERMISSIONS))
        .then(checkOsmAccess);
      return;
    }
    // Asked straight from the click, or the browser will not show the question.
    requestPermissions(AUTO_OPEN_PERMISSIONS).then(async (granted) => {
      box.checked = granted;
      if (granted) await setAutoOpen(true);
      else toast('Automatic opening needs those permissions. Files can still be dropped in or chosen.');
      document.body.dataset.autoOpen = granted ? 'on' : 'off';
    });
  });

  // Drag and drop anywhere in the window.
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    depth++;
    $('drop-hint').hidden = false;
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) $('drop-hint').hidden = true;
  });
  window.addEventListener('dragover', (e) => {
    if (hasFiles(e)) e.preventDefault();
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    $('drop-hint').hidden = true;
    openFile(e.dataTransfer.files[0]);
  });
}

async function start() {
  wireUi();
  wireOsmAccess();
  state.profile = new ElevationProfile($('profile'), { onHover: setCursor });

  try {
    const basemapId = BASEMAPS.find((b) => b.id === savedBasemap())?.id ?? 'gsi-pale';
    $('basemap').value = basemapId;
    initMap(basemapId);
    state.overlays = initOverlays(state.mapReady, { toast, routeHeadingAt });
  } catch (error) {
    console.error('The map could not start', error);
    toast('The map could not start in this browser. Totals and the profile still work.');
  }

  const params = new URLSearchParams(location.search);
  const id = params.get('id');
  const missing = params.get('missing');
  const downloadParam = params.get('download');
  const downloadId = downloadParam !== null && /^\d+$/.test(downloadParam) ? Number(downloadParam) : null;

  if (id && hasStorage) {
    const route = await loadRoute(id);
    if (!route) {
      await showEmpty('That route is no longer saved here. Drop the file in this window to open it again.');
      return;
    }
    const download = { id: route.downloadId ?? null, path: route.downloadPath ?? null };
    try {
      const shown = showRoute(route.text, { fileName: route.fileName, download });
      await requestDescribeRoute(id, shown);
    } catch (error) {
      if (!(error instanceof GpxError)) console.error(error);
      await showEmpty(error instanceof GpxError ? error.message : 'Something went wrong opening this route.', {
        download,
      });
    }
    return;
  }

  if (missing) {
    await showEmpty(
      `“${missing}” was downloaded, but its contents could not be read automatically. Drop the file in this window to view it.`,
      { download: { id: downloadId, name: missing } },
    );
    return;
  }

  if (params.has('welcome')) {
    await showEmpty('Drop a GPX file anywhere in this window, or choose one. To have GPX downloads open here by themselves, tick the box below.');
    return;
  }

  await showEmpty();
}

start();
