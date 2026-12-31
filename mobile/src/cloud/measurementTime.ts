import type { CloudReading } from './api';
import { reportDay } from '../model/productionEnergy';
import { plantUtcOffsets } from './plantUtcOffsets';

// Some Global reports encode the plant's wall clock in the server's time zone.
// An explicit zone on the measurement, or a verified offset for this inverter,
// takes precedence over that calendar. The HTTP receipt time is never used here.
export function measurementTime(serial: string, wall: string | null, calendar: string | null) {
  if (typeof wall !== 'string' || !reportDay(wall)) return calendar;
  const iso = wall.replace(' ', 'T');
  const hasZone = /(?:Z|[+-]\d\d:\d\d)$/i.test(iso);
  const zone = plantUtcOffsets[serial];
  if (!hasZone && (!zone || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?$/.test(iso))) return calendar;
  const epoch = Date.parse(hasZone ? iso : iso + zone);
  return Number.isFinite(epoch) ? new Date(epoch).toISOString() : calendar;
}

export function readCachedReport(json: string): CloudReading {
  const report: CloudReading = JSON.parse(json);
  report.fromCache = true;
  const at = measurementTime(report.serial, report.plantTime, report.at);
  for (const group of report.groups ?? []) {
    if (group.at === report.at) group.at = at;
  }
  report.at = at;
  if (report.lastPower) {
    report.lastPower.at = measurementTime(report.serial, report.lastPower.plantTime, report.lastPower.at);
  }
  return report;
}
