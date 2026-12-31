import type { DB, Scalar, Transaction } from '@op-engineering/op-sqlite';
import { nameplate } from '../../../server/nameplate';
import type { PanelSettings } from './panelSettings';
import type { DeviceGroup, FaultEvent, HistoryPoint, HistoryRange, Sample } from '../../../server/types';
import { rangeStart } from '../../../web/plot';
import { powerFreshMs } from '../../../web/format';
import type { LoggerFailure, LoggerUpdate } from '../logger';
import * as journal from './connectionJournal';
import type { LocalEnergyGroup } from './productionEnergy';
import {measuredPower, type ObservedPeak} from './observedPeak';
import {readPowerRows} from './powerArchiveQuery';

export interface Target { host: string; serial: string }
export interface Readings {
  sample: Sample | null;
  groups: DeviceGroup[];
  events: FaultEvent[];
  faultAt: string | null;
  since: string | null;
}

export interface DeviceSnapshot extends Readings { counts: PanelSettings }
export const emptyReadings = (): DeviceSnapshot => ({
  sample: null, groups: [], events: [], faultAt: null, since: null, counts: {pv1: null, pv2: null},
});

const schema = [
  'CREATE TABLE IF NOT EXISTS settings (scope TEXT, key TEXT, value TEXT NOT NULL, PRIMARY KEY(scope, key))',
  `CREATE TABLE IF NOT EXISTS samples (
    serial TEXT, at TEXT, acW REAL NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(serial, at))`,
  `CREATE TABLE IF NOT EXISTS group_readings (
    serial TEXT, id TEXT, at TEXT, payload TEXT NOT NULL, PRIMARY KEY(serial, id, at))`,
  `CREATE TABLE IF NOT EXISTS group_heads (
    serial TEXT, id TEXT, at TEXT NOT NULL, PRIMARY KEY(serial, id))`,
  `CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY, serial TEXT NOT NULL, kind TEXT NOT NULL,
    code INTEGER NOT NULL, subcode INTEGER NOT NULL, startedAt TEXT NOT NULL,
    lastSeenAt TEXT NOT NULL, endedAt TEXT)`,
  'CREATE UNIQUE INDEX IF NOT EXISTS open_event ON events(serial, kind) WHERE endedAt IS NULL',
  'CREATE INDEX IF NOT EXISTS events_by_start ON events(serial, startedAt DESC)',
  ...journal.connectionSchema,
];

async function setting<T>(tx: Transaction, scope: string, key: string, fallback: T): Promise<T> {
  const {rows} = await tx.execute('SELECT value FROM settings WHERE scope = ? AND key = ?', [scope, key]);
  return rows.length ? JSON.parse(String(rows[0].value)) as T : fallback;
}

async function put(tx: Transaction, scope: string, key: string, value: unknown) {
  await tx.execute('INSERT OR REPLACE INTO settings(scope, key, value) VALUES (?, ?, ?)',
    [scope, key, JSON.stringify(value)]);
}

function outputGroup(sample: Sample): DeviceGroup {
  const labels: Record<number, string> = {0: 'Waiting', 1: 'Normal', 3: 'Fault'};
  const state = labels[sample.state];
  return {id: 'output', title: 'Power and grid frequency', at: sample.at, rows: [
    {label: 'AC output power', value: sample.acW, unit: 'W'},
    {label: 'Total PV input power', value: sample.pvW, unit: 'W'},
    {label: 'Grid frequency', value: sample.gridHz, unit: 'Hz'},
    {label: 'Phase R voltage', value: sample.phaseV, unit: 'V'},
    {label: 'Operating state', value: state ? state + ' (' + sample.state + ')' : sample.state},
  ]};
}

