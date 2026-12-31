import { DatabaseSync } from 'node:sqlite';
import { open } from '@op-engineering/op-sqlite';
import { clearCloudCache, readRetryAfter } from '../model/cloudCache';
import { loadPlantBestDay } from './plantBestDay';

jest.mock('@op-engineering/op-sqlite', () => ({ open: jest.fn() }));

const session = { region: 'au', token: 'fixture', serial: 'INVERTER01' };
const plant = '45';
const today = '2026-11-28';
const clock = Date.parse(today + 'T12:00:00Z');
const refreshInterval = 300_000;
const isoDay = day => '2026-11-' + String(day).padStart(2, '0');
const point = (date, energy) => ({ date, energy });
const result = (day, kwh, coveredDays, elapsedDays = 28) => ({ day, kwh, coveredDays, elapsedDays });
const series = (energys, data = {}, envelope = {}) => ({
  ok: true,
  status: 200,
  json: async () => ({
    error_code: 0,
    data: { plant_id: plant, time_unit: 'day', energys, ...data },
    ...envelope,
  }),
});

let sql;
let priorFetch;
beforeAll(() => {
  sql = new DatabaseSync(':memory:');
  let pending = Promise.resolve();
  const execute = async (query, params = []) => ({ rows: sql.prepare(query).all(...params) });
  open.mockImplementation(() => ({
    transaction: fn => {
      const transaction = pending.then(async () => {
        sql.exec('BEGIN');
        try {
          const value = await fn({ execute });
          sql.exec('COMMIT');
          return value;
        } catch (error) {
          sql.exec('ROLLBACK');
          throw error;
        }
      });
      pending = transaction.catch(() => {});
      return transaction;
    },
  }));
});
beforeEach(async () => {
  jest.useFakeTimers({ now: clock });
  await clearCloudCache();
  sql.exec('DELETE FROM request_limits');
  sql.exec('DELETE FROM production_requests');
  priorFetch = global.fetch;
  global.fetch = jest.fn();
});
afterEach(() => {
  global.fetch = priorFetch;
  jest.useRealTimers();
});
afterAll(() => sql.close());

const load = (date = today, observed, allowNetwork) =>
  loadPlantBestDay(session, plant, date, new AbortController().signal, observed, allowNetwork);
const rows = () => sql.prepare('SELECT day,kwh,final,retryDay FROM plant_days ORDER BY day').all();
const ranges = () => fetch.mock.calls.map(([url]) => {
  const params = new URLSearchParams(url.split('?')[1]);
  return [params.get('start_date'), params.get('end_date')];
});

test('backfills exact month coverage in bounded weekly batches, then refreshes only the changed plant day', async () => {
  const batches = [[21, 27], [14, 20], [7, 13], [1, 6]];
  for (const [start, end] of batches) {
    fetch.mockResolvedValueOnce(series(Array.from({ length: end - start + 1 }, (_, index) => {
      const day = start + index;
      return point(isoDay(day), day === 2 || day === 25 ? 30 : day);
    }).reverse()));
  }
  const observed = { day: today, kwh: 2 };
  expect(await load(today, observed)).toEqual(result(isoDay(25), 30, 8));
  jest.setSystemTime(clock + refreshInterval - 1);
  expect(await load(today, observed)).toEqual(result(isoDay(25), 30, 8));
  expect(fetch).toHaveBeenCalledTimes(1);

  for (const [index, coverage] of [15, 22, 28].entries()) {
    jest.setSystemTime(clock + (index + 1) * refreshInterval);
    const best = coverage === 28 ? isoDay(2) : isoDay(25);
    expect(await load(today, observed)).toEqual(result(best, 30, coverage));
    expect(fetch).toHaveBeenCalledTimes(index + 2);
  }
  expect(ranges()).toEqual(batches.map(([start, end]) => [isoDay(start), isoDay(end)]));
  expect(fetch.mock.calls[0][0]).toBe(
    'https://openapi-au.growatt.com/v1/plant/energy?plant_id=45&start_date=2026-11-21&end_date=2026-11-27&time_unit=day&page=1&perpage=100',
  );
  expect(rows().map(({ day }) => day)).toEqual(Array.from({ length: 28 }, (_, index) => isoDay(index + 1)));
  expect(rows().at(-1)).toMatchObject({ day: today, kwh: 2, final: 0 });

  jest.setSystemTime(clock + 4 * refreshInterval);
  expect(await load(today, { day: today, kwh: 38 })).toEqual(result(today, 38, 28));
  expect(fetch).toHaveBeenCalledTimes(4);

  jest.setSystemTime(Date.parse('2026-11-29T12:00:00Z'));
  const tomorrow = isoDay(29);
  expect(await load(tomorrow, { day: tomorrow, kwh: 3 }, false))
    .toEqual(result(isoDay(2), 30, 28, 29));
  fetch.mockResolvedValueOnce(series([point(today, 41)]));
  expect(await load(tomorrow, { day: tomorrow, kwh: 3 })).toEqual(result(today, 41, 29, 29));
  expect(ranges().at(-1)).toEqual([today, today]);
  expect(rows().slice(-2)).toEqual([
    { day: today, kwh: 41, final: 1, retryDay: '' },
    { day: tomorrow, kwh: 3, final: 0, retryDay: '' },
  ]);
  jest.setSystemTime(Date.now() + refreshInterval);
  expect(await load(tomorrow, { day: today, kwh: 99 })).toEqual(result(today, 41, 29, 29));
  expect(fetch).toHaveBeenCalledTimes(5);
});

