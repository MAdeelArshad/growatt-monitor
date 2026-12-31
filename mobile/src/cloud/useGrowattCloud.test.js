import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { AppState } from 'react-native';
import * as Keychain from 'react-native-keychain';
import * as api from './api';
import * as cache from '../model/cloudCache';
import { useGrowattCloud } from './useGrowattCloud';
import { productionReport } from './reportProduction';

jest.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: jest.fn(() => ({ remove() {} })),
  },
}));
jest.mock('react-native-keychain', () => ({
  getGenericPassword: jest.fn(),
  setGenericPassword: jest.fn(),
  resetGenericPassword: jest.fn(),
  ACCESSIBLE: { WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'device' },
}));
jest.mock('../model/cloudCache', () => ({
  readCloudCache: jest.fn(),
  readRetryAfter: jest.fn(),
  saveRetryAfter: jest.fn(),
  writeCloudCache: jest.fn(),
  clearCloudCache: jest.fn(),
}));
jest.mock('./api', () => ({
  ...jest.requireActual('./api'),
  cloudReading: jest.fn(),
  accountDevices: jest.fn(),
}));
const serial = 'TEST001234';
jest.mock('./plantUtcOffsets', () => ({plantUtcOffsets: {TEST001234: '+05:00'}}));

test('repairs old cache timestamps for this plant, including retained power, while respecting the cached poll interval', async () => {
  jest.setSystemTime(new Date('2026-12-29T06:15:40Z'));
  const oldAt = '2026-12-29T03:15:04.062Z';
  const saved = {serial, acW: null, at: oldAt, plantTime:'2026-12-29 11:15:04',
    receivedAt:'2026-12-29T06:15:23Z', groups:[{id:'grid', rows:[], at:oldAt}],
    lastPower:{acW:3288.5, at:'2026-12-29T03:14:04Z', plantTime:'2026-12-29 11:14:04'}};
  cache.readCloudCache.mockResolvedValue(JSON.stringify(saved));
  Keychain.getGenericPassword.mockResolvedValue({password: JSON.stringify({region:'global', serial, token:'fixture'})});
  await act(async () => { root = TestRenderer.create(<Probe />); });
  expect(result.cloud.at).toBe('2026-12-29T06:15:04.000Z');
  expect(result.cloud.fromCache).toBe(true);
  expect(result.cloud.groups[0].at).toBe(result.cloud.at);
  expect(result.cloud.lastPower.at).toBe('2026-12-29T06:14:04.000Z');
  expect(api.cloudReading).not.toHaveBeenCalled();
});

test('a local reconnect keeps the same production request in flight after Wi-Fi power is verified', async () => {
  cache.readCloudCache.mockResolvedValue(null);
  Keychain.getGenericPassword.mockResolvedValue({password: JSON.stringify({region:'global', serial, token:'fixture'})});
  let complete;
  api.cloudReading.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  await act(async () => { root = TestRenderer.create(<Probe />); });
  const signal = api.cloudReading.mock.calls[0][3];
  await act(async () => { root.update(<Probe status="connecting" />); });
  await act(async () => { root.update(<Probe status="live" sample={{at: new Date().toISOString()}} />); });
  expect(signal.aborted).toBe(false);
  await act(async () => { complete({serial, acW:1900, at:new Date().toISOString(), receivedAt:new Date().toISOString(), groups:[]}); });
  expect(result.cloud.acW).toBe(1900);
  expect(api.cloudReading).toHaveBeenCalledTimes(1);
});
let result, root;
function Probe({ sample = null, status = 'stale' }) {
  result = useGrowattCloud({ host: '192.168.1.7', serial }, sample, status);
  return null;
}
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  cache.readRetryAfter.mockResolvedValue(0);
  cache.saveRetryAfter.mockResolvedValue();
});

