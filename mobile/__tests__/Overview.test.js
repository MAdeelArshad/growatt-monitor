import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { AccessibilityInfo, Animated, AppState, ScrollView, Text } from 'react-native';
import { preciseClock, shortDate } from '../../web/format';
import { decodeCloudReading } from '../src/cloud/api';
import { useObservedPeak } from '../src/model/useObservedPeak';
import { CloudContext, CloudOverview } from '../src/screens/Cloud';
import { Chart } from '../src/screens/Chart';
import { Overview } from '../src/screens/Overview';
import { ClockContext, MonitorContext } from '../src/screens/ui';

jest.mock('../src/cloud/useGrowattCloud', () => ({ loginUrl: jest.fn() }));
jest.mock('../src/model/useObservedPeak', () => ({useObservedPeak: jest.fn()}));

const serial = 'TEST000001';
const account = {serial, region: 'global'};
const now = Date.now();
const at = new Date(now).toISOString();
const liveSession = {startedAt: now, points: []};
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

beforeAll(() => { AppState.currentState = 'active'; });

async function show(screen, report, model = local, clock = now, plantOverviewTotals, cloudState) {
  await act(async () => {
    const element = (
      <ClockContext.Provider value={clock}>
        <MonitorContext.Provider value={model}>
          <CloudContext.Provider value={{ account, cloud: report, plantOverviewTotals, ...cloudState }}>
            {screen}
          </CloudContext.Provider>
        </MonitorContext.Provider>
      </ClockContext.Provider>
    );
    if (tree) tree.update(element);
    else tree = Renderer.create(element);
  });
}
const cloudScreen = hasLocal => (
  <CloudOverview
    liveSession={liveSession}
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
  tree = null;
  useObservedPeak.mockReset();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

const isSunlit = () => tree.root.findAllByProps({testID: 'solar-panel-light'}).length > 0;

test('local sunlight follows fresh positive PV measurements and leaves the panel tap target available', async () => {
  const screen = <Overview liveSession={liveSession} open={open} toEvents={toEvents} account={account} />;
  for (const [status, pvW, age, lit] of [
    ['live', 4200, 0, true], ['live', 0, 0, false], ['live', null, 0, false],
    ['live', 4200, 60_000, false], ['unreachable', 4200, 0, false], ['stale', 4200, 0, false],
  ]) {
    const sample = {...local.sample, at: new Date(now - age).toISOString(), pvW};
    await show(screen, null, {...local, status, sample});
    expect(isSunlit()).toBe(lit);
  }
  press('View Solar input details, 4.20 kW');
  expect(open).toHaveBeenCalledWith('solar');
});

test('cloud sunlight requires the selected inverter’s fresh measured PV output', async () => {
  const report = decodeCloudReading({data: {calendar: now, ppv: 5800, pac: 0}}, serial, at);
  const screen = cloudScreen(false);
  await show(screen, report);
  expect(isSunlit()).toBe(true);
  for (const [changes, state] of [
    [{groups: report.groups.map(group => ({...group, at: new Date(now - 3600_000).toISOString()}))}],
    [{groups: []}], [{serial: 'OTHER00001'}], [{fromCache: true}], [{loggerLost: true}],
    [{}, {offlineResponseAt: at}], [{}, {cloudError: 'Cloud unavailable'}],
  ]) {
    await show(screen, {...report, ...changes}, local, now, undefined, state);
    expect(isSunlit()).toBe(false);
  }
});

test('solar pulse runs natively and stops for Reduce Motion, background, and unmount', async () => {
  const report = decodeCloudReading({data: {calendar: now, ppv: 5800}}, serial, at);
  const visibility = jest.spyOn(AppState, 'addEventListener').mockReturnValue({remove: jest.fn()});
  const motion = jest.spyOn(AccessibilityInfo, 'addEventListener').mockReturnValue({remove: jest.fn()});
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
  const timing = jest.spyOn(Animated, 'timing');
  const loop = jest.spyOn(Animated, 'loop').mockImplementation(() => ({start: jest.fn(), stop: jest.fn()}));
  await show(cloudScreen(false), report);
  expect(timing).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({useNativeDriver: true, isInteraction: false}));
  const first = loop.mock.results[0].value;
  expect(first.start).toHaveBeenCalledTimes(1);
  const reduceMotion = motion.mock.calls.find(([event]) => event === 'reduceMotionChanged')[1];
  await act(async () => reduceMotion(true));
  expect(first.stop).toHaveBeenCalledTimes(1);
  expect(isSunlit()).toBe(true);
  await act(async () => reduceMotion(false));
  const second = loop.mock.results[1].value;
  const changeState = visibility.mock.calls.find(([event]) => event === 'change')[1];
  await act(async () => changeState('background'));
  expect(second.stop).toHaveBeenCalledTimes(1);
  await act(async () => changeState('active'));
  const resumed = loop.mock.results[2].value;
  expect(resumed.start).toHaveBeenCalledTimes(1);
  await act(async () => tree.unmount());
  tree = null;
  expect(resumed.stop).toHaveBeenCalledTimes(1);
});

