import type { FaultEvent } from '../../../server/types';
import type { CloudAlarm } from '../cloud/api';
import type { AlarmWindow } from '../cloud/alarmHistory';
import { measurementTime } from '../cloud/measurementTime';
import {
  dayAt,
  offsetAt,
  reportDay,
  type PlantClock,
} from './productionEnergy';

export interface TimelineEntry {
  id: string;
  local?: FaultEvent;
  cloud?: CloudAlarm;
  reportDay?: string;
  order: number;
}

export function shiftDay(day: string, days: number) {
  const at = new Date(day + 'T00:00:00Z');
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

function alarmInstant(serial: string, stamp: string | null) {
  const iso = measurementTime(serial, stamp, null);
  return iso ? Date.parse(iso) : NaN;
}

function wallOrder(wall: number, clock: PlantClock) {
  const estimate = wall - offsetAt(wall, clock) * 60000;
  return wall - offsetAt(estimate, clock) * 60000;
}

function corroborates(local: FaultEvent, cloud: CloudAlarm, serial: string) {
  if (cloud.subcode != null) return local.subcode === cloud.subcode;
  return (
    !!local.endedAt &&
    Date.parse(local.endedAt) === alarmInstant(serial, cloud.ended)
  );
}

export function eventTimeline(
  locals: FaultEvent[],
  days: AlarmWindow['days'],
  serial: string,
  clock: PlantClock,
  startDay: string | null,
  endDay: string | null,
) {
  const items: TimelineEntry[] = [];
  const byStart = new Map<string, TimelineEntry[]>();
  const possible = new Map<TimelineEntry, TimelineEntry[]>();
  const matches = new Map<TimelineEntry, number>();
  for (const local of locals) {
    const epoch = Date.parse(local.startedAt);
    const day = dayAt(epoch, clock);
    if (!day || (startDay && day < startDay) || (endDay && day > endDay))
      continue;
    const item = {
      id: 'local/' + local.id,
      local,
      order: epoch,
    };
    items.push(item);
    const key = [local.kind, local.code, epoch].join('/');
    const candidates = byStart.get(key) ?? [];
    candidates.push(item);
    byStart.set(key, candidates);
  }
  for (const { day, alarms } of days) {
    if ((startDay && day < startDay) || (endDay && day > endDay)) continue;
    alarms.forEach((cloud, index) => {
      const epoch = alarmInstant(serial, cloud.started);
      // An unzoned plant wall time can order records but cannot establish that two records match.
      const wall =
        cloud.started && reportDay(cloud.started)
          ? Date.parse(cloud.started.replace(' ', 'T') + 'Z')
          : NaN;
      const order = Number.isFinite(epoch) ? epoch : wallOrder(
        Number.isFinite(wall) ? wall : Date.parse(day + 'T00:00:00Z'), clock,
      );
      const item = {
        id: 'cloud/' + day + '/' + index,
        cloud,
        reportDay: day,
        order,
      };
      items.push(item);
      if (!cloud.kind || cloud.code == null || !Number.isFinite(epoch)) return;
      const candidates = (
        byStart.get([cloud.kind, cloud.code, epoch].join('/')) ?? []
      ).filter(local => corroborates(local.local!, cloud, serial));
      possible.set(item, candidates);
      for (const candidate of candidates)
        matches.set(candidate, (matches.get(candidate) ?? 0) + 1);
    });
  }
  // Merge only a one-to-one match. Several reports can share a code and start time.
  const merged = items.filter(item => {
    const candidates = possible.get(item);
    if (candidates?.length !== 1 || matches.get(candidates[0]) !== 1)
      return true;
    candidates[0].cloud = item.cloud;
    candidates[0].reportDay = item.reportDay;
    return false;
  });
  return merged.sort((a, b) => b.order - a.order || a.id.localeCompare(b.id));
}
