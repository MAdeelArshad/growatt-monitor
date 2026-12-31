import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import * as Keychain from 'react-native-keychain';
import { readCachedReport } from './measurementTime';
import { cloudPollInterval as interval, preservePower } from './reportPower';
import {preserveProduction} from './reportProduction';
import {HistoryCooldown, loadPlantOverviewTotals} from './productionHistory';
import {loadAlarmHistory, loadDailyAlarms} from './alarmHistory';
import type { Sample } from '../../../server/types';
import type { Target } from '../logger';
import {
  clearCloudCache,
  readCloudCache,
  readRetryAfter,
  saveRetryAfter,
  writeCloudCache,
} from '../model/cloudCache';
import {
  accountDevices,
  GrowattRateLimitError,
  GrowattOfflineError,
  cloudReading,
  isRegion,
  type Region,
  type CloudDevice,
  type CloudReading,
  type InverterFamily,
} from './api';
export { loginUrl } from './api';
export type { Region, CloudReading, CloudDevice } from './api';

const service = 'com.madeelarshad.growattmonitor.cloud.v1';
const validToken = (value: unknown): value is string =>
  typeof value === 'string' && /^[!-~]{1,2048}$/.test(value);
// Native timers accept a signed 32-bit delay. Wake up in stages for a longer server cooldown.
const delayUntil = (due: number) => Math.max(0, Math.min(2 ** 31 - 1, due - Date.now()));

interface Session {
  region: Region;
  serial: string;
  token: string;
  apiVersion?: 'v1' | 'v4';
  family?: InverterFamily; // Earlier releases only allowed MIN devices.
}
const reason = (err: unknown) =>
  err instanceof Error ? err.message : 'Growatt could not be reached.';
export function localAvailable(
  serial: string | undefined,
  target: Target | null,
  sample: Sample | null,
  status: string,
  now: number,
) {
  const age = sample ? now - Date.parse(sample.at) : Infinity;
  return (
    !!serial &&
    target?.serial === serial &&
    status === 'live' &&
    age >= -3000 &&
    age <= 10_000
  );
}

