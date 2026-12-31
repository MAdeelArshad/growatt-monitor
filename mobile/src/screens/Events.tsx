import React, { useContext, useEffect, useMemo, useState } from 'react';
import {
  AppState,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { AlarmWindow } from '../cloud/alarmHistory';
import { GrowattRateLimitError, type CloudReading } from '../cloud/api';
import {
  eventTimeline,
  shiftDay,
  type TimelineEntry,
} from '../model/eventTimeline';
import {
  dayAt,
  plantClock,
  reportDay,
  type LocalEnergyGroup,
  type PlantClock,
} from '../model/productionEnergy';
import type { FaultEvent } from '../model/useMonitor';
import { describeCode } from '../../../web/fault-codes';
import { observed } from '../../../web/format';
import { useCloud } from './Cloud';
import { FaultSummary } from './Overview';
import { ClockContext, Note, palette, Row, s, useData } from './ui';

type AlarmReader = (
  start: string,
  end: string,
  signal: AbortSignal,
) => Promise<AlarmWindow>;
const retryMessage = 'Could not refresh cloud alarm history.';
const emptyLocal: FaultEvent[] = [];

function useAlarmWindow(
  read: AlarmReader | undefined,
  start: string | null,
  end: string | null,
) {
  const [window, setWindow] = useState<AlarmWindow | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!read || !start || !end) return;
    const load = read,
      first = start,
      last = end;
    let foreground =
      AppState.currentState !== 'background' &&
      AppState.currentState !== 'inactive';
    let active = true;
    let fetched = false;
    let due: number | undefined;
    let pending: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      const request = new AbortController();
      pending = request;
      setLoading(true);
      try {
        const result = await load(first, last, request.signal);
        if (request.signal.aborted) return;
        setWindow(result);
        due = result.retryAt;
      } catch (error) {
        if (request.signal.aborted) return;
        due =
          error instanceof GrowattRateLimitError ? error.retryAt : undefined;
        setWindow(saved => ({
          days: saved?.days ?? [],
          retryAt: due,
          notice: retryMessage,
        }));
      } finally {
        if (!request.signal.aborted) {
          fetched = true;
          pending = undefined;
          setLoading(false);
          // A stale deadline from a cached result must not spin the fetch loop.
          if (due && due <= Date.now()) due = Date.now() + 60000;
          schedule();
        }
      }
    }
    function schedule() {
      clearTimeout(timer);
      if (!active || !foreground || pending || (fetched && !due)) return;
      if (due && due > Date.now())
        timer = setTimeout(schedule, Math.min(2147483647, due - Date.now()));
      else refresh();
    }
    const listener = AppState.addEventListener('change', state => {
      foreground = state === 'active';
      if (!foreground) {
        pending?.abort();
        pending = undefined;
      }
      schedule();
    });
    schedule();
    return () => {
      active = false;
      pending?.abort();
      clearTimeout(timer);
      listener.remove();
    };
  }, [read, start, end, attempt]);
  return { window, loading, retry: () => setAttempt(n => n + 1) };
}

function EventCard({ item, now }: { item: TimelineEntry; now: number }) {
  const { local, cloud } = item;
  const code = local?.code ?? cloud?.code;
  const subcode = local?.subcode ?? cloud?.subcode;
  const severity = local?.kind ?? cloud?.kind;
  const kind =
    severity === 'fault'
      ? 'Fault'
      : severity === 'warning'
      ? 'Warning'
      : 'Alarm';
  const title =
    kind +
    (code != null ? ' ' + code : '') +
    (subcode != null ? ' / ' + subcode : '');
  return (
    <View style={s.card}>
      <Text style={s.link}>
        {local && cloud
          ? 'Local logger + Growatt Cloud'
          : local
          ? 'Local logger'
          : 'Growatt Cloud'}
      </Text>
      <View style={s.between}>
        <Text accessibilityRole="header" style={s.h3}>
          {title}
        </Text>
        {local && (
          <Text style={[e.badge, !local.endedAt && e.open]}>
            {local.endedAt ? 'Cleared' : 'Observed open'}
          </Text>
        )}
      </View>
      {local && (
        <Text style={s.h3}>{describeCode(local.kind, local.code)}</Text>
      )}
      {cloud && <Text style={s.body}>{cloud.message || 'Reported alarm'}</Text>}
      {local && (
        <View>
          <Row
            label="First observed"
            value={observed(local.startedAt, now, true)}
          />
          <Row
            label="Last confirmed"
            value={observed(local.lastSeenAt, now, true)}
          />
          <Row
            label="First observed clear"
            value={
              local.endedAt
                ? observed(local.endedAt, now, true)
                : 'Awaiting clear'
            }
          />
        </View>
      )}
      {cloud && (
        <View>
          {cloud.started ? (
            <Row label="Cloud start" value={cloud.started} />
          ) : (
            <Row label="Cloud report date" value={item.reportDay!} />
          )}
          {cloud.ended && <Row label="Cloud end" value={cloud.ended} />}
        </View>
      )}
    </View>
  );
}

