import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { PanelCounts } from './panel-counts';
import { blocks, measurementGroup } from './measurements';
import type { Codes, DeviceGroup, Energy, MeasurementId, Observation, FaultEvent, HistoryPoint, HistoryRange, PendingEntry, Sample } from './types';

const noEnergy: Energy = { todayKwh: null, energyAt: null };

export class Store {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 4000;
      CREATE TABLE IF NOT EXISTS samples (
        at TEXT PRIMARY KEY, acW REAL NOT NULL, pvW REAL NOT NULL, gridHz REAL NOT NULL,
        phaseV REAL NOT NULL, state INTEGER NOT NULL, todayKwh REAL, energyAt TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('fault', 'warning')),
        code INTEGER NOT NULL, subcode INTEGER NOT NULL, startedAt TEXT NOT NULL,
        lastSeenAt TEXT NOT NULL, endedAt TEXT
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS one_open_event ON events(kind) WHERE endedAt IS NULL;
      CREATE INDEX IF NOT EXISTS events_by_date ON events(startedAt);
      CREATE TABLE IF NOT EXISTS device_observations (
        groupId TEXT NOT NULL, at TEXT NOT NULL, valuesJson TEXT NOT NULL, PRIMARY KEY(groupId, at)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS metadata (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS outbox (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, key TEXT NOT NULL,
        payload TEXT NOT NULL, UNIQUE(kind, key)
      ) STRICT;
    `);
  }

  private transaction(action: () => void): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      action();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private meta(key: string): string | null {
    return this.db.prepare('SELECT value FROM metadata WHERE name = ?').get(key)?.value as string ?? null;
  }

  private setMeta(key: string, value: string): void {
    this.db.prepare('INSERT OR REPLACE INTO metadata(name, value) VALUES (?, ?)').run(key, value);
  }

  panelCounts(): PanelCounts {
    const value = this.meta('solarPanelCounts');
    return value ? JSON.parse(value) as PanelCounts : {pv1: null, pv2: null};
  }

  savePanelCounts(counts: PanelCounts): void {
    this.setMeta('solarPanelCounts', JSON.stringify({pv1: counts.pv1, pv2: counts.pv2}));
  }

  private enqueue(kind: PendingEntry['kind'], key: string, payload: PendingEntry['payload']): void {
    // Replacing assigns a fresh sequence number, so acknowledging an older upload
    // cannot remove an event that was confirmed or closed in the meantime.
    this.db.prepare('INSERT OR REPLACE INTO outbox(kind, key, payload) VALUES (?, ?, ?)')
      .run(kind, key, JSON.stringify(payload));
  }

  saveSample(sample: Sample, observations: Observation[] = []): void {
    this.transaction(() => {
      this.db.prepare(`INSERT INTO samples(at, acW, pvW, gridHz, phaseV, state, todayKwh, energyAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(sample.at, sample.acW, sample.pvW,
          sample.gridHz, sample.phaseV, sample.state, sample.todayKwh, sample.energyAt);
      this.enqueue('sample', sample.at, sample);
      for (const observation of observations) this.record(observation);
      if (sample.todayKwh !== null && sample.energyAt !== null) {
        this.saveEnergy(sample.todayKwh, sample.energyAt);
      }
    });
  }

  private record(observation: Observation): void {
    const {groupId, at, values} = observation;
    const inserted = this.db.prepare(`INSERT INTO device_observations VALUES (?, ?, ?)
      ON CONFLICT(groupId, at) DO NOTHING`).run(groupId, at, JSON.stringify(values));
    if (inserted.changes) this.enqueue('observation', groupId + '/' + at, observation);
  }

  saveObservation(observation: Observation): void {
    this.transaction(() => this.record(observation));
  }

  saveLocalGroup(group: DeviceGroup): void {
    this.setMeta('device/' + group.id, JSON.stringify(group));
  }

  deviceGroups(): DeviceGroup[] {
    const latest = this.db.prepare('SELECT at, valuesJson FROM device_observations WHERE groupId = ? ORDER BY at DESC LIMIT 1');
    const groups: DeviceGroup[] = [];
    const sample = this.latestSample();
    if (sample) {
      const states: Record<number, string> = {0: 'Waiting', 1: 'Normal', 3: 'Fault'};
      groups.push({id: 'output', title: 'Power and grid frequency', at: sample.at, rows: [
        {label: 'AC output power', value: sample.acW, unit: 'W'},
        {label: 'Total PV input power', value: sample.pvW, unit: 'W'},
        {label: 'Grid frequency', value: sample.gridHz, unit: 'Hz'},
        {label: 'Phase R voltage', value: sample.phaseV, unit: 'V'},
        {label: 'Operating state', value: states[sample.state] ? states[sample.state] + ' (' + sample.state + ')' : sample.state},
      ]});
    }
    for (const groupId of Object.keys(blocks) as MeasurementId[]) {
      const row = latest.get(groupId);
      if (row) {
        groups.push(measurementGroup({groupId, at: String(row.at), values: JSON.parse(String(row.valuesJson))}));
      } else if (groupId === 'energy' && sample?.energyAt && sample.todayKwh !== null) {
        // Samples predating detailed observations still carry an independently timed daily counter.
        groups.push(measurementGroup({groupId, at: sample.energyAt, values: {todayKwh: sample.todayKwh}}));
      }
    }
    const local = this.db.prepare("SELECT value FROM metadata WHERE name LIKE 'device/%' ORDER BY name").all();
    return groups.concat(local.map(row => JSON.parse(String(row.value)) as DeviceGroup));
  }

