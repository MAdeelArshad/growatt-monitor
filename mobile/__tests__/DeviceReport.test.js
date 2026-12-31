import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { Text, TextInput, FlatList } from 'react-native';
import { decodeCloudReading } from '../src/cloud/api';
import { cloudTemperatures } from '../src/screens/temperatureLabels';
import { EquipmentDetails } from '../src/screens/Device';
import {
  CloudContext,
  CloudDetails,
  CloudEquipmentDetails,
} from '../src/screens/Cloud';
import { Action, MonitorContext } from '../src/screens/ui';

jest.mock('../src/cloud/useGrowattCloud', () => ({ loginUrl: jest.fn() }));
jest.mock('../src/model/useObservedPeak', () => ({useObservedPeak: jest.fn()}));

const serial = 'TEST000001';
const receivedAt = '2026-12-28T08:00:00.000Z';
const plantTime = '2026-12-28 11:55:00';
const cloud = decodeCloudReading(
  {
    data: {
      time: plantTime,
      ppv1: 900,
      vpv2: 0,
      ppv: 1800,
      pac: 1700,
      vacr: 234,
      iacr: 0,
      fac: 49.98,
      eac_today: 6.5,
      temperature2: 42.8,
      temperature: 28.5,
      temperature3: 22.5,
      temperature4: 0,
      temperature5: 0,
      ipmTemperature: 0,
      statusText: 'Normal',
    },
  },
  serial,
  receivedAt,
  'max',
);
const account = { serial, region: 'global' };
let model, tree;
beforeEach(() => {
  model = {
    counts: { pv1: 4, pv2: 3 },
    expanded: { solar: true },
    target: null,
    groups: [],
    toggleSection: jest.fn(),
    saveCounts: jest.fn().mockResolvedValue(undefined),
  };
});
afterEach(async () => {
  if (tree) await act(async () => tree.unmount());
  tree = null;
});
async function show(screen, selected = account, report = cloud) {
  const ui = (
    <MonitorContext.Provider value={model}>
      <CloudContext.Provider value={{ account: selected, cloud: report }}>
        {screen}
      </CloudContext.Provider>
    </MonitorContext.Provider>
  );
  await act(async () => {
    if (tree) tree.update(ui);
    else tree = Renderer.create(ui);
  });
}
const button = label =>
  tree.root.findAll(
    item =>
      item.props.accessibilityLabel === label &&
      typeof item.props.onPress === 'function',
  )[0];
const labels = () =>
  tree.root
    .findAll(item => item.props.accessible === true)
    .map(item => item.props.accessibilityLabel);
const values = () =>
  tree.root.findAllByType(Text).map(item => item.props.children);

test('cloud-only reports use measured string watts and save panel counts from the solar table', async () => {
  await show(<CloudDetails controls={null} />);
  expect(
    tree.root.findByType(FlatList).props.data.map(group => group.id),
  ).toEqual(['solar', 'grid', 'output', 'energy', 'inverter', 'identity']);
  expect(labels()).toContain(
    'PV1, 4 panels, Voltage —, Current —, Power 900 W, Avg. per panel 225 W, Rated output —',
  );
  expect(labels()).toContain(
    'PV2, 3 panels, Voltage 0 V, Current —, Power —, Avg. per panel —, Rated output —',
  );
  const grid = button('Expand Three-phase grid');
  expect(grid.props.accessibilityHint).toBe('Plant time ' + plantTime);
  await act(async () => grid.props.onPress());
  expect(model.toggleSection).toHaveBeenCalledWith('grid');
  await act(async () => button('Panel settings').props.onPress());
  const input = tree.root
    .findAllByType(TextInput)
    .find(node => node.props.accessibilityLabel === 'PV2 panel count');
  await act(async () => input.props.onChangeText(''));
  const rating = tree.root.findAllByType(TextInput).find(node => node.props.accessibilityLabel === 'PV1 rated watts per panel');
  await act(async () => rating.props.onChangeText('450.5'));
  const save = tree.root
    .findAllByType(Action)
    .find(node => node.props.title === 'Save panel settings');
  await act(async () => save.props.onPress());
  expect(model.saveCounts).toHaveBeenCalledWith({ pv1: 4, pv2: null, ratedWatts: {pv1: 450.5, pv2: null} });
  await act(async () => button('Diagnostics').props.onPress());
  expect(button('Expand Inverter temperatures')).toBeDefined();
  expect(button('Collapse Solar inputs')).toBeUndefined();
  await act(async () => button('Equipment').props.onPress());
  expect(button('Expand Inverter identity')).toBeDefined();
});

