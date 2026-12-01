// GPX parsing and route statistics. Pure functions with no browser or
// extension dependencies beyond a DOMParser, so they run in Node tests too.

const EARTH_RADIUS_M = 6371008.8;
const RAD = Math.PI / 180;

export class GpxError extends Error {}

/** A cheap check used before storing or opening anything. */
export function looksLikeGpx(text) {
  return typeof text === 'string' && /<gpx[\s>]/i.test(text.slice(0, 4096));
}

/**
 * True when the text also ends the way a whole GPX file does: with the
 * closing tag, then at most blank space and comments.
 */
export function endsLikeGpx(text) {
  if (typeof text !== 'string') return false;
  const end = text.slice(-4096).replace(/(?:\s|<!--[\s\S]*?-->)+$/, '');
  return /<\/gpx\s*>$/i.test(end);
}

/**
 * Decode a GPX file's bytes using the encoding its XML declaration names.
 *
 * Most files are UTF-8, but Japanese tools still write Shift_JIS and EUC-JP,
 * and reading those as UTF-8 garbles every name in them.
 *
 * @param {ArrayBuffer|Uint8Array} bytes
 * @returns {string}
 */
export function decodeGpxBytes(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  // A byte order mark settles it; TextDecoder strips it.
  if (data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) return new TextDecoder('utf-8').decode(data);
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data);
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be').decode(data);

  let head = '';
  for (let i = 0; i < Math.min(data.length, 200); i++) head += String.fromCharCode(data[i]);
  const declared = /^\s*<\?xml[^>]*\bencoding\s*=\s*["']([\w.:-]+)["']/i.exec(head)?.[1];
  if (declared) {
    try {
      return new TextDecoder(declared).decode(data);
    } catch {
      // An encoding this browser does not know: fall through to UTF-8.
    }
  }
  return new TextDecoder('utf-8').decode(data);
}

/** Great-circle distance in metres between two {lat, lon} points. */
export function haversine(a, b) {
  const dLat = (b.lat - a.lat) * RAD;
  const dLon = (b.lon - a.lon) * RAD;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Compass direction from `a` to `b`, in degrees clockwise from north (0 to 360). */
export function bearing(a, b) {
  const dLon = (b.lon - a.lon) * RAD;
  const y = Math.sin(dLon) * Math.cos(b.lat * RAD);
  const x =
    Math.cos(a.lat * RAD) * Math.sin(b.lat * RAD) -
    Math.sin(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.cos(dLon);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

/**
 * Compass direction of travel at point `index` of an analysed route, taken
 * from its neighbours on the same line, or null when it has none.
 */
export function headingAt(points, index) {
  const here = points[index];
  if (!here) return null;
  const differs = (p) => p.lat !== here.lat || p.lon !== here.lon;
  // Step outwards past repeated positions, without leaving this line.
  let a = index;
  while (a > 0 && points[a - 1].line === here.line && !differs(points[a])) a--;
  let b = index;
  while (b < points.length - 1 && points[b + 1].line === here.line && !differs(points[b])) b++;
  if (!differs(points[a]) && !differs(points[b])) return null;
  return bearing(points[a], points[b]);
}

/**
 * The spot on an analysed route nearest to a position, measured to the
 * route's line and not only to its points.
 *
 * @param {Array<{lat: number, lon: number, line: number}>} points
 * @param {{lat: number, lon: number}} position
 * @returns {{lat: number, lon: number, index: number, heading: number|null}|null}
 *     the spot, the index of the route point nearest to it, and the compass
 *     direction the route runs there
 */
export function nearestOnRoute(points, position) {
  if (!points || points.length === 0) return null;
  // Near enough to flat over the size of a route: scale longitude by latitude.
  const scale = Math.cos(position.lat * RAD);
  const px = position.lon * scale;
  const py = position.lat;

  let best = null;
  const consider = (a, b, i) => {
    const ax = a.lon * scale;
    const bx = b.lon * scale;
    const dx = bx - ax;
    const dy = b.lat - a.lat;
    const length2 = dx * dx + dy * dy;
    const t = length2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - a.lat) * dy) / length2)) : 0;
    const x = ax + dx * t;
    const y = a.lat + dy * t;
    const distance2 = (px - x) ** 2 + (py - y) ** 2;
    if (best && distance2 >= best.distance2) return;
    best = { distance2, a: i, b: i + (a === b ? 0 : 1), t, moving: length2 > 0 };
  };

  for (let i = 0; i < points.length - 1; i++) {
    if (points[i].line === points[i + 1].line) consider(points[i], points[i + 1], i);
  }
  // A line with a single point has no segment to find.
  if (!best) points.forEach((p, i) => consider(p, p, i));

  const a = points[best.a];
  const b = points[best.b];
  const index = best.t < 0.5 ? best.a : best.b;
  return {
    lat: a.lat + (b.lat - a.lat) * best.t,
    lon: a.lon + (b.lon - a.lon) * best.t,
    index,
    // Along the segment it is on; at a repeated point, from its neighbours.
    heading: best.moving ? bearing(a, b) : headingAt(points, index),
  };
}

