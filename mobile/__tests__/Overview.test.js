import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import { decodeCloudReading } from '../src/cloud/api';
import { CloudContext, CloudOverview } from '../src/screens/Cloud';
import { Overview } from '../src/screens/Overview';
import { ClockContext, MonitorContext } from '../src/screens/ui';

jest.mock('../src/cloud/useGrowattCloud', () => ({ loginUrl: jest.fn() }));

const serial = 'TEST000001';
const now = Date.now();
const at = new Date(now).toISOString();
const local = {
  target: { serial, host: '192.168.1.18' },
  status: 'stale',
  since: null,
  sample: {
    at,
    pvW: 8100,
    acW: 7500,
    phaseV: 236,
    gridHz: 50,
    state: 1,
    energyAt: at,
    todayKwh: 31,
  },
  groups: [
    {
      id: 'nameplate',
      rows: [{ label: 'Rated AC output', value: 10, unit: 'kW' }],
    },
  ],
  events: [],
  faultAt: null,
  history: jest.fn().mockResolvedValue([]),
};
const open = jest.fn(),
  toEvents = jest.fn();
let tree;

async function show(screen, report, model = local) {
  await act(async () => {
    tree = Renderer.create(
      <ClockContext.Provider value={now}>
        <MonitorContext.Provider value={model}>
          <CloudContext.Provider value={{ account: { serial }, cloud: report }}>
            {screen}
          </CloudContext.Provider>
        </MonitorContext.Provider>
      </ClockContext.Provider>,
    );
  });
}
const cloudScreen = hasLocal => (
  <CloudOverview
    hasLocal={hasLocal}
    open={open}
    pair={jest.fn()}
    details={jest.fn()}
    toEvents={toEvents}
  />
);
function hasText(text) {
  return tree.root
    .findAllByType(Text)
    .some(item => item.props.children === text);
}
function press(label) {
  const [target] = tree.root.findAll(
    item =>
      item.props.accessibilityLabel === label &&
      typeof item.props.onPress === 'function',
  );
  expect(target).toBeDefined();
  target.props.onPress();
}
afterEach(async () => {
  await act(async () => tree?.unmount());
  jest.clearAllMocks();
});

test('cloud equipment targets use the selected report, including real zero and unavailable readings', async () => {
  const report = decodeCloudReading(
    {
      data: {
        pac: 0,
        ppv1: 60,
        fac: 49.98,
        temperature2: 39.6,
        eacToday: 2.5,
        time: '2026-12-27 15:45:00',
      },
    },
    serial,
    at,
    'max',
  );
  await show(cloudScreen(false), report);
  press('View Solar input details, —');
  press('View Inverter AC details, 0.00 kW');
  press('View Grid details, 49.98 Hz');
  expect(open.mock.calls).toEqual([['solar'], ['inverter'], ['grid']]);
  expect(hasText('39.6 °C')).toBe(true);
  expect(hasText('Plant time 2026-12-27 15:45:00')).toBe(true);
  expect(hasText('Daily energy at last report')).toBe(true);
  expect(hasText('Capacity unavailable')).toBe(true);
  expect(hasText('Production over time')).toBe(false);
  expect(hasText('Cloud alarms unavailable')).toBe(true);
  press('Faults & warnings, View history');
  expect(toEvents).toHaveBeenCalledTimes(1);
});

test('paired local history has a source label and cloud meters retain their reported values', async () => {
  const report = decodeCloudReading(
    { data: { ppv: 6420, pac: 6000 } },
    serial,
    at,
  );
  await show(cloudScreen(true), report, { ...local, since: at });
  expect(hasText('60% of 10 kW capacity')).toBe(true);
  expect(hasText('Measurement time unavailable')).toBe(true);
  expect(hasText('Local logger history saved on this phone')).toBe(true);
  expect(local.history).toHaveBeenCalledWith('15m');
  press('View Solar input details, 6.42 kW');
  press('View Grid details, —');
  expect(open.mock.calls).toEqual([['solar'], ['grid']]);
});

test('local output uses its nameplate and excludes energy from a previous day', async () => {
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  await show(<Overview open={open} toEvents={toEvents} />, null, {
    ...local,
    status: 'live',
    sample: { ...local.sample, energyAt: yesterday.toISOString() },
  });
  expect(hasText('75% of 10 kW capacity')).toBe(true);
  expect(hasText('Awaiting today’s energy reading')).toBe(true);
  expect(hasText('Current output')).toBe(true);
  press('View Solar input details, 8.10 kW');
  press('View Inverter AC details, 7.50 kW');
  expect(open.mock.calls).toEqual([['solar'], ['inverter']]);
});
