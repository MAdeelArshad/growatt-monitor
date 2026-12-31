import {cloudDatabase} from '../model/cloudCache';
import {GrowattRateLimitError, type InverterFamily, type Region} from './api';

const dayMs = 24 * 60 * 60_000;
const routeInterval = 5 * 60_000;

export interface CloudHistorySession {
  region: Region;
  token: string;
  serial: string;
  family?: InverterFamily;
  apiVersion?: 'v1' | 'v4';
}

export class HistoryCooldown extends GrowattRateLimitError {
  constructor(retryAt: number) {
    super(retryAt);
    this.name = 'HistoryCooldown';
  }
}
// Reserve the documented route quota atomically across screens and app restarts.
export async function reserveHistoryRequest(
  s: CloudHistorySession,
  route: string,
  signal: AbortSignal,
  dailyLimit?: number,
) {
  const db = await cloudDatabase();
  const scope = s.region + '/' + route;
  const now = Date.now();
  await db.transaction(async tx => {
    if (signal.aborted) throw Error('Cancelled');
    const { rows: limits } = await tx.execute('SELECT retry_at FROM request_limits WHERE scope = ?', [
      s.region + '/' + s.serial,
    ]);
    if (Number(limits[0]?.retry_at) > now) throw new GrowattRateLimitError(Number(limits[0].retry_at));
    await tx.execute('DELETE FROM production_requests WHERE at <= ?', [now - dayMs]);
    const { rows } = await tx.execute('SELECT at FROM production_requests WHERE scope = ? ORDER BY at', [
      scope,
    ]);
    const due = Math.max(
      rows.length ? Number(rows.at(-1)?.at) + routeInterval : 0,
      dailyLimit && rows.length >= dailyLimit ? Number(rows[0].at) + dayMs : 0,
    );
    if (due > now) throw new HistoryCooldown(due);
    await tx.execute('INSERT INTO production_requests(scope, at) VALUES(?,?)', [scope, now]);
  });
}
