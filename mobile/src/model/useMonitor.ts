import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';
import { open } from '@op-engineering/op-sqlite';
import * as network from '../logger';
import { MonitorController } from './controller';
import { MonitorStore } from './store';
import { createPowerArchiveReader } from './powerArchive';

export type { Target } from './store';
export type { MonitorState } from './controller';
export type { Sample, DeviceGroup, HistoryRange, HistoryPoint, FaultEvent } from '../../../server/types';
export type { PanelCounts } from '../../../server/panel-counts';

let localStore: MonitorStore | undefined;
function openStore() {
  localStore ??= new MonitorStore(open({name: 'growatt-monitor.sqlite'}));
  return localStore;
}

export function useMonitor() {
  const [monitor] = useState(() => new MonitorController(openStore, network));
  const state = useSyncExternalStore(monitor.subscribe, monitor.snapshot);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {
      // The iOS Local Network prompt briefly makes the app inactive.
      if (Platform.OS === 'ios' && next === 'inactive') return;
      monitor.setForeground(next === 'active');
    });
    monitor.setForeground(AppState.currentState === 'active');
    return () => {
      subscription.remove();
      monitor.setForeground(false);
    };
  }, [monitor]);
  return {...state, setAccountSerial: monitor.setAccountSerial,
    scan: monitor.scan, connect: monitor.connect, cancelScan: monitor.cancelScan,
    deferLoggerSetup: monitor.deferLoggerSetup, disconnect: monitor.disconnect, saveCounts: monitor.saveCounts, toggleSection: monitor.toggleSection,
    history: monitor.history, firstEnergy: monitor.firstEnergy,
    connectionHistory: monitor.connectionHistory, setCloudReport: monitor.setCloudReport,
    watchLocalPeak: monitor.watchLocalPeak};
}

export type MonitorModel = ReturnType<typeof useMonitor>;

export function usePowerArchive({ready}: Pick<MonitorModel, 'ready'>, account?: {region: string; serial: string} | null) {
  const store = localStore, region = account?.region, serial = account?.serial;
  return useMemo(() => ready && store && region && serial
    ? createPowerArchiveReader(store, region, serial)
    : undefined, [ready, store, region, serial]);
}