test('keeps persisted zeros, unknown days, and weekly retries separate after a restart', async () => {
  jest.setSystemTime(Date.parse('2026-11-04T12:00:00Z'));
  const date = isoDay(4);
  fetch.mockResolvedValueOnce(series([
    point(isoDay(3), -1), point(isoDay(1), '0'), point(date, ''),
    point(isoDay(5), 100), point('2026-10-31', 90),
  ]));
  expect(await load(date)).toEqual(result(isoDay(1), 0, 1, 4));
  expect(rows()).toEqual([
    { day: isoDay(1), kwh: 0, final: 1, retryDay: '' },
    { day: isoDay(2), kwh: null, final: 0, retryDay: isoDay(11) },
    { day: isoDay(3), kwh: null, final: 0, retryDay: isoDay(11) },
    { day: date, kwh: null, final: 0, retryDay: isoDay(5) },
  ]);

  const opens = open.mock.calls.length;
  await jest.isolateModulesAsync(async () => {
    const restarted = require('./plantBestDay').loadPlantBestDay;
    const refresh = day => restarted(session, plant, day, new AbortController().signal);
    jest.setSystemTime(Date.now() + refreshInterval);
    expect(await refresh(date)).toEqual(result(isoDay(1), 0, 1, 4));
    expect(fetch).toHaveBeenCalledTimes(1);

    jest.setSystemTime(Date.parse('2026-11-05T12:00:00Z'));
    fetch.mockResolvedValueOnce(series([]));
    expect(await refresh(isoDay(5))).toEqual(result(isoDay(1), 0, 1, 5));
    expect(ranges().at(-1)).toEqual([date, isoDay(5)]);
    expect(rows().find(row => row.day === date)).toMatchObject({ kwh: null, retryDay: isoDay(12) });
  });
  expect(open).toHaveBeenCalledTimes(opens + 1);

  jest.setSystemTime(Date.parse('2026-11-11T12:00:00Z'));
  fetch.mockResolvedValueOnce(series(
    Array.from({ length: 7 }, (_, index) => point(isoDay(index + 5), 0)),
  ));
  expect(await load(isoDay(11))).toEqual(result(isoDay(1), 0, 8, 11));
  jest.setSystemTime(Date.now() + refreshInterval);
  fetch.mockResolvedValueOnce(series([point(isoDay(3), 0), point(isoDay(2), 0)]));
  expect(await load(isoDay(11))).toEqual(result(isoDay(1), 0, 10, 11));
  expect(ranges().at(-1)).toEqual([isoDay(2), isoDay(3)]);
});

function seedLegacy(region, id, saved, points) {
  const key = [region, session.serial, 'plant', id, 'day', isoDay(22), today].join('/');
  sql.prepare('INSERT INTO production_cache(key,saved,payload) VALUES (?,?,?)').run(key, saved, JSON.stringify(points));
}

test('reuses closed 1.0.9 chart days and verifies stale history before counting it', async () => {
  seedLegacy(session.region, plant, clock - 1, [
    { key: isoDay(25), value: '0' },
    { key: isoDay(26), value: 11 },
    { key: isoDay(27), value: 240 },
    { key: today, value: 300, partial: true },
  ]);
  seedLegacy('us', plant, clock, [{ key: isoDay(24), value: 500 }]);
  seedLegacy(session.region, '46', clock, [{ key: isoDay(24), value: 600 }]);

  expect(await load(today, undefined, false)).toEqual(result(isoDay(26), 11, 2));
  expect(fetch).not.toHaveBeenCalled();
  expect(rows().map(({ day, kwh, final }) => [day, kwh, final])).toEqual([
    [isoDay(25), 0, 1],
    [isoDay(26), 11, 1],
    [isoDay(27), 240, 0],
  ]);

  fetch.mockResolvedValueOnce(series([point(isoDay(27), 8), point(today, 1)]));
  expect(await load()).toEqual(result(isoDay(26), 11, 4));
  expect(ranges()).toEqual([[isoDay(22), today]]);
  expect(rows().find(row => row.day === isoDay(27))).toMatchObject({ kwh: 8, final: 1 });
});