  saveEnergy(todayKwh: number, energyAt: string): void {
    this.setMeta('energy', JSON.stringify({todayKwh, energyAt}));
  }

  energyAt(at: string): Energy {
    const value = this.meta('energy');
    if (!value) return noEnergy;
    const energy = JSON.parse(value) as {energyAt: string; todayKwh: number};
    return energy.energyAt <= at && new Date(energy.energyAt).toDateString() === new Date(at).toDateString()
      ? energy : noEnergy;
  }

  saveCodes(codes: Codes, at: string, observation?: Observation): void {
    this.transaction(() => {
      this.updateEvent('fault', codes.fault, codes.faultSub, at);
      this.updateEvent('warning', codes.warning, codes.warningSub, at);
      this.setMeta('faultsCheckedAt', at);
      if (observation) this.record(observation);
    });
  }

  private updateEvent(kind: FaultEvent['kind'], code: number, subcode: number, at: string): void {
    const open = this.db.prepare('SELECT * FROM events WHERE kind = ? AND endedAt IS NULL')
      .get(kind) as unknown as FaultEvent | undefined;
    if (open && open.code === code && open.subcode === subcode) {
      this.db.prepare('UPDATE events SET lastSeenAt = ? WHERE id = ?').run(at, open.id);
      this.enqueue('event', open.id, {...open, lastSeenAt: at});
      return;
    }
    if (open) {
      this.db.prepare('UPDATE events SET endedAt = ? WHERE id = ?').run(at, open.id);
      this.enqueue('event', open.id, {...open, endedAt: at});
    }
    if (code === 0 && subcode === 0) return;
    const event: FaultEvent = {id: randomUUID(), kind, code, subcode, startedAt: at, lastSeenAt: at, endedAt: null};
    this.db.prepare(`INSERT INTO events(id, kind, code, subcode, startedAt, lastSeenAt, endedAt)
      VALUES (?, ?, ?, ?, ?, ?, NULL)`).run(event.id, kind, code, subcode, at, at);
    this.enqueue('event', event.id, event);
  }

  latestSample(): Sample | null {
    const row = this.db.prepare('SELECT * FROM samples ORDER BY at DESC LIMIT 1').get();
    return row ? {...row} as unknown as Sample : null;
  }

  monitoringSince(): string | null {
    return this.db.prepare('SELECT at FROM samples ORDER BY at LIMIT 1').get()?.at as string ?? null;
  }

  faultsCheckedAt(): string | null { return this.meta('faultsCheckedAt'); }

  events(activeOnly = false): FaultEvent[] {
    const filter = activeOnly ? 'WHERE endedAt IS NULL' : '';
    return this.db.prepare(`SELECT * FROM events ${filter} ORDER BY startedAt DESC, kind, id`)
      .all().map(row => ({...row}) as unknown as FaultEvent);
  }

  history(range: HistoryRange, now = Date.now()): HistoryPoint[] {
    const from = range === 'today' ? new Date(now).setHours(0, 0, 0, 0)
      : now - (range === '15m' ? 15 : 60) * 60_000;
    return this.db.prepare('SELECT at, acW FROM samples WHERE at BETWEEN ? AND ? ORDER BY at')
      .all(new Date(from).toISOString(), new Date(now).toISOString())
      .map(row => ({at: String(row.at), acW: Number(row.acW)}));
  }

  pendingBatch(limit: number): PendingEntry[] {
    if (!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError('Batch limit must be a positive integer.');
    return this.db.prepare('SELECT seq, kind, key, payload FROM outbox ORDER BY seq LIMIT ?').all(limit)
      .map(row => ({seq: Number(row.seq), kind: row.kind, key: row.key, payload: JSON.parse(String(row.payload))}) as PendingEntry);
  }

  acknowledge(entries: ReadonlyArray<Pick<PendingEntry, 'seq'>>, syncedAt: string): void {
    if (entries.length === 0) return;
    this.transaction(() => {
      const remove = this.db.prepare('DELETE FROM outbox WHERE seq = ?');
      for (const entry of entries) remove.run(entry.seq);
      this.setMeta('lastSyncedAt', syncedAt);
    });
  }

  pendingCount(): number {
    return Number(this.db.prepare('SELECT count(*) AS n FROM outbox').get()!.n);
  }

  lastSyncedAt(): string | null { return this.meta('lastSyncedAt'); }

  close(): void { this.db.close(); }
}
