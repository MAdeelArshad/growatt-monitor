import {
  connectionGroup, detailIntervals, identityGroup, measurementGroup, type DetailId,
} from '../../../server/measurements';
import type {Codes, Connection, DeviceGroup, Energy, Sample} from '../../../server/types';
import {candidates, checkActive, checkHost, checkLocalIo, checkPermission, checkSerial, currentWifi, nowMs, onSubnet, pause, sameWifi, wifiChanged} from './network';
import {LoggerSession, SocketFailure, type Target} from './session';

export type {Target};

export type LoggerStatus = Connection['status'] | 'unreachable' | 'wifi_unavailable' | 'wrong_subnet' |
  'permission_denied' | 'identity_unavailable' | 'reading_unavailable';

export type LoggerFailureStage = 'wifi' | 'permission' | 'connect' | 'identity' | 'power';
export type LoggerFailureReason = SocketFailure['reason'] | 'no_wifi' | 'wifi_unavailable' |
  'wifi_changed' | 'wrong_subnet' | 'permission_denied' | 'different_serial';

export interface LoggerFailure {
  stage: LoggerFailureStage;
  reason: LoggerFailureReason;
  elapsedMs: number;
  retryInMs: number;
}

export interface LoggerUpdate {
  sample?: Sample;
  groups?: DeviceGroup[];
  codes?: Codes & {at: string};
  status?: LoggerStatus;
  message?: string;
  failure?: LoggerFailure;
}

export async function preparePairing(serial: string, signal: AbortSignal, onPrompt: () => void) {
  checkSerial(serial);
  await checkPermission(signal, onPrompt);
}

export async function verify(host: string, serial: string, signal: AbortSignal): Promise<Target> {
  checkSerial(serial);
  await checkPermission(signal);
  const target = {host, serial};
  const open = async () => LoggerSession.open(target, await currentWifi(signal), signal);
  try {
    (await open()).close();
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'IdentityUnavailable') throw error;
    await pause(250, signal);
    (await open()).close();
  }
  checkActive(signal);
  return target;
}

export async function discover(
  serial: string, signal: AbortSignal, onProgress: (checked: number, total: number) => void,
  preferredHost?: string,
): Promise<Target[]> {
  checkSerial(serial);
  await checkPermission(signal);
  const network = await currentWifi(signal);
  const saved = preferredHost && onSubnet(preferredHost, network) ? preferredHost : undefined;
  const hosts = candidates(network).filter(host => host !== saved);
  const total = hosts.length + (saved ? 1 : 0);
  const scan = new AbortController();
  const stop = () => scan.abort();
  signal.addEventListener('abort', stop);
  const timer = setTimeout(stop, 22_000);
  let checked = 0;
  let match: Target | undefined;
  let mismatch = false;
  const busy = new Set<string>();

  async function probe(host: string, timeout: number) {
    const target = {host, serial};
    try {
      const session = await LoggerSession.open(target, network, scan.signal, timeout);
      session.close();
      if (!scan.signal.aborted) {
        match = target;
        stop();
      }
    } catch (error) {
      if (scan.signal.aborted) return;
      if (!(error instanceof Error)) throw error;
      if (error.name === 'WifiChanged' || error.name === 'LocalNetworkPermission') throw error;
      if (error.name === 'IdentityMismatch') mismatch = true;
      if (error.name === 'IdentityUnavailable') busy.add(host);
    }
  }

  async function recheckWifi() {
    const latest = await currentWifi(signal);
    if (!sameWifi(network, latest)) throw wifiChanged();
  }

  try {
    checkActive(signal);
    onProgress(checked, total);
    if (saved) {
      await probe(saved, 1500);
      if (!signal.aborted) onProgress(++checked, total);
    }
    // Refill each slot as it finishes. One slow peer must not hold up the next 23.
    const width = 24;
    let next = 0;
    let networkCheck = Promise.resolve();
    let lastProgressAt = -Infinity;
    async function worker() {
      while (next < hosts.length && !scan.signal.aborted) {
        const index = next++;
        if ((index === 0 && saved) || (index > 0 && index % width === 0)) {
          networkCheck = recheckWifi();
        }
        await networkCheck;
        if (scan.signal.aborted) return;
        await probe(hosts[index], 600);
        if (scan.signal.aborted && match?.host !== hosts[index]) return;
        checked++;
        const at = nowMs();
        if (checked === total || match || at - lastProgressAt >= 150) {
          lastProgressAt = at;
          onProgress(checked, total);
        }
      }
    }
    await Promise.all(Array.from({length: Math.min(width, hosts.length)}, worker));
    // A single-client logger can accept the socket but delay its identity while another reader polls.
    if (busy.size && !scan.signal.aborted) {
      await recheckWifi();
      await Promise.all([...busy].slice(0, width).map(host => probe(host, 1500)));
    }
    checkActive(signal);
    await recheckWifi();
    if (match) return [match];
    if (busy.size) {
      throw new Error('A device answered on port 502 but did not confirm the inverter serial. If another app is reading the logger, pause it and search again.');
    }
    if (mismatch) throw new Error('An inverter replied with a different serial. Check the inverter selected in your Growatt account.');
    if (scan.signal.aborted) throw new Error('The Wi-Fi search timed out. Try the logger IP address shown in your router.');
    throw new Error('No logger answered on port 502 in the phone’s Wi-Fi address block. Use the same non-guest Wi-Fi, allow local network access, or enter the logger IP from your router.');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    stop();
  }
}

