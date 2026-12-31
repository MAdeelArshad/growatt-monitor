import React from 'react';
import { AppState, Text } from 'react-native';
import Renderer, { act } from 'react-test-renderer';
import { preciseClock } from '../../web/format';
import {
  LIVE_POWER_WINDOW_MS,
  useLivePowerSession,
} from '../src/livePowerSession';
import { Chart } from '../src/screens/Chart';
import { usePowerArchiveNavigation } from '../src/screens/usePowerArchiveNavigation';

const startedAt = Date.parse('2026-12-28T08:00:00Z');
const time = seconds => startedAt + seconds * 1000;
const point = (seconds, acW, source = 'local', breakBefore = true) => ({
  at: time(seconds),
  acW,
  source,
  breakBefore,
});

const recent = [
  point(-9, 700),
  point(-6, 800, 'local', false),
  point(0, 900, 'local', false),
];
const older = [point(-3599, 0, 'cloud'), point(-3300, 300, 'cloud', false)];
const live = [point(3, 1800)];

let tree;

function Harness({ read, session, now }) {
  const archive = usePowerArchiveNavigation(
    read,
    session.startedAt,
    now,
    session.trimmedBefore,
  );
  return <Chart session={session} now={now} archive={archive} />;
}

function LiveSessionHarness({ read, sample, now }) {
  const serial = 'ARCHIVE01';
  const session = useLivePowerSession(
    {
      target: { serial, host: '192.0.2.1' },
      status: 'live',
      sample: sample && {
        at: new Date(sample.at).toISOString(),
        acW: sample.acW,
      },
    },
    { account: { region: 'eu', serial }, cloud: null, cloudError: null },
    now,
  );
  return <Harness read={read} session={session} now={now} />;
}

function savedReader(points) {
  return jest.fn(async (start, end) => ({
    points: points.filter(({ at }) => at >= start && at < end),
    earlierAt: points.filter(({ at }) => at < start).at(-1)?.at ?? null,
    laterAt: points.find(({ at }) => at >= end)?.at ?? null,
  }));
}

async function render(element) {
  await act(async () => {
    if (tree) tree.update(element);
    else tree = Renderer.create(element);
  });
}

function show(read, now, points = live, start = startedAt) {
  return render(
    <Harness
      read={read}
      session={{ startedAt: start, points }}
      now={time(now)}
    />,
  );
}

function button(label) {
  return tree.root.findAll(
    node =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === label &&
      typeof node.props.onPress === 'function',
  )[0];
}

async function tap(label) {
  await act(async () => button(label).props.onPress());
}

function plot() {
  return tree.root.findAll(
    node =>
      node.props.accessibilityRole === 'adjustable' &&
      node.props.accessibilityLabel === 'Inverter AC output in kilowatts' &&
      typeof node.props.onAccessibilityAction === 'function',
  )[0];
}

function text() {
  return tree.root.findAllByType(Text).map(node => node.props.children);
}

function expectSelection(at, power, source, count, index) {
  expect(plot().props.accessibilityValue).toEqual({
    min: 1,
    max: count,
    now: index,
    text: `${power} kW, ${preciseClock.format(at)}, ${source}`,
  });
}

async function selectPreviousReading() {
  await act(async () =>
    plot().props.onAccessibilityAction({
      nativeEvent: { actionName: 'decrement' },
    }),
  );
}

afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = null;
});

test('opens a prior session at foreground start, navigates a long gap, and restores the newest live sample', async () => {
  const read = savedReader([...older, ...recent, ...live]);
  await show(read, 0, []);
  expect(text()).toContain('Waiting for a new inverter reading.');
  expect(read).not.toHaveBeenCalled();

  await tap('Earlier');
  expect(text()).toContain('Recorded AC output');
  expect(read).toHaveBeenCalledTimes(1);
  const [start, end] = read.mock.calls[0];
  expect(end - start).toBe(LIVE_POWER_WINDOW_MS);
  expectSelection(startedAt, '0.900', 'Local Wi-Fi', 3, 3);
  await selectPreviousReading();
  expectSelection(time(-6), '0.800', 'Local Wi-Fi', 3, 2);

  const newLive = [...live, point(6, 2100, 'local', false)];
  await show(read, 3);
  await show(read, 10, newLive);
  expect(read).toHaveBeenCalledTimes(1);
  expectSelection(time(-6), '0.800', 'Local Wi-Fi', 3, 2);

  await tap('Earlier');
  expect(read).toHaveBeenCalledTimes(2);
  const [olderStart, olderEnd] = read.mock.calls[1];
  expect(olderEnd - olderStart).toBe(LIVE_POWER_WINDOW_MS);
  expectSelection(time(-3300), '0.300', 'Growatt Cloud', 2, 2);
  await selectPreviousReading();
  expectSelection(time(-3599), '0.000', 'Growatt Cloud', 2, 1);
  await tap('Show latest reading');
  expectSelection(time(-3300), '0.300', 'Growatt Cloud', 2, 2);

  await tap('Later');
  expect(read).toHaveBeenCalledTimes(3);
  expectSelection(startedAt, '0.900', 'Local Wi-Fi', 3, 3);
  await tap('Live');
  expect(text()).toContain('Live AC output');
  expectSelection(time(6), '2.100', 'Local Wi-Fi', 2, 2);
  expect(read).toHaveBeenCalledTimes(3);
});