function displayedGroups(groups: DeviceGroup[], sample: Sample | null) {
  const byId = new Map(groups.map(group => [group.id, group]));
  if (sample) {
    byId.set('output', outputGroup(sample));
    if (!byId.has('energy') && sample.energyAt && sample.todayKwh !== null) {
      byId.set('energy', {id: 'energy', title: 'Generation and operating time', at: sample.energyAt,
        rows: [{label: 'AC energy today', value: sample.todayKwh, unit: 'kWh'}]});
    }
  }
  byId.set('nameplate', nameplate);
  return Array.from(byId.values());
}

async function latestSample(tx: Transaction, serial: string): Promise<Sample | null> {
  const {rows} = await tx.execute('SELECT payload FROM samples WHERE serial = ? ORDER BY at DESC LIMIT 1', [serial]);
  return rows.length ? JSON.parse(String(rows[0].payload)) as Sample : null;
}

async function events(tx: Transaction, serial: string): Promise<FaultEvent[]> {
  const {rows} = await tx.execute(`SELECT CAST(id AS TEXT) AS id, kind, code, subcode,
    startedAt, lastSeenAt, endedAt FROM events WHERE serial = ? ORDER BY startedAt DESC, kind, id`, [serial]);
  return rows as unknown as FaultEvent[];
}

async function snapshot(tx: Transaction, serial: string): Promise<DeviceSnapshot> {
  const sample = await latestSample(tx, serial);
  const {rows} = await tx.execute(`SELECT r.payload FROM group_heads h
    JOIN group_readings r USING (serial, id, at) WHERE h.serial = ? ORDER BY h.id`, [serial]);
  const first = await tx.execute('SELECT at FROM samples WHERE serial = ? ORDER BY at LIMIT 1', [serial]);
  return {
    sample,
    groups: displayedGroups(rows.map(row => JSON.parse(String(row.payload)) as DeviceGroup), sample),
    since: first.rows.length ? String(first.rows[0].at) : null,
    events: await events(tx, serial),
    faultAt: await setting<string | null>(tx, serial, 'faultAt', null),
    counts: await setting<PanelSettings>(tx, serial, 'counts', {pv1: null, pv2: null}),
  };
}

async function recordEvent(tx: Transaction, serial: string, kind: FaultEvent['kind'],
    code: number, subcode: number, at: string) {
  await tx.execute(`UPDATE events SET endedAt = ?
    WHERE serial = ? AND kind = ? AND endedAt IS NULL AND (code <> ? OR subcode <> ?)`,
    [at, serial, kind, code, subcode]);
  if (code === 0 && subcode === 0) return;
  await tx.execute(`INSERT INTO events(serial, kind, code, subcode, startedAt, lastSeenAt)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(serial, kind) WHERE endedAt IS NULL
    DO UPDATE SET lastSeenAt = excluded.lastSeenAt`, [serial, kind, code, subcode, at, at]);
}

function withLastEnergy(sample: Sample, previous: Sample | null) {
  if (sample.energyAt || !previous?.energyAt || previous.energyAt > sample.at ||
      new Date(previous.energyAt).toDateString() !== new Date(sample.at).toDateString()) return sample;
  return {...sample, todayKwh: previous.todayKwh, energyAt: previous.energyAt};
}

export class MonitorStore {
  private readonly sampleListeners = new Set<(serial: string, sample: Sample) => void>();

  constructor(private readonly db: Pick<DB, 'transaction'>) {}

  private async transaction<T>(action: (tx: Transaction) => Promise<T>): Promise<T> {
    let result!: T;
    await this.db.transaction(async tx => { result = await action(tx); });
    return result;
  }

  async initialize() {
    return this.transaction(async tx => {
      for (const statement of schema) await tx.execute(statement);
      const target = await setting<Target | null>(tx, '', 'target', null);
      const expanded = await setting<Record<string, boolean>>(tx, '', 'expanded', {solar: true});
      return {...(target ? await snapshot(tx, target.serial) : emptyReadings()), target, expanded};
    });
  }

  select(target: Target | null) {
    return this.transaction(async tx => {
      const previous = target ?? await setting<Target | null>(tx, '', 'target', null);
      if (previous) await put(tx, previous.serial, 'loggerSetupDone', true);
      await put(tx, '', 'target', target);
      return target ? snapshot(tx, target.serial) : emptyReadings();
    });
  }

