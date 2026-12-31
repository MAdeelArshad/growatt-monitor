import React from 'react';
import Renderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { AppState, Text, TextInput } from 'react-native';
import App from '../App';
import { observed } from '../../web/format';
import { useMonitor, usePowerArchive, type MonitorModel } from '../src/model/useMonitor';
import { useGrowattCloud } from '../src/cloud/useGrowattCloud';
import { Pairing } from '../src/screens/Pairing';
import { Chart } from '../src/screens/Chart';
import { Devices } from '../src/screens/Device';
import { Action, MonitorContext } from '../src/screens/ui';

jest.mock('../src/model/useMonitor', () => ({ useMonitor: jest.fn(), usePowerArchive: jest.fn() }));
jest.mock('../src/model/cloudCache', () => ({readCloudPeak: jest.fn().mockResolvedValue(null)}));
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
  Defs: 'Defs',
  LinearGradient: 'LinearGradient',
  Stop: 'Stop',
  Path: 'Path',
  Rect: 'Rect',
  Text: 'Axis',
  Line: 'Line',
}));
jest.mock('@react-navigation/native', () => ({
  NavigationContainer: 'NavigationContainer',
  DefaultTheme: { colors: {} },
}));
const mockNavigate = jest.fn();
let mockEquipmentRoute: {id: 'inverter'; source: 'cloud'} | undefined;
jest.mock('@react-navigation/native-stack', () => ({
  createNativeStackNavigator: () => ({
    Navigator: ({ children }: { children: React.ReactElement[] }) => {
      const ReactImpl = require('react');
      const screens = ReactImpl.Children.toArray(children);
      const screen = mockEquipmentRoute
        ? screens.find((child: React.ReactElement<{name: string}>) => child.props.name === 'Equipment')
        : screens[0];
      return ReactImpl.createElement(screen.props.component, {
        navigation: { navigate: mockNavigate },
        route: {params: mockEquipmentRoute},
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
    diagnosticsSerial: null,
    diagnosticsError: false,
    diagnosticsRevision: 0,
    connectionHistory: jest.fn().mockResolvedValue([]),
    setCloudReport: jest.fn(),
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
    watchLocalPeak: jest.fn(),
    firstEnergy: jest.fn().mockResolvedValue(null),
  };
}
function remote(): ReturnType<typeof useGrowattCloud> {
  return {
    ready: true,
    account: null,
    devices: [],
    plantOverviewTotals: jest.fn().mockResolvedValue({month: null, year: null}),
    alarmHistory: jest.fn().mockResolvedValue({days: []}),
    authenticate: jest.fn().mockResolvedValue(undefined),
    select: jest.fn().mockResolvedValue(undefined),
    signOut: jest.fn().mockResolvedValue(undefined),
    source: 'waiting',
    cloud: null,
    cloudError: null,
    cloudRetryAt: null,
    offlineResponseAt: null,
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

test('the journal tracks a new measured grid report while AC power is cached and ignores download time', async () => {
  const model = monitor(), cloud = remote();
  const at = new Date(Date.now() - 60_000).toISOString();
  const old = new Date(Date.now() - 3600_000).toISOString();
  cloud.account = {serial, region: 'global'};
  cloud.cloud = {serial, at, receivedAt: now, plantTime: null, acW: null,
    lastPower: {acW: 1000, at: old, plantTime: null}, todayKwh: null, totalKwh: null,
    groups: [{id: 'grid', title: 'Grid', at, rows: [{label: 'Grid frequency', value: 50}]}],
    alarms: null, alarmDay: null, alarmError: null};
  jest.mocked(useMonitor).mockReturnValue(model);
  jest.mocked(useGrowattCloud).mockReturnValue(cloud);
  await render(<App />);
  expect(model.setCloudReport).toHaveBeenCalledWith(serial, at);
  expect(model.setCloudReport).not.toHaveBeenCalledWith(serial, now);
});
afterEach(async () => {
  mockEquipmentRoute = undefined;
  if (tree) await act(async () => tree.unmount());
  jest.restoreAllMocks();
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
  expect(hasText('About this app')).toBe(false);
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

test('the setup screen finishes a verified discovery without reopening the logger', async () => {
  const model = monitor();
  jest.mocked(model.scan).mockResolvedValue([{serial, host: '192.168.1.42'}]);
  const done = jest.fn();
  await render(<MonitorContext.Provider value={model}>
    <Pairing serial={serial} onDone={done} />
  </MonitorContext.Provider>);
  await act(async () => button('Find on Wi-Fi').props.onPress());
  expect(model.connect).not.toHaveBeenCalled();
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
  jest.spyOn(Date, 'now').mockReturnValue(Date.parse(now));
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
  expect(hasText('Datalogger online · Wi-Fi')).toBe(true);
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

test('the overview keeps a recorded window across tabs and Wi-Fi handover while live readings accumulate', async () => {
  const model = monitor(), cloud = remote();
  const start = Date.parse(now);
  const archiveRead = jest.fn().mockResolvedValue({points: [
    {at: start - 30_000, acW: 3170, source: 'local', breakBefore: true},
  ], earlierAt: null, laterAt: null});
  jest.mocked(usePowerArchive).mockReturnValue(archiveRead);
  const clock = jest.spyOn(Date, 'now').mockReturnValue(start);
  const originalState = AppState.currentState;
  AppState.currentState = 'active';
  cloud.account = {serial, region: 'global'};
  model.target = {serial, host: '192.168.1.42'};
  jest.mocked(useMonitor).mockReturnValue(model);
  jest.mocked(useGrowattCloud).mockReturnValue(cloud);
  const tab = (name: string) => tree.root.find(item => item.props.accessibilityRole === 'tab' &&
    item.findAllByType(Text).some(t => t.props.children === name));
  try {
    await render(<App />);
    expect(tree.root.findByType(Chart).props.session.points).toHaveLength(0);
    const localAt = new Date(start + 1000).toISOString();
    clock.mockReturnValue(start + 1000);
    model.status = 'live';
    model.sample = {at: localAt, acW: 1200, pvW: 1250, phaseV: 230, gridHz: 50,
      state: 1, energyAt: null, todayKwh: null};
    cloud.source = 'local';
    await act(async () => tree.update(<App />));
    expect(tree.root.findByType(Chart).props.session.points).toHaveLength(1);
    expect(archiveRead).not.toHaveBeenCalled();
    await act(async () => control('Earlier').props.onPress());
    expect(hasText('Recorded AC output')).toBe(true);
    expect(hasText('3.170 kW')).toBe(true);
    await act(async () => tab('Device').props.onPress());
    expect(tree.root.findAllByType(Chart)).toHaveLength(0);
    const cloudAt = new Date(start + 2000).toISOString();
    clock.mockReturnValue(start + 2000);
    model.status = 'wifi_unavailable';
    cloud.source = 'cloud';
    cloud.cloud = {serial, at: cloudAt, receivedAt: cloudAt, plantTime: null, acW: 2400,
      todayKwh: null, totalKwh: null, groups: [], alarms: null, alarmDay: null, alarmError: null};
    await act(async () => tree.update(<App />));
    await act(async () => tab('Overview').props.onPress());
    expect(hasText('Recorded AC output')).toBe(true);
    expect(hasText('3.170 kW')).toBe(true);
    expect(archiveRead).toHaveBeenCalledTimes(1);
    await act(async () => control('Live').props.onPress());
    expect(hasText('Live AC output')).toBe(true);
    expect(tree.root.findByType(Chart).props.session.points).toEqual([
      expect.objectContaining({at: start + 1000, acW: 1200, source: 'local'}),
      expect.objectContaining({at: start + 2000, acW: 2400, source: 'cloud', breakBefore: true}),
    ]);
    expect(model.history).not.toHaveBeenCalled();
  } finally {
    jest.mocked(usePowerArchive).mockReturnValue(undefined);
    AppState.currentState = originalState;
  }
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
  await act(async () => control('Panel settings').props.onPress());
  const count = tree.root
    .findAllByType(TextInput)
    .find(input => input.props.accessibilityLabel === 'PV1 panel count')!;
  await act(async () => count.props.onChangeText('0'));
  await act(async () => {
    await button('Save panel settings').props.onPress();
  });
  expect(model.saveCounts).not.toHaveBeenCalled();
  await act(async () => count.props.onChangeText('5'));
  await act(async () => {
    await button('Save panel settings').props.onPress();
  });
  expect(model.saveCounts).toHaveBeenCalledWith({ pv1: 5, pv2: null, ratedWatts: {pv1: null, pv2: null} });
});

test('overnight shows the newer saved local sample even when Growatt successfully returns an old report', async () => {
  const model = monitor(), cloud = remote();
  const time = Date.now();
  const at = new Date(time - 3600000).toISOString();
  model.target = {serial, host: '192.168.1.42'};
  model.status = 'unreachable';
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
  expect(hasText('Logger unavailable on Wi-Fi')).toBe(true);
  expect(hasText('Inverter is offline')).toBe(false);
  expect(hasText('No fresh readings')).toBe(true);
  expect(hasText('Last local reading ' + observed(at, time, true))).toBe(true);
  expect(hasText('Last recorded output')).toBe(true);
  cloud.cloud.at = new Date(time - 120000).toISOString();
  await act(async () => tree.update(<App />));
  expect(hasText('No fresh readings')).toBe(false);
  expect(hasText('Reported AC output')).toBe(true);
  expect(hasText('Inverter is offline')).toBe(false);
  cloud.cloud.loggerLost = true;
  model.sample.at = new Date(time - 30_000).toISOString();
  await act(async () => tree.update(<App />));
  expect(hasText('Reported AC output')).toBe(true);
  expect(hasText('Inverter is offline')).toBe(false);
  expect(hasText('No fresh readings')).toBe(false);

});

test('an unpaired phone identifies a cached Normal report as historical and offers pairing', async () => {
  const model = monitor(), cloud = remote();
  cloud.account = {serial, region: 'global'};
  cloud.source = 'cloud';
  cloud.cloud = {
    serial, at: null, plantTime: '2026-12-28 15:26:00', receivedAt: now, acW: 1300,
    groups: [{id: 'status', title: 'Inverter status', at: null, rows: [{label: 'Operating state', value: 'Normal'}]}],
    todayKwh: null, totalKwh: null, alarms: null, alarmDay: null, alarmError: null,
  };
  jest.mocked(useMonitor).mockReturnValue(model);
  jest.mocked(useGrowattCloud).mockReturnValue(cloud);
  await render(<App />);
  expect(hasText('Datalogger status unknown')).toBe(true);
  expect(hasText('Inverter at last report · Normal')).toBe(true);
  expect(hasText('Plant time 2026-12-28 15:26:00')).toBe(true);
  expect(hasText('No fresh readings')).toBe(true);
  await act(async () => control('Pair datalogger').props.onPress());
  expect(mockNavigate).toHaveBeenCalledWith('Pair', {editAddress: false});

  cloud.cloud.at = new Date().toISOString();
  await act(async () => tree.update(<App />));
  expect(hasText('No fresh readings')).toBe(false);
  expect(hasText('Recent Growatt Cloud reading')).toBe(true);
  expect(hasText('Datalogger online · Wi-Fi')).toBe(false);
});

test('overview opens Events and can browse a previous alarm period', async () => {
  const cloud = remote();
  cloud.account = {serial, region: 'global'};
  cloud.cloud = {serial, receivedAt: now, at: null, plantTime: '2026-12-28 15:26:00',
    acW: 0, todayKwh: 0, totalKwh: 500, groups: [], alarms: [], alarmDay: '2026-12-28', alarmError: null};
  jest.mocked(useMonitor).mockReturnValue(monitor());
  jest.mocked(useGrowattCloud).mockReturnValue(cloud);
  await render(<App />);
  expect(control('Production history')).toBeUndefined();
  await act(async () => control('Faults & warnings, View history').props.onPress());
  expect(hasText('2026-11-29 – 2026-12-28')).toBe(true);
  await act(async () => control('Previous 30 days').props.onPress());
  expect(hasText('2026-10-30 – 2026-11-28')).toBe(true);
});

test('only a verified live reading restores the online indicator after a failed Wi-Fi probe', async () => {
  const model = monitor(), cloud = remote();
  model.target = {serial, host: '192.168.1.42'};
  model.status = 'connecting';
  cloud.account = {serial, region: 'global'};
  cloud.source = 'cloud';
  jest.mocked(useMonitor).mockReturnValue(model);
  jest.mocked(useGrowattCloud).mockReturnValue(cloud);
  await render(<App />);
  expect(hasText('Checking datalogger…')).toBe(true);
  for (const [status, reason] of [
    ['wrong_subnet', 'The saved address is outside this Wi-Fi network. The app will retry on the logger’s Wi-Fi.'],
    ['wifi_unavailable', 'No usable Wi-Fi connection. Join the logger’s Wi-Fi to check its status.'],
    ['permission_denied', 'Allow local network access for Growatt Insight in Settings to check the logger.'],
    ['identity_mismatch', 'A different inverter answered at 192.168.1.42. Check the saved logger IP.'],
  ] as const) {
    model.status = status;
    await act(async () => tree.update(<App />));
    expect(hasText('Datalogger status unknown')).toBe(true);
    expect(hasText(reason)).toBe(true);
    expect(hasText('Inverter is offline')).toBe(false);
  }
  model.status = 'unreachable';
  await act(async () => tree.update(<App />));
  expect(hasText('Logger unavailable on Wi-Fi')).toBe(true);
  expect(hasText('Inverter is offline')).toBe(false);
  model.status = 'live';
  model.sample = {at: new Date().toISOString(), acW: 0, pvW: 0, phaseV: 231, gridHz: 50,
    state: 0, energyAt: null, todayKwh: null};
  cloud.source = 'local';
  await act(async () => tree.update(<App />));
  expect(hasText('Datalogger online · Wi-Fi')).toBe(true);
  expect(hasText('Current output')).toBe(true);
  expect(hasText('Inverter is offline')).toBe(false);
});

test('cloud loss and its recovery use connection evidence independently of cached inverter state', async () => {
  const model = monitor(), cloud = remote();
  cloud.account = {serial, region: 'global'};
  const wall = new Date().toISOString();
  cloud.cloud = {serial, loggerLost: true, receivedAt: wall, at: new Date(Date.now() - 3600_000).toISOString(), plantTime: null, acW: 16.6,
    groups: [], todayKwh: null, totalKwh: null, alarms: null, alarmDay: null, alarmError: null};
  jest.mocked(useMonitor).mockReturnValue(model);
  jest.mocked(useGrowattCloud).mockReturnValue(cloud);
  await render(<App />);
  expect(hasText('Inverter is offline')).toBe(true);
  expect(control('Pair datalogger')).toBeUndefined();
  model.target = {serial, host: '192.168.1.42'};
  model.status = 'unreachable';
  await act(async () => tree.update(<App />));
  expect(hasText('Inverter is offline')).toBe(true);
  expect(hasText('The logger is unreachable on Wi-Fi and Growatt Cloud reports it offline. Retrying automatically.')).toBe(false);
  expect(hasText('No fresh readings')).toBe(false);
  cloud.cloud.loggerLost = false;
  cloud.cloud.at = wall;
  await act(async () => tree.update(<App />));
  expect(hasText('Logger unavailable on Wi-Fi')).toBe(true);
  model.target = null;
  cloud.cloudError = 'Growatt reports that the inverter is offline.';
  cloud.offlineResponseAt = wall;
  await act(async () => tree.update(<App />));
  expect(hasText('Saved cloud report')).toBe(true);
  expect(hasText('Last reported AC output')).toBe(true);
  cloud.offlineResponseAt = null;
  cloud.cloud = null;
  cloud.cloudError = 'Cloud unavailable';
  await act(async () => tree.update(<App />));
  expect(hasText('Inverter is offline')).toBe(false);
  cloud.offlineResponseAt = wall;
  await act(async () => tree.update(<App />));
  expect(hasText('Inverter is offline')).toBe(true);
  const tab = tree.root.find(item => item.props.accessibilityRole === 'tab' && item.findAllByType(Text).some(t => t.props.children === 'Device'));
  await act(async () => tab.props.onPress());
  expect(hasText('About this app')).toBe(true);
  expect(hasText('Built by Adeel')).toBe(true);
  expect(hasText('© 2026 Adeel. All rights reserved.')).toBe(true);
});

test('cloud measurement time and actual telemetry govern offline status when local access fails', async () => {
  const model = monitor(), cloud = remote();
  const clock = Date.now();
  const old = new Date(clock - 3_600_000).toISOString();
  const current = new Date(clock - 60_000).toISOString();
  model.target = {serial, host: '192.168.1.42'};
  model.status = 'unreachable';
  cloud.account = {serial, region: 'global'};
  cloud.source = 'cloud';
  cloud.cloud = {serial, at: current, receivedAt: new Date(clock).toISOString(), plantTime: null, acW: 0,
    groups: [], todayKwh: null, totalKwh: null, alarms: null, alarmDay: null, alarmError: null};
  jest.mocked(useMonitor).mockReturnValue(model);
  jest.mocked(useGrowattCloud).mockReturnValue(cloud);
  await render(<App />);
  for (const loggerLost of [undefined, true, false]) {
    cloud.cloud.loggerLost = loggerLost;
    await act(async () => tree.update(<App />));
    expect(hasText('Inverter is offline')).toBe(false);
    expect(hasText('Logger unavailable on Wi-Fi')).toBe(true);
    expect(hasText('Reported AC output')).toBe(true);
  }
  cloud.cloud.acW = null;
  cloud.cloud.loggerLost = true;
  cloud.cloud.lastPower = {acW: 800, at: old, plantTime: null};
  cloud.cloud.groups = [{id: 'grid', title: 'Grid', at: current, rows: [{label: 'Grid frequency', value: 50, unit: 'Hz'}]}];
  await act(async () => tree.update(<App />));
  expect(hasText('Inverter is offline')).toBe(false);
  expect(hasText('No fresh readings')).toBe(false);
  expect(hasText('Last reported AC output')).toBe(true);
  cloud.cloud.at = old;
  cloud.cloud.groups[0].at = old;
  await act(async () => tree.update(<App />));
  expect(hasText('Inverter is offline')).toBe(true);
  cloud.cloud.receivedAt = old;
  await act(async () => tree.update(<App />));
  expect(hasText('Inverter is offline')).toBe(false);
  expect(hasText('No fresh readings')).toBe(true);
});

test('unpaired overview and equipment show a fresh cloud reading despite a conflicting loss flag', async () => {
  const local = monitor(), cloud = remote();
  const at = new Date(Date.now() - 60_000).toISOString();
  cloud.account = {serial, region: 'global'};
  cloud.cloud = {serial, loggerLost: true, at, receivedAt: new Date().toISOString(), plantTime: null,
    acW: 3288.5, groups: [], todayKwh: null, totalKwh: null, alarms: null, alarmDay: null, alarmError: null};
  jest.mocked(useMonitor).mockReturnValue(local);
  jest.mocked(useGrowattCloud).mockReturnValue(cloud);
  await render(<App />);
  expect(hasText('Recent Growatt Cloud reading')).toBe(true);
  expect(control('Pair datalogger')).toBeDefined();
  expect(hasText('Inverter is offline')).toBe(false);
  mockEquipmentRoute = {id: 'inverter', source: 'cloud'};
  await act(async () => tree.update(<App />));
  expect(hasText('‹ Back to overview')).toBe(true);
  expect(hasText('Recent Growatt Cloud reading')).toBe(true);
  expect(hasText('Inverter is offline')).toBe(false);
  cloud.offlineResponseAt = new Date().toISOString();
  cloud.cloudError = 'Growatt reports that the inverter is offline.';
  await act(async () => tree.update(<App />));
  expect(hasText('Inverter is offline')).toBe(true);
  expect(hasText(cloud.cloudError)).toBe(false);
  cloud.offlineResponseAt = new Date(Date.parse(at) - 60_000).toISOString();
  await act(async () => tree.update(<App />));
  expect(hasText('Recent Growatt Cloud reading')).toBe(true);
  expect(hasText('Inverter is offline')).toBe(false);
});
