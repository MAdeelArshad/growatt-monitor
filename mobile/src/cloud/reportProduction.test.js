import {preserveProduction, productionReport} from './reportProduction';

const latest = {
  serial: 'TEST001234', at: '2026-12-31T11:15:00Z', plantTime: '2026-12-31 16:15:00',
  receivedAt: '2026-12-31T11:16:10Z', totalKwh: 33424, todayKwh: 22.1, groups: [],
};

test('out-of-order replies update live fields while preserving the latest measured production', () => {
  const older = {...latest, at: '2026-12-30T11:15:00Z', plantTime: '2026-12-30 16:15:00',
    receivedAt: '2026-12-31T11:22:00Z', totalKwh: 33410, todayKwh: 13, acW: 560, loggerLost: true};
  const report = preserveProduction(older, latest);
  expect(report).toMatchObject(older);
  expect(productionReport(report)).toMatchObject(latest);
  const partial = {...older, totalKwh: null, todayKwh: null};
  expect(productionReport(preserveProduction(partial, JSON.parse(JSON.stringify(report))))).toMatchObject(latest);
});

test('a measured zero at the new plant day replaces the retained observation', () => {
  const midnight = {...latest, at: '2026-12-31T19:01:00Z', plantTime: '2027-01-01 00:01:00',
    receivedAt: '2026-12-31T19:05:00Z', todayKwh: 0};
  const gap = preserveProduction({...midnight, totalKwh: null, todayKwh: null}, latest);
  const restored = preserveProduction(midnight, gap);
  expect(productionReport(restored)).toBe(midnight);
  expect(restored.lastProduction).toBeUndefined();
});

test('a retained report stays on its inverter and a plant wall clock can order reports without UTC', () => {
  const older = {...latest, at: null, plantTime: '2026-12-31 14:00:00', todayKwh: 13};
  expect(productionReport(preserveProduction(older, {...latest, at: null})).todayKwh).toBe(22.1);
  const unknown = {...older, serial: 'OTHER01234', todayKwh: null, totalKwh: null};
  expect(productionReport(preserveProduction(unknown, latest))).toBe(unknown);
  expect(productionReport({...unknown, lastProduction: latest}).todayKwh).toBeNull();
});
