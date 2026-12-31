import { DatabaseSync } from 'node:sqlite';
import { open } from '@op-engineering/op-sqlite';
import { clearCloudCache } from '../model/cloudCache';
import { decodeCloudReading } from './api';
import * as history from './productionHistory';
import * as bestDay from './plantBestDay';

jest.mock('@op-engineering/op-sqlite', () => ({ open: jest.fn() }));
const session = { region: 'au', token: 'fixture', serial: 'INVERTER01', family: 'max', apiVersion: 'v4' };
const signal = () => new AbortController().signal;
const response = (data, v = 'v1') => ({
  ok: true,
  status: 200,
  json: async () => ({ [v === 'v4' ? 'code' : 'error_code']: 0, data }),
});
let sql;
const clock = Date.parse('2026-11-28T12:00:00Z');
beforeAll(() => {
  sql = new DatabaseSync(':memory:');
  let pending = Promise.resolve();
  open.mockReturnValue({
    execute: async (q, p = []) => ({ rows: sql.prepare(q).all(...p) }),
    transaction: fn => {
      const result = pending.then(() =>
        fn({ execute: async (query, params = []) => ({ rows: sql.prepare(query).all(...params) }) }),
      );
      pending = result.catch(() => {});
      return result;
    },
  });
});
beforeEach(async () => {
  jest.useFakeTimers({ now: clock });
  await clearCloudCache();
  sql.prepare('DELETE FROM request_limits').run();
  sql.prepare('DELETE FROM production_requests').run();
  global.fetch = jest.fn();
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});
afterAll(() => sql.close());

test('annual energy uses the AC counter from the selected inverter', () => {
  const report = decodeCloudReading(
    {
      data: {
        deviceSn: session.serial,
        time: '2026-11-28 12:00:00',
        eacTotal: 1500,
        eacYear: '120.1',
        eacToday: 4,
      },
    },
    session.serial,
    new Date(clock).toISOString(),
  );
  expect(report.yearKwh).toBe(120.1);
});

const plantMapping = () => response({ device_sn: session.serial, plant: { plant_id: 45 } });
const overview = (includeYear = true, month = '2026-11') =>
  history.loadPlantOverviewTotals(session, month, includeYear, signal());
const total = (kwh, retrievedAt = clock) => ({ kwh, retrievedAt });

test('one current plant overview request supplies both official totals, including zero', async () => {
  fetch.mockResolvedValueOnce(plantMapping()).mockResolvedValueOnce(
    response({ last_update_time: '2026-11-28 11:00:00', monthly_energy: '0', yearly_energy: '105.6' }),
  );
  expect(await overview(false)).toMatchObject({ month: total(0), year: null });
  jest.setSystemTime(clock + 240000);
  expect(await overview()).toMatchObject({ month: total(0), year: total(105.6) });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1][0]).toBe('https://openapi-au.growatt.com/v1/plant/data?plant_id=45');
  expect(fetch.mock.calls[0][0]).toBe('https://openapi-au.growatt.com/v1/plant/sn_plant');
  expect(fetch.mock.calls[0][1].body).toBe('device_sn=' + session.serial);
});

test('a fresh plant card suppresses both overview and missing-day requests until the original expiry', async () => {
  const today = '2026-11-28';
  const card = () => history.loadPlantOverviewTotals(session, '2026-11', false, signal(), today);
  fetch.mockResolvedValueOnce(plantMapping()).mockResolvedValueOnce(response({
    last_update_time: today, today_energy: 3, monthly_energy: 44,
  }));
  await overview(false); // Today's date becomes available after the plant time zone is known.
  jest.setSystemTime(clock + 299999);
  const cached = await card();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(cached).toMatchObject({
    month: total(44), bestDay: {day: today, kwh: 3, coveredDays: 1}, refreshAt: clock + 300000,
  });
  jest.setSystemTime(clock + 300000);
  fetch.mockResolvedValueOnce(response({last_update_time: today, today_energy: 4, monthly_energy: 45}))
    .mockResolvedValueOnce(response({time_unit: 'day', energys: [{date: '2026-11-27', energy: 8}]}));
  const updated = await card();
  expect(updated).toMatchObject({
    month: total(45, clock + 300000), bestDay: {day: '2026-11-27', kwh: 8, coveredDays: 2},
    refreshAt: clock + 600000,
  });
  expect(fetch).toHaveBeenCalledTimes(4);
});

