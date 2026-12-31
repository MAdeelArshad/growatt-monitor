import {cloudDatabase, saveRetryAfter} from '../model/cloudCache';
import {reportDay} from '../model/productionEnergy';
import {alarmRoute, fetchAlarmPage, GrowattRateLimitError, type CloudAlarm} from './api';
import {HistoryCooldown, reserveHistoryRequest, type CloudHistorySession} from './productionHistory';
import {cloudPollInterval} from './reportPower';

export interface AlarmWindow {
  days: {day: string; alarms: CloudAlarm[]}[];
  retryAt?: number;
  notice?: string;
}

interface CachedDay {
  day: string;
  checkedAt: number | null;
  alarms: CloudAlarm[];
  nextPage: number;
  pending: CloudAlarm[];
}

const dayMs = 86400000;
let browsing: {region: string; serial: string; until: number} | undefined;

function active(signal: AbortSignal) {
  if (signal.aborted) throw Object.assign(new Error('Alarm history request cancelled.'), {name:'AbortError'});
}

function validDay(day: string) {
  if (reportDay(day) !== day || day.length !== 10) throw Error('Choose a valid plant calendar date.');
}

async function readDays(s: CloudHistorySession, start: string, end: string) {
  const db = await cloudDatabase();
  const days = new Map<string, CachedDay>();
  await db.transaction(async tx => {
    const {rows} = await tx.execute(`SELECT day, checkedAt, alarms, nextPage, pending FROM alarm_days
      WHERE region = ? AND serial = ? AND day BETWEEN ? AND ? ORDER BY day DESC`, [s.region, s.serial, start, end]);
    for (const row of rows) {
      const day = String(row.day);
      days.set(day, {day, checkedAt: row.checkedAt == null ? null : Number(row.checkedAt),
        alarms: JSON.parse(String(row.alarms)), nextPage: Number(row.nextPage), pending: JSON.parse(String(row.pending))});
    }
  });
  return days;
}

function emptyDay(day: string): CachedDay {
  return {day, checkedAt:null, alarms:[], nextPage:1, pending:[]};
}

// A day checked after its end in every possible plant zone is historical. A
// previously open date gets one final read once it is safely in the past.
function dueAt(row: CachedDay) {
  if (row.checkedAt === null || row.nextPage > 1) return 0;
  const closed = Date.parse(row.day + 'T00:00:00Z') + dayMs + 12 * 3600000;
  return row.checkedAt >= closed ? Infinity : row.checkedAt + cloudPollInterval;
}

async function fetchNext(s: CloudHistorySession, row: CachedDay, signal: AbortSignal) {
  active(signal);
  try {
    await reserveHistoryRequest(s, alarmRoute(s.family), signal);
    const page = await fetchAlarmPage(s.region, s.token, s.serial, s.family, row.day, row.nextPage, signal);
    active(signal);
    const all = row.pending.concat(page.alarms);
    const updated: CachedDay = page.more
      ? {...row, nextPage: row.nextPage + 1, pending: all}
      : {day:row.day, checkedAt:Date.now(), alarms:all, nextPage:1, pending:[]};
    const db = await cloudDatabase();
    await db.transaction(async tx => {
      active(signal);
      await tx.execute(`INSERT OR REPLACE INTO alarm_days
        (region, serial, day, touched, checkedAt, alarms, nextPage, pending) VALUES (?,?,?,?,?,?,?,?)`,
        [s.region, s.serial, row.day, Date.now(), updated.checkedAt, JSON.stringify(updated.alarms),
          updated.nextPage, JSON.stringify(updated.pending)]);
      await tx.execute(`DELETE FROM alarm_days WHERE rowid IN (
        SELECT rowid FROM alarm_days ORDER BY touched DESC, day DESC LIMIT -1 OFFSET 730)`);
      active(signal);
    });
    return updated;
  } catch (error) {
    active(signal);
    if (error instanceof GrowattRateLimitError && !(error instanceof HistoryCooldown)) {
      await saveRetryAfter(s.region + '/' + s.serial, error.retryAt);
    }
    throw error;
  }
}

export async function loadDailyAlarms(s: CloudHistorySession, day: string, signal: AbortSignal): Promise<CloudAlarm[]> {
  validDay(day);
  active(signal);
  const row = (await readDays(s, day, day)).get(day) ?? emptyDay(day);
  active(signal);
  const now = Date.now();
  const browsingHistory = browsing?.region === s.region && browsing.serial === s.serial && browsing.until > now;
  // Leave a request slot for earlier days while Events is open.
  if (row.checkedAt !== null && (dueAt(row) > now || (browsingHistory && now - row.checkedAt < 2 * cloudPollInterval))) {
    return row.alarms;
  }
  let result: CachedDay;
  try {
    result = await fetchNext(s, row, signal);
  } catch (error) {
    if (error instanceof HistoryCooldown && row.checkedAt !== null) return row.alarms;
    throw error;
  }
  if (result.checkedAt === null) throw new HistoryCooldown(Date.now() + cloudPollInterval);
  return result.alarms;
}

function nextDay(days: Map<string, CachedDay>, start: string, end: string) {
  let refresh: CachedDay | undefined;
  let nextDue = Infinity;
  for (let time = Date.parse(end + 'T00:00:00Z'); ; time -= dayMs) {
    const day = new Date(time).toISOString().slice(0, 10);
    if (day < start) break;
    const row = days.get(day);
    if (!row || row.checkedAt === null || row.nextPage > 1) return {row:row ?? emptyDay(day), nextDue:0};
    const due = dueAt(row);
    if (due < nextDue) { nextDue = due; refresh = row; }
  }
  return {row: nextDue <= Date.now() ? refresh : undefined, nextDue};
}

export async function loadAlarmHistory(s: CloudHistorySession, start: string, end: string,
    signal: AbortSignal): Promise<AlarmWindow> {
  validDay(start);
  validDay(end);
  if (start > end) throw Error('The alarm history dates are out of order.');
  active(signal);
  const days = await readDays(s, start, end);
  active(signal);
  const wanted = nextDay(days, start, end);
  let retryAt = wanted.nextDue;
  let notice: string | undefined;
  if (wanted.row) {
    browsing = {region:s.region, serial:s.serial, until:Date.now() + cloudPollInterval + 10000};
    try {
      const row = await fetchNext(s, wanted.row, signal);
      days.set(row.day, row);
      retryAt = Math.max(Date.now() + cloudPollInterval, nextDay(days, start, end).nextDue);
    } catch (error) {
      active(signal);
      retryAt = error instanceof GrowattRateLimitError ? error.retryAt : Date.now() + cloudPollInterval;
      if (!(error instanceof HistoryCooldown)) notice = error instanceof GrowattRateLimitError
        ? 'Growatt limited alarm requests. Saved days are shown.' : 'Could not refresh cloud alarm history.';
    }
  }
  return {days:[...days.values()].filter(row => row.checkedAt !== null)
    .sort((a,b) => b.day.localeCompare(a.day)).map(({day,alarms}) => ({day,alarms})),
    ...(Number.isFinite(retryAt) ? {retryAt} : {}), ...(notice ? {notice} : {})};
}
