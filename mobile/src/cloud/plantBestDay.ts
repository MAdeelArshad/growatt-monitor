import type { Transaction } from '@op-engineering/op-sqlite';
import { cloudDatabase, saveRetryAfter } from '../model/cloudCache';
import { reportDay } from '../model/productionEnergy';
import { GrowattRateLimitError, request } from './api';
import {
  HistoryCooldown,
  reserveHistoryRequest,
  type CloudHistorySession,
} from './historyQuota';

export interface PlantBestDay {
  day: string | null;
  kwh: number | null;
  coveredDays: number;
  elapsedDays: number;
}

type Observation = { day: string; kwh: number };
type DayRow = { kwh: number | null; final: boolean; retryDay: string };
const oneDay = 86_400_000;

function active(signal: AbortSignal) {
  if (signal.aborted) throw Error('Cancelled');
}

function energy(value: unknown): number | null {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim()))
    return null;
  const kwh = Number(value);
  return Number.isFinite(kwh) && kwh >= 0 ? kwh : null;
}

function inRange(day: unknown, start: string, end: string): day is string {
  return (
    typeof day === 'string' &&
    reportDay(day) === day &&
    day >= start &&
    day <= end
  );
}

async function readMonth(
  tx: Transaction,
  scope: string[],
  start: string,
  today: string,
) {
  const { rows } = await tx.execute(
    `SELECT day,kwh,final,retryDay FROM plant_days
    WHERE region=? AND serial=? AND plant=? AND day BETWEEN ? AND ? ORDER BY day`,
    [...scope, start, today],
  );
  return new Map<string, DayRow>(
    rows.map(row => [
      String(row.day),
      {
        kwh: energy(row.kwh),
        final: row.final === 1,
        retryDay: String(row.retryDay),
      },
    ]),
  );
}

// Version 1.0.9 cached week-long chart responses. A value read after the
// plant day closed in every time zone can be reused as a completed day.
async function restoreChartDays(
  tx: Transaction,
  scope: string[],
  start: string,
  today: string,
) {
  const prefix = [
    ...scope.slice(0, 2),
    'plant',
    scope[2],
    'day',
    start.slice(0, 7) + '-',
  ].join('/');
  const { rows } = await tx.execute(
    'SELECT saved,payload FROM production_cache WHERE key LIKE ? ORDER BY saved',
    [prefix + '%'],
  );
  for (const row of rows) {
    const points: unknown = JSON.parse(String(row.payload));
    if (!Array.isArray(points)) continue;
    for (const point of points) {
      if (
        !point ||
        point.partial ||
        !inRange(point.key, start, today) ||
        energy(point.value) === null
      )
        continue;
      const closed = Date.parse(point.key + 'T00:00:00Z') + 1.5 * oneDay;
      const final = point.key !== today && Number(row.saved) >= closed ? 1 : 0;
      await tx.execute(
        `INSERT OR REPLACE INTO plant_days(region,serial,plant,day,kwh,final,retryDay)
        VALUES (?,?,?,?,?,?,'')`,
        [...scope, point.key, Number(point.value), final],
      );
    }
  }
}

function nextBatch(days: Map<string, DayRow>, today: string) {
  const dates: string[] = [];
  const month = today.slice(0, 8);
  let oldest = 1;
  for (let i = Number(today.slice(-2)); i >= oldest; i--) {
    const day = month + String(i).padStart(2, '0');
    const row = days.get(day);
    const covered = row?.final || (day === today && row?.kwh != null);
    if (covered || (row && row.retryDay > today)) continue;
    if (!dates.length) oldest = Math.max(1, i - 6);
    dates.unshift(day);
  }
  return dates;
}

function summarize(days: Map<string, DayRow>, today: string): PlantBestDay {
  const best: PlantBestDay = {
    day: null,
    kwh: null,
    coveredDays: 0,
    elapsedDays: Number(today.slice(-2)),
  };
  for (const [day, row] of days) {
    if (row.kwh === null || (!row.final && day !== today)) continue;
    best.coveredDays++;
    if (best.kwh === null || row.kwh > best.kwh) {
      best.day = day;
      best.kwh = row.kwh;
    }
  }
  return best;
}

