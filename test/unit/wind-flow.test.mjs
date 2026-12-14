import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cameraView, screenField } from '../../extension/lib/wind-flow.js';

const close = (a, b, within = 1e-6) => assert.ok(Math.abs(a - b) <= within, `${a} is not ${b}`);

test('a camera puts its middle in the middle of the screen, and back', () => {
  const view = cameraView({ lng: 135.5, lat: 34.7, zoom: 10, bearing: 0, width: 800, height: 600 });
  const [x, y] = view.project(135.5, 34.7);
  close(x, 400);
  close(y, 300);
  for (const [px, py] of [[0, 0], [800, 600], [123, 456]]) {
    const [lng, lat] = view.unproject(px, py);
    const [bx, by] = view.project(lng, lat);
    close(bx, px, 1e-6);
    close(by, py, 1e-6);
  }
  // East is to the right and north is up; a degree of longitude at zoom 10 is 512 * 1024 / 360 pixels.
  const [ex] = view.project(135.6, 34.7);
  close(ex - 400, (512 * 1024) / 3600, 1e-6);
  const [, ny] = view.project(135.5, 34.8);
  assert.ok(ny < 300);
});

test('a turned camera turns the map: facing east, east is up', () => {
  const view = cameraView({ lng: 139.7, lat: 35.7, zoom: 12, bearing: 90, width: 400, height: 400 });
  const [x, y] = view.project(139.71, 35.7);
  close(x, 200, 1e-6);
  assert.ok(y < 200);
  const [lng, lat] = view.unproject(10, 390);
  const [bx, by] = view.project(lng, lat);
  close(bx, 10, 1e-6);
  close(by, 390, 1e-6);
});

test('the wind on the screen moves the way it blows, faster as it blows harder, and nowhere without a forecast', () => {
  const view = cameraView({ lng: 135.5, lat: 34.7, zoom: 9, width: 200, height: 100 });
  // From the north at 5 m/s (blowing south), but only east of 135.5.
  const field = screenField(view, (lat, lon) => (lon < 135.5 ? null : { u: 0, v: -5, speed: 5 }));
  assert.ok(field.any);
  const at = (x, y) => (Math.round(y / field.cell) * field.cols + Math.round(x / field.cell));
  const east = at(150, 50);
  close(field.dx[east], 0, 1e-3);
  assert.ok(field.dy[east] > 0, 'south is down the screen');
  assert.equal(field.speed[east], 5);
  assert.ok(Number.isNaN(field.speed[at(40, 50)]));
  const faster = screenField(view, () => ({ u: 0, v: -10, speed: 10 }));
  assert.ok(faster.dy[east] > field.dy[east] * 1.5);
  assert.equal(screenField(view, () => null).any, false);
});