test('maintains coverage while offline or rate limited and resumes after the server retry time', async () => {
  const observed = { day: today, kwh: 4 };
  fetch.mockRejectedValueOnce(new TypeError('offline'));
  expect(await load(today, observed)).toEqual(result(today, 4, 1));
  expect(await load(today, observed)).toEqual(result(today, 4, 1));
  expect(fetch).toHaveBeenCalledTimes(1);

  jest.setSystemTime(clock + refreshInterval);
  fetch.mockResolvedValueOnce({ status: 429, headers: { get: () => '900' } });
  expect(await load(today, observed)).toEqual(result(today, 4, 1));
  const retryAt = clock + refreshInterval + 900_000;
  expect(await readRetryAfter(session.region + '/' + session.serial)).toBe(retryAt);
  jest.setSystemTime(retryAt - 1);
  expect(await load(today, observed)).toEqual(result(today, 4, 1));
  expect(fetch).toHaveBeenCalledTimes(2);

  jest.setSystemTime(retryAt);
  fetch.mockResolvedValueOnce(series([point(isoDay(27), 14)]));
  expect(await load(today, observed)).toEqual(result(isoDay(27), 14, 2));
  expect(ranges()).toEqual(Array.from({ length: 3 }, () => [isoDay(21), isoDay(27)]));
});

test('rejects mismatched plant replies and isolates valid observations by region and plant', async () => {
  fetch.mockResolvedValueOnce(series([point(today, 90)], { plant_id: '46' }))
    .mockResolvedValueOnce(series([point(today, 80)], {}, { plant_id: '46' }))
    .mockResolvedValueOnce(series([point(today, 7)]))
    .mockResolvedValueOnce({ status: 302 });
  expect(await load()).toEqual(result(null, null, 0));
  jest.setSystemTime(clock + refreshInterval);
  expect(await load()).toEqual(result(null, null, 0));
  expect(rows()).toEqual([]);
  jest.setSystemTime(clock + 2 * refreshInterval);
  expect(await load()).toEqual(result(today, 7, 1));

  const wrongRegion = { ...session, region: 'us' };
  const signal = new AbortController().signal;
  expect(await loadPlantBestDay(wrongRegion, plant, today, signal)).toEqual(result(null, null, 0));
  expect(fetch.mock.calls[3][0]).toMatch(/^https:\/\/openapi-us\.growatt\.com\/v1\/plant\/energy\?/);
  expect(await loadPlantBestDay(session, '46', today, signal, undefined, false)).toEqual(result(null, null, 0));
  expect(await load(today, undefined, false)).toEqual(result(today, 7, 1));
});

test('isolates a new plant month from earlier winners and never requests prior-month dates', async () => {
  fetch.mockResolvedValueOnce(series([point(isoDay(27), 80), point(isoDay(26), 85)]));
  expect(await load()).toEqual(result(isoDay(26), 85, 2));

  const december = '2026-12-01';
  jest.setSystemTime(Date.parse(december + 'T12:00:00Z'));
  expect(await load(december, { day: isoDay(30), kwh: 120 }, false)).toEqual(result(null, null, 0, 1));
  fetch.mockResolvedValueOnce(series([point(isoDay(30), 150), point(december, 0)]));
  expect(await load(december)).toEqual(result(december, 0, 1, 1));
  expect(ranges().at(-1)).toEqual([december, december]);
  expect(await load(today, undefined, false)).toEqual(result(isoDay(26), 85, 2));
});

test('discards the daily series when the caller cancels while the response is being read', async () => {
  const controller = new AbortController();
  let beginRead;
  let finishRead;
  const reading = new Promise(resolve => { beginRead = resolve; });
  const body = new Promise(resolve => { finishRead = resolve; });
  const reply = series([point(isoDay(27), 200), point(today, 300)]);
  fetch.mockResolvedValueOnce({
    ...reply,
    json: () => {
      beginRead();
      return body;
    },
  });
  const refresh = loadPlantBestDay(session, plant, today, controller.signal);
  await reading;
  controller.abort();
  finishRead(await reply.json());

  await expect(refresh).rejects.toThrow(/cancel/i);
  expect(rows()).toEqual([]);
  expect(await load(today, undefined, false)).toEqual(result(null, null, 0));
});
