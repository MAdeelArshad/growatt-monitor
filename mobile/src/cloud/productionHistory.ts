import { reportDay } from '../model/productionEnergy';
import { cloudDatabase, saveRetryAfter } from '../model/cloudCache';
import {
  checkSerial,
  GrowattOfflineError,
  GrowattRateLimitError,
  GrowattUnavailableError,
  UnsupportedRoute,
  request,
} from './api';

import {HistoryCooldown, reserveHistoryRequest, type CloudHistorySession} from './historyQuota';
import {loadPlantBestDay, type PlantBestDay} from './plantBestDay';
import {cloudPollInterval} from './reportPower';

export {HistoryCooldown, reserveHistoryRequest, type CloudHistorySession} from './historyQuota';
type PlantPeriodTotal = { kwh: number; retrievedAt: number };
export type PlantOverviewTotals = {
  month: PlantPeriodTotal | null;
  year: PlantPeriodTotal | null;
  refreshAt?: number;
  retryAt?: number;
  bestDay?: PlantBestDay;
};

const minute = 60_000;
const dateMs = 24 * 60 * minute;
type Json = Record<string, unknown>;
const object = (value: unknown): Json =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {};
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const latestDay = () => isoDay(Date.now() + 14 * 60 * minute);
function check(signal: AbortSignal) {
  if (signal.aborted) throw Error('Cancelled');
}
function metric(v: unknown) {
  if (typeof v !== 'number' && !(typeof v === 'string' && v.trim())) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
interface Cached<T> {
  saved: number;
  value: T;
}
async function get<T>(key: string): Promise<Cached<T> | null> {
  const db = await cloudDatabase();
  const { rows } = await db.execute('SELECT saved,payload FROM production_cache WHERE key = ?', [key]);
  return rows.length
    ? { saved: Number(rows[0].saved), value: JSON.parse(String(rows[0].payload)) as T }
    : null;
}
async function put<T>(key: string, value: T, signal: AbortSignal, saved = Date.now()) {
  const db = await cloudDatabase();
  await db.transaction(async tx => {
    check(signal);
    await tx.execute('INSERT OR REPLACE INTO production_cache(key,saved,payload) VALUES(?,?,?)', [
      key,
      saved,
      JSON.stringify(value),
    ]);
    await tx.execute(
      'DELETE FROM production_cache WHERE key IN (SELECT key FROM production_cache ORDER BY saved DESC, key DESC LIMIT -1 OFFSET 160)',
    );
  });
  return value;
}
function scoped(s: CloudHistorySession, kind: string) {
  return [s.region, s.serial, kind].join('/');
}
function recoverable(error: unknown) {
  return error instanceof GrowattUnavailableError || error instanceof GrowattRateLimitError;
}
async function preserveLimit(s: CloudHistorySession, error: unknown) {
  if (error instanceof GrowattRateLimitError && !(error instanceof HistoryCooldown)) {
    await saveRetryAfter(s.region + '/' + s.serial, error.retryAt);
  }
}

function overviewKey(s: CloudHistorySession, id: string, year: string) {
  return scoped(s, ['plant', id, 'overview', year].join('/'));
}

async function plantForDevice(s: CloudHistorySession, year: string, signal: AbortSignal) {
  const key = scoped(s, 'plant');
  const saved = await get<string>(key);
  check(signal);
  if (saved && saved.saved + dateMs > Date.now()) return {id: saved.value, allowNetwork: true};
  if (saved) {
    const cached = await get<OverviewSnapshot>(overviewKey(s, saved.value, year));
    check(signal);
    if (cached && cached.saved + cloudPollInterval > Date.now())
      return {id: saved.value, allowNetwork: false};
  }
  try {
    await reserveHistoryRequest(s, 'plant/sn_plant', signal);
    const reply = await request(
      s.region,
      s.token,
      'plant/sn_plant',
      { device_sn: s.serial },
      signal,
      'v1',
      'POST',
    );
    const data = object(reply.data);
    checkSerial(reply, s.serial);
    checkSerial(data, s.serial);
    const id = metric(object(data.plant).plant_id);
    if (!id || !Number.isSafeInteger(id))
      throw Error('Growatt did not identify the plant for this inverter.');
    return {id: await put(key, String(id), signal), allowNetwork: true};
  } catch (error) {
    check(signal);
    await preserveLimit(s, error);
    if (saved && (recoverable(error) || error instanceof GrowattOfflineError))
      return {id: saved.value, allowNetwork: false, ...unavailableOverview(error)};
    throw error;
  }
}

interface CachedPlantPoint {
  key: string;
  value: number;
  partial?: boolean;
}

function plantSeriesKey(s: CloudHistorySession, id: string, unit: 'month' | 'year', year: string) {
  const firstYear = unit === 'month' ? year : String(Number(year) - 4);
  return scoped(s, ['plant', id, unit, firstYear + '-01-01', year + '-12-31'].join('/'));
}

type OverviewSnapshot = Pick<PlantOverviewTotals, 'month' | 'year'> & {
  period: string;
  observed?: {day: string; kwh: number};
};

function periodTotal(value: unknown, retrievedAt: number) {
  const kwh = metric(value);
  return kwh === null ? null : { kwh, retrievedAt };
}

function newest(a: PlantPeriodTotal | null, b: PlantPeriodTotal | null) {
  return b && (!a || b.retrievedAt > a.retrievedAt) ? b : a;
}

// Older app versions cached monthly and annual plant production under these date-range keys.
async function cachedChartTotals(s: CloudHistorySession, id: string, month: string, includeYear: boolean) {
  const year = month.slice(0, 4);
  const series = (unit: 'month' | 'year') => get<CachedPlantPoint[]>(plantSeriesKey(s, id, unit, year));
  const [monthly, annual] = await Promise.all([series('month'), includeYear ? series('year') : null]);
  const values = new Map(monthly?.value.filter(p => !p.partial).map(p => [p.key, p.value]));
  const monthTotal = monthly && periodTotal(values.get(month), monthly.saved);
  const yearPoint = annual?.value.find(p => p.key === year && !p.partial);
  let yearTotal = annual && periodTotal(yearPoint?.value, annual.saved);
  if (includeYear && monthly && monthTotal) {
    let sum = 0;
    for (let n = 1; n <= Number(month.slice(5)); n++) {
      const value = metric(values.get(year + '-' + String(n).padStart(2, '0')));
      if (value === null) return { month: monthTotal, year: yearTotal };
      sum += value;
    }
    yearTotal = newest(yearTotal, periodTotal(sum, monthly.saved));
  }
  return { month: monthTotal, year: yearTotal };
}

function unavailableOverview(error: unknown): Pick<PlantOverviewTotals, 'retryAt'> {
  if (error instanceof GrowattRateLimitError) return { retryAt: error.retryAt };
  if (error instanceof GrowattUnavailableError || error instanceof GrowattOfflineError || error instanceof UnsupportedRoute)
    return {};
  throw error;
}

export async function loadPlantOverviewTotals(
  s: CloudHistorySession,
  month: string,
  includeYear: boolean,
  signal: AbortSignal,
  plantDay?: string,
): Promise<PlantOverviewTotals> {
  check(signal);
  const empty = { month: null, year: null };
  const now = Date.now();
  const year = month.slice(0, 4);
  const earliestDay = isoDay(now - 12 * 60 * minute);
  if (
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ||
    month < earliestDay.slice(0, 7) ||
    month > latestDay().slice(0, 7)
  ) return empty;

  let plant;
  try {
    plant = await plantForDevice(s, year, signal);
  } catch (error) {
    check(signal);
    return { ...empty, ...unavailableOverview(error) };
  }
  const {id} = plant;
  const key = overviewKey(s, id, year);
  const cached = await get<OverviewSnapshot>(key);
  const snapshot: OverviewSnapshot = {
    period: month,
    month: cached?.value.period === month ? cached.value.month : null,
    year: cached?.value.year ?? null,
    observed: cached?.value.period === month ? cached.value.observed : undefined,
  };
  const expires = cached ? cached.saved + cloudPollInterval : 0;
  let refreshAt = expires > Date.now() ? expires : undefined;
  let refreshed = false;
  let limit: Pick<PlantOverviewTotals, 'retryAt'> = plant.retryAt ? {retryAt: plant.retryAt} : {};
  if (plant.allowNetwork && !refreshAt) {
    try {
      await reserveHistoryRequest(s, 'plant/data', signal);
      const result = await request(s.region, s.token, 'plant/data', { plant_id: id }, signal);
      const data = object(result.data);
      if ([result.plant_id, data.plant_id].some(value => value != null && String(value) !== id))
        throw Error('Growatt returned an overview for another plant.');
      const day = typeof data.last_update_time === 'string' ? reportDay(data.last_update_time) : null;
      const period = day?.slice(0, 7);
      const retrievedAt = Date.now();
      if (day && day <= latestDay() && period && period <= month && day.slice(0, 4) === year) {
        if (period === month) {
          snapshot.month = periodTotal(data.monthly_energy, retrievedAt) ?? snapshot.month;
          const kwh = metric(data.today_energy);
          if (kwh !== null) snapshot.observed = {day, kwh};
        }
        snapshot.year = periodTotal(data.yearly_energy, retrievedAt) ?? snapshot.year;
      }
      await put(key, snapshot, signal, retrievedAt);
      refreshAt = retrievedAt + cloudPollInterval;
      refreshed = true;
    } catch (error) {
      check(signal);
      limit = unavailableOverview(error);
      await preserveLimit(s, error);
    }
  }
  const chart = await cachedChartTotals(s, id, month, includeYear);
  check(signal);
  const totals: PlantOverviewTotals = {
    month: newest(snapshot.month, chart.month),
    year: includeYear ? newest(snapshot.year, chart.year) : null,
    refreshAt,
    ...limit,
  };
  if (plantDay && reportDay(plantDay) === plantDay && plantDay.startsWith(month + '-') &&
      plantDay >= earliestDay && plantDay <= latestDay()) {
    try {
      totals.bestDay = await loadPlantBestDay(s, id, plantDay, signal, snapshot.observed, refreshed);
    } catch {
      // Monthly and annual totals remain available if the separate daily cache cannot be read.
    }
    check(signal);
  }
  return totals;
}
