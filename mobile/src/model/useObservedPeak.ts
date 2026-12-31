import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {CloudReading} from '../cloud/api';
import {readCloudPeak} from './cloudCache';
import {cloudPowerSamples, higherPeak, type ObservedPeak} from './observedPeak';
import {dayAt, dayStart, type PlantClock} from './productionEnergy';
import type {MonitorModel} from './useMonitor';

// An undefined clock withholds the peak until the plant date is known.
// A null clock explicitly uses the phone calendar for a paired local logger.
export function useObservedPeak(monitor: MonitorModel, account: {region: string; serial: string} | null | undefined,
    report: CloudReading | null | undefined, clock: PlantClock | undefined, now: number): ObservedPeak | null {
  const serial = account?.serial, region = account?.region;
  const day = clock === undefined ? null : dayAt(now, clock);
  const scope = useMemo(() => serial && region && day && clock !== undefined
    ? {serial, region, day, clock, start: dayStart(day, clock)} : null, [serial, region, day, clock]);
  const [saved, setSaved] = useState<{scope: typeof scope; peak: ObservedPeak} | null>(null);
  const currentTime = useRef(now);
  currentTime.current = now;

  const receive = useCallback((point: ObservedPeak | null) => {
    if (!scope || !point || dayAt(Date.parse(point.at), scope.clock) !== scope.day) return;
    setSaved(before => {
      const previous = before?.scope === scope ? before.peak : null;
      return higherPeak(previous, point) === previous ? before : {scope, peak: point};
    });
  }, [scope]);

  const {ready, watchLocalPeak} = monitor;
  useEffect(() => {
    if (!scope) return;
    let active = true;
    const through = currentTime.current;
    readCloudPeak(scope.region, scope.serial, scope.start, through).then(point => {
      if (active) receive(point);
    }).catch(() => {
      // The current report and available local measurements can still supply the peak.
    });
    const stop = ready && watchLocalPeak?.(scope.serial, scope.start, through, receive);
    return () => {
      active = false;
      if (stop) stop();
    };
  }, [ready, watchLocalPeak, scope, receive]);

  const cloudPoints = useMemo(() => serial ? cloudPowerSamples(serial, report, Infinity) : [], [serial, report]);
  const currentPeak = cloudPoints.reduce<ObservedPeak | null>((peak, point) => {
    const at = Date.parse(point.at);
    return scope && at <= now && dayAt(at, scope.clock) === scope.day ? higherPeak(peak, point) : peak;
  }, null);
  useEffect(() => { receive(currentPeak); }, [currentPeak, receive]);

  return higherPeak(scope && saved?.scope === scope ? saved.peak : null, currentPeak);
}