function children(node, name) {
  const out = [];
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.nodeType === 1 && c.localName === name) out.push(c);
  }
  return out;
}

function childText(node, name) {
  const el = children(node, name)[0];
  const text = el?.textContent?.trim();
  return text || null;
}

function readPoint(el) {
  const lat = Number.parseFloat(el.getAttribute('lat'));
  const lon = Number.parseFloat(el.getAttribute('lon'));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const ele = Number.parseFloat(childText(el, 'ele'));
  const time = Date.parse(childText(el, 'time'));
  return {
    lat,
    lon,
    ele: Number.isFinite(ele) ? ele : null,
    time: Number.isFinite(time) ? time : null,
  };
}

function readPoints(parent, name) {
  return children(parent, name).map(readPoint).filter(Boolean);
}

/**
 * Parse GPX text into lines of points.
 *
 * Tracks are preferred. Routes are used only when the file has no usable
 * track, because planners often write the same path as both.
 *
 * @param {string} text
 * @param {{new(): {parseFromString(text: string, type: string): Document}}} [Parser]
 * @returns {{name: string|null, lines: Array<Array<{lat:number, lon:number, ele:number|null, time:number|null}>>, waypoints: Array<{lat:number, lon:number, ele:number|null, name:string|null}>, kind: 'track'|'route'}}
 */
export function parseGpx(text, Parser = globalThis.DOMParser) {
  if (!looksLikeGpx(text)) throw new GpxError('This file is not a GPX file.');

  let doc;
  try {
    doc = new Parser().parseFromString(text, 'application/xml');
  } catch {
    throw new GpxError('This GPX file could not be read. It may be damaged.');
  }
  const root = doc?.documentElement;
  // A file that breaks off or is not well formed. Firefox answers with a
  // document that is only the error; Chrome keeps what it read so far and
  // adds the error to it, which would otherwise draw part of a route as if
  // it were all of it.
  if (!root || root.localName !== 'gpx' || doc.getElementsByTagName('parsererror').length > 0) {
    throw new GpxError('This GPX file could not be read. It may be damaged.');
  }

  const tracks = children(root, 'trk');
  const routes = children(root, 'rte');

  const trackLines = [];
  for (const trk of tracks) {
    for (const seg of children(trk, 'trkseg')) {
      const points = readPoints(seg, 'trkpt');
      if (points.length >= 2) trackLines.push(points);
    }
  }
  const routeLines = [];
  for (const rte of routes) {
    const points = readPoints(rte, 'rtept');
    if (points.length >= 2) routeLines.push(points);
  }

  const useTracks = trackLines.length > 0;
  const lines = useTracks ? trackLines : routeLines;
  if (lines.length === 0) {
    throw new GpxError('This GPX file has no route or track in it.');
  }

  const waypoints = children(root, 'wpt')
    .map((el) => {
      const p = readPoint(el);
      return p && { lat: p.lat, lon: p.lon, ele: p.ele, name: childText(el, 'name') };
    })
    .filter(Boolean);

  const metadata = children(root, 'metadata')[0];
  const name =
    (metadata && childText(metadata, 'name')) ||
    (useTracks ? tracks : routes).map((el) => childText(el, 'name')).find(Boolean) ||
    null;

  return { name, lines, waypoints, kind: useTracks ? 'track' : 'route' };
}

/** Fill missing elevations by linear interpolation between known ones. */
function fillElevations(points) {
  const known = [];
  points.forEach((p, i) => {
    if (p.ele !== null) known.push(i);
  });
  if (known.length === 0) return;
  for (let i = 0; i < known[0]; i++) points[i].ele = points[known[0]].ele;
  for (let k = 0; k < known.length - 1; k++) {
    const a = known[k];
    const b = known[k + 1];
    const span = points[b].d - points[a].d;
    for (let i = a + 1; i < b; i++) {
      const t = span > 0 ? (points[i].d - points[a].d) / span : 0;
      points[i].ele = points[a].ele + (points[b].ele - points[a].ele) * t;
    }
  }
  const last = known[known.length - 1];
  for (let i = last + 1; i < points.length; i++) points[i].ele = points[last].ele;
}

/**
 * Average elevation over a distance window, to take GPS jitter out of
 * recorded tracks without flattening real climbs. The window never reaches
 * across the gap between two separate lines.
 */