async function backfill(
  s: CloudHistorySession,
  scope: string[],
  today: string,
  dates: string[],
  signal: AbortSignal,
) {
  const start = dates[0],
    end = dates[dates.length - 1];
  await reserveHistoryRequest(s, 'plant/energy', signal, 10);
  const reply = await request(
    s.region,
    s.token,
    'plant/energy',
    {
      plant_id: scope[2],
      start_date: start,
      end_date: end,
      time_unit: 'day',
      page: '1',
      perpage: '100',
    },
    signal,
  );
  const data = reply.data as {
    plant_id?: unknown;
    time_unit?: unknown;
    energys?: unknown;
  } | null;
  if (
    !data ||
    data.time_unit !== 'day' ||
    !Array.isArray(data.energys) ||
    [reply.plant_id, data.plant_id].some(
      id => id != null && String(id) !== scope[2],
    )
  ) {
    throw Error('Growatt returned an unexpected daily energy series.');
  }
  const values = new Map<string, number>();
  for (const point of data.energys) {
    const amount = energy(point?.energy);
    if (amount !== null && inRange(point?.date, start, end))
      values.set(point.date, amount);
  }
  const db = await cloudDatabase();
  await db.transaction(async tx => {
    active(signal);
    for (const day of dates) {
      const kwh = values.get(day) ?? null;
      // A missing date is unknown. Retry today's after it closes, and give
      // Growatt a week to publish any missing historical date.
      const delay = day === today ? 1 : 7;
      const retryDay =
        kwh === null
          ? new Date(Date.parse(today) + delay * oneDay)
              .toISOString()
              .slice(0, 10)
          : '';
      await tx.execute(
        `INSERT INTO plant_days(region,serial,plant,day,kwh,final,retryDay) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(region,serial,plant,day) DO UPDATE SET
        kwh=COALESCE(excluded.kwh,plant_days.kwh),final=MAX(plant_days.final,excluded.final),retryDay=excluded.retryDay`,
        [...scope, day, kwh, kwh !== null && day !== today ? 1 : 0, retryDay],
      );
    }
    active(signal);
  });
}

export async function loadPlantBestDay(
  s: CloudHistorySession,
  plant: string,
  today: string,
  signal: AbortSignal,
  observed?: Observation | null,
  allowNetwork = true,
): Promise<PlantBestDay> {
  active(signal);
  if (reportDay(today) !== today) throw Error('A plant date is required.');
  const db = await cloudDatabase();
  const start = today.slice(0, 8) + '01';
  const scope = [s.region, s.serial, plant];
  let days = new Map<string, DayRow>();
  await db.transaction(async tx => {
    active(signal);
    days = await readMonth(tx, scope, start, today);
    if (!days.size) {
      await tx.execute('DELETE FROM plant_days WHERE day < ?', [
        new Date(Date.parse(start) - 32 * oneDay).toISOString().slice(0, 10),
      ]);
      await restoreChartDays(tx, scope, start, today);
    }
    if (
      observed &&
      inRange(observed.day, start, today) &&
      energy(observed.kwh) !== null
    ) {
      await tx.execute(
        `INSERT INTO plant_days(region,serial,plant,day,kwh) VALUES (?,?,?,?,?)
        ON CONFLICT(region,serial,plant,day) DO UPDATE SET kwh=excluded.kwh
        WHERE plant_days.final=0 AND (plant_days.kwh IS NULL OR plant_days.kwh<>excluded.kwh)`,
        [...scope, observed.day, observed.kwh],
      );
    }
    days = await readMonth(tx, scope, start, today);
    active(signal);
  });
  const dates = nextBatch(days, today);
  if (allowNetwork && dates.length) {
    try {
      await backfill(s, scope, today, dates, signal);
      await db.transaction(async tx => {
        days = await readMonth(tx, scope, start, today);
      });
    } catch (error) {
      active(signal);
      if (
        error instanceof GrowattRateLimitError &&
        !(error instanceof HistoryCooldown)
      ) {
        await saveRetryAfter(s.region + '/' + s.serial, error.retryAt);
      }
      // Coverage reflects only known values. The next foreground overview
      // check resumes missing days under the persisted endpoint quota.
    }
  }
  active(signal);
  return summarize(days, today);
}
