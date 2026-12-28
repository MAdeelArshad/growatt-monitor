import { isPanelCounts, type PanelCounts } from '../../../server/panel-counts';
import type { HistoryRange } from '../../../server/types';
import type * as logger from '../logger';
import { emptyReadings, type DeviceSnapshot, type MonitorStore, type Target } from './store';

export interface MonitorState extends DeviceSnapshot {
  ready: boolean;
  loggerSetup: 'loading' | 'offer' | 'done';
  target: Target | null;
  status: string;
  expanded: Record<string, boolean>;
  progress: {checked: number; total: number} | null;
}

type Network = Pick<typeof logger, 'preparePairing' | 'discover' | 'verify' | 'monitor'>;
type Operation = 'scan' | 'connect' | 'monitor' | 'disconnect';

interface PermissionPrompt {
  returnedToApp: boolean;
  resume?: () => void;
}

function checkSignal(signal: AbortSignal) {
  if (signal.aborted) {
    const error = new Error('Operation cancelled.');
    error.name = 'AbortError';
    throw error;
  }
}

export class MonitorController {
  private state: MonitorState = {
    ...emptyReadings(), ready: false, status: 'unconfigured', target: null,
    progress: null, expanded: {solar: true}, loggerSetup: 'loading',
  };
  private readonly listeners = new Set<() => void>();
  private visible = this.state;
  private accountSerial: string | null = null;
  private preferences?: Awaited<ReturnType<MonitorStore['preferences']>>;
  private selection = 0;
  private foreground = false;
  private store?: MonitorStore;
  private loading?: Promise<void>;
  private current?: {kind: Operation; controller: AbortController};
  private permissionPrompt?: PermissionPrompt;
  private finished: Promise<void> = Promise.resolve();
  private freshnessTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly openStore: () => MonitorStore, private readonly network: Network) {}

  subscribe = (callback: () => void) => {
    this.listeners.add(callback);
    return () => { this.listeners.delete(callback); };
  };

  snapshot = () => this.visible;

  private update(changes: Partial<MonitorState>) {
    this.state = {...this.state, ...changes};
    const {target} = this.state;
    this.visible = target && target.serial !== this.accountSerial
      ? {...this.state, ...emptyReadings(), target: null}
      : this.state;
    const preferences = this.preferences;
    this.visible = {...this.visible,
      counts: preferences?.counts ?? {pv1: null, pv2: null},
      expanded: preferences?.expanded ?? {solar: true},
      loggerSetup: this.visible.target || preferences?.setupDone ? 'done' : preferences ? 'offer' : 'loading',
    };
    for (const listener of this.listeners) listener();
  }

  private abort() {
    clearTimeout(this.freshnessTimer);
    this.current?.controller.abort();
    this.current = undefined;
    this.permissionPrompt?.resume?.();
    this.permissionPrompt = undefined;
  }

  // Every new network owner waits for the previous owner's socket and in-flight
  // SQLite write to finish. Each callback also closes over its verified serial.
  private run<T>(kind: Operation, task: (signal: AbortSignal) => Promise<T>, resume = false) {
    this.abort();
    const controller = new AbortController();
    this.current = {kind, controller};
    const work = this.finished.then(async () => {
      if (kind !== 'disconnect') checkSignal(controller.signal);
      return task(controller.signal);
    });
    this.finished = work.then(() => {}, () => {});
    return work.finally(() => {
      if (this.current?.controller !== controller) return;
      this.current = undefined;
      if (kind === 'scan') this.update({progress: null});
      if (resume) this.startMonitor();
    });
  }

  private async persistence<T>(task: (store: MonitorStore) => Promise<T>): Promise<T> {
    if (!this.store) throw new Error('Phone storage is unavailable.');
    try {
      return await task(this.store);
    } catch (error) {
      this.abort();
      this.update({status: 'storage_error', progress: null});
      throw error;
    }
  }

  private idleStatus(target: Target | null) {
    if (!target || target.serial !== this.accountSerial) return 'unconfigured';
    return this.foreground ? 'connecting' : 'paused';
  }

  private async loadPreferences() {
    const serial = this.accountSerial;
    const selection = this.selection;
    if (!serial || !this.store) return;
    try {
      const preferences = await this.store.preferences(serial);
      if (this.selection !== selection) return;
      this.preferences = preferences;
      this.update({});
    } catch {
      if (this.selection === selection) this.update({status: 'storage_error'});
    }
  }

  setAccountSerial = (serial: string | null) => {
    if (this.accountSerial === serial) return;
    this.accountSerial = serial;
    this.selection++;
    this.preferences = undefined;
    this.abort();
    const status = this.state.status === 'storage_error' ? 'storage_error' : this.idleStatus(this.state.target);
    this.update({progress: null, status});
    this.loadPreferences();
    this.startMonitor();
  };

  setForeground(active: boolean) {
    const changed = this.foreground !== active;
    this.foreground = active;
    if (this.permissionPrompt) {
      if (active) {
        if (changed) this.permissionPrompt.returnedToApp = true;
        this.permissionPrompt.resume?.();
        return;
      }
      // The Android permission activity pauses our activity. No socket has
      // opened yet. A second departure after returning is a normal suspension.
      if (!this.permissionPrompt.returnedToApp) return;
    }
    if (!active) {
      this.abort();
      const status = this.state.status === 'storage_error' ? 'storage_error' : this.idleStatus(this.state.target);
      this.update({status, progress: null});
    }
    if (!this.store && !this.loading) {
      this.loading = this.load().finally(() => { this.loading = undefined; });
    } else if (active && changed && this.store) {
      this.startMonitor();
    }
  }

  private async load() {
    try {
      const store = this.openStore();
      const saved = await store.initialize();
      this.store = store;
      const status = this.idleStatus(saved.target);
      this.update({...saved, ready: true, status});
      await this.loadPreferences();
      this.startMonitor();
    } catch {
      this.update({ready: true, status: 'storage_error'});
    }
  }

  private freshness(at: string) {
    clearTimeout(this.freshnessTimer);
    this.freshnessTimer = setTimeout(() => {
      if (this.state.status === 'live' && this.state.sample?.at === at) this.update({status: 'stale'});
    }, Math.max(0, Date.parse(at) + 10_000 - Date.now()));
  }

  private startMonitor() {
    if (!this.foreground || !this.store || !this.accountSerial) return;
    this.run('monitor', async signal => {
      // A verified target change may already be committing when the app returns
      // to the foreground. Resolve the selected serial after that write finishes.
      const {target} = this.state;
      if (!target || target.serial !== this.accountSerial) return;
      this.update({status: this.state.sample ? 'stale' : 'connecting', progress: null});
      await this.network.monitor(target, signal, async next => {
        if (signal.aborted) return;
        if (next.sample || next.groups?.length || next.codes) {
          const readings = await this.persistence(db => db.record(target.serial, next, this.state));
          // A write may commit just as the app is suspended. Retain the saved
          // readings for this serial, without marking the suspended session live.
          this.update(readings);
        }
        if (signal.aborted) return;
        if (next.status) {
          const reconnecting = next.status === 'connecting' && this.state.sample;
          this.update({status: reconnecting ? 'stale' : next.status});
        }
        if (this.state.status === 'live' && this.state.sample) this.freshness(this.state.sample.at);
      });
    }).catch(() => {
      if (this.foreground && this.visible.target && this.state.status !== 'storage_error' && !this.current) {
        this.update({status: 'stale'});
      }
    });
  }

  private canConnect(serial: string) {
    if (!serial || serial !== this.accountSerial) throw new Error('Choose the inverter from your Growatt account first.');
    if (!this.foreground) throw new Error('Open the app to connect to the local logger.');
    if (!this.store) throw new Error('Phone storage is unavailable.');
  }

  private async preparePairing(serial: string, signal: AbortSignal) {
    const prompt: PermissionPrompt = {returnedToApp: false};
    try {
      await this.network.preparePairing(serial, signal, () => { this.permissionPrompt = prompt; });
      checkSignal(signal);
      // Both the native grant and the return to foreground must have arrived.
      if (this.permissionPrompt === prompt && !this.foreground) {
        await new Promise<void>(resolve => { prompt.resume = resolve; });
        checkSignal(signal);
      }
      this.canConnect(serial);
    } finally {
      if (this.permissionPrompt === prompt) this.permissionPrompt = undefined;
    }
  }

  scan = async (serial: string): Promise<Target[]> => {
    this.canConnect(serial);
    const status = this.visible.target ? 'stale' : 'unconfigured';
    this.update({progress: {checked: 0, total: 0}, status});
    return this.run('scan', async signal => {
      await this.preparePairing(serial, signal);
      const found = await this.network.discover(serial, signal, (checked, total) => {
        if (!signal.aborted) this.update({progress: {checked, total}});
      }, this.visible.target?.host);
      checkSignal(signal);
      return found;
    }, true);
  };

  cancelScan = () => {
    if (this.current?.kind !== 'scan' && this.current?.kind !== 'connect') return;
    this.abort();
    this.update({progress: null});
    this.startMonitor();
  };

  connect = async (target: Target) => {
    this.canConnect(target.serial);
    this.update({status: 'connecting', progress: null});
    await this.run('connect', async signal => {
      try {
        await this.preparePairing(target.serial, signal);
        await this.network.verify(target.host, target.serial, signal);
      } catch (error) {
        if (!signal.aborted) {
          this.update({status: error instanceof Error && error.name === 'IdentityMismatch' ? 'identity_mismatch' : 'stale'});
        }
        throw error;
      }
      checkSignal(signal);
      const saved = await this.persistence(db => db.select(target));
      if (target.serial === this.accountSerial && this.preferences) this.preferences.setupDone = true;
      this.update({...saved, target, status: this.idleStatus(target)});
      if (target.serial !== this.accountSerial) checkSignal(signal);
    }, true);
  };

  disconnect = async () => {
    this.update({progress: null, status: 'unconfigured'});
    await this.run('disconnect', async () => {
      const blank = await this.persistence(db => db.select(null));
      this.update({...blank, target: null, status: 'unconfigured'});
    });
  };

  deferLoggerSetup = async () => {
    const serial = this.accountSerial;
    if (!serial) throw new Error('Choose your Growatt inverter first.');
    await this.persistence(db => db.deferSetup(serial));
    if (serial === this.accountSerial && this.preferences) {
      this.preferences.setupDone = true;
      this.update({});
    }
  };

  saveCounts = async (counts: PanelCounts) => {
    if (!isPanelCounts(counts)) throw new Error('Enter a positive whole number for each configured string.');
    const serial = this.accountSerial;
    if (!serial) throw new Error('Choose your Growatt inverter first.');
    await this.persistence(db => db.saveCounts(serial, counts));
    if (this.accountSerial === serial && this.preferences) {
      this.preferences.counts = counts;
      this.update({});
    }
  };

  toggleSection = (id: string) => {
    const serial = this.accountSerial;
    if (!serial || !this.preferences) return;
    const defaults = this.preferences.expanded;
    this.persistence(db => db.toggleSection(id, serial, defaults)).then(expanded => {
      if (serial === this.accountSerial && this.preferences) {
        this.preferences.expanded = expanded;
        this.update({});
      }
    }).catch(() => {
      // persistence() exposes write failures through the monitor status.
    });
  };

  history = async (range: HistoryRange) => {
    const serial = this.visible.target?.serial;
    if (!serial) return [];
    const points = await this.persistence(db => db.history(serial, range));
    return serial === this.visible.target?.serial ? points : [];
  };
}
