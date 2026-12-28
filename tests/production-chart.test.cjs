const assert = require('node:assert/strict');
const test = require('node:test');
const { drawSegments, nearestIndex, powerScale, rangeStart } = require('../web/plot.ts');
const { energyFreshMs, faultFreshMs, powerFreshMs, within } = require('../web/format.ts');

test('a full day preserves brief extrema and singleton readings across an outage', () => {
  const start = new Date(2026, 5, 4).getTime();
  const samples = Array.from({length: 28_800}, (_, i) => ({
    time: start + i * 3000,
    watts: i === 52 ? 3410 : i === 53 ? 935 : 1200,
  }));
  const afterOutage = samples[1000];
  const withGaps = [...samples.slice(0, 990), afterOutage, ...samples.slice(1020)];
  const lines = drawSegments(withGaps, start, start + 86_400_000, 350);
  assert.equal(lines.length, 3);
  assert.deepEqual(lines[1], [afterOutage]);
  assert.ok(lines[0].includes(samples[52]));
  assert.ok(lines[0].includes(samples[53]));
  assert.equal(lines[2].at(-1), samples.at(-1));
  assert.ok(lines.flat().length < 1000);
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) assert.ok(line[i - 1].time < line[i].time);
  }
});

test('the three-second recording cadence tolerates normal timing jitter', () => {
  const readings = [0, 3220, 6070, 10100, 12600].map(time => ({time, watts: 1500}));
  assert.deepEqual(drawSegments(readings, 0, 15_000, 320), [readings]);
});

for (const [description, separation] of [['one missed poll', 5850], ['two missed polls', 9000]]) {
  test('the chart leaves a gap after ' + description, () => {
    const readings = [0, 3000, 3000 + separation, 6000 + separation].map(time => ({time, watts: 1500}));
    assert.deepEqual(drawSegments(readings, 0, 15_000, 320), [readings.slice(0, 2), readings.slice(2)]);
  });
}

test('inspection selects original samples at both edges and between timestamps', () => {
  const points = [{time: 200, watts: 40}, {time: 300, watts: 50}, {time: 800, watts: 80}];
  assert.equal(nearestIndex([], 1), -1);
  assert.equal(nearestIndex(points, 100), 0);
  assert.equal(nearestIndex(points, 295), 1);
  assert.equal(nearestIndex(points, 300), 1);
  assert.equal(nearestIndex(points, 605), 2);
  assert.equal(nearestIndex(points, 900), 2);
});

test('recent windows keep their full length and Today begins at local midnight', () => {
  const end = new Date(2026, 5, 4, 16, 20).getTime();
  assert.equal(rangeStart('15m', end), end - 900_000);
  assert.equal(rangeStart('1h', end), end - 3_600_000);
  assert.equal(rangeStart('today', end), new Date(2026, 5, 4).getTime());
});

test('empty and constant readings have valid axes, and scale includes measured extrema', () => {
  for (const values of [[], [0], [1740], [95, 10000]]) {
    const {low, high, step} = powerScale(values.map((watts, i) => ({time: i, watts})));
    assert.ok(high > low && step > 0);
    for (const watts of values) assert.ok(watts >= low && watts <= high);
  }
});

test('power, fault checks, and daily yield age on independent schedules', () => {
  const now = new Date(2026, 5, 4, 16, 20).getTime();
  const age = seconds => new Date(now - seconds * 1000).toISOString();
  assert.equal(within(age(15), now, powerFreshMs), false);
  assert.equal(within(age(15), now, faultFreshMs), true);
  assert.equal(within(age(45), now, faultFreshMs), false);
  assert.equal(within(age(45), now, energyFreshMs), true);
  assert.equal(within(age(80), now, energyFreshMs), false);
  assert.equal(within(null, now, powerFreshMs), false);
});