test.each([
  {token: 'bad\u0000header'},
  {apiVersion: 'unsupported'},
  {serial: 1234567890},
])('requires valid credentials on restore before making cloud requests', async changed => {
  Keychain.getGenericPassword.mockResolvedValue({
    password: JSON.stringify({region: 'global', serial, token: 'test-only', ...changed}),
  });
  await act(async () => { root = TestRenderer.create(<Probe />); });
  expect(result.account).toBeNull();
  expect(result.restoreError).toMatch(/reconnect/i);
  expect(api.cloudReading).not.toHaveBeenCalled();
});
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  root = null;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test('restores authorized account offline, selects fresh local identity, falls back with a saved timestamp and backs off', async () => {
  const last = {
    serial,
    receivedAt: new Date(Date.now() - 3600000).toISOString(),
    acW: 532,
    groups: [],
  };
  cache.readCloudCache.mockResolvedValue(JSON.stringify(last));
  Keychain.getGenericPassword.mockResolvedValue({
    password: JSON.stringify({ region: 'global', serial, token: 'test-only' }),
  });
  api.cloudReading.mockRejectedValue(Error('Growatt temporarily unavailable'));
  const sample = { at: new Date().toISOString() };
  await act(async () => {
    root = TestRenderer.create(<Probe sample={sample} status="live" />);
  });
  expect(result.source).toBe('local');
  expect(api.cloudReading).toHaveBeenCalledTimes(1);
  await act(async () => {
    root.update(<Probe sample={sample} />);
  });
  expect(result.source).toBe('cloud');
  expect(result.cloud).toMatchObject(last);
  expect(result.cloudError).toMatch(/unavailable/);
  await act(async () => {
    jest.advanceTimersByTime(60_000);
  });
  expect(api.cloudReading).toHaveBeenCalledTimes(1);
  await act(async () => {
    root.update(
      <Probe sample={{ at: new Date().toISOString() }} status="live" />,
    );
  });
  expect(result.source).toBe('local');
});

test('home Wi-Fi refreshes stale cloud production without fetching alarms, and the next refresh is due five minutes after receipt', async () => {
  const start = Date.parse('2026-12-29T07:00:00Z');
  jest.setSystemTime(start);
  const day = '2026-12-29';
  const saved = {serial, at: '2026-12-29T06:41:15Z', receivedAt: new Date(start - 299000).toISOString(),
    groups: [], todayKwh: 10, alarmDay: day, alarms: [{code: 25, message: 'No utility'}]};
  cache.readCloudCache.mockResolvedValue(JSON.stringify(saved));
  Keychain.getGenericPassword.mockResolvedValue({password: JSON.stringify({region: 'global', serial, token: 'fixture'})});
  const loadAlarms = jest.spyOn(require('./alarmHistory'), 'loadDailyAlarms').mockResolvedValue([]);
  let resolveLatest;
  const latest = new Promise(resolve => { resolveLatest = resolve; });
  api.cloudReading.mockImplementationOnce(() => latest);
  const sample = {at: new Date(start).toISOString()};
  await act(async () => { root = TestRenderer.create(<Probe sample={sample} status="live" />); });
  expect(result.cloud.todayKwh).toBe(10);
  await act(async () => { await jest.advanceTimersByTimeAsync(999); });
  expect(api.cloudReading).not.toHaveBeenCalled();
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  expect(api.cloudReading).toHaveBeenCalledTimes(1);
  const readAlarms = api.cloudReading.mock.calls[0][7];
  const signal = api.cloudReading.mock.calls[0][3];
  expect(await readAlarms(day, signal)).toEqual(saved.alarms);
  expect(await readAlarms('2026-12-30', signal)).toBeNull();
  expect(loadAlarms).not.toHaveBeenCalled();
  await act(async () => {
    await jest.advanceTimersByTimeAsync(4000);
    resolveLatest({...saved, todayKwh: 12, receivedAt: new Date().toISOString()});
  });
  expect(result.cloud.todayKwh).toBe(12);
  expect(result.cloud.at).toBe(saved.at);
  expect(cache.writeCloudCache).toHaveBeenCalledTimes(1);
  await act(async () => { root.update(<Probe />); });
  await act(async () => { await jest.advanceTimersByTimeAsync(299999); });
  expect(api.cloudReading).toHaveBeenCalledTimes(1);
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  expect(api.cloudReading).toHaveBeenCalledTimes(2);
  await api.cloudReading.mock.calls[1][7](day, api.cloudReading.mock.calls[1][3]);
  expect(loadAlarms).toHaveBeenCalledTimes(1);
});

