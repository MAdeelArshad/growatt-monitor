import type { Transaction } from '@op-engineering/op-sqlite';

export interface PowerRows {
  points: { at: number; acW: number }[];
  earlierAt: number | null;
  laterAt: number | null;
}

const iso = (ms: number) => new Date(ms).toISOString();

export async function readPowerRows(tx: Transaction, scope: {serial: string; region?: string},
    start: number, end: number, through: number): Promise<PowerRows> {
  const {serial, region} = scope;
  const from = region === undefined
    ? 'FROM samples WHERE serial = ?'
    : 'FROM cloud_power WHERE region = ? AND serial = ?';
  const owner = region === undefined ? [serial] : [region, serial];
  // Both writers store UTC ISO instants with milliseconds. Keep the time ranges
  // on the indexed column and skip malformed rows before selecting a neighbor.
  const valid = `${from} AND typeof(acW) IN ('integer', 'real') AND acW BETWEEN 0 AND ?
    AND at = strftime('%Y-%m-%dT%H:%M:%fZ', at, '+0 seconds')`;
  const args = [...owner, Number.MAX_VALUE];
  const {rows} = await tx.execute(`SELECT at, acW ${valid} AND at BETWEEN ? AND ? ORDER BY at`,
    [...args, iso(start), iso(Math.min(end - 1, through))]);
  const earlier = await tx.execute(`SELECT at ${valid} AND at <= ? ORDER BY at DESC LIMIT 1`,
    [...args, iso(Math.min(start - 1, through))]);
  const later = await tx.execute(`SELECT at ${valid} AND at BETWEEN ? AND ? ORDER BY at LIMIT 1`,
    [...args, iso(end), iso(through)]);
  return {
    points: rows.map(row => ({at: Date.parse(String(row.at)), acW: Number(row.acW)})),
    earlierAt: earlier.rows.length ? Date.parse(String(earlier.rows[0].at)) : null,
    laterAt: later.rows.length ? Date.parse(String(later.rows[0].at)) : null,
  };
}