test('falls back to the nearest recorded window when the preceding 15 minutes are empty', async () => {
  const read = savedReader(older);
  await show(read, 10);
  await tap('Earlier');
  expect(read).toHaveBeenCalledTimes(2);
  expectSelection(time(-3300), '0.300', 'Growatt Cloud', 2, 2);
});

test('puts both readings on either side of the rolling live boundary in their own windows', async () => {
  const beforeBoundary = point(29, 400);
  const liveBoundary = point(30, 410, 'local', false);
  const read = savedReader([beforeBoundary, liveBoundary]);
  await show(read, 930, [liveBoundary]);
  expectSelection(time(30), '0.410', 'Local Wi-Fi', 1, 1);

  await tap('Earlier');
  expectSelection(time(29), '0.400', 'Local Wi-Fi', 1, 1);
  expect(read).toHaveBeenCalledTimes(1);

  await tap('Live');
  expectSelection(time(30), '0.410', 'Local Wi-Fi', 1, 1);
});

test('opens Earlier at the latest live trim cutoff even before the display clock advances', async () => {
  const lastTrimmed = point(32, 420);
  const firstLive = point(33, 430, 'local', false);
  const newest = point(933, 440);
  const read = savedReader([lastTrimmed, firstLive, newest]);
  const wallClock = jest.spyOn(Date, 'now');
  const listener = jest
    .spyOn(AppState, 'addEventListener')
    .mockReturnValue({ remove: jest.fn() });
  const initialAppState = AppState.currentState;
  AppState.currentState = 'active';
  const update = async (wall, display, sample) => {
    wallClock.mockReturnValue(time(wall));
    await render(
      <LiveSessionHarness read={read} now={time(display)} sample={sample} />,
    );
  };
  try {
    await update(0, 0, null);
    await update(32, 32, lastTrimmed);
    await update(33, 33, firstLive);
    await update(930, 930, firstLive);
    expectSelection(time(33), '0.430', 'Local Wi-Fi', 2, 2);

    await update(933, 930, newest);
    await selectPreviousReading();
    expectSelection(time(33), '0.430', 'Local Wi-Fi', 2, 1);
    await tap('Earlier');
    expect(read.mock.calls).toEqual([
      [time(33) - LIVE_POWER_WINDOW_MS, time(33)],
    ]);
    expectSelection(time(32), '0.420', 'Local Wi-Fi', 1, 1);

    await tap('Live');
    expectSelection(time(933), '0.440', 'Local Wi-Fi', 2, 2);
  } finally {
    AppState.currentState = initialAppState;
    listener.mockRestore();
    wallClock.mockRestore();
  }
});

test('ignores an archive response that arrives after switching back to Live', async () => {
  let resolve;
  const read = jest.fn(
    () =>
      new Promise(settle => {
        resolve = settle;
      }),
  );
  await show(read, 3);
  await tap('Earlier');
  expect(text()).toContain('Loading recorded readings…');
  await tap('Live');
  await show(read, 6, [...live, point(6, 2200, 'local', false)]);
  await act(async () =>
    resolve({ points: recent, earlierAt: null, laterAt: null }),
  );

  expect(text()).toContain('Live AC output');
  expectSelection(time(6), '2.200', 'Local Wi-Fi', 2, 2);
  expect(read).toHaveBeenCalledTimes(1);
});

test('discards a pending page when the selected inverter changes', async () => {
  let resolve;
  const previous = jest.fn(
    () =>
      new Promise(settle => {
        resolve = settle;
      }),
  );
  await show(previous, 3);
  await tap('Earlier');
  const current = savedReader([point(3, 3500)]);
  await show(current, 10, [point(10, 3600)], time(5));
  await act(async () =>
    resolve({ points: recent, earlierAt: null, laterAt: null }),
  );

  expect(text()).toContain('Live AC output');
  expectSelection(time(10), '3.600', 'Local Wi-Fi', 1, 1);
  expect(current).not.toHaveBeenCalled();
  await tap('Earlier');
  expectSelection(time(3), '3.500', 'Local Wi-Fi', 1, 1);
  expect(current).toHaveBeenCalledTimes(1);
});
