import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import * as Keychain from 'react-native-keychain';
import * as api from './api';
import * as cache from '../model/cloudCache';
import { useGrowattCloud } from './useGrowattCloud';

jest.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: () => ({ remove() {} }),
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
  expect(api.cloudReading).not.toHaveBeenCalled();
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
