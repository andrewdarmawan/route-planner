import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  RAIN_ATTRIBUTION,
  RAIN_SCALE,
  describeFrame,
  parentTile,
  parseJmaTime,
  parseRainTileAddress,
  parseRainTimes,
  rainFrames,
  rainTileTemplate,
  rainTileUrl,
  rainTimesUrls,
} from '../../extension/viewer/rain.js';

const entry = (basetime, validtime, elements = ['hrpns', 'hrpns_nd']) => ({ basetime, validtime, elements });
/** "0835" on 1 December 2026 (UTC) in JMA's format. */
const at = (hhmm) => `20261201${hhmm}00`;

test('parseJmaTime reads JMA\'s UTC timestamps', () => {
  assert.equal(parseJmaTime('20261201083500'), Date.UTC(2026, 11, 1, 8, 35, 0));
  assert.equal(parseJmaTime('20270101000000'), Date.UTC(2027, 0, 1));
  for (const bad of ['', '2026120108350', '20261301083500', '20261201243500', '20261201086000', 'abcdefghijklmn', null, undefined, 20261201]) {
    assert.equal(parseJmaTime(bad), null, String(bad));
  }
});

test('parseRainTimes keeps usable rain entries, oldest first', () => {
  const frames = parseRainTimes([
    entry(at('0840'), at('0840')),
    entry(at('0830'), at('0830')),
    entry(at('0835'), at('0835'), ['thns']), // another product
    { basetime: at('0845') }, // no validtime
    entry('nonsense', at('0850')),
    null,
    entry(at('0835'), at('0835')),
  ]);
  assert.deepEqual(frames.map((f) => f.validtime), [at('0830'), at('0835'), at('0840')]);
  assert.equal(frames[0].time, Date.UTC(2026, 11, 1, 8, 30));
});

test('parseRainTimes keeps the newer run when a time is listed twice', () => {
  const frames = parseRainTimes([entry(at('0830'), at('0900')), entry(at('0835'), at('0900'))]);
  assert.deepEqual(frames, [{ basetime: at('0835'), validtime: at('0900'), time: Date.UTC(2026, 11, 1, 9, 0) }]);
});

test('parseRainTimes gives nothing for anything that is not a list', () => {
  for (const bad of [null, undefined, {}, 'x', 5]) assert.deepEqual(parseRainTimes(bad), []);
});

test('rainFrames joins the past hour to the next hour\'s forecast', () => {
  const minutes = (n) => {
    const d = new Date(Date.UTC(2026, 11, 1, 8, 0) + n * 60000);
    const two = (v) => String(v).padStart(2, '0');
    return `20261201${two(d.getUTCHours())}${two(d.getUTCMinutes())}00`;
  };
  // Three hours of history every five minutes, as JMA lists it, newest first.
  const past = [];
  for (let n = 0; n >= -180; n -= 5) past.push(entry(minutes(n), minutes(n)));
  // An hour of forecast from the newest run, plus a stale and a too-distant entry.
  const forecast = [];
  for (let n = 5; n <= 60; n += 5) forecast.push(entry(minutes(0), minutes(n)));
  forecast.push(entry(minutes(-5), minutes(0)), entry(minutes(0), minutes(90)));

  const { frames, latest } = rainFrames(past, forecast);
  assert.equal(frames.length, 13 + 12);
  assert.equal(latest, 12);
  assert.equal(frames[0].validtime, minutes(-60));
  assert.equal(frames[latest].validtime, minutes(0));
  assert.equal(frames[latest].forecast, false);
  assert.deepEqual(frames[latest + 1], {
    basetime: minutes(0),
    validtime: minutes(5),
    time: Date.UTC(2026, 11, 1, 8, 5),
    forecast: true,
  });
  assert.equal(frames.at(-1).validtime, minutes(60));
  assert.ok(frames.every((f, i) => i === 0 || f.time > frames[i - 1].time), 'in time order');
});

test('rainFrames works without a forecast list, and with nothing at all', () => {
  const past = [entry(at('0830'), at('0830')), entry(at('0835'), at('0835'))];
  for (const forecast of [undefined, [], 'broken']) {
    const { frames, latest } = rainFrames(past, forecast);
    assert.equal(frames.length, 2);
    assert.equal(latest, 1);
  }
  assert.deepEqual(rainFrames([], [entry(at('0830'), at('0900'))]), { frames: [], latest: -1 });
  assert.deepEqual(rainFrames(null, null), { frames: [], latest: -1 });
});

test('describeFrame says how far a frame is from the latest', () => {
  const latest = Date.UTC(2026, 11, 1, 8, 35);
  const frame = (minutes, forecast = false) => ({ time: latest + minutes * 60000, forecast });
  assert.equal(describeFrame(frame(0), latest), 'latest');
  assert.equal(describeFrame(frame(-25), latest), '25 min earlier');
  assert.equal(describeFrame(frame(30, true), latest), '30 min later, forecast');
});

test('tile addresses follow JMA\'s layout', () => {
  const frame = { basetime: at('0835'), validtime: at('0905') };
  assert.equal(
    rainTileUrl('https://www.jma.go.jp/bosai/jmatile/data/nowc', frame, 10, 908, 403),
    'https://www.jma.go.jp/bosai/jmatile/data/nowc/20261201083500/none/20261201090500/surf/hrpns/10/908/403.png',
  );
  assert.deepEqual(rainTimesUrls('https://example.org/nowc'), {
    past: 'https://example.org/nowc/targetTimes_N1.json',
    forecast: 'https://example.org/nowc/targetTimes_N2.json',
  });
});

test('the map\'s tile addresses can be taken apart again', () => {
  const frame = { basetime: at('0835'), validtime: at('0905') };
  const template = rainTileTemplate(frame);
  assert.equal(template, 'jmarain://20261201083500/20261201090500/{z}/{x}/{y}');
  const address = template.replace('{z}', '9').replace('{x}', '454').replace('{y}', '201');
  assert.deepEqual(parseRainTileAddress(address), { ...frame, z: 9, x: 454, y: 201 });
  assert.equal(parseRainTileAddress('jmarain://x/y/9/454/201'), null);
  assert.equal(parseRainTileAddress('https://example.org/9/454/201.png'), null);
});

test('parentTile names the tile one level out and the quarter to cut from it', () => {
  assert.deepEqual(parentTile(9, 454, 201), { z: 8, x: 227, y: 100, left: 0, top: 1 });
  assert.deepEqual(parentTile(9, 455, 200), { z: 8, x: 227, y: 100, left: 1, top: 0 });
  assert.deepEqual(parentTile(5, 0, 0), { z: 4, x: 0, y: 0, left: 0, top: 0 });
});

test('the scale runs from light rain to heavy, and the credit names JMA', () => {
  assert.deepEqual(RAIN_SCALE.map((s) => s.from), [0, 1, 5, 10, 20, 30, 50, 80]);
  for (const { color } of RAIN_SCALE) assert.match(color, /^#[0-9a-f]{6}$/);
  assert.match(RAIN_ATTRIBUTION, /出典：.*気象庁ホームページ.*加工/);
});
