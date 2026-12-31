import { open, type DB, type Transaction } from '@op-engineering/op-sqlite';
import {cloudPowerSamples, measuredPower, type ObservedPeak} from './observedPeak';
import {readPowerRows, type PowerRows} from './powerArchiveQuery';

let connection: DB | undefined;
let initialized: Promise<DB> | undefined;

// Keep enough absolute-time observations for today's plant date even when the phone travels
// or a later report supplies a more accurate plant offset.
const powerRetentionMs = 3 * 86_400_000;

async function saveReportPower(tx: Transaction, region: string, serial: string, payload: string) {
  // Older callers may have stored an opaque cache entry with no report fields.
  let reading;
  try { reading = JSON.parse(payload); } catch { return; }
  const now = Date.now();
  const cutoff = new Date(now - powerRetentionMs).toISOString();
  const points = cloudPowerSamples(serial, reading, now);
  for (const point of points) {
    if (point.at >= cutoff) {
      await tx.execute(`INSERT INTO cloud_power(region, serial, at, acW) VALUES (?, ?, ?, ?)
        ON CONFLICT(region, serial, at) DO UPDATE SET acW = excluded.acW WHERE excluded.acW > cloud_power.acW`,
        [region, serial, point.at, point.acW]);
    }
  }
  await tx.execute('DELETE FROM cloud_power WHERE region = ? AND serial = ? AND at < ?', [region, serial, cutoff]);
}

async function initializeCloudPower(tx: Transaction) {
  const exists = await tx.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cloud_power'");
  if (exists.rows.length) return;
  await tx.execute(`CREATE TABLE cloud_power (region TEXT NOT NULL, serial TEXT NOT NULL, at TEXT NOT NULL,
    acW REAL NOT NULL, PRIMARY KEY(region, serial, at))`);
  const {rows} = await tx.execute('SELECT region, serial, payload FROM observations WHERE json_valid(payload)');
  for (const row of rows) {
    await saveReportPower(tx, String(row.region), String(row.serial), String(row.payload));
  }
}

function database(): Promise<DB> {
  if (initialized) return initialized;
  const db = connection ??= open({name: 'growatt-cloud-cache.sqlite'});
  initialized = db.transaction(async tx => {
    await tx.execute(`CREATE TABLE IF NOT EXISTS observations (
      region TEXT NOT NULL, serial TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(region, serial))`);
    await initializeCloudPower(tx);
    await tx.execute('CREATE TABLE IF NOT EXISTS request_limits (scope TEXT PRIMARY KEY, retry_at INTEGER NOT NULL)');
    await tx.execute(`CREATE TABLE IF NOT EXISTS alarm_days (
      region TEXT NOT NULL, serial TEXT NOT NULL, day TEXT NOT NULL, touched INTEGER NOT NULL,
      checkedAt INTEGER, alarms TEXT NOT NULL, nextPage INTEGER NOT NULL, pending TEXT NOT NULL,
      PRIMARY KEY(region, serial, day))`);
    await tx.execute(`CREATE TABLE IF NOT EXISTS plant_days (
      region TEXT NOT NULL, serial TEXT NOT NULL, plant TEXT NOT NULL, day TEXT NOT NULL,
      kwh REAL, final INTEGER NOT NULL DEFAULT 0, retryDay TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(region,serial,plant,day))`);
    await tx.execute('CREATE TABLE IF NOT EXISTS production_cache (key TEXT PRIMARY KEY, saved INTEGER NOT NULL, payload TEXT NOT NULL)');
    await tx.execute('CREATE TABLE IF NOT EXISTS production_requests (scope TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(scope, at))');
  }).then(() => db).catch(error => {
    initialized = undefined;
    throw error;
  });
  return initialized;
}

export {database as cloudDatabase};

export async function readCloudCache(region: string, serial: string): Promise<string | null> {
  const db = await database();
  let cached: string | null = null;
  await db.transaction(async tx => {
    const {rows} = await tx.execute('SELECT payload FROM observations WHERE region = ? AND serial = ?', [region, serial]);
    if (rows.length) cached = String(rows[0].payload);
  });
  return cached;
}

export async function writeCloudCache(region: string, serial: string, payload: string): Promise<void> {
  const db = await database();
  await db.transaction(async tx => {
    await tx.execute('INSERT OR REPLACE INTO observations(region, serial, payload) VALUES (?, ?, ?)', [region, serial, payload]);
    await saveReportPower(tx, region, serial, payload);
  });
}

export async function readCloudPeak(region: string, serial: string, start: string, through: number) {
  const db = await database();
  let point: ObservedPeak | null = null;
  await db.transaction(async tx => {
    const {rows} = await tx.execute(`SELECT acW, at FROM cloud_power WHERE region = ? AND serial = ?
      AND at BETWEEN ? AND ? ORDER BY acW DESC, at LIMIT 1`,
      [region, serial, start, new Date(through).toISOString()]);
    if (rows.length) point = measuredPower(rows[0].acW, String(rows[0].at), 'cloud', through);
  });
  return point as ObservedPeak | null;
}

export async function readCloudPowerWindow(region: string, serial: string, start: number, end: number, through: number) {
  const db = await database();
  let window!: PowerRows;
  await db.transaction(async tx => { window = await readPowerRows(tx, {region, serial}, start, end, through); });
  return window;
}

export async function clearCloudCache(): Promise<void> {
  const db = await database();
  await db.transaction(async tx => {
    await tx.execute('DELETE FROM observations');
    await tx.execute('DELETE FROM cloud_power');
    await tx.execute('DELETE FROM alarm_days');
    await tx.execute('DELETE FROM plant_days');
    await tx.execute('DELETE FROM production_cache');
  });
}

export async function readRetryAfter(scope: string): Promise<number> {
  const db = await database();
  let retryAt = 0;
  await db.transaction(async tx => {
    const {rows} = await tx.execute('SELECT retry_at FROM request_limits WHERE scope = ?', [scope]);
    if (rows.length) retryAt = Number(rows[0].retry_at);
  });
  return retryAt;
}

export async function saveRetryAfter(scope: string, retryAt: number) {
  const db = await database();
  await db.transaction(async tx => {
    await tx.execute(`INSERT INTO request_limits(scope, retry_at) VALUES (?, ?)
      ON CONFLICT(scope) DO UPDATE SET retry_at = MAX(retry_at, excluded.retry_at)`, [scope, retryAt]);
  });
}
