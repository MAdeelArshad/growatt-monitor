import type { CloudReading } from './api';
import { reportDay, reportedMonth, reportedYear, validKwh } from '../model/productionEnergy';

export type ProductionObservation = Pick<CloudReading,
  'serial' | 'at' | 'plantTime' | 'receivedAt' | 'todayKwh' | 'totalKwh' | 'monthKwh' | 'yearKwh' |
  'energyBaseline' | 'yearEnergyBaseline' | 'energyResetDay'
>;

function observation(row: ProductionObservation): ProductionObservation {
  return {
    serial: row.serial, at: row.at, plantTime: row.plantTime, receivedAt: row.receivedAt,
    todayKwh: row.todayKwh, totalKwh: row.totalKwh, monthKwh: row.monthKwh, yearKwh: row.yearKwh,
    energyBaseline: row.energyBaseline, yearEnergyBaseline: row.yearEnergyBaseline, energyResetDay: row.energyResetDay,
  };
}

// Select only for timestamping and calculating production. Power and status still use the raw report.
export function productionReport(report: CloudReading | null): CloudReading | null {
  if (!report || report.lastProduction?.serial !== report.serial) return report;
  return {...report, ...observation(report.lastProduction), lastProduction: undefined};
}

function hasCounters(report: CloudReading) {
  return validKwh(report.todayKwh) !== null || validKwh(report.totalKwh) !== null ||
    reportedMonth(report) !== null || reportedYear(report) !== null;
}

function lessRecent(current: CloudReading, previous: CloudReading) {
  const at = Date.parse(current.at ?? '');
  const priorAt = Date.parse(previous.at ?? '');
  if (Number.isFinite(at) && Number.isFinite(priorAt)) return at < priorAt;
  const wall = current.plantTime;
  const priorWall = previous.plantTime;
  if (wall && priorWall && reportDay(wall) && reportDay(priorWall)) {
    return wall.replace(' ', 'T') < priorWall.replace(' ', 'T');
  }
  return !Number.isFinite(at) && !reportDay(wall) && (Number.isFinite(priorAt) || !!reportDay(priorWall));
}

export function preserveProduction(report: CloudReading, previous: CloudReading | null): CloudReading {
  const prior = productionReport(previous);
  if (!prior || prior.serial !== report.serial || !hasCounters(prior)) return report;
  if (hasCounters(report) && !lessRecent(report, prior)) return report;
  return {...report, lastProduction: observation(prior)};
}