test('missing fields and offline or rate-limited refreshes preserve each available total and retrieval time', async () => {
  fetch.mockResolvedValueOnce(plantMapping()).mockResolvedValueOnce(
    response({ last_update_time: '2026-11-28', monthly_energy: '41', yearly_energy: '' }),
  );
  expect(await overview()).toMatchObject({ month: total(41), year: null });
  jest.setSystemTime(clock + 300000);
  fetch.mockResolvedValueOnce(response({ last_update_time: '2026-11-28', yearly_energy: '512' }));
  const values = { month: total(41), year: total(512, clock + 300000) };
  expect(await overview()).toMatchObject(values);
  jest.setSystemTime(clock + 600000);
  fetch.mockRejectedValueOnce(new TypeError('network unavailable'));
  expect(await overview()).toMatchObject(values);
  expect(await overview()).toEqual({ ...values, retryAt: clock + 900000 });
  expect(fetch).toHaveBeenCalledTimes(4);
});

test('a cached month never rolls into the next month, while a same-year observation still supplies the annual total', async () => {
  jest.setSystemTime(Date.parse('2026-11-30T23:59:00Z'));
  const november = Date.now();
  fetch.mockResolvedValueOnce(plantMapping()).mockResolvedValueOnce(
    response({ last_update_time: '2026-11-30 23:45:00', monthly_energy: 41, yearly_energy: 502 }),
  );
  expect(await overview()).toMatchObject({ month: total(41, november), year: total(502, november) });
  jest.setSystemTime(november + 120000);
  expect(await overview(true, '2026-12')).toMatchObject({ month: null, year: total(502, november) });
  jest.setSystemTime(november + 300000);
  fetch.mockResolvedValueOnce(
    response({ last_update_time: '2026-11-30 23:55:00', monthly_energy: 42, yearly_energy: 503 }),
  );
  expect(await overview(true, '2026-12')).toMatchObject({ month: null, year: total(503, Date.now()) });
  jest.setSystemTime(Date.parse('2027-01-01T18:00:00Z'));
  fetch.mockResolvedValueOnce(plantMapping()).mockResolvedValueOnce(
    response({ last_update_time: '2026-12-31', monthly_energy: 21, yearly_energy: 524 }),
  );
  expect(await overview(true, '2027-01')).toMatchObject({ month: null, year: null });
});

test('rejects a mismatched plant and does not attribute undated or future totals to this month', async () => {
  fetch.mockResolvedValueOnce(plantMapping()).mockResolvedValueOnce(
    response({ plant_id: 46, last_update_time: '2026-11-28', monthly_energy: 99 }),
  );
  await expect(overview()).rejects.toThrow(/plant/i);
  for (const timestamp of [undefined, '2026-12-02']) {
    jest.setSystemTime(Date.now() + 300000);
    fetch.mockResolvedValueOnce(response({ last_update_time: timestamp, monthly_energy: 9, yearly_energy: 10 }));
    expect(await overview()).toMatchObject({ month: null, year: null });
  }
  expect(await overview(true, '2025-11')).toMatchObject({ month: null, year: null });
  expect(fetch).toHaveBeenCalledTimes(4);
});

function seedCache(key, value) {
  sql.prepare('INSERT INTO production_cache(key,saved,payload) VALUES(?,?,?)').run(
    session.region + '/' + session.serial + '/' + key, clock, JSON.stringify(value));
}

test.each([true, false])('offline legacy chart fallback requires every month from January for YTD (complete = %s)', async complete => {
  const months = Array.from({ length: 11 }, (_, index) => ({
    key: '2026-' + String(index + 1).padStart(2, '0'),
    value: index,
  }));
  seedCache('plant', '45');
  seedCache('plant/45/month/2026-01-01/2026-12-31', complete ? months : months.filter(m => m.key !== '2026-02'));
  jest.setSystemTime(clock + 3600000);
  fetch.mockRejectedValueOnce(new TypeError('offline'));
  expect(await overview()).toMatchObject({ month: total(10), year: complete ? total(55) : null });
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['https://openapi-au.growatt.com/v1/plant/data?plant_id=45']);
});

test('a durable quota denial returns an exact cached plant year and no invented month', async () => {
  seedCache('plant', '45');
  seedCache('plant/45/year/2022-01-01/2026-12-31', [{key: '2026', value: 0}]);
  const until = clock + 86400000;
  sql.prepare('INSERT INTO request_limits(scope,retry_at) VALUES(?,?)').run(session.region + '/' + session.serial, until);
  expect(await overview()).toMatchObject({ month: null, year: total(0), retryAt: until });
  expect(await overview(false)).toMatchObject({ month: null, year: null, retryAt: until });
  expect(fetch).not.toHaveBeenCalled();
});

