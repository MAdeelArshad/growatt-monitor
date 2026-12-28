export type MeasurementId = 'solar' | 'grid' | 'energy' | 'inverter' | 'protection' | 'diagnostics' | 'codes';
export type Values = Record<string, number>;
export interface Observation {groupId: MeasurementId; at: string; values: Values}

export interface Power {
  acW: number;
  pvW: number;
  phaseV: number;
  gridHz: number;
  state: number;
}

export interface Energy {
  todayKwh: number | null;
  energyAt: string | null;
}

export interface Sample extends Power, Energy {
  at: string;
}

export interface Codes {
  fault: number;
  faultSub: number;
  warning: number;
  warningSub: number;
}

export interface DeviceGroup {
  id: string;
  title: string;
  source?: string;
  at: string | null;
  rows: Array<{label: string; value: number | string | null; unit?: string}>;
}

export interface FaultEvent {
  id: string;
  kind: 'fault' | 'warning';
  code: number;
  subcode: number;
  startedAt: string;
  lastSeenAt: string;
  endedAt: string | null;
}

export interface Connection {
  status: 'connecting' | 'live' | 'stale' | 'identity_mismatch' | 'unconfigured';
  lastSeenAt: string | null;
  message: string | null;
}

export interface SyncStatus {
  status: 'unconfigured' | 'config_error' | 'pending' | 'synced' | 'error';
  pending: number;
  lastSyncedAt: string | null;
}

export interface Overview {
  sample: Sample | null;
  connection: Connection;
  faults: FaultEvent[];
  faultsCheckedAt: string | null;
  monitoringSince: string | null;
  sync: SyncStatus;
}

export type HistoryRange = '15m' | '1h' | 'today';
export type HistoryPoint = Pick<Sample, 'at' | 'acW'>;

export type PendingEntry = {seq: number; key: string} & (
  {kind: 'sample'; payload: Sample} | {kind: 'event'; payload: FaultEvent} | {kind: 'observation'; payload: Observation}
);
