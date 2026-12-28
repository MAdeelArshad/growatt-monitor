import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { Text, TextInput, FlatList } from 'react-native';
import { decodeCloudReading } from '../src/cloud/api';
import {
  CloudContext,
  CloudDetails,
  CloudEquipmentDetails,
} from '../src/screens/Cloud';
import { Action, MonitorContext } from '../src/screens/ui';

jest.mock('../src/cloud/useGrowattCloud', () => ({ loginUrl: jest.fn() }));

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
async function show(screen, selected = account) {
  const ui = (
    <MonitorContext.Provider value={model}>
      <CloudContext.Provider value={{ account: selected, cloud }}>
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
    'PV1, 4 panels, Voltage —, Current —, Power 900 W, Avg. per panel 225 W',
  );
  expect(labels()).toContain(
    'PV2, 3 panels, Voltage 0 V, Current —, Power —, Avg. per panel —',
  );
  const grid = button('Expand Three-phase grid');
  expect(grid.props.accessibilityHint).toBe('Plant time ' + plantTime);
  await act(async () => grid.props.onPress());
  expect(model.toggleSection).toHaveBeenCalledWith('grid');
  await act(async () => button('Edit panel counts').props.onPress());
  const input = tree.root
    .findAllByType(TextInput)
    .find(node => node.props.accessibilityLabel === 'PV2 panel count');
  await act(async () => input.props.onChangeText(''));
  const save = tree.root
    .findAllByType(Action)
    .find(node => node.props.title === 'Save counts');
  await act(async () => save.props.onPress());
  expect(model.saveCounts).toHaveBeenCalledWith({ pv1: 4, pv2: null });
  await act(async () => button('Diagnostics').props.onPress());
  expect(button('Expand Reported temperatures')).toBeDefined();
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
  await act(async () => button('Edit panel counts').props.onPress());
  expect(tree.root.findAllByType(TextInput)).toHaveLength(2);
  model = { ...model, counts: { pv1: null, pv2: null } };
  await show(<CloudDetails controls={null} />, {
    ...account,
    serial: 'TEST000002',
  });
  expect(tree.root.findAllByType(TextInput)).toHaveLength(0);
  expect(values()).not.toContain('900 W');
  expect(values()).not.toContain('Plant time ' + plantTime);
  expect(button('Set panel counts')).toBeDefined();
});
