import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import * as Keychain from 'react-native-keychain';
import { cloudPollInterval as interval, preservePower } from './reportPower';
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
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [foreground, setForeground] = useState(
    AppState.currentState !== 'background',
  );
  const [now, setNow] = useState(Date.now);
  const [loginLimit, setLoginLimit] = useState(0);
  const [cloudRetryAt, setCloudRetryAt] = useState<number | null>(null);
  const generation = useRef(0);
  const draft = useRef<{ region: Region; token: string } | null>(null);
  const auth = useRef<AbortController | null>(null);
  const accountQueue = useRef(Promise.resolve());
  const throttle = useRef({ key: '', due: 0, failures: 0 });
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
            !/^[A-Za-z0-9]{10}$/.test(value.serial) ||
            typeof value.token !== 'string' ||
            (value.family !== undefined &&
              value.family !== 'min' &&
              value.family !== 'max') ||
            !value.token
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
  useEffect(() => {
    let active = true;
    if (session) {
      readCloudCache(session.region, session.serial)
        .then(saved => {
          if (!saved || !active) return;
          const value: CloudReading = JSON.parse(saved);
          if (
            value.serial === session.serial &&
            Array.isArray(value.groups) &&
            Number.isFinite(Date.parse(value.receivedAt))
          ) {
            setCloud(old =>
              old &&
              old.serial === session.serial &&
              Date.parse(old.receivedAt) >= Date.parse(value.receivedAt)
                ? old
                : value,
            );
          }
        })
        .catch(() => {
          if (active)
            setCloudError('Saved cloud readings could not be loaded.');
        });
    }
    return () => {
      active = false;
    };
  }, [session]);
  const checkingLocal = !!session && localTarget?.serial === session.serial && localStatus === 'connecting';
  useEffect(() => {
    if (!session || local || checkingLocal || !foreground) return;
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
      if (Date.now() < state.due) {
        timer = setTimeout(() => poll(current), state.due - Date.now());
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
        );
        if (controller.signal.aborted || version !== generation.current) return;
        const result = preservePower(report, priorReport);
        priorReport = result;
        state.failures = 0;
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
        state.failures++;
        state.due =
          Date.now() + interval * 2 ** Math.min(2, state.failures - 1);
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
          Math.max(0, state.due - Date.now()),
        );
    }
    // Respect the server's cadence across app restarts and local/cloud handovers.
    Promise.all([
      readCloudCache(session.region, session.serial),
      readRetryAfter(key),
    ])
      .then(([saved, retryAt]) => {
        if (controller.signal.aborted) return;
        throttle.current.due = Math.max(throttle.current.due, retryAt);
        if (retryAt > Date.now()) {
          setCloudRetryAt(throttle.current.due);
          setCloudError(new GrowattRateLimitError(retryAt).message);
        }
        if (saved) {
          const cached: CloudReading = JSON.parse(saved);
          if (cached.serial !== session.serial) return;
          priorReport = cached;
          const last = Date.parse(cached.receivedAt);
          if (Number.isFinite(last) && last <= Date.now())
            throttle.current.due = Math.max(
              throttle.current.due,
              last + interval,
            );
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) return poll(session);
      });
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [session, local, checkingLocal, foreground, enqueue]);
  const authenticate = async (region: Region, tokenInput: string) => {
    const token = tokenInput.trim();
    if (!token || /[\s\r\n]/.test(token) || token.length > 2048)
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
      await clearCloudCache();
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
      generation.current++;
      throttle.current = { key: '', due: 0, failures: 0 };
      setCloud(null);
      setCloudError(null);
      setCloudRetryAt(null);
      setSession(next);
      setRestoreError(null);
      draft.current = null;
    });
  };
  const signOut = async () => {
    auth.current?.abort();
    await enqueue(async () => {
      await Keychain.resetGenericPassword({ service });
      generation.current++;
      draft.current = null;
      setCloudRetryAt(null);
      setSession(null);
      setDevices([]);
      setCloud(null);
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
    cloud: session && cloud?.serial === session.serial ? cloud : null,
    cloudError: cloudRetryAt
      ? 'Growatt Cloud limited requests. Automatic retry after ' + new Date(cloudRetryAt).toLocaleTimeString() + '.'
      : cloudError,
    cloudRetryAt,
    source,
    restoreError,
    loginRetryAt: loginLimit > now ? loginLimit : null,
  };
}
