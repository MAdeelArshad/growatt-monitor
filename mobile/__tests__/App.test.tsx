import React from 'react';
import Renderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { Text, TextInput } from 'react-native';
import App from '../App';
import { observed } from '../../web/format';
import { useMonitor, type MonitorModel } from '../src/model/useMonitor';
import { useGrowattCloud } from '../src/cloud/useGrowattCloud';
import { Pairing } from '../src/screens/Pairing';
import { Devices } from '../src/screens/Device';
import { Action, MonitorContext } from '../src/screens/ui';

jest.mock('../src/model/useMonitor', () => ({ useMonitor: jest.fn() }));
jest.mock('../src/cloud/useGrowattCloud', () => ({
  useGrowattCloud: jest.fn(),
  loginUrl: () => 'https://openapi.growatt.com/login',
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: 'SafeAreaView',
  SafeAreaProvider: 'SafeAreaProvider',
}));
jest.mock('react-native-svg', () => ({
  __esModule: true,
  default: 'Svg',
  Circle: 'Circle',
  Path: 'Path',
  Rect: 'Rect',
  Text: 'Axis',
  Line: 'Line',
}));
jest.mock('@react-navigation/native', () => ({
  NavigationContainer: 'NavigationContainer',
  DefaultTheme: { colors: {} },
}));
jest.mock('@react-navigation/native-stack', () => ({
  createNativeStackNavigator: () => ({
    Navigator: ({ children }: { children: React.ReactElement[] }) => {
      const ReactImpl = require('react');
      const initial = ReactImpl.Children.toArray(children)[0];
      return ReactImpl.createElement(initial.props.component, {
        navigation: { navigate: jest.fn() },
      });
    },
    Screen: () => null,
  }),
}));

const serial = 'TEST000001';
const otherSerial = 'TEST000002';
const now = new Date().toISOString();
function monitor(): MonitorModel {
  return {
    ready: true,
    target: null,
    sample: null,
    groups: [],
    events: [],
    status: 'unconfigured',
    faultAt: null,
    since: null,
    counts: { pv1: null, pv2: null },
    expanded: { solar: true },
    progress: null,
    loggerSetup: 'done',
    deferLoggerSetup: jest.fn().mockResolvedValue(undefined),
    setAccountSerial: jest.fn(),
    scan: jest.fn().mockResolvedValue([]),
    connect: jest.fn().mockResolvedValue(undefined),
    cancelScan: jest.fn(),
    disconnect: jest.fn().mockResolvedValue(undefined),
    saveCounts: jest.fn().mockResolvedValue(undefined),
    toggleSection: jest.fn(),
    history: jest.fn().mockResolvedValue([]),
  };
}
function remote(): ReturnType<typeof useGrowattCloud> {
  return {
    ready: true,
    account: null,
    devices: [],
    authenticate: jest.fn().mockResolvedValue(undefined),
    select: jest.fn().mockResolvedValue(undefined),
    signOut: jest.fn().mockResolvedValue(undefined),
    source: 'waiting',
    cloud: null,
    cloudError: null,
    cloudRetryAt: null,
    restoreError: null,
    loginRetryAt: null,
  };
}
let tree: ReactTestRenderer;
async function render(element: React.ReactElement) {
  await act(async () => {
    tree = Renderer.create(element);
  });
}
function button(title: string) {
  return tree.root
    .findAllByType(Action)
    .find(node => node.props.title === title)!;
}
function control(label: string) {
  return tree.root.findAll(
    node =>
      node.props.accessibilityLabel === label &&
      typeof node.props.onPress === 'function',
  )[0];
}
function hasText(value: string) {
  return tree.root
    .findAllByType(Text)
    .some(node => node.props.children === value);
}
afterEach(async () => {
  if (tree) await act(async () => tree.unmount());
  jest.clearAllMocks();
});

test('account gate masks the token, submits the selected region and lists only account devices', async () => {
  const cloud = remote();
  jest.mocked(useMonitor).mockReturnValue(monitor());
  jest.mocked(useGrowattCloud).mockReturnValue(cloud);
  await render(<App />);
  const token = tree.root.findByType(TextInput);
  expect(token.props.secureTextEntry).toBe(true);
  expect(hasText('Enter your Growatt API token')).toBe(true);
  const controls = tree.root.findAll(
    node => node.type === TextInput || node.props.accessibilityRole === 'radio',
  );
  expect(controls[0]).toBe(token);
  expect(button('Sign in on Growatt to get a token')).toBeDefined();
  const region = control('Australia server');
  await act(async () => {
    region.props.onPress();
    token.props.onChangeText('test-only-token');
  });
  await act(async () => {
    await button('Find my inverters').props.onPress();
  });
  expect(cloud.authenticate).toHaveBeenCalledWith('au', 'test-only-token');
  expect(tree.root.findByType(TextInput).props.value).toBe('');
  cloud.devices = [{ serial, plant: 'Test plant', family: 'max' }];
  await act(async () => tree.update(<App />));
  const candidate = control('Select inverter ' + serial);
  await act(async () => {
    await candidate.props.onPress();
  });
  expect(cloud.select).toHaveBeenCalledWith(serial);
});

