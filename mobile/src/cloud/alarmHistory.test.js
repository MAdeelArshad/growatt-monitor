import {DatabaseSync} from 'node:sqlite';
import {open} from '@op-engineering/op-sqlite';
import {clearCloudCache, readRetryAfter} from '../model/cloudCache';
import {loadAlarmHistory, loadDailyAlarms} from './alarmHistory';

jest.mock('@op-engineering/op-sqlite', () => ({open: jest.fn()}));
const session = {region: 'us', serial: 'TEST000001', family: 'max', token: 'test-only'};
const day = '2026-12-28';
const now = Date.parse(day + 'T12:00:00Z');
const interval = 300000;
const signal = () => new AbortController().signal;
const response = data => ({ok: true, status: 200, json: async () => ({error_code: 0, data})});
const alarm = i => ({alarm_code: i, alarm_message: 'Event ' + i, start_time: day + ' 10:00:00.0', end_time: null});
let sql;
beforeAll(() => {
  sql = new DatabaseSync(':memory:');
  let previous = Promise.resolve();
  open.mockReturnValue({transaction: fn => {
    const run = previous.then(async () => {
      sql.exec('BEGIN');
      try { await fn({execute: async (q, p = []) => ({rows: sql.prepare(q).all(...p)})}); sql.exec('COMMIT'); }
      catch (error) { sql.exec('ROLLBACK'); throw error; }
    });
    previous = run.catch(() => {});
    return run;
  }});
});
beforeEach(async () => {
  jest.useFakeTimers({now});
  await clearCloudCache();
  sql.exec('DELETE FROM production_requests');
  sql.exec('DELETE FROM request_limits');
  global.fetch = jest.fn();
});
afterEach(() => { jest.useRealTimers(); });
afterAll(() => sql.close());

test('a thirty-day window grows one checked day per eligible refresh and shares the route with ordinary polling', async () => {
  fetch.mockResolvedValueOnce(response({max_sn: session.serial, alarms: [alarm(12)]}))
    .mockResolvedValueOnce(response({alarms: []}));
  const get = () => loadAlarmHistory(session, '2026-11-29', day, signal());
  const today = await get();
  expect(today.days).toEqual([{day, alarms: [{code: 12, message: 'Event 12', started: day + ' 10:00:00.0', ended: null}]}]);
  expect(today.retryAt).toBe(now + interval);
  expect(fetch.mock.calls[0][1].body).toContain('max_sn=TEST000001&date=2026-12-28&page=1&perpage=100');
  expect((await get()).days).toEqual(today.days);
  jest.setSystemTime(now + interval);
  expect(await loadDailyAlarms(session, day, signal())).toEqual(today.days[0].alarms);
  const later = await get();
  expect(later.days).toEqual([...today.days, {day: '2026-12-27', alarms: []}]);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1][1].body).toContain('date=2026-12-27');
});

test('a paginated day becomes checked only after every page has been received', async () => {
  const rows = Array.from({length: 100}, (_, i) => alarm(i));
  fetch.mockResolvedValueOnce(response({alarms: rows, count: '102'}))
    .mockResolvedValueOnce(response({alarms: [alarm(100), alarm(101)], count: 102}));
  const get = () => loadAlarmHistory(session, day, day, signal());
  expect((await get()).days).toEqual([]);
  expect((await get()).days).toEqual([]);
  jest.setSystemTime(now + interval);
  const complete = await get();
  expect(fetch.mock.calls[1][1].body).toContain('page=2');
  expect(complete.days[0].alarms.map(a => a.code)).toEqual(Array.from({length:102}, (_,i)=>i));
});

test('a server cooldown keeps prior confirmed dates, survives sign-out, and isolates inverter and region data', async () => {
  fetch.mockResolvedValueOnce(response({alarms: [alarm(3)]})).mockResolvedValueOnce({ok: false, status: 429,
    headers: {get: () => '900'}});
  const get = s => loadAlarmHistory(s, '2026-12-26', day, signal());
  const first = await get(session);
  jest.setSystemTime(now + interval);
  const limited = await get(session);
  expect(limited.days).toEqual(first.days);
  expect(limited.retryAt).toBe(now + 1200000);
  expect(limited.notice).toBeTruthy();
  expect(await readRetryAfter('us/TEST000001')).toBe(limited.retryAt);
  expect((await get(session)).days).toEqual(first.days);
  expect((await get({...session, serial:'TEST000002'})).days).toEqual([]);
  fetch.mockRejectedValueOnce(new Error('offline'));
  expect((await get({...session, region:'au'})).days).toEqual([]);
  await clearCloudCache();
  expect((await get(session)).days).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(3);
});

test('a mismatched inverter or an interrupted page cannot produce a checked day', async () => {
  fetch.mockResolvedValueOnce(response({alarms: [{...alarm(9), deviceSn: 'OTHER'}]}));
  expect((await loadAlarmHistory(session, day, day, signal())).days).toEqual([]);
  jest.setSystemTime(now + interval);
  const controller = new AbortController();
  fetch.mockImplementationOnce(async () => { controller.abort(); return response({alarms: []}); });
  await expect(loadAlarmHistory(session, day, day, controller.signal)).rejects.toThrow();
  expect((await loadAlarmHistory(session, day, day, signal())).days).toEqual([]);
});