interface WindowProps {
  serial: string;
  report: CloudReading | null;
  clock: PlantClock;
  paired: boolean;
  start: string | null;
  end: string | null;
  read?: AlarmReader;
  navigation: React.ReactNode;
}
function Timeline({
  serial,
  report,
  clock,
  paired,
  start,
  end,
  read,
  navigation,
}: WindowProps) {
  const local = useData();
  const now = useContext(ClockContext);
  const { window, loading, retry } = useAlarmWindow(read, start, end);
  const days = useMemo(() => {
    const byDay = new Map<string, AlarmWindow['days'][number]>();
    if (report?.alarmDay && report.alarms)
      byDay.set(report.alarmDay, {
        day: report.alarmDay,
        alarms: report.alarms,
      });
    for (const day of window?.days ?? []) byDay.set(day.day, day);
    return [...byDay.values()].filter(
      d => start && end && d.day >= start && d.day <= end,
    );
  }, [report?.alarmDay, report?.alarms, window, start, end]);
  const locals = paired ? local.events : emptyLocal;
  const entries = useMemo(
    () => eventTimeline(locals, days, serial, clock, start, end),
    [locals, days, serial, clock, start, end],
  );
  return (
    <FlatList
      style={s.page}
      contentContainerStyle={s.container}
      data={entries}
      keyExtractor={item => item.id}
      renderItem={({ item }) => <EventCard item={item} now={now} />}
      ListHeaderComponent={
        <View style={s.gap}>
          <Text accessibilityRole="header" style={s.title}>
            Fault history
          </Text>
          {paired && (
            <View style={s.card}>
              <FaultSummary />
              {!!local.since && (
                <Text style={s.small}>
                  {'Local monitoring since ' + observed(local.since, now, true)}
                </Text>
              )}
            </View>
          )}
          {navigation}
          {start && (
            <Text style={s.small}>
              {'Cloud history checked for ' + days.length + ' of 30 days.'}
            </Text>
          )}
          {loading && (
            <Text style={s.small} accessibilityLiveRegion="polite">
              Checking cloud alarm history…
            </Text>
          )}
          {(loading || window?.notice) && days.length > 0 && (
            <Text style={s.small}>Showing saved cloud alarm history.</Text>
          )}
          {window?.notice && (
            <Note error={!window.retryAt}>{window.notice}</Note>
          )}
          {!!window?.retryAt && (
            <Text style={s.small}>
              {'Next cloud check after ' +
                new Date(window.retryAt).toLocaleString() +
                '.'}
            </Text>
          )}
          {!!window?.notice && !window.retryAt && !loading && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Retry cloud history"
              style={s.linkTouch}
              onPress={retry}
            >
              <Text style={s.link}>Retry cloud history</Text>
            </Pressable>
          )}
        </View>
      }
      ListEmptyComponent={
        <Text style={s.body}>
          {days.length === 30
            ? 'No events recorded in this period.'
            : 'No events in the available records.'}
        </Text>
      }
    />
  );
}

function EventBrowser({ serial }: { serial: string }) {
  const { cloud, alarmHistory } = useCloud();
  const { target, groups } = useData();
  const now = useContext(ClockContext);
  const [page, setPage] = useState(0);
  const paired = !!serial && serial === target?.serial;
  const report = serial && cloud?.serial === serial ? cloud : null;
  const group: LocalEnergyGroup | undefined = paired
    ? groups.find(g => g.id === 'energy')
    : undefined;
  const clock = plantClock(report, group?.phoneTimeZone);
  const today = clock !== null ? dayAt(now, clock) : null;
  const anchor =
    today ?? reportDay(report?.plantTime) ?? reportDay(report?.alarmDay);
  const end = anchor ? shiftDay(anchor, -30 * page) : null;
  const start = end ? shiftDay(end, -29) : null;
  const navigation =
    start && end ? (
      <View style={s.gap}>
        <Text style={s.h3}>{start + ' – ' + end}</Text>
        {!today && (
          <Text style={s.small}>
            Periods end at the last reported plant date.
          </Text>
        )}
        <View style={s.between}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Previous 30 days"
            style={s.linkTouch}
            onPress={() => setPage(n => n + 1)}
          >
            <Text style={s.link}>‹ Previous 30 days</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Next 30 days"
            accessibilityState={{ disabled: page === 0 }}
            disabled={page === 0}
            style={[s.linkTouch, page === 0 && s.dim]}
            onPress={() => setPage(n => Math.max(0, n - 1))}
          >
            <Text style={s.link}>Next 30 days ›</Text>
          </Pressable>
        </View>
      </View>
    ) : (
      <Text style={s.small}>
        Waiting for a plant date to check cloud alarm history.
      </Text>
    );
  return (
    <Timeline
      key={end}
      serial={serial}
      report={report}
      clock={clock}
      paired={paired}
      start={start}
      end={end}
      read={alarmHistory}
      navigation={navigation}
    />
  );
}

export function Events() {
  const { account } = useCloud();
  return (
    <EventBrowser
      key={account?.region + '/' + account?.serial}
      serial={account?.serial ?? ''}
    />
  );
}
const e = StyleSheet.create({
  badge: {
    backgroundColor: palette.page,
    color: palette.muted,
    fontSize: 13,
    fontWeight: '600',
    paddingVertical: 5,
    paddingHorizontal: 9,
    borderRadius: 8,
    overflow: 'hidden',
  },
  open: { backgroundColor: palette.amber, color: palette.rust },
});