function smoothElevations(points, windowM) {
  const out = new Array(points.length);
  let lo = 0;
  let hi = 0;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const { d, line } = points[i];
    if (i > 0 && points[i - 1].line !== line) {
      lo = i;
      hi = i;
      sum = 0;
    }
    while (hi < points.length && points[hi].line === line && points[hi].d <= d + windowM / 2) {
      sum += points[hi++].ele;
    }
    while (points[lo].d < d - windowM / 2) sum -= points[lo++].ele;
    out[i] = sum / (hi - lo);
  }
  return out;
}

/**
 * Turn parsed lines into one list of points with cumulative distance, plus
 * totals. Gaps between separate lines add no distance and no climbing.
 *
 * @returns {{points: Array<{lat:number, lon:number, ele:number|null, d:number, line:number}>, stats: object}}
 */
export function analyse(lines, { smoothWindowM = 50, climbThresholdM = 2 } = {}) {
  const points = [];
  let d = 0;
  lines.forEach((line, lineIndex) => {
    line.forEach((p, i) => {
      if (i > 0) d += haversine(line[i - 1], p);
      points.push({ lat: p.lat, lon: p.lon, ele: p.ele, time: p.time, d, line: lineIndex });
    });
  });

  const withEle = points.filter((p) => p.ele !== null).length;
  const hasElevation = withEle >= 2 && withEle >= points.length / 2;

  let gain = 0;
  let loss = 0;
  let minEle = null;
  let maxEle = null;
  if (hasElevation) {
    fillElevations(points);
    const smooth = smoothElevations(points, smoothWindowM);
    points.forEach((p, i) => {
      p.smoothEle = smooth[i];
    });
    minEle = Infinity;
    maxEle = -Infinity;
    for (const p of points) {
      if (p.ele < minEle) minEle = p.ele;
      if (p.ele > maxEle) maxEle = p.ele;
    }
    // Hysteresis: only count a climb or descent once it exceeds the
    // threshold, and restart at each new line.
    let ref = smooth[0];
    for (let i = 1; i < points.length; i++) {
      if (points[i].line !== points[i - 1].line) {
        ref = smooth[i];
        continue;
      }
      const diff = smooth[i] - ref;
      if (diff >= climbThresholdM) {
        gain += diff;
        ref = smooth[i];
      } else if (-diff >= climbThresholdM) {
        loss -= diff;
        ref = smooth[i];
      }
    }
  } else {
    for (const p of points) p.ele = null;
  }

  let minLat = Infinity;
  let minLon = Infinity;
  let maxLat = -Infinity;
  let maxLon = -Infinity;
  for (const p of points) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lon < minLon) minLon = p.lon;
    if (p.lon > maxLon) maxLon = p.lon;
  }

  const first = points[0];
  const last = points[points.length - 1];
  const duration =
    first.time !== null && last.time !== null && last.time > first.time
      ? (last.time - first.time) / 1000
      : null;

  return {
    points,
    stats: {
      distance: d,
      gain,
      loss,
      minEle,
      maxEle,
      hasElevation,
      duration,
      pointCount: points.length,
      lineCount: lines.length,
      bounds: { minLat, minLon, maxLat, maxLon },
    },
  };
}

/** Gradient in percent around a point, measured over a distance window. */
export function gradientAt(points, index, windowM = 100) {
  if (points[index].smoothEle === undefined) return null;
  const line = points[index].line;
  let a = index;
  let b = index;
  while (a > 0 && points[a - 1].line === line && points[index].d - points[a - 1].d <= windowM / 2) a--;
  while (
    b < points.length - 1 &&
    points[b + 1].line === line &&
    points[b + 1].d - points[index].d <= windowM / 2
  ) {
    b++;
  }
  // Widely spaced points: fall back to the neighbours on either side.
  if (a === index && a > 0 && points[a - 1].line === line) a--;
  if (b === index && b < points.length - 1 && points[b + 1].line === line) b++;
  const run = points[b].d - points[a].d;
  if (run < 1) return null;
  return ((points[b].smoothEle - points[a].smoothEle) / run) * 100;
}

/** Index of the point whose cumulative distance is nearest to `d` metres. */
export function indexAtDistance(points, d) {
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].d < d) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && d - points[lo - 1].d < points[lo].d - d) return lo - 1;
  return lo;
}

/** A round interval in km that gives a readable number of distance markers. */
export function markerIntervalKm(distanceM, maxMarkers = 12) {
  const km = distanceM / 1000;
  for (const step of [1, 2, 5, 10, 20, 25, 50, 100, 200, 500]) {
    if (km / step <= maxMarkers) return step;
  }
  return 1000;
}
