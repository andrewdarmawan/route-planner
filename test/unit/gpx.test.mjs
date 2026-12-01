import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { DOMParser } from '@xmldom/xmldom';

import {
  GpxError,
  analyse,
  decodeGpxBytes,
  gradientAt,
  haversine,
  indexAtDistance,
  endsLikeGpx,
  looksLikeGpx,
  markerIntervalKm,
  parseGpx,
} from '../../extension/viewer/gpx.js';

const fixture = (name) => readFile(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
const parse = (text) => parseGpx(text, DOMParser);

test('haversine matches a known distance', () => {
  // One degree of latitude is about 111.2 km.
  const d = haversine({ lat: 35, lon: 139 }, { lat: 36, lon: 139 });
  assert.ok(Math.abs(d - 111195) < 100, `got ${d}`);
});

test('a file that breaks off is refused, however the browser reports it', async () => {
  const text = await fixture('loop.gpx');
  const cut = text.slice(0, Math.floor(text.length / 3));
  assert.equal(endsLikeGpx(text), true);
  assert.equal(endsLikeGpx(`${text}\n\n`), true);
  assert.equal(endsLikeGpx(`${text}\n<!-- made by a route planner -->\n${' '.repeat(500)}`), true);
  assert.equal(endsLikeGpx(`${cut}<!-- </gpx> -->`), false);
  assert.equal(endsLikeGpx(cut), false);

  // Chrome keeps what it read before the break and adds a <parsererror> to it.
  class ChromeLikeParser {
    parseFromString() {
      const doc = new DOMParser().parseFromString(text, 'application/xml');
      doc.documentElement.appendChild(doc.createElement('parsererror'));
      return doc;
    }
  }
  assert.throws(() => parseGpx(cut, ChromeLikeParser), /could not be read/);
});

test('looksLikeGpx accepts GPX and rejects other text', () => {
  assert.equal(looksLikeGpx('<?xml version="1.0"?><gpx version="1.1">'), true);
  assert.equal(looksLikeGpx('<html><body>Not found</body></html>'), false);
  assert.equal(looksLikeGpx(undefined), false);
});

test('parses a track with a waypoint and a name', async () => {
  const gpx = parse(await fixture('loop.gpx'));
  assert.equal(gpx.name, 'Chichibu test loop');
  assert.equal(gpx.kind, 'track');
  assert.equal(gpx.lines.length, 1);
  assert.equal(gpx.lines[0].length, 401);
  assert.deepEqual(gpx.waypoints, [{ lat: 36.0417, lon: 139.1555, ele: 730, name: 'Pass summit' }]);
});

test('computes distance, climbing and extremes for the loop', async () => {
  const { points, stats } = analyse(parse(await fixture('loop.gpx')).lines);
  // The fixture is an ellipse with semi-axes of 0.05 deg lat and 0.07 deg lon.
  assert.ok(stats.distance > 36000 && stats.distance < 38500, `distance ${stats.distance}`);
  assert.equal(stats.hasElevation, true);
  // One 500 m climb and the matching descent.
  assert.ok(Math.abs(stats.gain - 500) < 10, `gain ${stats.gain}`);
  assert.ok(Math.abs(stats.loss - 500) < 10, `loss ${stats.loss}`);
  assert.equal(Math.round(stats.maxEle), 730);
  assert.equal(Math.round(stats.minEle), 230);
  assert.equal(points.length, 401);
  assert.equal(points[0].d, 0);
  assert.ok(Math.abs(points.at(-1).d - stats.distance) < 1e-6);
});

test('gradient is positive on the way up and negative on the way down', async () => {
  const { points } = analyse(parse(await fixture('loop.gpx')).lines);
  assert.ok(gradientAt(points, 50) > 1);
  assert.ok(gradientAt(points, 350) < -1);
});

test('falls back to the route when there is no track, and reports no elevation', async () => {
  const gpx = parse(await fixture('route-no-elevation.gpx'));
  assert.equal(gpx.kind, 'route');
  const { points, stats } = analyse(gpx.lines);
  assert.equal(stats.hasElevation, false);
  assert.equal(stats.gain, 0);
  assert.equal(points[0].ele, null);
  // 100 steps of 0.001 deg latitude is about 11.1 km.
  assert.ok(Math.abs(stats.distance - 11120) < 30, `distance ${stats.distance}`);
});

test('jitter in a recorded track does not inflate climbing', () => {
  const pts = Array.from({ length: 2001 }, (_, i) => ({
    lat: 35 + i * 0.00005,
    lon: 139,
    ele: 100 + (i % 2 === 0 ? 0.8 : -0.8),
    time: null,
  }));
  const { stats } = analyse([pts]);
  assert.ok(stats.gain < 5, `gain ${stats.gain}`);
});

test('missing elevations are interpolated when most points have one', () => {
  const pts = [0, 1, 2, 3, 4].map((i) => ({
    lat: 35 + i * 0.001,
    lon: 139,
    ele: i === 2 ? null : 100 + i * 10,
    time: null,
  }));
  const { points, stats } = analyse([pts], { smoothWindowM: 0 });
  assert.equal(stats.hasElevation, true);
  assert.ok(Math.abs(points[2].ele - 120) < 0.01);
});

test('separate segments add no distance or climbing across the gap', () => {
  const a = [
    { lat: 35, lon: 139, ele: 0, time: null },
    { lat: 35.001, lon: 139, ele: 0, time: null },
  ];
  const b = [
    { lat: 36, lon: 139, ele: 900, time: null },
    { lat: 36.001, lon: 139, ele: 900, time: null },
  ];
  const { stats } = analyse([a, b]);
  assert.ok(stats.distance < 250, `distance ${stats.distance}`);
  assert.equal(stats.gain, 0);
  assert.equal(stats.lineCount, 2);
});

test('rejects files that are not usable GPX', () => {
  assert.throws(() => parse('<html></html>'), GpxError);
  assert.throws(() => parse('<gpx version="1.1"></gpx>'), /no route or track/);
  assert.throws(
    () => parse('<gpx><trk><trkseg><trkpt lat="x" lon="y"/></trkseg></trk></gpx>'),
    /no route or track/,
  );
});

test('indexAtDistance finds the nearest point', () => {
  const points = [0, 100, 200, 300].map((d) => ({ d }));
  assert.equal(indexAtDistance(points, -5), 0);
  assert.equal(indexAtDistance(points, 149), 1);
  assert.equal(indexAtDistance(points, 151), 2);
  assert.equal(indexAtDistance(points, 9999), 3);
});

test('markerIntervalKm keeps the marker count readable', () => {
  assert.equal(markerIntervalKm(8000), 1);
  assert.equal(markerIntervalKm(80000), 10);
  assert.equal(markerIntervalKm(300000), 25);
});

// ---------------------------------------------------------- decodeGpxBytes

const ascii = (text) => [...text].map((c) => c.charCodeAt(0));
// 「秩父ループ」 (Chichibu loop) in three encodings.
const NAME = '秩父ループ';
const NAME_SHIFT_JIS = [0x92, 0x81, 0x95, 0x83, 0x83, 0x8b, 0x81, 0x5b, 0x83, 0x76];
const NAME_EUC_JP = [0xc3, 0xe1, 0xc9, 0xe3, 0xa5, 0xeb, 0xa1, 0xbc, 0xa5, 0xd7];
const gpxBytes = (encoding, nameBytes) =>
  new Uint8Array([
    ...ascii(`<?xml version="1.0" encoding="${encoding}"?>\n<gpx version="1.1"><trk><name>`),
    ...nameBytes,
    ...ascii('</name><trkseg><trkpt lat="36" lon="139"/><trkpt lat="36.01" lon="139"/></trkseg></trk></gpx>'),
  ]);

test('decodeGpxBytes reads Shift_JIS and EUC-JP files by their XML declaration', () => {
  assert.equal(parse(decodeGpxBytes(gpxBytes('Shift_JIS', NAME_SHIFT_JIS))).name, NAME);
  assert.equal(parse(decodeGpxBytes(gpxBytes('shift_jis', NAME_SHIFT_JIS).buffer)).name, NAME);
  assert.equal(parse(decodeGpxBytes(gpxBytes('EUC-JP', NAME_EUC_JP))).name, NAME);
});

test('decodeGpxBytes reads UTF-8 with or without a declaration or byte order mark', () => {
  const utf8 = new TextEncoder().encode(`<gpx version="1.1"><metadata><name>${NAME}</name></metadata></gpx>`);
  assert.match(decodeGpxBytes(utf8), new RegExp(NAME));
  assert.match(decodeGpxBytes(gpxBytes('UTF-8', new TextEncoder().encode(NAME))), new RegExp(NAME));

  const withMark = decodeGpxBytes(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]));
  assert.ok(withMark.startsWith('<gpx'), 'the byte order mark is removed');
  assert.match(withMark, new RegExp(NAME));
});

test('decodeGpxBytes trusts a byte order mark over the declaration', () => {
  const text = `<?xml version="1.0" encoding="Shift_JIS"?><gpx><name>${NAME}</name></gpx>`;
  const utf16 = new Uint8Array(2 + text.length * 2);
  utf16.set([0xff, 0xfe]);
  for (let i = 0; i < text.length; i++) {
    utf16[2 + i * 2] = text.charCodeAt(i) & 0xff;
    utf16[3 + i * 2] = text.charCodeAt(i) >> 8;
  }
  assert.equal(decodeGpxBytes(utf16), text);
});

test('decodeGpxBytes falls back to UTF-8 for an encoding it does not know', () => {
  const bytes = gpxBytes('x-made-up', new TextEncoder().encode(NAME));
  assert.match(decodeGpxBytes(bytes), new RegExp(NAME));
});
