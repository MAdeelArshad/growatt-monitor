import {Platform} from 'react-native';
import {
  connectionGroup, detailIntervals, identityGroup, measurementGroup, type DetailId,
} from '../../../server/measurements';
import type {Codes, Connection, DeviceGroup, Energy, Sample} from '../../../server/types';
import {candidates, checkActive, checkHost, checkPermission, checkSerial, currentWifi, nowMs, pause} from './network';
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
  const session = await LoggerSession.open(target, await currentWifi(signal), signal);
  session.close();
  checkActive(signal);
  return target;
}

export async function discover(
  serial: string, signal: AbortSignal, onProgress: (checked: number, total: number) => void,
): Promise<Target[]> {
  checkSerial(serial);
  await checkPermission(signal);
  const network = await currentWifi(signal);
  const hosts = candidates(network);
  // The Android native client has two connection threads; iOS can run four.
  const concurrency = Platform.OS === 'android' ? 2 : 4;
  const timeout = Platform.OS === 'android' ? 650 : 1000;
  let checked = 0;
  onProgress(checked, hosts.length);
  for (let offset = 0; offset < hosts.length; offset += concurrency) {
    if (offset) {
      const latest = await currentWifi(signal);
      if (latest.address !== network.address || latest.first !== network.first || latest.last !== network.last) {
        throw new Error('Wi-Fi changed during discovery. Search again on the logger’s network.');
      }
    }
    const results = await Promise.allSettled(hosts.slice(offset, offset + concurrency).map(async host => {
      const target = {host, serial};
      try {
        const session = await LoggerSession.open(target, network, signal, timeout);
        session.close();
        return target;
      } catch (error) {
        checkActive(signal);
        if (error instanceof Error && error.name === 'LocalNetworkPermission') {
          throw error;
        }
        return null;
      } finally {
        if (!signal.aborted) {
          onProgress(++checked, hosts.length);
        }
      }
    }));
    checkActive(signal);
    const matches: Target[] = [];
    for (const result of results) {
      if (result.status === 'rejected') {
        throw result.reason;
      }
      if (result.value) {
        matches.push(result.value);
      }
    }
    // The nameplate serial identifies the requested unit. Further probes aren't needed.
    if (matches.length) {
      return matches;
    }
  }
  return [];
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
  let session: LoggerSession | undefined;
  let localAddress: string | undefined;
  let energy = emptyEnergy;
  try {
    if (!signal.aborted) {
      await onUpdate({status: 'connecting'});
    }
    while (!signal.aborted) {
      const deadline = nowMs() + POWER_INTERVAL;
      const update: LoggerUpdate = {};
      const groups: DeviceGroup[] = [];
      try {
        const network = await currentWifi(signal);
        checkHost(target.host, network);
        if (session && network.address !== localAddress) {
          session.close();
          session = undefined;
        }
        if (!session) {
          await checkPermission(signal);
          session = await LoggerSession.open(target, network, signal);
          localAddress = network.address;
          groups.push(identityGroup(target.serial), connectionGroup(target.host));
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
            session.close();
            session = undefined;
            if (id === 'codes' || id === 'energy') {
              throw error;
            }
          }
        }
      } catch (error) {
        session?.close();
        session = undefined;
        update.status = error instanceof Error && error.name === 'IdentityMismatch' ? 'identity_mismatch' : 'stale';
        update.message = error instanceof Error ? error.message : 'Waiting to reconnect to the logger.';
      }
      if (signal.aborted) {
        break;
      }
      if (groups.length) {
        update.groups = groups;
      }
      await onUpdate(update);
      await pause(deadline - nowMs(), signal);
    }
  } catch (error) {
    if (!signal.aborted) {
      throw error;
    }
  } finally {
    session?.close();
  }
}
