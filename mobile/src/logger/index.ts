import {
  connectionGroup, detailIntervals, identityGroup, measurementGroup, type DetailId,
} from '../../../server/measurements';
import type {Codes, Connection, DeviceGroup, Energy, Sample} from '../../../server/types';
import {candidates, checkActive, checkHost, checkPermission, checkSerial, currentWifi, nowMs, onSubnet, pause} from './network';
import {LoggerSession, type Target} from './session';

export type {Target};

export interface LoggerUpdate {
  sample?: Sample;
  groups?: DeviceGroup[];
  codes?: Codes & {at: string};
  status?: Connection['status'];
  message?: string;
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
    if (latest.id !== network.id || latest.address !== network.address ||
        latest.first !== network.first || latest.last !== network.last) {
      throw new Error('Wi-Fi changed. Search again on the logger’s network.');
    }
  }

  try {
    checkActive(signal);
    onProgress(checked, total);
    if (saved) {
      await probe(saved, 1500);
      if (!signal.aborted) onProgress(++checked, total);
    }
    // iOS connects asynchronously. Android uses an equally bounded pool on the selected Wi-Fi network.
    const width = 24;
    for (let i = 0; i < hosts.length && !scan.signal.aborted; i += width) {
      if (i || saved) await recheckWifi();
      await Promise.all(hosts.slice(i, i + width).map(async host => {
        await probe(host, 1000);
        if (!scan.signal.aborted || match?.host === host) onProgress(++checked, total);
      }));
    }
    // A single-client logger can accept the socket but delay its identity while another reader polls.
    if (busy.size && !scan.signal.aborted) {
      await recheckWifi();
      await Promise.all([...busy].slice(0, width).map(host => probe(host, 1500)));
    }
    checkActive(signal);
    if (match) return [match];
    await recheckWifi();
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
      const deadline = nowMs() + POWER_INTERVAL;
      const update: LoggerUpdate = {};
      const groups: DeviceGroup[] = [];
      let session: LoggerSession | undefined;
      try {
        const network = await currentWifi(signal);
        checkHost(target.host, network);
        await checkPermission(signal);
        session = await LoggerSession.open(target, network, signal);
        const interfaceKey = (network.id ?? '') + '/' + network.address;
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
          } catch (error) {
            schedule.retry(id, now.getTime());
            if (id === 'codes' || id === 'energy') {
              throw error;
            }
          }
        }
      } catch (error) {
        identifiedOn = undefined;
        update.status = error instanceof Error && error.name === 'IdentityMismatch' ? 'identity_mismatch' : 'stale';
        update.message = error instanceof Error ? error.message : 'Waiting to reconnect to the logger.';
      } finally {
        // ShineWiFi-X may answer just one client at a time. Release it before the idle interval.
        session?.close();
      }
      if (signal.aborted) {
        break;
      }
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
    if (!signal.aborted) {
      throw error;
    }
  }
}
