import { createContext, useCallback, useEffect, useState } from 'react';
import type { PanelCounts } from '../server/panel-counts';
import type { DeviceGroup, HistoryPoint, HistoryRange, Sample } from '../server/types';
import { rangeStart, toPoints, type Point } from './plot';

export interface DeviceData { groups: DeviceGroup[]; panelCounts?: PanelCounts }
export const DeviceDataContext = createContext<{data: DeviceData | null; error: boolean; refresh: () => void}>({data: null, error: false, refresh: () => {}});

function usePoll<T>(path: string, interval: number, onData: (data: T) => void, onFailure: () => void, revision = 0) {
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const response = await fetch(path, {
          cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
        });
        if (!response.ok) throw new Error('Monitor returned ' + response.status);
        const data = await response.json();
        if (!controller.signal.aborted) onData(data);
      } catch {
        if (!controller.signal.aborted) onFailure();
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, interval);
      }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [path, interval, onData, onFailure, revision]);
}

export function useResource<T>(path: string, interval: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState(false);
  const receive = useCallback((data: T) => { setData(data); setError(false); }, []);
  const fail = useCallback(() => setError(true), []);
  const [revision,setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(previous => previous + 1), []);
  usePoll(path, interval, receive, fail, revision);
  return {data, error, refresh};
}

// The chart is keyed by range. An in-flight history read can complete after a newer
// overview sample has arrived, so keep any local tail that extends beyond its result.
export function useHistory(range: HistoryRange, sample: Sample | null) {
  const [points, setPoints] = useState<Point[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const receive = useCallback(({points: raw}: {points: HistoryPoint[]}) => {
    const history = toPoints(raw);
    const cutoff = rangeStart(range, Date.now());
    const latest = history.at(-1)?.time ?? -Infinity;
    setPoints(previous => history.concat(previous.filter(p => p.time > latest && p.time >= cutoff)));
    setStatus('ready');
  }, [range]);
  const fail = useCallback(() => setStatus('error'), []);
  usePoll('/api/history?range=' + range, 60_000, receive, fail);

  const at = sample?.at;
  const watts = sample?.acW;
  useEffect(() => {
    if (!at || watts === undefined) return;
    const point = {time: Date.parse(at), watts};
    const cutoff = rangeStart(range, Date.now());
    if (point.time < cutoff) return;
    setPoints(previous => {
      if (previous.length && point.time <= previous[previous.length - 1].time) return previous;
      let expired = 0;
      while (expired < previous.length && previous[expired].time < cutoff) expired++;
      return previous.slice(expired).concat(point);
    });
  }, [range, at, watts]);
  return {points, status};
}
