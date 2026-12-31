import React from 'react';
import Renderer, {act} from 'react-test-renderer';
import {MonitorContext} from './ui';
import {useProductionEnergy} from './useProductionEnergy';

const serial = 'TEST000001';
const at = '2026-12-28T09:00:00.000Z';
const now = Date.parse(at);
const group = (time, today, total) => ({id: 'energy', at: time, phoneTimeZone: 'UTC', rows: [
  {label: 'AC energy today', value: today, unit: 'kWh'},
  {label: 'Lifetime AC energy', value: total, unit: 'kWh'},
]});
const report = {serial, at, plantTime: '2026-12-28 09:00:00', todayKwh: 3,
  monthKwh: 90, yearKwh: 330, totalKwh: 530};
const local = {target: {serial}, groups: [group(at, 5, 532)], sample: null};
let result, tree;
function Output({cloud, time}) {
  result = useProductionEnergy(serial, cloud, time);
  return null;
}
async function render(model = local, cloud = report, time = now) {
  const element = <MonitorContext.Provider value={model}>
    <Output cloud={cloud} time={time}/>
  </MonitorContext.Provider>;
  await act(async () => {
    if (tree) tree.update(element);
    else tree = Renderer.create(element);
  });
}
afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = null;
});

test('uses only the selected cloud report even when the local logger reports higher counters', async () => {
  const firstEnergy = jest.fn();
  await render({...local, firstEnergy}, report);
  expect(result).toMatchObject({today: 3, month: 90, year: 330, total: 530, at});
  expect(firstEnergy).not.toHaveBeenCalled();
  for (const missing of [null, {...report, serial: 'OTHER00001'}]) {
    await render(local, missing);
    expect(result).toMatchObject({today: null, month: null, year: null, total: null});
  }
});

test('uses verified cloud openings and drops baselines invalidated by an inverter reset', async () => {
  const saved = {...report, monthKwh: null, yearKwh: null,
    energyBaseline: {day:'2026-12-01', startKwh:430}, yearEnergyBaseline: {day:'2026-01-01', startKwh:300}};
  await render(local, saved);
  expect(result).toMatchObject({month: 100, year: 230});
  await render(local, {...saved, energyResetDay: '2026-06-05'});
  expect(result).toMatchObject({month: 100, year: null});
});

test('labels an older cloud day and drops month and year totals at the new year', async () => {
  await render(local, report, Date.parse('2027-01-01T00:00:00Z'));
  expect(result).toMatchObject({today: 3, month: null, year: null, total: 530});
  expect(result.dailyLabel).toContain('Dec 28');
});

test('ignores future measurements while preserving measured zeros and plant dates', async () => {
  const earlier = now - 3600000;
  await render(local, report, earlier);
  expect(result).toMatchObject({today:null, month:null, year:null, total:null});
  await render(local, {...report, todayKwh: 0, totalKwh: 0, monthKwh: 0, yearKwh: 0});
  expect(result).toMatchObject({today:0, month:0, year:0, total:0});
});

test('selects the plant month only when the current calendar period is known', async () => {
  const noClock = {...local, groups: []};
  const boundary = Date.parse('2027-01-01T01:00:00Z');
  await render(noClock, null, boundary);
  expect(result.plantMonth).toBeNull();
  await render(noClock, null, boundary + 86400000);
  expect(result.plantMonth).toBe('2027-01');
  await render(local, null, boundary);
  expect(result.plantMonth).toBe('2027-01');
});
