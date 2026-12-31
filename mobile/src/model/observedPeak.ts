import type { CloudReading } from '../cloud/api';
import { measurementTime } from '../cloud/measurementTime';
import { reportDay } from './productionEnergy';

export interface ObservedPeak {
  acW: number;
  at: string;
  source: 'local' | 'cloud';
}

export function measuredPower(acW: unknown, at: string | null | undefined, source: ObservedPeak['source'],
    now: number): ObservedPeak | null {
  if (typeof acW !== 'number' || !Number.isFinite(acW) || acW < 0 ||
      !at || !reportDay(at) || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(at)) return null;
  const time = Date.parse(at);
  return Number.isFinite(time) && time <= now ? {acW, at: new Date(time).toISOString(), source} : null;
}

// Equal maxima retain their first observation. At the same instant prefer the direct logger.
export function higherPeak(previous: ObservedPeak | null, candidate: ObservedPeak | null) {
  if (!candidate) return previous;
  if (!previous || candidate.acW > previous.acW) return candidate;
  if (candidate.acW === previous.acW && (candidate.at < previous.at ||
      (candidate.at === previous.at && candidate.source === 'local' && previous.source === 'cloud'))) return candidate;
  return previous;
}

export function cloudPowerSamples(serial: string, report: CloudReading | null | undefined, now: number) {
  const points: ObservedPeak[] = [];
  if (report?.serial !== serial) return points;
  for (const reading of [report, report.lastPower]) {
    if (!reading) continue;
    const at = measurementTime(serial, reading.plantTime, reading.at);
    const point = measuredPower(reading.acW, at, 'cloud', now);
    if (point) points.push(point);
  }
  return points;
}