export function useGrowattCloud(
  localTarget: Target | null,
  localSample: Sample | null,
  localStatus: string,
) {
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [devices, setDevices] = useState<CloudDevice[]>([]);
  const [cloud, setCloud] = useState<CloudReading | null>(null);
  const [offlineResponseAt, setOfflineResponseAt] = useState<string | null>(null);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [foreground, setForeground] = useState(
    AppState.currentState === 'active',
  );
  const [now, setNow] = useState(Date.now);
  const [loginLimit, setLoginLimit] = useState(0);
  const [cloudRetryAt, setCloudRetryAt] = useState<number | null>(null);
  const generation = useRef(0);
  const draft = useRef<{ region: Region; token: string } | null>(null);
  const auth = useRef<AbortController | null>(null);
  const accountQueue = useRef(Promise.resolve());
  const throttle = useRef({ key: '', due: 0, failures: 0 });
  const sessionOwner = useMemo(() => ({controller: new AbortController(), session, foreground}), [session, foreground]);
  useEffect(() => {
    if (sessionOwner.controller.signal.aborted) sessionOwner.controller = new AbortController();
    return () => sessionOwner.controller.abort();
  }, [sessionOwner]);
  const withCloudSession = useCallback(async <T>(signal: AbortSignal,
    load: (current: Session, active: AbortSignal) => Promise<T>): Promise<T> => {
    const {controller, session: current, foreground: visible} = sessionOwner;
    if (!current) throw Error('Connect a Growatt account to load cloud data.');
    if (!visible || controller.signal.aborted || signal.aborted) throw Error('Cancelled');
    const requestController = new AbortController();
    const cancel = () => requestController.abort();
    signal.addEventListener('abort', cancel);
    controller.signal.addEventListener('abort', cancel);
    try {
      const result = await load(current, requestController.signal);
      if (requestController.signal.aborted) throw Error('Cancelled');
      return result;
    } catch (error) {
      if (requestController.signal.aborted) throw Error('Cancelled');
      if (error instanceof GrowattRateLimitError && !(error instanceof HistoryCooldown)) {
        const key = current.region + '/' + current.serial;
        if (throttle.current.key === key) throttle.current.due = Math.max(throttle.current.due, error.retryAt);
        setCloudRetryAt(error.retryAt);
        await saveRetryAfter(key, error.retryAt);
      }
      throw error;
    } finally {
      signal.removeEventListener('abort', cancel);
      controller.signal.removeEventListener('abort', cancel);
    }
  }, [sessionOwner]);
  const plantOverviewTotals = useCallback((month: string, includeYear: boolean, signal: AbortSignal, plantDay?: string) =>
    withCloudSession(signal, (current, active) => loadPlantOverviewTotals(current, month, includeYear, active, plantDay)), [withCloudSession]);
  const alarmHistory = useCallback((startDay: string, endDay: string, signal: AbortSignal) =>
    withCloudSession(signal, (current, active) => loadAlarmHistory(current, startDay, endDay, active)), [withCloudSession]);
  const local = localAvailable(
    session?.serial,
    localTarget,
    localSample,
    localStatus,
    now,
  );
  const enqueue = useCallback(<T>(task: () => Promise<T>) => {
    const result = accountQueue.current.then(task);
    accountQueue.current = result.then(
      () => {},
      () => {},
    );
    return result;
  }, []);
  useEffect(() => {
    let active = true;
    const version = generation.current;
    readRetryAfter('login')
      .then(until => {
        if (active) setLoginLimit(previous => Math.max(previous, until));
      })
      .catch(() => {
        if (active)
          setRestoreError('The saved Growatt retry time could not be read.');
      });
    (async () => {
      try {
        const saved = await Keychain.getGenericPassword({ service });
        if (saved && active && version === generation.current) {
          const value = JSON.parse(saved.password);
          if (
            !isRegion(value.region) ||
            typeof value.serial !== 'string' || !/^[A-Za-z0-9]{10}$/.test(value.serial) ||
            !validToken(value.token) ||
            (value.apiVersion !== undefined && value.apiVersion !== 'v1' && value.apiVersion !== 'v4') ||
            (value.family !== undefined &&
              value.family !== 'min' &&
              value.family !== 'max')
          )
            throw Error('Reconnect your Growatt account.');
          setSession(value);
        }
      } catch {
        if (active)
          setRestoreError(
            'Could not unlock the saved account. Unlock the phone or reconnect Growatt.',
          );
      } finally {
        if (active) setReady(true);
      }
    })();
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') setNow(Date.now());
      setForeground(state === 'active');
    });
    return () => {
      active = false;
      auth.current?.abort();
      listener.remove();
    };
  }, []);
  useEffect(() => {
    if (!foreground) return;
    const clock = setInterval(() => setNow(Date.now()), 3000);
    return () => clearInterval(clock);
  }, [foreground]);
  const checkingLocal = useRef(false);
  const liveLocal = useRef(false);
  useEffect(() => {
    checkingLocal.current = !!session && localTarget?.serial === session.serial && localStatus === 'connecting';
    liveLocal.current = local;
  }, [session, localTarget?.serial, localStatus, local]);
  useEffect(() => {
    if (!session || !foreground) return;
    let priorReport: CloudReading | null = null;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const version = generation.current,
      key = session.region + '/' + session.serial;
    if (throttle.current.key !== key)
      throttle.current = { key, due: 0, failures: 0 };
    async function poll(current: Session) {
      const state = throttle.current;
      if (controller.signal.aborted || version !== generation.current) return;
      if (Date.now() >= state.due) {
        const sharedLimit = await readRetryAfter(key).catch(() => 0);
        if (controller.signal.aborted || version !== generation.current) return;
        if (sharedLimit > Date.now()) {
          state.due = sharedLimit;
          setCloudRetryAt(sharedLimit);
        }
      }
      if (Date.now() < state.due) {
        timer = setTimeout(() => poll(current), delayUntil(state.due));
        return;
      }
      state.due = Date.now() + interval;
      try {
        setCloudRetryAt(null);
        const report = await cloudReading(
          current.region,
          current.token,
          current.serial,
          controller.signal,
          current.apiVersion,
          current.family,
          priorReport,
          async (day, active) => {
            if (liveLocal.current) return priorReport?.alarmDay === day ? priorReport.alarms : null;
            return loadDailyAlarms(current, day, active);
          },
        );
        if (controller.signal.aborted || version !== generation.current) return;
        const result = preserveProduction(preservePower(report, priorReport), priorReport);
        priorReport = result;
        state.failures = 0;
        // A delayed response starts a new five-minute cache window at receipt.
        state.due = Math.max(state.due, Date.parse(result.receivedAt) + interval);
        setOfflineResponseAt(null);
        setCloud(result);
        setCloudError(null);
        if (result.alarmRetryAt && result.alarmRetryAt > state.due) {
          state.due = result.alarmRetryAt;
          await saveRetryAfter(key, state.due);
        }
        await enqueue(async () => {
          if (version === generation.current)
            await writeCloudCache(
              current.region,
              current.serial,
              JSON.stringify(result),
            );
        });
      } catch (err) {
        if (controller.signal.aborted || version !== generation.current) return;
        const offline = err instanceof GrowattOfflineError;
        setOfflineResponseAt(offline ? new Date().toISOString() : null);
        state.failures = offline ? 0 : state.failures + 1;
        state.due = Math.max(state.due,
          Date.now() + interval * 2 ** Math.min(2, Math.max(0, state.failures - 1)));
        setCloudError(reason(err));
        if (err instanceof GrowattRateLimitError) {
          state.due = Math.max(state.due, err.retryAt);
          setCloudRetryAt(state.due);
          await saveRetryAfter(key, state.due).catch(() =>
            setCloudError(
              reason(err) + ' The phone could not save this retry time.',
            ),
          );
        }
      }
      if (!controller.signal.aborted)
        timer = setTimeout(
          () => poll(current),
          delayUntil(state.due),
        );
    }
    // Respect the server's cadence across app restarts and local/cloud handovers.
    const cachedReport = readCloudCache(session.region, session.serial)
      .then(saved => saved ? readCachedReport(saved) : null)
      .catch(() => {
        if (!controller.signal.aborted) setCloudError('Saved cloud readings could not be loaded.');
        return null;
      });
    Promise.all([cachedReport, readRetryAfter(key).catch(() => 0)])
      .then(([cached, retryAt]) => {
        if (controller.signal.aborted) return;
        throttle.current.due = Math.max(throttle.current.due, retryAt);
        if (retryAt > Date.now()) {
          setCloudRetryAt(throttle.current.due);
          setCloudError(new GrowattRateLimitError(retryAt).message);
        }
        if (cached?.serial === session.serial && Array.isArray(cached.groups)) {
          const last = Date.parse(cached.receivedAt);
          if (!Number.isFinite(last)) return;
          cached.family ??= session.family;
          priorReport = cached;
          setCloud(old => old?.serial === session.serial && Date.parse(old.receivedAt) >= last ? old : cached);
          if (last <= Date.now()) throttle.current.due = Math.max(throttle.current.due, last + interval);
        }
      })
      .then(() => {
        if (controller.signal.aborted) return;
        // Give the first Wi-Fi handshake a head start. Subsequent attempts
        // must not cancel an in-flight cloud reading or postpone it indefinitely.
        if (checkingLocal.current) {
          timer = setTimeout(() => poll(session), 3000);
          return;
        }
        return poll(session);
      });
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [session, foreground, enqueue]);
  const authenticate = async (region: Region, tokenInput: string) => {
    const token = tokenInput.trim();
    if (!validToken(token))
      throw Error('Enter the API token from your Growatt owner account.');
    if (auth.current) throw Error('The account lookup is already in progress.');
    if (loginLimit > Date.now()) throw new GrowattRateLimitError(loginLimit);
    draft.current = null;
    setDevices([]);
    setRestoreError(null);
    const controller = new AbortController();
    auth.current = controller;
    try {
      const savedLimit = await readRetryAfter('login');
      if (savedLimit > Date.now()) throw new GrowattRateLimitError(savedLimit);
      const results = await accountDevices(region, token, controller.signal);
      if (controller.signal.aborted) return;
      draft.current = { region, token };
      setDevices(results);
    } catch (err) {
      if (!controller.signal.aborted && err instanceof GrowattRateLimitError) {
        setLoginLimit(err.retryAt);
        await saveRetryAfter('login', err.retryAt).catch(() =>
          setRestoreError('This phone could not save the Growatt retry time.'),
        );
      }
      throw err;
    } finally {
      if (auth.current === controller) auth.current = null;
    }
  };
  const select = async (serial: string) => {
    const credentials = draft.current ?? session;
    const selected = devices.find(d => d.serial === serial);
    if (!credentials || !selected)
      throw Error('Choose an inverter from your Growatt account.');
    const next: Session = {
      region: credentials.region,
      token: credentials.token,
      apiVersion: selected.apiVersion,
      family: selected.family,
      serial,
    };
    await enqueue(async () => {
      const saved = await Keychain.setGenericPassword(
        'growatt',
        JSON.stringify(next),
        {
          service,
          accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
        },
      );
      if (!saved)
        throw Error('The secure device storage could not save your account.');
      sessionOwner.controller.abort();
      generation.current++;
      throttle.current = { key: '', due: 0, failures: 0 };
      setCloud(null);
      setOfflineResponseAt(null);
      setCloudError(null);
      setCloudRetryAt(null);
      setSession(next);
      await clearCloudCache();
      setRestoreError(null);
      draft.current = null;
    });
  };
  const signOut = async () => {
    auth.current?.abort();
    await enqueue(async () => {
      await Keychain.resetGenericPassword({ service });
      sessionOwner.controller.abort();
      generation.current++;
      draft.current = null;
      setCloudRetryAt(null);
      setSession(null);
      setDevices([]);
      setCloud(null);
      setOfflineResponseAt(null);
      setCloudError(null);
      setRestoreError(null);
      await clearCloudCache();
    });
  };
  const account = session && { region: session.region, serial: session.serial };
  const source: 'local' | 'cloud' | 'waiting' = local
    ? 'local'
    : session
    ? 'cloud'
    : 'waiting';
  return {
    ready,
    account,
    devices,
    authenticate,
    select,
    signOut,
    plantOverviewTotals,
    alarmHistory,
    cloud: session && cloud?.serial === session.serial ? cloud : null,
    cloudError: cloudRetryAt
      ? 'Growatt Cloud limited requests. Automatic retry after ' + new Date(cloudRetryAt).toLocaleTimeString() + '.'
      : cloudError,
    cloudRetryAt,
    offlineResponseAt,
    source,
    restoreError,
    loginRetryAt: loginLimit > now ? loginLimit : null,
  };
}
