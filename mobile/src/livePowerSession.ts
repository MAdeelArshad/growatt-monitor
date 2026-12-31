import {useEffect, useMemo, useState} from 'react';
import {AppState, Platform} from 'react-native';
import {powerFreshMs} from '../../web/format';
import type {CloudReading} from './cloud/api';
import {measurementTime} from './cloud/measurementTime';
import {cloudPollInterval} from './cloud/reportPower';
import {measuredPower} from './model/observedPeak';
import type {MonitorState} from './model/controller';

export const LIVE_POWER_WINDOW_MS = 15 * 60_000;
// A normal 15-minute session has about 300 three-second Wi-Fi samples.
const maxPoints = 512;

type Source = 'local' | 'cloud';
interface Reading {
  at: number;
  acW: number;
  source: Source;
}
export interface LivePowerPoint extends Reading {
  breakBefore: boolean;
}
export interface LivePowerSession {
  startedAt: number;
  trimmedBefore?: number;
  points: readonly LivePowerPoint[];
}
type Local = Pick<MonitorState, 'target' | 'status' | 'sample'>;
interface Remote {
  account: {region: string; serial: string} | null;
  cloud: CloudReading | null;
  cloudError: string | null;
  offlineResponseAt?: string | null;
}

function reading(acW: unknown, at: string | null, source: Source): Reading | null {
  const power = measuredPower(acW, at, source, Date.now());
  return power && {at: Date.parse(power.at), acW: power.acW, source};
}

function useForegroundStart() {
  const [start, setStart] = useState(() => AppState.currentState === 'active' ? {at: Date.now()} : null);
  useEffect(() => {
    function change(state: typeof AppState.currentState) {
      // iOS also becomes inactive briefly while showing a permission prompt.
      if (Platform.OS === 'ios' && state === 'inactive') return;
      const at = Date.now();
      setStart(previous => state === 'active' ? previous ?? {at} : null);
    }
    const listener = AppState.addEventListener('change', change);
    change(AppState.currentState);
    return () => listener.remove();
  }, []);
  return start;
}

interface SessionState extends LivePowerSession {
  lastCloudAt: number;
  connected: Source | null;
}

function trim(points: readonly LivePowerPoint[], cutoff: number) {
  if (!points.length || points[0].at >= cutoff) return points;
  const first = points.findIndex(point => point.at >= cutoff);
  return first === -1 ? [] : points.slice(first);
}

// Remember reports observed while Wi-Fi was live as well. Losing the Wi-Fi
// signal must not turn the last cloud response into a new chart reading.
function advance(state: SessionState, local: Reading | null, cloud: Reading | null,
    cloudAvailable: boolean, now: number): SessionState {
  const cutoff = now - LIVE_POWER_WINDOW_MS;
  let points = trim(state.points, cutoff);
  // Readings arrive between display-clock ticks. Let archive navigation reach
  // every point removed from Live, even before the next tick.
  let trimmedBefore = points === state.points ? state.trimmedBefore : cutoff;
  const wifi = local && local.at > state.startedAt && local.at <= now && now - local.at <= powerFreshMs ? local : null;
  const remote = cloudAvailable && cloud && cloud.at > state.startedAt && cloud.at <= now && cloud.at >= cutoff ? cloud : null;
  const current = wifi ?? remote;
  const last = points[points.length - 1];
  const lastCloudAt = Math.max(state.lastCloudAt, cloud?.at ?? -Infinity);
  let connected = state.connected === current?.source ? state.connected : null;
  if (current && (!last || current.at > last.at) && (wifi || current.at > state.lastCloudAt)) {
    // A missed local freshness window or an entire missed cloud upload also
    // breaks the line when no explicit connection failure reached the app.
    const maxGap = wifi ? powerFreshMs : 1.5 * cloudPollInterval;
    const breakBefore = !connected || !last || current.at - last.at > maxGap;
    if (points.length >= maxPoints) {
      trimmedBefore = points[0].at + 1;
      points = points.slice(1);
    }
    points = [...points, {...current, breakBefore}];
    connected = current.source;
  }
  if (points === state.points && connected === state.connected && lastCloudAt === state.lastCloudAt) return state;
  return {...state, points, trimmedBefore, connected, lastCloudAt};
}

export function useLivePowerSession(local: Local, remote: Remote, clock: number): LivePowerSession {
  const region = remote.account?.region, serial = remote.account?.serial;
  const foregroundStart = useForegroundStart();
  const selection = useMemo(() => ({region, serial, start: Date.now()}), [region, serial]);
  const empty = useMemo<SessionState>(() => ({
    startedAt: Math.max(selection.start, foregroundStart?.at ?? 0), points: [], lastCloudAt: -Infinity, connected: null,
  }), [selection, foregroundStart]);

  const {sample, status} = local;
  const loggerSerial = local.target?.serial;
  const wifi = useMemo(() => serial && loggerSerial === serial && status === 'live' && sample
    ? reading(sample.acW, sample.at, 'local') : null, [serial, loggerSerial, status, sample]);
  const report = remote.cloud;
  const cloud = useMemo(() => {
    if (!serial || report?.serial !== serial || report.fromCache) return null;
    // lastPower can have been carried forward from a previous or cached report.
    return reading(report.acW, measurementTime(serial, report.plantTime, report.at), 'cloud');
  }, [serial, report]);
  const offline = Date.parse(remote.offlineResponseAt ?? '');
  const cloudAvailable = !remote.cloudError && !!cloud && !(offline >= cloud.at);

  const [saved, setSaved] = useState({owner: empty, session: empty});
  useEffect(() => {
    if (!foregroundStart || !serial) return;
    // The shared clock ticks while the app is open, including during signal
    // loss. Read arrival time directly since a sample can land between ticks.
    const now = Date.now();
    setSaved(previous => {
      const state = previous.owner === empty ? previous.session : empty;
      const session = advance(state, wifi, cloud, cloudAvailable, now);
      return previous.owner === empty && previous.session === session ? previous : {owner: empty, session};
    });
  }, [empty, foregroundStart, serial, wifi, cloud, cloudAvailable, clock]);
  return saved.owner === empty ? saved.session : empty;
}