test('grid inspection preserves real zero and unknown readings; inverter inspection shows reported temperature and generation', async () => {
  await show(<CloudEquipmentDetails equipment="grid" />);
  expect(labels()).toContain(
    'Phase R, Voltage 234 V, Current 0 A, Apparent power —',
  );
  expect(labels()).toContain('Phase S, Voltage —, Current —, Apparent power —');
  expect(labels()).toContain('Grid frequency, 49.98 Hz');
  await show(<CloudEquipmentDetails equipment="inverter" />);
  expect(labels()).toEqual(
    expect.arrayContaining([
      'Heatsink temperature, 42.8 °C',
      'MOSFET temperature, 28.5 °C',
      'Internal air temperature, 22.5 °C',
    ]),
  );
  expect(values()).toEqual(
    expect.arrayContaining([
      '42.8 °C',
      '6.5 kWh',
      'Normal',
      'Growatt Cloud · ' + serial,
    ]),
  );
  expect(values()).not.toContain('Firmware');
});

test('switching serial drops an open count editor and ignores an outstanding foreign report', async () => {
  await show(<CloudDetails controls={null} />);
  await act(async () => button('Panel settings').props.onPress());
  expect(tree.root.findAllByType(TextInput)).toHaveLength(4);
  model = { ...model, counts: { pv1: null, pv2: null } };
  await show(<CloudDetails controls={null} />, {
    ...account,
    serial: 'TEST000002',
  });
  expect(tree.root.findAllByType(TextInput)).toHaveLength(0);
  expect(values()).not.toContain('900 W');
  expect(values()).not.toContain('Plant time ' + plantTime);
  expect(button('Panel settings')).toBeDefined();
});

test('cached MAX sensor names preserve zero and do not assign MAX names to MIN probes', () => {
  const oldMax = { ...cloud, family: undefined };
  const details = cloudTemperatures(oldMax).rows;
  expect(details).toEqual([
    { label: 'MOSFET temperature', value: 28.5, unit: '°C' },
    { label: 'Heatsink temperature', value: 42.8, unit: '°C' },
    { label: 'Internal air temperature', value: 22.5, unit: '°C' },
  ]);
  const min = decodeCloudReading(
    { data: { temp3: 0 } },
    serial,
    receivedAt,
    'min',
  );
  expect(cloudTemperatures(min).rows).toEqual([
    { label: 'Temperature sensor 3', value: 0, unit: '°C' },
  ]);
  expect(cloudTemperatures({ ...min, family: undefined }).rows).toEqual(
    cloudTemperatures(min).rows,
  );
  expect(
    cloudTemperatures(
      decodeCloudReading(
        { data: { temperature3: 0 } },
        serial,
        receivedAt,
        'max',
      ),
    ).rows[0].label,
  ).toBe('Internal air temperature');
});

test('cloud details keep the optional power module reading distinct from the heatsink on both sources', async () => {
  const report = decodeCloudReading(
    {
      data: {
        temperature: 0,
        temperature2: 42.8,
        temperature4: 1.2,
        temperature5: -2,
        ipmTemperature: 3.4,
      },
    },
    serial,
    receivedAt,
    'max',
  );
  const expected = [
    'MOSFET temperature, 0 °C',
    'Heatsink temperature, 42.8 °C',
    'Output temperature, 1.2 °C',
    'Ambient temperature 2, -2 °C',
    'Power module temperature, 3.4 °C',
  ];
  model.expanded.inverter = true;
  for (const screen of [
    <CloudDetails controls={null} />,
    <CloudEquipmentDetails equipment="inverter" />,
  ]) {
    await show(screen, account, report);
    expect(labels()).toEqual(expect.arrayContaining(expected));
    expect(values()).toContain('Power module temperature');
  }

  model.groups = [
    {
      id: 'inverter',
      at: receivedAt,
      rows: [{ label: 'Power module temperature', value: 35.7, unit: '°C' }],
    },
  ];
  await show(<EquipmentDetails equipment="inverter" />);
  expect(labels()).toContain('Heatsink temperature, 35.7 °C');
  expect(values()).not.toContain('Power module temperature');
});

test.each([[0, '0 W, Avg. per panel 0 W, Rated output 0%'], [510, '510 W, Avg. per panel 170 W, Rated output 40%']])(
  'each solar string uses its own panel rating in local and cloud details with PV2 at %s W', async (pv2, expected) => {
  const report = decodeCloudReading({data: {ppv1: 2300, ppv2: pv2}}, serial, receivedAt, 'max');
  model.counts = {pv1: 4, pv2: 3, ratedWatts: {pv1: 500, pv2: 425}};
  model.groups = report.groups;
  for (const screen of [<CloudEquipmentDetails equipment="solar" />, <EquipmentDetails equipment="solar" />]) {
    await show(screen, account, report);
    expect(labels()).toContain('PV1, 4 panels, Voltage —, Current —, Power 2,300 W, Avg. per panel 575 W, Rated output 115%');
    expect(labels()).toContain('PV2, 3 panels, Voltage —, Current —, Power ' + expected);
  }
});