test('yearly plant production remains available when inverter counters are missing', async () => {
  const toggleSection = jest.fn();
  const model = {...local, expanded: {productionYear: true}, toggleSection};
  await show(cloudScreen(false), null, model);
  expect(hasText('This year')).toBe(true);
  expect(tree.root.findAllByProps({accessibilityLabel: 'Plant, This year, No cloud report'}).length).toBeGreaterThan(0);
  expect(tree.root.findAllByProps({accessibilityLabel: 'Inverter, This year, Unavailable'})).toHaveLength(0);
  press('Hide yearly production');
  expect(toggleSection).toHaveBeenCalledWith('productionYear');
});

test('cloud equipment targets use the selected report, including real zero and unavailable readings', async () => {
  const report = decodeCloudReading(
    {
      data: {
        pac: 0,
        ppv1: 60,
        fac: 49.98,
        temperature2: 39.6,
        ipmTemperature: 21.4,
        eacToday: 12.9,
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
  expect(hasText('Heatsink temperature')).toBe(true);
  expect(hasText('Power module temperature')).toBe(true);
  for (const accessibilityLabel of [
    'Heatsink temperature, 39.6 °C',
    'Power module temperature, 21.4 °C',
  ]) {
    expect(tree.root.findAllByProps({ accessibilityLabel }).length).toBeGreaterThan(0);
  }
  expect(hasText('Plant time 2026-12-27 15:45:00')).toBe(true);
  expect(tree.root.findAllByProps({accessibilityLabel: 'Inverter, Day of Dec 27, 2026, 12.9 kWh'}).length).toBeGreaterThan(0);
  expect(hasText('This month')).toBe(true);
  expect(hasText('Total production')).toBe(true);
  expect(hasText('0% of 10 kW capacity')).toBe(true);
  expect(hasText('Live AC output')).toBe(true);
  expect(local.history).not.toHaveBeenCalled();
  expect(hasText('Cloud alarms unavailable')).toBe(true);
  press('Faults & warnings, View history');
  expect(toEvents).toHaveBeenCalledTimes(1);
});

test('paired cloud overview shows the live graph without loading history and retains the reported meters', async () => {
  const report = decodeCloudReading(
    { data: { ppv: 6420, pac: 6000 } },
    serial,
    at,
  );
  await show(cloudScreen(true), report, { ...local, since: at });
  expect(hasText('60% of 10 kW capacity')).toBe(true);
  expect(hasText('Measurement time unavailable')).toBe(true);
  expect(hasText('Live AC output')).toBe(true);
  expect(local.history).not.toHaveBeenCalled();
  press('View Solar input details, 6.42 kW');
  press('View Grid details, —');
  expect(open.mock.calls).toEqual([['solar'], ['grid']]);
});

test.each(['Wi-Fi', 'cloud'])('%s overview places the chart below production and releases scrolling after inspection', async source => {
  const screen = source === 'cloud' ? cloudScreen(false) :
    <Overview liveSession={liveSession} open={open} toEvents={toEvents} />;
  await show(screen, null);
  const headings = tree.root.findAllByType(Text)
    .filter(node => node.props.accessibilityRole === 'header')
    .map(node => node.props.children);
  const production = headings.indexOf('Plant production · Growatt Cloud');
  expect(production).toBeGreaterThanOrEqual(0);
  expect(headings.indexOf('Live AC output')).toBeGreaterThan(production);
  const dragging = tree.root.findByType(Chart).props.onDragChange;
  const scrolling = () => tree.root.findByType(ScrollView).props.scrollEnabled;
  expect(scrolling()).toBe(true);
  await act(async () => dragging(true));
  expect(scrolling()).toBe(false);
  await act(async () => dragging(false));
  expect(scrolling()).toBe(true);
});

test('unpaired cloud mode uses the retained AC measurement and its plant time during an outage', async () => {
  const report = decodeCloudReading({data: {lost: true, ppv: 4100}}, serial, at);
  report.lastPower = {acW: 16.6, at: null, plantTime: '2026-12-28 17:16:56'};
  await show(cloudScreen(false), report, {...local, target: null, groups: []});
  expect(hasText('0.2% of 10 kW capacity')).toBe(true);
  expect(hasText('Plant time 2026-12-28 17:16:56')).toBe(true);
  expect(hasText('Last reported AC output')).toBe(true);
});

test.each([[4320, '43.2%'], [3, '<0.1%'], [0, '0%']])(
  'offline Wi-Fi uses the last saved %s W AC measurement without loaded equipment details',
  async (acW, percent) => {
    await show(<Overview liveSession={liveSession} open={open} toEvents={toEvents} />, null, {
      ...local, status: 'unreachable', groups: [], sample: {...local.sample, acW},
    });
    expect(hasText(percent + ' of 10 kW capacity')).toBe(true);
    expect(hasText('Last recorded output')).toBe(true);
  },
);

test.each(['cloud', 'local'])('%s shows the rated capacity before the first measurement', async mode => {
  const screen = mode === 'cloud' ? cloudScreen(false) : <Overview liveSession={liveSession} open={open} toEvents={toEvents} />;
  await show(screen, null, {...local, groups: [], sample: null});
  expect(hasText('10 kW rated capacity')).toBe(true);
  expect(hasText('0% of 10 kW capacity')).toBe(false);
});

test('local output uses its nameplate and excludes energy from a previous day', async () => {
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  await show(<Overview liveSession={liveSession} open={open} toEvents={toEvents} />, null, {
    ...local,
    status: 'live',
    sample: { ...local.sample, energyAt: yesterday.toISOString() },
    groups: [
      ...local.groups,
      {
        id: 'inverter',
        at,
        rows: [
          { label: 'Inverter temperature', value: 0, unit: '°C' },
          { label: 'Power module temperature', value: 42.1, unit: '°C' },
          { label: 'Boost converter temperature', value: 24.6, unit: '°C' },
        ],
      },
    ],
  });
  for (const accessibilityLabel of [
    'MOSFET temperature, 0 °C',
    'Heatsink temperature, 42.1 °C',
    'Internal air temperature, 24.6 °C',
  ]) {
    expect(tree.root.findAllByProps({ accessibilityLabel }).length).toBeGreaterThan(0);
  }
  expect(hasText('75% of 10 kW capacity')).toBe(true);
  expect(tree.root.findAllByProps({accessibilityLabel: 'Inverter, Today, Unavailable'}).length).toBeGreaterThan(0);
  expect(hasText('Current output')).toBe(true);
  press('View Solar input details, 8.10 kW');
  press('View Inverter AC details, 7.50 kW');
  expect(open.mock.calls).toEqual([['solar'], ['inverter']]);
});

test.each(['local', 'cloud'])('%s overview distinguishes inverter and plant totals and toggles yearly production', async mode => {
  const wall = '2026-12-28 10:00:00';
  const measuredAt = '2026-12-28T06:00:00.000Z';
  const clock = Date.parse(measuredAt);
  const report = decodeCloudReading({data: {deviceSn: serial, calendar: clock, time: wall,
    eacToday: 0, eacTotal: 905}}, serial, measuredAt, 'max');
  report.energyBaseline = {day: '2026-12-01', startKwh: 800};
  report.yearEnergyBaseline = {day: '2026-01-01', startKwh: 100};
  const groups = [...local.groups, {id: 'energy', at: measuredAt, rows: [
    {label: 'AC energy today', value: 2, unit: 'kWh'}, {label: 'Lifetime AC energy', value: 907, unit: 'kWh'},
  ]}];
  const model = {...local, status: 'live', sample: {...local.sample, at: measuredAt},
    groups, firstEnergy: jest.fn().mockResolvedValue(null)};
  const partial = mode === 'cloud';
  useObservedPeak.mockReturnValue({at: measuredAt, acW: partial ? 0 : 6204, source: partial ? 'local' : 'cloud'});
  const monthRetrieved = clock - 10 * 60_000;
  const yearRetrieved = clock - 86_400_000;
  const readPlantTotals = jest.fn(async (_period, includeYear) => ({
    month: {kwh: 320.5, retrievedAt: monthRetrieved},
    year: includeYear ? {kwh: 4000.6, retrievedAt: yearRetrieved} : null,
    bestDay: {day: '2026-12-01', kwh: partial ? 0 : 36.4, coveredDays: partial ? 12 : 28, elapsedDays: 28},
  }));
  function Screen() {
    const [showYear, setShowYear] = React.useState(false);
    const toggleSection = key => {
      expect(key).toBe('productionYear');
      setShowYear(shown => !shown);
    };
    return (
      <MonitorContext.Provider value={{...model, expanded: {productionYear: showYear}, toggleSection}}>
        {mode === 'cloud' ? cloudScreen(true) :
          <Overview liveSession={liveSession} open={open} toEvents={toEvents} account={account} cloud={report} readPlantTotals={readPlantTotals} />}
      </MonitorContext.Provider>
    );
  }
  function expectEnergy(label) {
    expect(tree.root.findAllByProps({accessibilityLabel: label}).length).toBeGreaterThan(0);
  }
  function stamp(time) {
    return 'Retrieved ' + shortDate.format(time) + ', ' + preciseClock.format(time);
  }
  await show(<Screen />, report, model, clock, readPlantTotals);
  expect(tree.root.findAllByProps({accessibilityLabel: 'Production history'})).toHaveLength(0);
  for (const title of ['Inverter production · Growatt Cloud', 'Plant production · Growatt Cloud']) {
    expect(tree.root.findAllByType(Text).some(node =>
      node.props.children === title && node.props.accessibilityRole === 'header')).toBe(true);
  }
  expect(readPlantTotals).toHaveBeenLastCalledWith('2026-12', true, expect.anything(), '2026-12-28');
  expect(useObservedPeak).toHaveBeenCalledWith(expect.objectContaining({target: model.target}), account, report, expect.anything(), clock);
  expect(hasText('This year')).toBe(false);
  expectEnergy('Inverter, Today, 0.0 kWh');
  expectEnergy('Inverter, This month, 105.0 kWh');
  expectEnergy('Inverter, Total production, 905.0 kWh');
  expectEnergy('Plant, This month, 320.5 kWh, ' + stamp(monthRetrieved));
  const time = new Intl.DateTimeFormat(undefined, {timeZone:'UTC', hour:'numeric', minute:'2-digit'}).format(Date.UTC(2026, 11, 28, 10));
  expectEnergy("Inverter, Today's observed peak, " + (partial ? '0.00' : '6.204') + ' kW, ' +
    time + ' plant time · ' + (partial ? 'Local Wi-Fi' : 'Growatt Cloud'));
  expectEnergy('Plant, Best day this month, ' + (partial ? '0.0' : '36.4') + ' kWh, Dec 1, 2026 · ' +
    (partial ? 'Best of available days · 12' : '28') + ' of 28 days reported');
  expect(hasText(stamp(monthRetrieved))).toBe(true);
  await act(async () => press('Show yearly production'));
  expect(readPlantTotals).toHaveBeenLastCalledWith('2026-12', true, expect.anything(), '2026-12-28');
  expectEnergy('Inverter, This year, 805.0 kWh');
  expectEnergy('Plant, This year, 4,000.6 kWh, ' + stamp(yearRetrieved));
  expect(hasText(stamp(yearRetrieved))).toBe(true);
  await act(async () => press('Hide yearly production'));
  expect(hasText('This year')).toBe(false);
  expect(hasText(stamp(yearRetrieved))).toBe(false);
});

test('a pending plant report and a missing report leave inverter rows available', async () => {
  let complete;
  const read = jest.fn(() => new Promise(resolve => { complete = resolve; }));
  const clock = Date.parse('2026-12-28T06:00:00Z');
  await show(cloudScreen(false), null, local, clock, read);
  expect(hasText('Loading…')).toBe(true);
  expect(hasText('No observations yet')).toBe(true);
  expect(hasText('Waiting for plant time')).toBe(true);
  expect(read).toHaveBeenCalledWith('2026-12', true, expect.anything());
  expect(hasText('Total production')).toBe(true);
  await act(async () => complete({month: null, year: null}));
  expect(hasText('Loading…')).toBe(false);
  expect(tree.root.findAllByProps({accessibilityLabel: 'Plant, This month, No cloud report'}).length).toBeGreaterThan(0);
  expect(tree.root.findAllByProps({accessibilityLabel: 'Inverter, This month, Unavailable'})).toHaveLength(0);
});

test('the paired plant clock moves best-day coverage into the new month at local midnight', async () => {
  const zone = 'Pacific/Auckland';
  const measuredAt = '2026-12-31T10:42:00Z';
  const model = {...local, groups: [{id: 'energy', at: measuredAt, phoneTimeZone: zone, rows: []}]};
  const read = jest.fn(async month => ({month: null, year: null, bestDay: month === '2026-12'
    ? {day: '2026-12-31', kwh: 30, coveredDays: 31, elapsedDays: 31}
    : {day: null, kwh: null, coveredDays: 0, elapsedDays: 1}}));
  const screen = <Overview liveSession={liveSession} open={open} toEvents={toEvents} account={account} readPlantTotals={read} />;
  useObservedPeak.mockReturnValue({at: measuredAt, acW: 4000, source: 'local'});
  await show(screen, null, model, Date.parse(measuredAt), read);
  expect(read).toHaveBeenLastCalledWith('2026-12', true, expect.anything(), '2026-12-31');
  expect(hasText('Dec 31, 2026 · 31 of 31 days reported')).toBe(true);
  const time = new Intl.DateTimeFormat(undefined, {timeZone: zone, hour:'numeric', minute:'2-digit'}).format(Date.parse(measuredAt));
  expect(hasText(time + ' plant time · Local Wi-Fi')).toBe(true);

  useObservedPeak.mockReturnValue(null);
  await show(screen, null, model, Date.parse('2026-12-31T11:00:00Z'), read);
  expect(read).toHaveBeenLastCalledWith('2027-01', true, expect.anything(), '2027-01-01');
  expect(hasText('Dec 31, 2026 · 31 of 31 days reported')).toBe(false);
  expect(hasText('0 of 1 day reported')).toBe(true);
  expect(hasText('No daily reports yet')).toBe(true);
  expect(hasText('No observations yet')).toBe(true);
});

test('inverter efficiency uses the live logger power packet and needs a valid DC denominator', async () => {
  const screen = <Overview liveSession={liveSession} open={open} toEvents={toEvents} account={account} />;
  for (const [acW, pvW, status, age, value] of [
    [3841, 4000, 'live', 0, '96%'],
    [0, 4000, 'live', 0, '0%'],
    [0, 0, 'live', 0, 'Unavailable'],
    [4500, 4000, 'live', 0, 'Unavailable'],
    [-1, 4000, 'live', 0, 'Unavailable'],
    [400, -1, 'live', 0, 'Unavailable'],
    [null, 4000, 'live', 0, 'Unavailable'],
    [400, null, 'live', 0, 'Unavailable'],
    [3000, 4000, 'live', 60_000, 'Unavailable'],
    [3000, 4000, 'unreachable', 0, 'Unavailable'],
  ]) {
    const sample = {...local.sample, acW, pvW, at: new Date(now - age).toISOString()};
    await show(screen, null, {...local, status, sample});
    expect(tree.root.findAllByProps({accessibilityLabel: 'Inverter efficiency, ' + value}).length).toBeGreaterThan(0);
  }
});

test('cloud efficiency uses one recent AC/DC report, including one restored within the cache window', async () => {
  const screen = cloudScreen(false);
  const report = decodeCloudReading({data: {calendar: now, ppv: 4000, pac: 3728}}, serial, at);
  for (const changes of [{}, {fromCache: true}]) {
    await show(screen, {...report, ...changes});
    expect(tree.root.findAllByProps({accessibilityLabel: 'Inverter efficiency, 93.2%'}).length).toBeGreaterThan(0);
  }
  const oldAt = new Date(now - 3600_000).toISOString();
  const older = decodeCloudReading({data: {calendar: now - 3600_000, ppv: 4000, pac: 3728}}, serial, at);
  const partial = decodeCloudReading({data: {calendar: now, ppv: 4000}}, serial, at);
  for (const [input, state] of [
    [older], [{...report, serial: 'OTHER00001'}],
    [{...report, groups: report.groups.map(group => ({...group, at: new Date(now - 1_000).toISOString()}))}],
    [{...partial, lastPower: {acW: 3728, at: oldAt, plantTime: null}}],
    [{...report, lastPower: {acW: 800, at, plantTime: null}}],
    [{...report, loggerLost: true}], [report, {offlineResponseAt: at}], [report, {cloudError: 'Network unavailable'}],
  ]) {
    await show(screen, input, local, now, undefined, state);
    expect(tree.root.findAllByProps({accessibilityLabel: 'Inverter efficiency, Unavailable'}).length).toBeGreaterThan(0);
  }
});