test('local pairing starts only on demand, filters other identities and verifies the fallback address', async () => {
  const model = monitor();
  jest
    .mocked(model.scan)
    .mockResolvedValue([{ serial: otherSerial, host: '192.168.1.91' }]);
  const done = jest.fn();
  await render(
    <MonitorContext.Provider value={model}>
      <Pairing serial={serial} onDone={done} />
    </MonitorContext.Provider>,
  );
  expect(model.scan).not.toHaveBeenCalled();
  await act(async () => {
    await button('Find on Wi-Fi').props.onPress();
  });
  expect(model.scan).toHaveBeenCalledWith(serial);
  expect(hasText(otherSerial)).toBe(false);
  const manual = control('Enter IP address manually');
  await act(async () => manual.props.onPress());
  await act(async () =>
    tree.root.findByType(TextInput).props.onChangeText('192.168.1.42'),
  );
  await act(async () => {
    await button('Connect by IP').props.onPress();
  });
  expect(model.connect).toHaveBeenCalledWith({ host: '192.168.1.42', serial });
  expect(done).toHaveBeenCalledTimes(1);
});

test('first sign-in offers home logger setup and can continue to cloud while away', async () => {
  const model = monitor();
  const cloud = remote();
  cloud.account = { serial, region: 'global' };
  model.loggerSetup = 'offer';
  jest.mocked(useMonitor).mockReturnValue(model);
  jest.mocked(useGrowattCloud).mockReturnValue(cloud);
  await render(<App />);
  expect(hasText('Set up local Wi-Fi')).toBe(true);
  expect(hasText(serial)).toBe(true);
  expect(model.scan).not.toHaveBeenCalled();
  await act(async () => button('Use Growatt Cloud for now').props.onPress());
  expect(model.deferLoggerSetup).toHaveBeenCalledTimes(1);
  model.loggerSetup = 'done';
  await act(async () => tree.update(<App />));
  expect(hasText('Set up local Wi-Fi')).toBe(false);
});

test('update logger IP starts with the saved address and stays open after a failed verification', async () => {
  const model = monitor();
  model.target = {serial, host: '192.168.1.42'};
  jest.mocked(model.connect).mockRejectedValue(new Error('Serial mismatch'));
  const done = jest.fn();
  await render(<MonitorContext.Provider value={model}>
    <Pairing serial={serial} editAddress onDone={done} />
  </MonitorContext.Provider>);
  const input = tree.root.findByType(TextInput);
  expect(input.props.value).toBe('192.168.1.42');
  await act(async () => input.props.onChangeText('192.168.1.51'));
  await act(async () => button('Connect by IP').props.onPress());
  expect(model.connect).toHaveBeenCalledWith({serial, host: '192.168.1.51'});
  expect(hasText('Serial mismatch')).toBe(true);
  expect(done).not.toHaveBeenCalled();
});

