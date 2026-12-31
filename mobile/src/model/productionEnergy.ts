import type { DeviceGroup, Sample } from '../../../server/types';
import type { CloudReading } from '../cloud/api';

export interface EnergyBaseline {
  day: string;
  startKwh: number;
}
export type LocalEnergyGroup = DeviceGroup & { phoneTimeZone?: string };
export type PlantClock = string | number | null;

export interface EnergyCounters {
  day: string | null;
  today: number | null;
  total: number | null;
}

export function validKwh(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

export function reportDay(time: string | null | undefined) {
  if (typeof time !== 'string') return null;
  const day = time.match(/^\d{4}-\d\d-\d\d(?=$|[ T])/)?.[0];
  const parsed = day && Date.parse(day + 'T00:00:00Z');
  return day &&
    typeof parsed === 'number' &&
    Number.isFinite(parsed) &&
    new Date(parsed).toISOString().slice(0, 10) === day
    ? day
    : null;
}

// The two cloud timestamps describe the same observation in plant and absolute time.
export function reportOffset(report: CloudReading | null) {
  const wall = report?.plantTime?.match(
    /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)/,
  );
  if (!wall || !report?.at) return null;
  const minutes = Math.round(
    (Date.parse(wall[1] + 'T' + wall[2] + 'Z') - Date.parse(report.at)) /
      60_000,
  );
  return Number.isFinite(minutes) && Math.abs(minutes) <= 14 * 60
    ? minutes
    : null;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

export function offsetAt(ms: number, clock: PlantClock) {
  if (typeof clock === 'number') return clock;
  if (!clock) return -new Date(ms).getTimezoneOffset();
  let formatter = formatters.get(clock);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: clock,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(clock, formatter);
  }
  const parts = Object.fromEntries(
    formatter.formatToParts(ms).map(p => [p.type, p.value]),
  );
  const wall = Date.UTC(
    +parts.year,
    +parts.month - 1,
    +parts.day,
    +parts.hour,
    +parts.minute,
  );
  return wall / 60_000 - Math.floor(ms / 60_000);
}

export function plantClock(
  report: CloudReading | null,
  localZone?: string,
): PlantClock {
  const offset = reportOffset(report);
  if (
    localZone &&
    (offset === null ||
      (report?.at && offsetAt(Date.parse(report.at), localZone) === offset))
  )
    return localZone;
  return offset;
}

export function dayAt(ms: number, clock: PlantClock) {
  if (!Number.isFinite(ms)) return null;
  const minutes = offsetAt(ms, clock);
  return new Date(ms + minutes * 60_000).toISOString().slice(0, 10);
}

export function dayStart(day: string, clock: PlantClock) {
  const midnight = Date.parse(day + 'T00:00:00Z');
  const nearStart = midnight - offsetAt(midnight, clock) * 60_000;
  let edge = midnight - offsetAt(nearStart, clock) * 60_000;
  if (dayAt(edge, clock) !== day || dayAt(edge - 1, clock) === day) {
    // A clock change can skip or repeat midnight. Locate the first instant of the plant date.
    let low = midnight - 86400000;
    let high = midnight + 86400000;
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      if (dayAt(mid, clock)! < day) low = mid;
      else high = mid;
    }
    edge = high;
  }
  return new Date(edge).toISOString();
}

export function monthStart(day: string, clock: PlantClock) {
  return dayStart(day.slice(0, 7) + '-01', clock);
}

export function groupCounters(
  group: DeviceGroup | undefined,
  sample: Sample | null,
  offset: PlantClock,
): EnergyCounters {
  const value = (label: string) =>
    validKwh(
      group?.rows.find(r => r.label === label && r.unit === 'kWh')?.value,
    );
  const at = group?.at ?? sample?.energyAt;
  const today =
    value('AC energy today') ??
    (!group?.at || group.at === sample?.energyAt
      ? validKwh(sample?.todayKwh)
      : null);
  return {
    day: at ? dayAt(Date.parse(at), offset) : null,
    today,
    total: value('Lifetime AC energy'),
  };
}

export function baseline({
  day,
  today,
  total,
}: EnergyCounters): EnergyBaseline | null {
  if (!day || today === null || total === null || total < today) return null;
  return { day, startKwh: Math.round((total - today) * 10) / 10 };
}

export function cloudCounters(report: CloudReading | null): EnergyCounters {
  return {
    day: reportDay(report?.plantTime),
    today: validKwh(report?.todayKwh),
    total: validKwh(report?.totalKwh),
  };
}

function periodCounter(value: unknown, lower: number | null, total: number | null, sameOpening = false) {
  const counter = validKwh(value);
  return counter !== null &&
    (lower === null || lower <= counter + 0.1) &&
    (!sameOpening || lower === null || counter <= lower + 0.1) &&
    (total === null || counter <= total + 0.1)
    ? counter
    : null;
}

export function reportedMonth(report: CloudReading | null) {
  const {day, today, total} = cloudCounters(report);
  return periodCounter(report?.monthKwh, today, total, day?.endsWith('-01'));
}

export function reportedYear(report: CloudReading | null) {
  const {day, today, total} = cloudCounters(report);
  const month = reportedMonth(report);
  const sameOpening = month !== null ? day?.slice(5, 7) === '01' : day?.endsWith('-01-01');
  return periodCounter(report?.yearKwh, month ?? today, total, sameOpening);
}

export function cloudBaseline(report: CloudReading | null) {
  const counters = cloudCounters(report);
  const month = reportedMonth(report);
  if (
    month !== null &&
    counters.day &&
    counters.total !== null &&
    counters.total >= month
  )
    return baseline({
      ...counters,
      day: counters.day.slice(0, 7) + '-01',
      today: month,
    });
  return baseline(counters);
}

export function cloudYearBaseline(report: CloudReading | null) {
  const counters = cloudCounters(report);
  if (!counters.day) return null;
  const opening = counters.day.slice(0, 4) + '-01-01';
  const year = reportedYear(report);
  if (year !== null) return baseline({...counters, day: opening, today: year});
  const month = cloudBaseline(report);
  return month?.day === opening ? month : null;
}

export function earliestBaseline(
  day: string | null,
  candidates: Array<EnergyBaseline | null | undefined>,
) {
  let first: EnergyBaseline | null = null;
  for (const candidate of candidates) {
    if (
      day &&
      candidate &&
      reportDay(candidate.day) &&
      candidate.day <= day &&
      candidate.day.slice(0, 7) === day.slice(0, 7) &&
      validKwh(candidate.startKwh) !== null &&
      (!first || candidate.day < first.day)
    )
      first = candidate;
  }
  return first;
}

export function productionTotals(
  counters: EnergyCounters,
  currentDay: string | null,
  currentMonth: string | null,
  candidates: Array<EnergyBaseline | null | undefined>,
  currentYear: string | null = currentMonth?.slice(0, 4) ?? null,
) {
  const { day, total } = counters;
  const today = day && currentDay === day ? counters.today : null;
  function sinceOpening(period: string | null, opening: string) {
    if (!period || !day?.startsWith(period + '-') || (currentDay && day > currentDay)) return null;
    if (day === opening && counters.today !== null) return counters.today;
    const first = candidates.find(c => c?.day === opening && validKwh(c.startKwh) !== null);
    if (!first || total === null || total < first.startKwh) return null;
    const delta = Math.round((total - first.startKwh) * 10) / 10;
    return periodCounter(delta, counters.today, total);
  }
  const month = sinceOpening(currentMonth, currentMonth + '-01');
  const year = sinceOpening(currentYear, currentYear + '-01-01');
  return {today, month, year: periodCounter(year, month, total), total};
}
