import type { Transaction } from '@op-engineering/op-sqlite';
import type { LoggerFailure } from '../logger';
import { reportDay } from './productionEnergy';

export interface ConnectionEntry extends LoggerFailure {
  id: number;
  host: string;
  startedAt: string;
  lastFailedAt: string;
  attempts: number;
  lastGoodAt: string | null;
  cloudReportAt: string | null;
  recoveredAt: string | null;
}

const historyLimit = 100;
export const connectionSchema = [
  `CREATE TABLE IF NOT EXISTS connection_history (
    id INTEGER PRIMARY KEY, serial TEXT NOT NULL, host TEXT NOT NULL,
    stage TEXT NOT NULL, reason TEXT NOT NULL, elapsedMs INTEGER NOT NULL, retryInMs INTEGER NOT NULL,
    startedAt TEXT NOT NULL, lastFailedAt TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 1,
    lastGoodAt TEXT, cloudReportAt TEXT, recoveredAt TEXT)`,
  'CREATE INDEX IF NOT EXISTS connections_by_serial ON connection_history(serial, id DESC)',
];

const entryColumns = 'id, host, stage, reason, elapsedMs, retryInMs, startedAt, lastFailedAt, attempts, lastGoodAt, cloudReportAt, recoveredAt';
const latestOpen = 'FROM connection_history WHERE serial = ? AND recoveredAt IS NULL ORDER BY id DESC LIMIT 1';

function measurementTime(value: string | null) {
  if (!value || !reportDay(value) || !/(?:Z|[+-]\d\d:\d\d)$/i.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export async function recordFailure(tx: Transaction, serial: string, host: string, failure: LoggerFailure,
    lastGoodAt: string | null, cloudReportAt: string | null, at: string) {
  const {rows} = await tx.execute(`SELECT ${entryColumns} ${latestOpen}`, [serial]);
  const previous = rows[0] as unknown as ConnectionEntry | undefined;
  const measurement = measurementTime(cloudReportAt);
  const cloud = previous?.cloudReportAt && (!measurement || previous.cloudReportAt > measurement)
    ? previous.cloudReportAt : measurement;
  const {stage, reason, elapsedMs, retryInMs} = failure;
  if (previous && previous.host === host && previous.stage === stage && previous.reason === reason) {
    await tx.execute(`UPDATE connection_history SET lastFailedAt = ?, attempts = attempts + 1,
      elapsedMs = ?, retryInMs = ?, cloudReportAt = ? WHERE id = ?`,
      [at, elapsedMs, retryInMs, cloud, previous.id]);
    return;
  }

  await tx.execute(`INSERT INTO connection_history(serial, host, stage, reason, elapsedMs, retryInMs,
    startedAt, lastFailedAt, lastGoodAt, cloudReportAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [serial, host, stage, reason, elapsedMs, retryInMs, at, at, lastGoodAt ?? previous?.lastGoodAt ?? null, cloud]);
  await tx.execute(`DELETE FROM connection_history WHERE serial = ? AND id <= (
    SELECT id FROM connection_history WHERE serial = ? ORDER BY id DESC LIMIT 1 OFFSET ?)`,
    [serial, serial, historyLimit]);
}

export async function observeCloud(tx: Transaction, serial: string, at: string) {
  const measurement = measurementTime(at);
  if (!measurement) return false;
  const {rowsAffected} = await tx.execute(`UPDATE connection_history SET cloudReportAt = ?
    WHERE id = (SELECT id ${latestOpen}) AND (cloudReportAt IS NULL OR cloudReportAt < ?)`,
    [measurement, serial, measurement]);
  return rowsAffected > 0;
}

export async function recover(tx: Transaction, serial: string, at: string, cloudReportAt: string | null) {
  if (cloudReportAt) await observeCloud(tx, serial, cloudReportAt);
  const {rowsAffected} = await tx.execute(
    'UPDATE connection_history SET recoveredAt = ? WHERE serial = ? AND recoveredAt IS NULL', [at, serial]);
  return rowsAffected > 0;
}

export async function connectionHistory(tx: Transaction, serial: string): Promise<ConnectionEntry[]> {
  const {rows} = await tx.execute(
    `SELECT ${entryColumns} FROM connection_history WHERE serial = ? ORDER BY id DESC LIMIT ?`, [serial, historyLimit]);
  return rows as unknown as ConnectionEntry[];
}