test('stale or foreign local readings are never presented as live for the chosen cloud inverter', async () => {
  const model = monitor(),
    cloud = remote();
  model.status = 'live';
  model.target = { host: '192.168.1.42', serial: otherSerial };
  model.sample = {
    at: now,
    acW: 8000,
    pvW: 8100,
    phaseV: 230,
    gridHz: 50,
    state: 1,
    energyAt: now,
    todayKwh: 19,
  };
  cloud.account = { serial, region: 'global' };
  cloud.source = 'cloud';
  cloud.cloud = {
    serial,
    at: '2026-12-28T05:41:00.000Z',
    plantTime: '2026-12-28 13:41:00',
    receivedAt: now,
    acW: 2400,
    todayKwh: null,
    totalKwh: null,
    groups: [],
    alarms: null,
    alarmDay: null,
    alarmError: null,
  };
  jest.mocked(useMonitor).mockReturnValue(model);
  jest.mocked(useGrowattCloud).mockReturnValue(cloud);
  await render(<App />);
  expect(hasText('Reported AC output')).toBe(true);
  expect(hasText('Plant time 2026-12-28 13:41:00')).toBe(true);
  cloud.cloud.at = null;
  expect(hasText('Current output')).toBe(false);
  expect(hasText('Saved on phone')).toBe(false);
  model.target = { host: '192.168.1.42', serial };
  model.sample = {
    ...model.sample,
    at: new Date(Date.now() - 60000).toISOString(),
  };
  await act(async () => tree.update(<App />));
  expect(hasText('Reported AC output')).toBe(true);
  expect(hasText('Saved on phone')).toBe(true);
  model.sample = { ...model.sample, at: new Date().toISOString() };
  cloud.source = 'local';
  await act(async () => tree.update(<App />));
  expect(hasText('Local · Live')).toBe(true);
  expect(hasText('Current output')).toBe(true);
  expect(hasText('Reported AC output')).toBe(false);
  model.status = 'stale';
  cloud.source = 'cloud';
  cloud.cloudError = 'Cloud request failed.';
  await act(async () => tree.update(<App />));
  // An unzoned plant time cannot be compared with the phone's observation.
  expect(hasText('Saved cloud report')).toBe(true);
  cloud.cloud.at = new Date(Date.parse(model.sample.at) + 60_000).toISOString();
  await act(async () => tree.update(<App />));
  expect(hasText('Saved cloud report')).toBe(true);
  cloud.cloud.at = new Date(Date.parse(model.sample.at) - 60_000).toISOString();
  cloud.cloud.receivedAt = new Date(
    Date.parse(model.sample.at) + 120_000,
  ).toISOString();
  await act(async () => tree.update(<App />));
  expect(hasText('Last recorded output')).toBe(true);
  cloud.cloud = null;
  await act(async () => tree.update(<App />));
  expect(hasText('Last recorded output')).toBe(true);
  expect(
    hasText(
      'Last local reading ' + observed(model.sample.at, Date.now(), true),
    ),
  ).toBe(true);
  expect(
    hasText('Growatt Cloud could not refresh. Cloud request failed.'),
  ).toBe(true);
  await act(async () => control('Growatt Cloud source').props.onPress());
  expect(hasText('Cloud unavailable')).toBe(true);
  expect(hasText('Last recorded output')).toBe(false);
  await act(async () => control('Auto source').props.onPress());
  expect(hasText('Last recorded output')).toBe(true);
  model.target = { host: '192.168.1.42', serial: otherSerial };
  await act(async () => tree.update(<App />));
  expect(hasText('Cloud unavailable')).toBe(true);
  expect(hasText('Last recorded output')).toBe(false);
});

test('solar starts open, averages measured string watts and saves validated panel counts', async () => {
  const model = monitor();
  model.groups = [
    {
      id: 'solar',
      title: 'Solar inputs',
      at: now,
      rows: [{ label: 'PV1 input power', value: 1500, unit: 'W' }],
    },
  ];
  model.counts = { pv1: 6, pv2: null };
  await render(
    <MonitorContext.Provider value={model}>
      <Devices connectionControls={null} />
    </MonitorContext.Provider>,
  );
  expect(hasText('250 W')).toBe(true);
  await act(async () => control('Edit panel counts').props.onPress());
  const count = tree.root
    .findAllByType(TextInput)
    .find(input => input.props.accessibilityLabel === 'PV1 panel count')!;
  await act(async () => count.props.onChangeText('0'));
  await act(async () => {
    await button('Save counts').props.onPress();
  });
  expect(model.saveCounts).not.toHaveBeenCalled();
  await act(async () => count.props.onChangeText('5'));
  await act(async () => {
    await button('Save counts').props.onPress();
  });
  expect(model.saveCounts).toHaveBeenCalledWith({ pv1: 5, pv2: null });
});

test('overnight shows the newer saved local sample even when Growatt successfully returns an old report', async () => {
  const model = monitor(), cloud = remote();
  const time = Date.now();
  const at = new Date(time - 3600000).toISOString();
  model.target = {serial, host: '192.168.1.42'};
  model.status = 'stale';
  model.sample = {at, acW: 321, pvW: 325, phaseV: 231, gridHz: 50, state: 1, energyAt: at, todayKwh: 15};
  cloud.account = {serial, region:'global'};
  cloud.source = 'cloud';
  cloud.cloud = {
    serial, at: new Date(time - 7200000).toISOString(), plantTime: null, receivedAt: new Date(time).toISOString(),
    acW: 654, todayKwh: 12, totalKwh: null, groups: [], alarms: null, alarmDay: null, alarmError: null,
  };
  jest.mocked(useMonitor).mockReturnValue(model);
  jest.mocked(useGrowattCloud).mockReturnValue(cloud);
  await render(<App />);
  expect(hasText('No fresh readings')).toBe(true);
  expect(hasText('Last local reading ' + observed(at, time, true))).toBe(true);
  expect(hasText('Last recorded output')).toBe(true);
  cloud.cloud.at = new Date(time - 120000).toISOString();
  await act(async () => tree.update(<App />));
  expect(hasText('No fresh readings')).toBe(false);
  expect(hasText('Reported AC output')).toBe(true);
});
