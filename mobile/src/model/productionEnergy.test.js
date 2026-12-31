import {
  baseline,
  cloudYearBaseline,
  dayAt,
  earliestBaseline,
  monthStart,
  plantClock,
  productionTotals,
  reportedYear,
  reportedMonth,
} from './productionEnergy';

test('a first-day sample establishes midnight lifetime energy through long gaps at 0.1 kWh resolution', () => {
  const first = baseline({ day: '2026-04-01', today: 13.8, total: 1234.3 });
  const last = { day: '2026-04-24', today: 7.4, total: 1399.8 };
  expect(first.startKwh).toBe(1220.5);
  expect(productionTotals(last, last.day, '2026-04', [first])).toEqual({
    today: 7.4,
    month: 179.3,
    total: 1399.8,
    year: null,
  });
  expect(
    productionTotals(last, '2026-04-25', '2026-04', [first]).today,
  ).toBeNull();
  expect(productionTotals(last, '2026-05-01', '2026-05', [first])).toEqual({
    today: null,
    month: null,
    total: 1399.8,
    year: null,
  });
});

test('retains real zero, excludes partial months and rejects future, previous-month and reset counters', () => {
  const today = { day: '2026-03-14', today: 0, total: 90 };
  const partial = baseline({ day: '2026-03-08', today: 2, total: 86 });
  expect(
    productionTotals(today, today.day, '2026-03', [partial]),
  ).toMatchObject({
    today: 0,
    month: null,
    year: null,
  });
  const invalid = ['2026-03-15', '2026-02-28', '2026-02-31'].map(day => ({
    day,
    startKwh: 0,
  }));
  expect(earliestBaseline(today.day, invalid)).toBeNull();
  expect(
    productionTotals({ ...today, total: 5 }, today.day, '2026-03', [{day: '2026-03-01', startKwh: 50}]),
  ).toMatchObject({ month: null });
  expect(
    productionTotals(
      { day: '2026-03-01', today: 0, total: null },
      '2026-03-01',
      '2026-03',
      [],
    ),
  ).toMatchObject({ month: 0, today: 0, year: null });
});

test('checks the year counter against daily, monthly and lifetime measurements', () => {
  const report = {plantTime: '2026-08-17 14:30:00', todayKwh: 12.2, monthKwh: 150, yearKwh: 536, totalKwh: 934};
  expect(reportedYear(report)).toBe(536);
  expect(cloudYearBaseline(report)).toEqual({day: '2026-01-01', startKwh: 398});
  for (const yearKwh of [0, 100, 1000, -1, Infinity, NaN]) {
    expect(reportedYear({...report, yearKwh})).toBeNull();
    expect(cloudYearBaseline({...report, yearKwh})).toBeNull();
  }
  expect(reportedYear({...report, todayKwh: 0, monthKwh: 0, yearKwh: 0})).toBe(0);
  expect(cloudYearBaseline({...report, plantTime: '2026-01-16 12:00:00', yearKwh: null}))
    .toEqual({day: '2026-01-01', startKwh: 784});
});

test('year and month use independent exact openings and retain first-day zero', () => {
  const jan = {day: '2026-01-01', startKwh: 91.1};
  const apr = {day: '2026-04-01', startKwh: 274};
  const current = {day: '2026-04-28', today: 4.3, total: 318.4};
  expect(productionTotals(current, current.day, '2026-04', [jan, apr]))
    .toMatchObject({month: 44.4, year: 227.3});
  expect(productionTotals(current, current.day, '2026-04', [{...jan, day: '2026-01-02'}]).year).toBeNull();
  expect(productionTotals({day: '2027-01-01', today: 0, total: null}, '2027-01-01', '2027-01', [jan, apr]))
    .toMatchObject({month: 0, year: 0});
});

test('period counters must agree when the same calendar boundary starts two counters', () => {
  const first = {plantTime:'2027-01-01 15:30:00', todayKwh:4.2, monthKwh:141, yearKwh:900, totalKwh:2000};
  expect(reportedMonth(first)).toBeNull();
  expect(reportedYear(first)).toBeNull();
  const january = {...first, plantTime:'2027-01-17 15:30:00'};
  expect(reportedMonth(january)).toBe(141);
  expect(reportedYear(january)).toBeNull();
  expect(reportedYear({...january, yearKwh:141})).toBe(141);
});

test('uses the reported plant wall clock and calendar across midnight, travel and DST', () => {
  const report = {
    at: '2026-11-02T06:15:00.906Z',
    plantTime: '2026-11-02 01:15:00',
  };
  const clock = plantClock(report, 'America/New_York');
  expect(clock).toBe('America/New_York');
  expect(monthStart('2026-11-02', clock)).toBe('2026-11-01T04:00:00.000Z');
  expect(monthStart('2017-10-03', 'America/Asuncion')).toBe('2017-10-01T04:00:00.000Z');
  expect(plantClock(report, 'Asia/Karachi')).toBe(-300);
  expect(dayAt(Date.parse('2027-01-01T00:00:00Z'), -300)).toBe('2026-12-31');
});