test('a new verified plant mapping cannot inherit cached production from the old plant', async () => {
  fetch.mockResolvedValueOnce(plantMapping()).mockResolvedValueOnce(
    response({ last_update_time: '2026-11-28 06:00:00', monthly_energy: 17, yearly_energy: 100 }),
  );
  expect(await overview()).toMatchObject({ month: total(17), year: total(100) });
  jest.setSystemTime(clock + 86400000);
  fetch.mockResolvedValueOnce(response({ plant: { plant_id: 46 } }))
    .mockRejectedValueOnce(new TypeError('offline'));
  expect(await overview()).toMatchObject({ month: null, year: null });
  expect(fetch.mock.calls[3][0]).toContain('plant/data?plant_id=46');
});

test('defers daily plant identity revalidation until the cached production expires', async () => {
  seedCache('plant', '45');
  jest.setSystemTime(clock + 86400000 - 60000);
  const overviewAt = Date.now();
  fetch.mockResolvedValueOnce(response({last_update_time: '2026-11-29', monthly_energy: 51}));
  expect((await overview()).month).toEqual(total(51, overviewAt));
  jest.setSystemTime(overviewAt + 240000);
  expect((await overview()).month).toEqual(total(51, overviewAt));
  expect(fetch).toHaveBeenCalledTimes(1);
  jest.setSystemTime(overviewAt + 300000);
  fetch.mockResolvedValueOnce(response({plant: {plant_id: 46}})).mockResolvedValueOnce(
    response({plant_id: 46, last_update_time: '2026-11-29', monthly_energy: 12}),
  );
  expect((await overview()).month).toEqual(total(12, Date.now()));
  expect(fetch.mock.calls[2][0]).toContain('plant/data?plant_id=46');
});

test('only a plausible current plant day enables backfill, reusing daily energy from the verified overview', async () => {
  const coverage = {day: '2026-11-25', kwh: 27, coveredDays: 20, elapsedDays: 28};
  const load = jest.spyOn(bestDay, 'loadPlantBestDay').mockResolvedValue(coverage);
  fetch.mockResolvedValueOnce(plantMapping()).mockResolvedValueOnce(
    response({plant_id: 45, last_update_time: '2026-11-28 11:00:00', today_energy: '0', monthly_energy: 19}),
  );
  const date = '2026-11-28';
  const active = signal();
  for (const invalidDay of [undefined, '2026-11-01', '2026-12-01', '2026-11-28 11:00:00']) {
    expect(await history.loadPlantOverviewTotals(session, '2026-11', false, active, invalidDay))
      .toMatchObject({month: total(19), year: null});
  }
  expect(load).not.toHaveBeenCalled();
  expect(await history.loadPlantOverviewTotals(session, '2026-11', false, active, date))
    .toMatchObject({month: total(19), year: null, bestDay: coverage});
  expect(load).toHaveBeenCalledWith(session, '45', date, active, {day: date, kwh: 0}, false);
  expect(fetch).toHaveBeenCalledTimes(2);

  jest.setSystemTime(clock + 300000);
  fetch.mockRejectedValueOnce(new TypeError('offline'));
  expect(await history.loadPlantOverviewTotals(session, '2026-11', false, active, date))
    .toMatchObject({month: total(19), bestDay: coverage});
  expect(load).toHaveBeenLastCalledWith(session, '45', date, active, {day: date, kwh: 0}, false);
});

test('best-day failures preserve current totals and cancellation still propagates', async () => {
  const controller = new AbortController();
  const load = jest.spyOn(bestDay, 'loadPlantBestDay').mockRejectedValueOnce(Error('cache unavailable'));
  fetch.mockResolvedValueOnce(plantMapping()).mockResolvedValueOnce(
    response({last_update_time: '2026-11-28', yearly_energy: 50}),
  );
  const refresh = () => history.loadPlantOverviewTotals(session, '2026-11', true, controller.signal, '2026-11-28');
  expect(await refresh()).toMatchObject({month: null, year: total(50)});
  load.mockImplementationOnce(async () => {
    controller.abort();
    throw Error('aborted');
  });
  await expect(refresh()).rejects.toThrow(/cancel/i);
});

test('plant energy reservations respect the rolling ten-request limit and account retry-after', async () => {
  const reserve = () => history.reserveHistoryRequest(session, 'plant/energy', signal(), 10);
  for (let n = 0; n < 10; n++) {
    jest.setSystemTime(clock + n * 300000);
    await reserve();
  }
  jest.setSystemTime(clock + 10 * 300000);
  await expect(reserve()).rejects.toMatchObject({retryAt: clock + 86400000});
  jest.setSystemTime(clock + 86400000);
  await reserve();
  const until = clock + 2 * 86400000;
  sql.prepare('INSERT INTO request_limits(scope,retry_at) VALUES(?,?)').run(session.region + '/' + session.serial, until);
  await expect(reserve()).rejects.toMatchObject({retryAt: until});
});
