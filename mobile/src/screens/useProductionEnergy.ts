import { powerFreshMs, within } from '../../../web/format';
import type { CloudReading } from '../cloud/api';
import { productionReport } from '../cloud/reportProduction';
import {
  cloudBaseline, cloudCounters, cloudYearBaseline, dayAt, plantClock, productionTotals,
  reportDay, reportedMonth, reportedYear, type LocalEnergyGroup,
} from '../model/productionEnergy';
import { useData } from './ui';

export function useProductionEnergy(serial: string | undefined, cloud: CloudReading | null, now: number) {
  const local = useData();
  const paired = !!serial && local.target?.serial === serial;
  const selected = serial && cloud?.serial === serial ? cloud : null;
  const report = productionReport(selected);
  // A paired logger can identify the plant's time zone while the cloud report is delayed.
  const group: LocalEnergyGroup | undefined = paired ? local.groups.find(g => g.id === 'energy') : undefined;
  const localZone = group?.phoneTimeZone ?? (paired && local.status === 'live' && within(local.sample?.at, now, powerFreshMs)
    ? Intl.DateTimeFormat().resolvedOptions().timeZone : undefined);
  const clock = plantClock(selected, localZone) ?? plantClock(report, localZone);
  const plantDay = clock === null ? null : dayAt(now, clock);
  const earliest = dayAt(now, -12 * 60)!;
  const latest = dayAt(now, 14 * 60)!;
  const period = (length: number) => plantDay?.slice(0, length) ??
    (earliest.slice(0, length) === latest.slice(0, length) ? latest.slice(0, length) : null);
  const plantMonth = period(7);
  const plantYear = period(4);
  const counters = cloudCounters(report);
  const at = report?.at && Number.isFinite(Date.parse(report.at)) ? report.at : null;
  if (!counters.day && at && clock !== null) counters.day = dayAt(Date.parse(at), clock);

  const future = !!((at && Date.parse(at) > now + 3000) || (counters.day && counters.day > (plantDay ?? latest)));
  const reset = reportDay(report?.energyResetDay);
  const openings = [cloudBaseline(report), cloudYearBaseline(report), report?.energyBaseline, report?.yearEnergyBaseline]
    .filter(seed => seed && (!reset || seed.day > reset));
  const totals = productionTotals(counters, plantDay, plantMonth, openings, plantYear);
  if (future) {
    return {...totals, today: null, month: null, year: null, total: null, clock, plantDay, plantMonth, dailyLabel: 'Today', at: null, plantTime: null};
  }
  if (plantMonth && counters.day?.startsWith(plantMonth + '-')) totals.month = reportedMonth(report) ?? totals.month;
  if (plantYear && counters.day?.startsWith(plantYear + '-')) totals.year = reportedYear(report) ?? totals.year;
  if (totals.year !== null && totals.month !== null && totals.year + 0.1 < totals.month) totals.year = null;

  let dailyLabel = 'Today';
  if (counters.today !== null && totals.today === null) {
    dailyLabel = counters.day ? 'Day of ' + new Date(counters.day + 'T12:00:00Z').toLocaleDateString(undefined, {
      month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
    }) : 'Last reported day';
  }
  return {...totals, clock, plantDay, plantMonth, dailyLabel, today: counters.today, at, plantTime: report?.plantTime ?? null};
}