test('returning to the foreground reuses the remaining five-minute window and skips background refreshes', async () => {
  const start = Date.now();
  const receivedAt = new Date(start - 240000).toISOString();
  const snapshot = {serial, todayKwh: 10, at: receivedAt, receivedAt, groups: []};
  cache.readCloudCache.mockResolvedValue(JSON.stringify(snapshot));
  Keychain.getGenericPassword.mockResolvedValue({password: JSON.stringify({region:'global', serial, token:'fixture'})});
  api.cloudReading.mockImplementation(async () => ({...snapshot, todayKwh: 13, receivedAt: new Date().toISOString()}));
  await act(async () => { root = TestRenderer.create(<Probe />); });
  const change = AppState.addEventListener.mock.calls[0][1];
  await act(async () => { change('background'); });
  await act(async () => { await jest.advanceTimersByTimeAsync(15000); });
  await act(async () => { change('active'); });
  await act(async () => { await jest.advanceTimersByTimeAsync(44999); });
  expect(api.cloudReading).not.toHaveBeenCalled();
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  expect(result.cloud.todayKwh).toBe(13);
  await act(async () => { change('background'); });
  await act(async () => { await jest.advanceTimersByTimeAsync(600000); });
  expect(api.cloudReading).toHaveBeenCalledTimes(1);
  await act(async () => { change('active'); });
  expect(api.cloudReading).toHaveBeenCalledTimes(2);
});

