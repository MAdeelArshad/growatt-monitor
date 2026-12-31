import React from 'react';
import { AppState, Platform } from 'react-native';
import Renderer, { act } from 'react-test-renderer';
import { useLivePowerSession } from '../src/livePowerSession';

const startedAt = Date.parse('2026-12-28T08:00:00Z');
const serial = 'TEST000001';
const account = { serial, region: 'global' };
const time = seconds => startedAt + seconds * 1000;
const stamp = seconds => new Date(time(seconds)).toISOString();
const localReading = (seconds, acW, status = 'live') => ({
  target: { serial, host: '192.168.1.18' },
  status,
  sample: { at: stamp(seconds), acW, pvW: 9000 },
});
const cloudReading = (seconds, acW, overrides = {}) => ({
  serial,
  at: stamp(seconds),
  receivedAt: stamp(seconds),
  acW,
  plantTime: null,
  ...overrides,
});
const point = (seconds, acW, source) => ({ at: time(seconds), acW, source });
const noLocal = { target: null, status: 'unpaired', sample: null };

let tree, result, clock, changeState, initialAppState, removeListener;

function Probe({ local, remote, now }) {
  result = useLivePowerSession(local, remote, now);
  return null;
}

async function show(seconds, local = noLocal, cloud = null, remote = {}) {
  const now = time(seconds);
  clock.mockReturnValue(now);
  const element = (
    <Probe local={local} remote={{ account, cloud, ...remote }} now={now} />
  );
  await act(async () => {
    if (tree) tree.update(element);
    else tree = Renderer.create(element);
  });
}

async function transition(state, seconds) {
  clock.mockReturnValue(time(seconds));
  AppState.currentState = state;
  await act(async () => changeState(state));
}

beforeEach(() => {
  initialAppState = AppState.currentState;
  AppState.currentState = 'active';
  clock = jest.spyOn(Date, 'now').mockReturnValue(startedAt);
  removeListener = jest.fn();
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation((event, listener) => {
      if (event === 'change') changeState = listener;
      return { remove: removeListener };
    });
});

afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = null;
  changeState = undefined;
  AppState.currentState = initialAppState;
  jest.restoreAllMocks();
});

test('waits for new in-session measurements and starts empty on foreground resume', async () => {
  await show(0, localReading(-3, 3200), cloudReading(-60, 3100));
  expect(result.points).toEqual([]);
  await show(3, localReading(3, 3250));
  expect(result.points).toMatchObject([point(3, 3250, 'local')]);

  if (Platform.OS === 'ios') {
    await transition('inactive', 4);
    await transition('active', 5);
    expect(result.points).toMatchObject([point(3, 3250, 'local')]);
  }

  await transition('background', 6);
  await show(8, localReading(8, 3300));
  await transition('active', 10);
  expect(result.startedAt).toBe(time(10));
  expect(result.points).toEqual([]);
  await show(11, localReading(8, 3300));
  expect(result.points).toEqual([]);
  await show(13, localReading(13, 0));
  expect(result.points).toMatchObject([point(13, 0, 'local')]);

  await act(async () => tree.unmount());
  tree = null;
  expect(removeListener).toHaveBeenCalledTimes(1);
});

test('uses measured cloud AC power and rejects cached, retained, invalid, and repeated reports', async () => {
  await show(0);
  await show(30, noLocal, cloudReading(26, 6000, { fromCache: true }));
  await show(
    31,
    noLocal,
    cloudReading(31, null, {
      lastPower: { at: stamp(30), acW: 5900 },
    }),
  );
  await show(33, noLocal, cloudReading(33, 5400, { at: null }));
  await show(34, noLocal, cloudReading(34, 5200, { serial: 'OTHER00001' }));
  await show(35, noLocal, cloudReading(36, 5000, { receivedAt: stamp(35) }));
  await show(36, noLocal, cloudReading(35, -10));
  expect(result.points).toEqual([]);

  await show(
    41,
    noLocal,
    cloudReading(37, 0, { receivedAt: stamp(41), loggerLost: true }),
  );
  await show(42, noLocal, cloudReading(37, 1000, { receivedAt: stamp(42) }));
  await show(43, noLocal, cloudReading(36, 9900, { receivedAt: stamp(43) }));
  expect(result.points).toMatchObject([point(37, 0, 'cloud')]);
});

test('deduplicates local samples and breaks when the logger misses several polling intervals', async () => {
  await show(0);
  await show(3, localReading(3, 1500));
  await show(4, localReading(3, 1800));
  await show(5, localReading(2, 1900));
  await show(60, localReading(60, 1950));
  expect(result.points).toMatchObject([
    point(3, 1500, 'local'),
    { ...point(60, 1950, 'local'), breakBefore: true },
  ]);
});

test('joins ordinary cloud updates and breaks when a cloud poll has been missed', async () => {
  await show(0);
  await show(20, noLocal, cloudReading(20, 1000));
  await show(320, noLocal, cloudReading(320, 1100));
  await show(920, noLocal, cloudReading(920, 1200));
  expect(result.points).toMatchObject([
    point(20, 1000, 'cloud'),
    { ...point(320, 1100, 'cloud'), breakBefore: false },
    { ...point(920, 1200, 'cloud'), breakBefore: true },
  ]);
});

test('keeps prior observations through failures and breaks the trace on outage and source changes', async () => {
  await show(0);
  await show(3, localReading(3, 1000));
  await show(6, localReading(6, 1500), cloudReading(5, 1100));
  await show(7, localReading(6, 1500, 'unreachable'), cloudReading(5, 1100));
  expect(result.points).toMatchObject([
    point(3, 1000, 'local'),
    point(6, 1500, 'local'),
  ]);
  await show(9, localReading(9, 2000));
  await show(12, localReading(9, 2000, 'stale'), cloudReading(11, 2100));
  await show(13, noLocal, cloudReading(11, 2100), {
    offlineResponseAt: stamp(13),
  });
  await show(14, noLocal, cloudReading(14, 2300));
  await show(17, localReading(17, 2500));
  expect(result.points).toMatchObject([
    point(3, 1000, 'local'),
    { ...point(6, 1500, 'local'), breakBefore: false },
    { ...point(9, 2000, 'local'), breakBefore: true },
    { ...point(11, 2100, 'cloud'), breakBefore: true },
    { ...point(14, 2300, 'cloud'), breakBefore: true },
    { ...point(17, 2500, 'local'), breakBefore: true },
  ]);
});

test('expires samples as the display clock advances and clears points when the account changes', async () => {
  await show(0);
  const report = cloudReading(30, 8400);
  await show(31, noLocal, report);
  await show(930, noLocal, report);
  expect(result.points).toMatchObject([point(30, 8400, 'cloud')]);
  await show(931, noLocal, report);
  expect(result.points).toEqual([]);

  const laterReport = cloudReading(932, 8000);
  await show(932, noLocal, laterReport);
  expect(result.points).toMatchObject([point(932, 8000, 'cloud')]);
  await show(933, noLocal, laterReport, {
    account: { ...account, region: 'eu' },
  });
  expect(result.startedAt).toBe(time(933));
  expect(result.points).toEqual([]);
});