const POWER_INTERVAL = 3000;
type Secondary = DetailId | 'energy' | 'codes';

class Schedule {
  private nextEnergy = 0;
  private nextCodes = 0;
  private detailDue = new Map<DetailId, number>((Object.keys(detailIntervals) as DetailId[]).map(id => [id, 0]));

  next(now: number): Secondary | undefined {
    if (this.nextEnergy <= now && this.nextEnergy <= this.nextCodes) {
      this.nextEnergy = now + 30_000;
      return 'energy';
    }
    if (this.nextCodes <= now) {
      this.nextCodes = now + 12_000;
      return 'codes';
    }
    const [id, due] = [...this.detailDue].sort((a, b) => a[1] - b[1])[0];
    if (due <= now) {
      this.detailDue.set(id, now + detailIntervals[id]);
      return id;
    }
  }

  retry(id: Secondary, now: number) {
    if (id !== 'energy' && id !== 'codes') {
      this.detailDue.set(id, now + 15_000);
    }
  }
}

const emptyEnergy: Energy = {todayKwh: null, energyAt: null};

async function openPairedLogger(target: Target, signal: AbortSignal, enter: (stage: LoggerFailureStage) => void) {
  const network = await currentWifi(signal);
  checkHost(target.host, network);
  enter('permission');
  await checkPermission(signal);
  enter('connect');
  try {
    const session = await LoggerSession.open(target, network, signal);
    return {session, network};
  } catch (error) {
    if (error instanceof Error && error.name === 'LoggerUnreachable') {
      // A failed TCP connect can outlast a Wi-Fi change. Check the route before reporting it.
      enter('wifi');
      const latest = await currentWifi(signal);
      checkHost(target.host, latest);
      if (!sameWifi(network, latest)) throw wifiChanged();
      enter('connect');
    }
    throw error;
  }
}

function failedCheck(error: unknown, stage: LoggerFailureStage): Pick<LoggerFailure, 'stage' | 'reason'> & {status: LoggerStatus} {
  const reason = error instanceof SocketFailure ? error.reason : 'unknown';
  const code = error instanceof Error ? (error as Error & {code?: string}).code ?? error.name : undefined;
  switch (code) {
    case 'NoWifi': return {stage: 'wifi', reason: 'no_wifi', status: 'wifi_unavailable'};
    case 'WifiChanged': return {stage: 'wifi', reason: 'wifi_changed', status: 'wifi_unavailable'};
    case 'WifiUnavailable': return {stage: 'wifi', reason: 'wifi_unavailable', status: 'wifi_unavailable'};
    case 'WrongSubnet': return {stage: 'wifi', reason: 'wrong_subnet', status: 'wrong_subnet'};
    case 'LocalNetworkPermission': return {stage: 'permission', reason: 'permission_denied', status: 'permission_denied'};
    case 'IdentityMismatch': return {stage: 'identity', reason: 'different_serial', status: 'identity_mismatch'};
    case 'IdentityUnavailable': return {stage: 'identity', reason, status: 'identity_unavailable'};
    case 'LoggerUnreachable': return {stage: 'connect', reason, status: 'unreachable'};
    default: return {stage, reason, status: stage === 'power' ? 'reading_unavailable' : 'stale'};
  }
}