test('a failed retry-limit lookup cannot expire a fresh saved inverter report', async () => {
  const receivedAt = new Date().toISOString();
  cache.readCloudCache.mockResolvedValue(JSON.stringify({serial, receivedAt, groups: [], totalKwh: 3456}));
  cache.readRetryAfter.mockImplementation(async key => {
    if (key !== 'login') throw Error('retry-limit query failed');
    return 0;
  });
  Keychain.getGenericPassword.mockResolvedValue({password: JSON.stringify({region: 'global', serial, token: 'fixture'})});
  await act(async () => { root = TestRenderer.create(<Probe />); });
  expect(result.cloud.totalKwh).toBe(3456);
  expect(api.cloudReading).not.toHaveBeenCalled();
});
test('requires verified selection, stores token securely, and discards a late response after logout', async () => {
  let finish;
  Keychain.getGenericPassword.mockResolvedValue(false);
  Keychain.setGenericPassword.mockResolvedValue(true);
  cache.readCloudCache.mockResolvedValue(null);
  cache.clearCloudCache.mockResolvedValue();
  api.accountDevices.mockResolvedValue([
    { serial, plant: 'Roof', apiVersion: 'v4', family: 'max' },
  ]);
  api.cloudReading.mockImplementation(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  await act(async () => {
    root = TestRenderer.create(<Probe />);
  });
  await act(async () => {
    await result.authenticate('global', 'secret-demo');
  });
  await expect(result.select('WRONG00000')).rejects.toThrow('Choose');
  await act(async () => {
    await result.select(serial);
  });
  expect(result.account).toEqual({ region: 'global', serial });
  expect(Keychain.setGenericPassword).toHaveBeenCalledTimes(1);
  expect(
    JSON.parse(Keychain.setGenericPassword.mock.calls[0][1]),
  ).toMatchObject({ apiVersion: 'v4', family: 'max' });
  expect(api.cloudReading).toHaveBeenCalledWith(
    'global',
    'secret-demo',
    serial,
    expect.anything(),
    'v4',
    'max',
    null,
    expect.any(Function),
  );
  await act(async () => {
    await result.signOut();
  });
  await act(async () => {
    finish({ serial, acW: 19, groups: [] });
  });
  expect(result.account).toBe(null);
  expect(result.cloud).toBe(null);
  expect(cache.writeCloudCache).not.toHaveBeenCalled();
});

test('persists a server cooldown on the phone and rejects another sign-in before making a network request', async () => {
  Keychain.getGenericPassword.mockResolvedValue(false);
  const retryAt = Date.now() + 8 * 60_000;
  api.accountDevices.mockRejectedValueOnce(
    new api.GrowattRateLimitError(retryAt),
  );
  await act(async () => {
    root = TestRenderer.create(<Probe />);
  });
  await act(async () => {
    await expect(
      result.authenticate('global', 'fixture-token'),
    ).rejects.toThrow();
  });
  expect(cache.saveRetryAfter).toHaveBeenCalledWith('login', retryAt);
  expect(result.loginRetryAt).toBe(retryAt);
  await act(async () => {
    root.unmount();
  });
  cache.readRetryAfter.mockResolvedValue(retryAt);
  await act(async () => {
    root = TestRenderer.create(<Probe />);
  });
  expect(result.loginRetryAt).toBe(retryAt);
  await expect(result.authenticate('cn', 'fixture-token')).rejects.toThrow();
  expect(api.accountDevices).toHaveBeenCalledTimes(1);
  await act(async () => {
    jest.advanceTimersByTime(8 * 60_000 + 3000);
  });
  expect(result.loginRetryAt).toBeNull();
});

test('foreground local check defers the cloud and respects the saved cooldown until an automatic retry', async () => {
  const retryAt = Date.now() + 9 * 60_000;
  Keychain.getGenericPassword.mockResolvedValue({password: JSON.stringify({region:'global', serial, token:'fixture'})});
  cache.readCloudCache.mockResolvedValue(null);
  cache.readRetryAfter.mockImplementation(async key => key === 'login' ? 0 : retryAt);
  api.cloudReading.mockResolvedValue({serial, at:null, receivedAt:new Date().toISOString(), groups:[], acW:0});
  await act(async () => { root = TestRenderer.create(<Probe status="connecting" />); });
  expect(api.cloudReading).not.toHaveBeenCalled();
  await act(async () => { root.update(<Probe status="stale" />); });
  expect(result.cloudError).toContain('Automatic retry after');
  expect(result.cloudRetryAt).toBe(retryAt);
  await act(async () => { await jest.advanceTimersByTimeAsync(9 * 60_000 - 1); });
  expect(api.cloudReading).not.toHaveBeenCalled();
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  expect(api.cloudReading).toHaveBeenCalledTimes(1);
  expect(result.cloudRetryAt).toBeNull();
});

test('a partial overnight report keeps the last measured watts and their original timestamp', async () => {
  const saved = {serial, acW: 0, at: new Date(Date.now()-3600000).toISOString(), plantTime: null,
    receivedAt: new Date(Date.now()-3600000).toISOString(), groups: []};
  Keychain.getGenericPassword.mockResolvedValue({password: JSON.stringify({region:'global', serial, token:'fixture'})});
  cache.readCloudCache.mockResolvedValue(JSON.stringify(saved));
  api.cloudReading.mockResolvedValue({...saved, acW:null, at:new Date().toISOString(), receivedAt:new Date().toISOString()});
  await act(async () => { root = TestRenderer.create(<Probe />); });
  expect(result.cloud.lastPower).toEqual({acW:0, at:saved.at, plantTime:null});
  expect(JSON.parse(cache.writeCloudCache.mock.lastCall[2]).lastPower).toEqual(result.cloud.lastPower);
});

test('a power-only reply keeps yesterday’s production with its own time after saving and reopening', async () => {
  const lastAt = '2026-12-29T18:45:00.000Z';
  const nextAt = '2026-12-30T00:10:00Z';
  jest.setSystemTime(new Date(nextAt));
  const last = {serial, at: lastAt, plantTime: '2026-12-29 23:45:00', receivedAt: lastAt,
    acW: 0, todayKwh: 15.4, totalKwh: 869, groups: []};
  const latest = {...last, at: nextAt, plantTime: '2026-12-30 05:10:00', receivedAt: nextAt,
    acW: 200, todayKwh: null, totalKwh: null};
  cache.readCloudCache.mockResolvedValue(JSON.stringify(last));
  Keychain.getGenericPassword.mockResolvedValue({password: JSON.stringify({region: 'global', serial, token: 'fixture'})});
  api.cloudReading.mockResolvedValue(latest);
  await act(async () => { root = TestRenderer.create(<Probe />); });
  expect(result.cloud).toMatchObject(latest);
  expect(productionReport(result.cloud)).toMatchObject({todayKwh: 15.4, totalKwh: 869, at: lastAt, plantTime: last.plantTime});
  const persisted = cache.writeCloudCache.mock.lastCall[2];
  await act(async () => { root.unmount(); });
  cache.readCloudCache.mockResolvedValue(persisted);
  await act(async () => { root = TestRenderer.create(<Probe />); });
  expect(productionReport(result.cloud)).toMatchObject({todayKwh: 15.4, totalKwh: 869, plantTime: last.plantTime});
  expect(result.cloud.acW).toBe(200);
  expect(api.cloudReading).toHaveBeenCalledTimes(1);
});

test('confirmed device-offline replies check again at the normal cadence and clear on recovery', async () => {
  Keychain.getGenericPassword.mockResolvedValue({password: JSON.stringify({region: 'global', serial, token: 'fixture'})});
  cache.readCloudCache.mockResolvedValue(null);
  api.cloudReading.mockRejectedValue(new api.GrowattOfflineError());
  await act(async () => { root = TestRenderer.create(<Probe />); });
  for (let check = 0; check < 3; check++) {
    await act(async () => { await jest.advanceTimersByTimeAsync(5 * 60_000); });
    expect(result.offlineResponseAt).toBe(new Date().toISOString());
  }
  expect(api.cloudReading).toHaveBeenCalledTimes(4);
  api.cloudReading.mockResolvedValue({serial, groups: [], acW: 0, loggerLost: false, receivedAt: new Date().toISOString()});
  await act(async () => { await jest.advanceTimersByTimeAsync(5 * 60_000); });
  expect(result.offlineResponseAt).toBeNull();
  expect(result.cloud.loggerLost).toBe(false);
});

test('signed-in local mode can load plant totals, and signing out cancels active Events requests', async () => {
  const plantTotals = {month: {kwh: 517.2, retrievedAt: Date.now()}, year: null};
  const plantOverview = jest.spyOn(require('./productionHistory'), 'loadPlantOverviewTotals').mockResolvedValue(plantTotals);
  let finish;
  const alarmHistory = jest.spyOn(require('./alarmHistory'), 'loadAlarmHistory')
    .mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  cache.readCloudCache.mockResolvedValue(null);
  api.cloudReading.mockResolvedValue({serial,receivedAt:new Date().toISOString(),groups:[]});
  Keychain.getGenericPassword.mockResolvedValue({password:JSON.stringify({region:'global',serial,token:'fixture',apiVersion:'v4'})});
  await act(async () => { root = TestRenderer.create(<Probe sample={{at:new Date().toISOString()}} status="live"/>); });
  const signal = new AbortController().signal;
  await expect(result.plantOverviewTotals('2026-12', false, signal, '2026-12-13')).resolves.toEqual(plantTotals);
  expect(plantOverview).toHaveBeenCalledWith(expect.objectContaining({serial, region:'global'}),
    '2026-12', false, expect.anything(), '2026-12-13');
  const pending = result.alarmHistory('2026-12-12', '2026-12-13', signal).catch(e => e);
  await act(async () => { await result.signOut(); });
  expect(alarmHistory.mock.calls[0][3].aborted).toBe(true);
  finish({days:[]});
  expect((await pending).message).toMatch(/cancel/i);
  await expect(result.plantOverviewTotals('2026-12', false, signal)).rejects.toThrow();
  expect(api.cloudReading).toHaveBeenCalledTimes(1);
});

test('a server cooldown learned by the Events screen delays a scheduled live poll', async () => {
  Keychain.getGenericPassword.mockResolvedValue({password: JSON.stringify({region:'global',serial,token:'fixture'})});
  cache.readCloudCache.mockResolvedValue(null);
  api.cloudReading.mockResolvedValue({serial,at:new Date().toISOString(),receivedAt:new Date().toISOString(),groups:[]});
  await act(async () => { root = TestRenderer.create(<Probe />); });
  expect(api.cloudReading).toHaveBeenCalledTimes(1);
  const retryAt = Date.now()+900000;
  cache.readRetryAfter.mockResolvedValue(retryAt);
  await act(async () => { await jest.advanceTimersByTimeAsync(300000); });
  expect(api.cloudReading).toHaveBeenCalledTimes(1);
  expect(result.cloudRetryAt).toBe(retryAt);
});
