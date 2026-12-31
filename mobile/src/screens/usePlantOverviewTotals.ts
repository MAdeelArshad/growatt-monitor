import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { GrowattRateLimitError } from '../cloud/api';
import type { PlantOverviewTotals } from '../cloud/productionHistory';
import { cloudPollInterval } from '../cloud/reportPower';

export type ReadPlantTotals = (
  month: string,
  includeYear: boolean,
  signal: AbortSignal,
  plantDay?: string,
) => Promise<PlantOverviewTotals>;

const empty: PlantOverviewTotals = { month: null, year: null };

interface Snapshot {
  reader: ReadPlantTotals;
  period: string;
  plantDay?: string | null;
  totals: PlantOverviewTotals;
  loading: boolean;
}

export function usePlantOverviewTotals(
  period: string | null,
  includeYear: boolean,
  read?: ReadPlantTotals,
  plantDay?: string | null,
) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  useEffect(() => {
    if (!period || !read) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: AbortController | undefined;
    let nextReadAt = 0;

    function stop() {
      clearTimeout(timer);
      pending?.abort();
      pending = undefined;
    }

    async function refresh(reader: ReadPlantTotals, month: string) {
      if (pending) return;
      const request = new AbortController();
      pending = request;
      setSnapshot(old => ({
        reader,
        period: month,
        plantDay,
        loading: true,
        totals:
          old?.reader === reader &&
          old.period === month &&
          old.plantDay === plantDay
            ? old.totals
            : empty,
      }));
      let next = Date.now() + cloudPollInterval;
      try {
        // The same Growatt reply contains both totals even when the year row is hidden.
        const totals = plantDay
          ? await reader(month, true, request.signal, plantDay)
          : await reader(month, true, request.signal);
        if (request.signal.aborted) return;
        setSnapshot({
          reader,
          period: month,
          plantDay,
          totals,
          loading: false,
        });
        next = Math.max(totals.refreshAt ?? 0, totals.retryAt ?? 0) || Date.now() + cloudPollInterval;
      } catch (error) {
        if (request.signal.aborted) return;
        const retryAt =
          error instanceof GrowattRateLimitError ? error.retryAt : undefined;
        next = retryAt ?? next;
        setSnapshot(old => ({
          reader,
          period: month,
          plantDay,
          loading: false,
          totals: {
            ...(old?.reader === reader &&
            old.period === month &&
            old.plantDay === plantDay
              ? old.totals
              : empty),
            retryAt,
          },
        }));
      } finally {
        if (!request.signal.aborted) {
          pending = undefined;
          nextReadAt = next;
          schedule(reader, month, next);
        }
      }
    }

    function schedule(reader: ReadPlantTotals, month: string, next: number) {
      timer = setTimeout(
        () => refresh(reader, month),
        Math.max(1, Math.min(2 ** 31 - 1, next - Date.now())),
      );
    }

    const onVisibility = (state: typeof AppState.currentState) => {
      if (state != null && state !== 'active') {
        stop();
      } else {
        clearTimeout(timer);
        if (nextReadAt > Date.now()) schedule(read, period, nextReadAt);
        else refresh(read, period);
      }
    };
    onVisibility(AppState.currentState);
    const listener = AppState.addEventListener('change', onVisibility);
    return () => {
      stop();
      listener.remove();
    };
  }, [period, read, plantDay]);

  if (
    !snapshot ||
    snapshot.reader !== read ||
    snapshot.period !== period ||
    snapshot.plantDay !== plantDay
  ) {
    return { ...empty, loading: !!read && !!period };
  }
  return {
    ...snapshot.totals,
    year: includeYear ? snapshot.totals.year : null,
    loading: snapshot.loading,
  };
}
