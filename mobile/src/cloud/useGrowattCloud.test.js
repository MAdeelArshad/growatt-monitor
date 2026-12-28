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
  api.accountDevices.mockResolvedValue([{ serial, plant: 'Roof' }]);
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