export async function monitor(target: Target, signal: AbortSignal, onUpdate: (update: LoggerUpdate) => Promise<void>) {
  checkSerial(target.serial);
  const schedule = new Schedule();
  let retryDelay = POWER_INTERVAL;
  let identifiedOn: string | undefined;
  let energy = emptyEnergy;
  try {
    if (!signal.aborted) {
      await onUpdate({status: 'connecting'});
    }
    while (!signal.aborted) {
      const started = nowMs();
      const deadline = started + POWER_INTERVAL;
      const update: LoggerUpdate = {};
      const groups: DeviceGroup[] = [];
      let session: LoggerSession | undefined;
      let stage: LoggerFailureStage = 'wifi';
      try {
        const paired = await openPairedLogger(target, signal, next => { stage = next; });
        session = paired.session;
        stage = 'power';
        const interfaceKey = (paired.network.id ?? '') + '/' + paired.network.address;
        if (identifiedOn !== interfaceKey) {
          groups.push(identityGroup(target.serial), connectionGroup(target.host));
          identifiedOn = interfaceKey;
        }
        const {power, solar} = await session.power();
        const now = new Date();
        const at = now.toISOString();
        if (energy.energyAt && (new Date(energy.energyAt).toDateString() !== now.toDateString() || energy.energyAt > at)) {
          energy = emptyEnergy;
        }
        update.sample = {...power, ...energy, at};
        update.status = 'live';
        groups.push(measurementGroup({groupId: 'solar', at, values: solar}));

        // One optional block uses the idle part of each power cycle. Publish
        // the measured power even if that independent block loses its socket.
        const id = deadline - nowMs() >= 500 ? schedule.next(now.getTime()) : undefined;
        if (id) {
          try {
            if (id === 'equipment' || id === 'equipment-type' || id === 'equipment-address') {
              groups.push(await session.equipment(id, deadline));
            } else {
              const observation = await session.measure(id, deadline);
              groups.push(measurementGroup(observation));
              if (id === 'energy') {
                energy = {todayKwh: observation.values.todayKwh, energyAt: observation.at};
                Object.assign(update.sample, energy);
              } else if (id === 'codes') {
                const {fault, faultSub, warning, warningSub} = observation.values;
                update.codes = {at: observation.at, fault, faultSub, warning, warningSub};
              }
            }
          } catch {
            schedule.retry(id, now.getTime());
          }
        }
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return;
        identifiedOn = undefined;
        const {status, ...failure} = failedCheck(error, stage);
        update.status = status;
        update.failure = {...failure, elapsedMs: Math.round(nowMs() - started), retryInMs: retryDelay};
        update.message = error instanceof Error ? error.message : 'Waiting to reconnect to the logger.';
      } finally {
        // ShineWiFi-X may answer just one client at a time. Release it before the idle interval.
        session?.close();
      }
      checkLocalIo(signal);
      if (groups.length) {
        update.groups = groups;
      }
      await onUpdate(update);
      if (update.sample) {
        retryDelay = POWER_INTERVAL;
        await pause(deadline - nowMs(), signal);
      } else {
        // After a failed read, leave time for a sleeping or busy logger to recover.
        await pause(retryDelay, signal);
        retryDelay = Math.min(60_000, retryDelay * 2);
      }
    }
  } catch (error) {
    if (!signal.aborted && !(error instanceof Error && error.name === 'AbortError')) {
      throw error;
    }
  }
}
