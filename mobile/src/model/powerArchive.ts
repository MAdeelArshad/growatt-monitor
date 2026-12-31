import {powerFreshMs} from '../../../web/format';
import {cloudPollInterval} from '../cloud/reportPower';
import type {LivePowerPoint} from '../livePowerSession';
import {readCloudPowerWindow} from './cloudCache';
import type {PowerRows} from './powerArchiveQuery';
import type {MonitorStore} from './store';

export interface PowerWindow {
  points: readonly LivePowerPoint[];
  earlierAt: number | null;
  laterAt: number | null;
}
export type PowerArchiveReader = (start: number, end: number) => Promise<PowerWindow>;

function nearest(a: number | null, b: number | null, choose: (a: number, b: number) => number) {
  if (a === null || b === null) return a ?? b;
  return choose(a, b);
}

function combine(local: PowerRows & {recoveries: Set<number>}, cloud: PowerRows): PowerWindow {
  const readings: Omit<LivePowerPoint, 'breakBefore'>[] = local.points.map(point => ({...point, source: 'local'}));
  let nextLocal = 0;
  let previousAt = local.earlierAt;
  for (const point of cloud.points) {
    while (nextLocal < local.points.length && local.points[nextLocal].at < point.at) {
      previousAt = local.points[nextLocal++].at;
    }
    const nextAt = local.points[nextLocal]?.at ?? local.laterAt;
    // A cloud upload between two continuous local samples measures the same
    // interval. Keep the higher-resolution source, including at window edges.
    if (nextAt === point.at || (nextAt !== null && previousAt !== null &&
        nextAt - previousAt <= powerFreshMs && !local.recoveries.has(nextAt))) continue;
    readings.push({...point, source: 'cloud'});
  }
  readings.sort((a, b) => a.at - b.at);
  const points = readings.map((reading, i) => {
    const previous = readings[i - 1];
    const wifi = reading.source === 'local';
    const gap = wifi ? powerFreshMs : 1.5 * cloudPollInterval;
    const breakBefore = !previous || previous.source !== reading.source ||
      reading.at - previous.at > gap || (wifi && local.recoveries.has(reading.at));
    return {...reading, breakBefore};
  });
  return {
    points,
    earlierAt: nearest(local.earlierAt, cloud.earlierAt, Math.max),
    laterAt: nearest(local.laterAt, cloud.laterAt, Math.min),
  };
}

export function createPowerArchiveReader(store: Pick<MonitorStore, 'localPowerWindow'>,
    region: string, serial: string): PowerArchiveReader {
  return async (start, end) => {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
      throw new RangeError('Choose a valid time window.');
    }
    const from = Math.ceil(start), until = Math.ceil(end), through = Date.now();
    const [local, cloud] = await Promise.all([
      store.localPowerWindow(serial, from, until, through),
      readCloudPowerWindow(region, serial, from, until, through),
    ]);
    return combine(local, cloud);
  };
}