  preferences(serial: string) {
    return this.transaction(async tx => {
      const previous = await setting<Target | null>(tx, '', 'target', null);
      const defaults = previous?.serial === serial
        ? await setting(tx, '', 'expanded', {solar: true}) : {solar: true};
      return {
        counts: await setting<PanelSettings>(tx, serial, 'counts', {pv1: null, pv2: null}),
        expanded: await setting<Record<string, boolean>>(tx, serial, 'expanded', defaults),
        setupDone: await setting(tx, serial, 'loggerSetupDone', previous?.serial === serial),
      };
    });
  }

  deferSetup(serial: string) {
    return this.transaction(tx => put(tx, serial, 'loggerSetupDone', true));
  }

  saveCounts(serial: string, counts: PanelSettings) {
    return this.transaction(async tx => {
      const previous = counts.ratedWatts === undefined
        ? await setting<PanelSettings | null>(tx, serial, 'counts', null) : null;
      const saved = previous?.ratedWatts ? {...counts, ratedWatts: previous.ratedWatts} : counts;
      await put(tx, serial, 'counts', saved);
      return saved;
    });
  }

  recordConnectionFailure(serial: string, host: string, failure: LoggerFailure,
      lastGoodAt: string | null, cloudReportAt: string | null, at: string) {
    return this.transaction(tx => journal.recordFailure(tx, serial, host, failure, lastGoodAt, cloudReportAt, at));
  }

  recoverConnection(serial: string, at: string, cloudReportAt: string | null) {
    return this.transaction(tx => journal.recover(tx, serial, at, cloudReportAt));
  }

  observeCloudReport(serial: string, measurementAt: string) {
    return this.transaction(tx => journal.observeCloud(tx, serial, measurementAt));
  }

  connectionHistory(serial: string) {
    return this.transaction(tx => journal.connectionHistory(tx, serial));
  }

  toggleSection(id: string, serial = '', defaults: Record<string, boolean> = {solar: true}) {
    return this.transaction(async tx => {
      const before = await setting<Record<string, boolean>>(tx, serial, 'expanded', defaults);
      const expanded = {...before, [id]: !before[id]};
      await put(tx, serial, 'expanded', expanded);
      return expanded;
    });
  }

  async record(serial: string, update: LoggerUpdate, before: Readings): Promise<Readings> {
    let added = false;
    const readings = await this.transaction(async tx => {
      let {sample, groups, events: timeline, faultAt, since} = before;
      if (update.sample) {
        const next = withLastEnergy(update.sample, sample);
        const {rowsAffected} = await tx.execute('INSERT OR IGNORE INTO samples(serial, at, acW, payload) VALUES (?, ?, ?, ?)',
          [serial, next.at, next.acW, JSON.stringify(next)]);
        added = rowsAffected > 0;
        if (!sample || next.at > sample.at) sample = next;
        if (!since || next.at < since) since = next.at;
      }
      if (update.groups?.length) {
        const byId = new Map(groups.map(g => [g.id, g]));
        for (const received of update.groups) {
          const group: LocalEnergyGroup = received.id === 'energy'
            ? {...received, phoneTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone}
            : received;
          const at = group.at ?? '';
          await tx.execute('INSERT OR REPLACE INTO group_readings(serial, id, at, payload) VALUES (?, ?, ?, ?)',
            [serial, group.id, at, JSON.stringify(group)]);
          await tx.execute(`INSERT INTO group_heads(serial, id, at) VALUES (?, ?, ?)
            ON CONFLICT(serial, id) DO UPDATE SET at = excluded.at WHERE excluded.at >= group_heads.at`,
            [serial, group.id, at]);
          if (at >= (byId.get(group.id)?.at ?? '')) byId.set(group.id, group);
        }
        groups = Array.from(byId.values());
      }
      const codes = update.codes;
      if (codes && (!faultAt || codes.at > faultAt)) {
        await recordEvent(tx, serial, 'fault', codes.fault, codes.faultSub, codes.at);
        await recordEvent(tx, serial, 'warning', codes.warning, codes.warningSub, codes.at);
        await put(tx, serial, 'faultAt', codes.at);
        faultAt = codes.at;
        timeline = await events(tx, serial);
      }
      return {sample, since, groups: displayedGroups(groups, sample), events: timeline, faultAt};
    });
    if (added && update.sample) {
      for (const listener of this.sampleListeners) listener(serial, update.sample);
    }
    return readings;
  }

