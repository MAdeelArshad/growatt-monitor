import { within } from '../../../web/format';
import type { CloudReading } from './api';

export const cloudPollInterval = 5 * 60_000;

// Allow three regular cloud polling intervals for an upload before marking it old.
export function recentReport(at: string | null | undefined, now: number) {
  return within(at, now, 3 * cloudPollInterval);
}

export function reportedPower(report: CloudReading | null) {
  if (report?.lastPower && Number.isFinite(report.lastPower.acW)) return report.lastPower;
  if (report?.acW == null || !Number.isFinite(report.acW)) return null;
  return {acW: report.acW, at: report.at, plantTime: report.plantTime};
}

export function latestCloudMeasurement(report: CloudReading | null) {
  if (!report) return null;
  const times = [reportedPower(report)?.at];
  if (Number.isFinite(report.todayKwh) || Number.isFinite(report.totalKwh)) times.push(report.at);
  for (const group of report.groups) {
    if (group.id !== 'status' && group.rows.some(row => Number.isFinite(row.value))) times.push(group.at);
  }
  let latest = -Infinity;
  for (const at of times) {
    if (!at || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(at)) continue;
    const time = Date.parse(at);
    if (time > latest) latest = time;
  }
  return Number.isFinite(latest) ? new Date(latest).toISOString() : null;
}

export function preservePower(report: CloudReading, previous: CloudReading | null) {
  const last = previous?.serial === report.serial ? reportedPower(previous) : null;
  if (!last) return report;
  const older = last.at && report.at && Date.parse(report.at) < Date.parse(last.at);
  return report.acW == null || older ? {...report, lastPower: last} : report;
}
