import assert from 'node:assert/strict';
import { test } from 'node:test';

import { analyse, bearing, headingAt, nearestOnRoute } from '../../extension/viewer/gpx.js';
import { streetViewUrl } from '../../extension/viewer/streetview.js';

test('streetViewUrl builds Google\'s documented Street View link', () => {
  assert.equal(
    streetViewUrl({ lat: 35.9917, lon: 139.0855 }),
    'https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=35.991700%2C139.085500',
  );
  assert.equal(
    streetViewUrl({ lat: 35.99170049, lon: 139.08549951, heading: 271.6 }),
    'https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=35.991700%2C139.085500&heading=272',
  );
});

test('streetViewUrl keeps the heading between 0 and 359', () => {
  const heading = (value) => new URL(streetViewUrl({ lat: 0, lon: 0, heading: value })).searchParams.get('heading');
  assert.equal(heading(0), '0');
  assert.equal(heading(359.7), '0');
  assert.equal(heading(-90), '270');
  assert.equal(heading(725), '5');
  assert.equal(heading(null), null);
  assert.equal(heading(Number.NaN), null);
});

test('streetViewUrl brings a longitude from a wrapped map back into range', () => {
  const viewpoint = (lon) => new URL(streetViewUrl({ lat: 36, lon })).searchParams.get('viewpoint');
  assert.equal(viewpoint(139 + 360), '36.000000,139.000000');
  assert.equal(viewpoint(139 - 720), '36.000000,139.000000');
  assert.equal(viewpoint(-122.5), '36.000000,-122.500000');
});

test('streetViewUrl gives nothing for a position that is not on Earth', () => {
  assert.equal(streetViewUrl({ lat: 91, lon: 0 }), null);
  assert.equal(streetViewUrl({ lat: Number.NaN, lon: 0 }), null);
  assert.equal(streetViewUrl({ lat: 0, lon: undefined }), null);
});

test('bearing gives compass directions', () => {
  const here = { lat: 36, lon: 139 };
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.5, `${actual} is not about ${expected}`);
  near(bearing(here, { lat: 36.01, lon: 139 }), 0);
  near(bearing(here, { lat: 36, lon: 139.01 }), 90);
  near(bearing(here, { lat: 35.99, lon: 139 }), 180);
  near(bearing(here, { lat: 36, lon: 138.99 }), 270);
});

test('headingAt follows the route, at its ends and across repeated points', () => {
  const p = (lat, lon) => ({ lat, lon, ele: null, time: null });
  // North for two points, a repeated point, then east. A second line runs south.
  const { points } = analyse([
    [p(36, 139), p(36.01, 139), p(36.01, 139), p(36.01, 139.01)],
    [p(35, 140), p(34.99, 140)],
  ]);
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.5, `${actual} is not about ${expected}`);
  near(headingAt(points, 0), 0);
  near(headingAt(points, 3), 90);
  near(headingAt(points, 1), 39); // from the start towards the corner's far side
  near(headingAt(points, 4), 180); // first point of the second line: not joined to the first
  near(headingAt(points, 5), 180);
  assert.equal(headingAt(points, 99), null);
  assert.equal(headingAt(analyse([[p(36, 139), p(36, 139)]]).points, 0), null);
});

test('nearestOnRoute finds the spot on the line, between points too', () => {
  const p = (lat, lon) => ({ lat, lon, ele: null, time: null });
  const near = (actual, expected, by = 0.5) => assert.ok(Math.abs(actual - expected) < by, `${actual} is not about ${expected}`);
  // North for 1.1 km with only two points, then a right-angle turn east.
  const { points } = analyse([[p(36, 139), p(36.01, 139), p(36.01, 139.012)]]);

  // Beside the middle of the first leg, far from both of its points.
  const mid = nearestOnRoute(points, { lat: 36.005, lon: 139.0002 });
  near(mid.lat, 36.005, 1e-6);
  near(mid.lon, 139, 1e-6);
  near(mid.heading, 0);
  assert.equal(mid.index, 1);

  // Just past the corner, on the second leg: east, not a diagonal.
  const afterCorner = nearestOnRoute(points, { lat: 36.0101, lon: 139.0005 });
  near(afterCorner.heading, 90);
  assert.equal(afterCorner.index, 1);

  // Just before the corner, still on the first leg: north.
  near(nearestOnRoute(points, { lat: 36.0098, lon: 138.9999 }).heading, 0);

  // Beyond the end, it stops at the last point.
  const beyond = nearestOnRoute(points, { lat: 36.01, lon: 139.02 });
  near(beyond.lon, 139.012, 1e-6);
  assert.equal(beyond.index, 2);
});

test('nearestOnRoute does not invent a line between separate sections', () => {
  const p = (lat, lon) => ({ lat, lon, ele: null, time: null });
  const { points } = analyse([
    [p(36, 139), p(36, 139.01)],
    [p(36.02, 139), p(36.02, 139.01)],
  ]);
  // Between the end of one section and the start of the next there is no route.
  const spot = nearestOnRoute(points, { lat: 36.012, lon: 139.005 });
  assert.equal(spot.lat, 36.02);
  assert.ok(Math.abs(spot.heading - 90) < 0.5);
  assert.equal(nearestOnRoute([], { lat: 36, lon: 139 }), null);
});

test('nearestOnRoute copes with repeated points', () => {
  const p = (lat, lon) => ({ lat, lon, ele: null, time: null });
  const { points } = analyse([[p(36, 139), p(36, 139), p(36, 139.01)]]);
  const spot = nearestOnRoute(points, { lat: 36.0001, lon: 138.9999 });
  assert.ok(Math.abs(spot.heading - 90) < 0.5, `heading ${spot.heading}`);
});