  history(serial: string, range: HistoryRange, now = Date.now()): Promise<HistoryPoint[]> {
    return this.transaction(async tx => {
      const params: Scalar[] = [serial, new Date(rangeStart(range, now)).toISOString(), new Date(now).toISOString()];
      const {rows} = await tx.execute('SELECT at, acW FROM samples WHERE serial = ? AND at BETWEEN ? AND ? ORDER BY at', params);
      return rows as unknown as HistoryPoint[];
    });
  }

  localPowerWindow(serial: string, start: number, end: number, through: number) {
    return this.transaction(async tx => {
      const window = await readPowerRows(tx, {serial}, start, end, through);
      // Include a recovery just beyond the window if the two neighboring Wi-Fi
      // samples would otherwise look continuous around a cloud measurement.
      const {rows} = await tx.execute(`SELECT DISTINCT recoveredAt FROM connection_history
        WHERE serial = ? AND recoveredAt BETWEEN ? AND ?`,
        [serial, new Date(start).toISOString(), new Date(Math.min(end + powerFreshMs, through)).toISOString()]);
      return {...window, recoveries: new Set(rows.map(row => Date.parse(String(row.recoveredAt))))};
    });
  }

  watchLocalPeak(serial: string, start: string, through: number, receive: (point: ObservedPeak) => void) {
    const listener = (owner: string, sample: Sample) => {
      if (owner !== serial || sample.at < start) return;
      const point = measuredPower(sample.acW, sample.at, 'local', Date.now());
      if (point) receive(point);
    };
    // Subscribe before reading so a sample committing during the lookup cannot be missed.
    this.sampleListeners.add(listener);
    this.transaction(async tx => {
      const {rows} = await tx.execute(`SELECT at, acW FROM samples WHERE serial = ? AND at BETWEEN ? AND ?
        AND typeof(acW) IN ('integer','real') AND acW >= 0 AND acW <= ? ORDER BY acW DESC, at LIMIT 1`,
        [serial, start, new Date(through).toISOString(), Number.MAX_VALUE]);
      if (rows.length && this.sampleListeners.has(listener)) {
        const point = measuredPower(rows[0].acW, String(rows[0].at), 'local', through);
        if (point) receive(point);
      }
    }).catch(() => {
      // A failed saved lookup still allows newly committed local samples to reach the overview.
    });
    return () => { this.sampleListeners.delete(listener); };
  }

  firstEnergy(serial: string, start: string, end?: string): Promise<DeviceGroup | null> {
    return this.transaction(async tx => {
      const {rows} = await tx.execute(`SELECT payload FROM group_readings
        WHERE serial = ? AND id = 'energy' AND at >= ? ${end ? 'AND at < ?' : ''} AND (
          SELECT COUNT(DISTINCT json_extract(value, '$.label')) FROM json_each(payload, '$.rows')
          WHERE json_extract(value, '$.label') IN ('AC energy today', 'Lifetime AC energy')
            AND json_extract(value, '$.unit') = 'kWh'
            AND json_type(value, '$.value') IN ('integer', 'real') AND json_extract(value, '$.value') >= 0
        ) = 2 ORDER BY at LIMIT 1`, end ? [serial, start, end] : [serial, start]);
      return rows.length ? JSON.parse(String(rows[0].payload)) as DeviceGroup : null;
    });
  }
}
