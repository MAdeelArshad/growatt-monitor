import { open, type DB } from '@op-engineering/op-sqlite';

let connection: DB | undefined;
let initialized: Promise<DB> | undefined;

function database(): Promise<DB> {
  if (initialized) return initialized;
  const db = connection ??= open({name: 'growatt-cloud-cache.sqlite'});
  initialized = db.transaction(async tx => {
    await tx.execute(`CREATE TABLE IF NOT EXISTS observations (
      region TEXT NOT NULL, serial TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(region, serial))`);
    await tx.execute('CREATE TABLE IF NOT EXISTS request_limits (scope TEXT PRIMARY KEY, retry_at INTEGER NOT NULL)');
  }).then(() => db).catch(error => {
    initialized = undefined;
    throw error;
  });
  return initialized;
}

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
  });
}

export async function clearCloudCache(): Promise<void> {
  const db = await database();
  await db.transaction(async tx => { await tx.execute('DELETE FROM observations'); });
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
