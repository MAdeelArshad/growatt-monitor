import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FlatList, Platform, Pressable, Share, StyleSheet, Text, View } from 'react-native';
import { version } from '../../package.json';
import type { ConnectionEntry } from '../model/connectionJournal';
import { Action, Icon, Note, palette, Row, s, useData } from './ui';

const stages = new Map(Object.entries({
  wifi: 'Wi-Fi check',
  permission: 'Local network permission',
  connect: 'TCP connection',
  identity: 'Inverter identity check',
  power: 'Power reading',
} satisfies Record<ConnectionEntry['stage'], string>));

const reasons = new Map(Object.entries({
  no_wifi: 'No Wi-Fi connection',
  wifi_unavailable: 'Wi-Fi network details unavailable',
  wifi_changed: 'Wi-Fi network changed',
  wrong_subnet: 'Address outside the current Wi-Fi subnet',
  permission_denied: 'Local network permission denied',
  timeout: 'Timed out',
  refused: 'Connection refused',
  no_route: 'No route to the logger',
  closed: 'Connection closed',
  protocol: 'Unexpected or rejected logger response',
  different_serial: 'A different inverter answered',
  unknown: 'Reason unavailable',
} satisfies Record<ConnectionEntry['reason'], string>));

const localDate = new Intl.DateTimeFormat(undefined, {
  year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
});
const saveWarning = 'Some connection history could not be saved on this phone.';

function timestamp(value: string | null, utc: boolean) {
  const epoch = value ? Date.parse(value) : NaN;
  if (!Number.isFinite(epoch)) return 'Unavailable';
  return utc ? new Date(epoch).toISOString() : localDate.format(epoch);
}

function duration(ms: number) {
  if (!Number.isFinite(ms) || ms < 0) return 'Unavailable';
  return ms < 1000 ? ms + ' ms' : ms / 1000 + ' s';
}

function loggerAddress(host: string) {
  // Share only the expected IPv4 address, even if an older or damaged row contains other text.
  const parts = host.split('.');
  return parts.length === 4 && parts.every(part => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)
    ? host : 'Unknown';
}

function attempts(count: number) {
  return Number.isSafeInteger(count) && count > 0
    ? count + (count === 1 ? ' attempt' : ' attempts')
    : 'Attempt count unavailable';
}

function fields(entry: ConnectionEntry, utc: boolean): [string, string][] {
  return [
    ['Logger address', loggerAddress(entry.host)],
    ['Logger port', '502'],
    ['Stage', stages.get(entry.stage) ?? 'Unknown stage'],
    ['Observed result', reasons.get(entry.reason) ?? 'Reason unavailable'],
    ['Failed attempts', attempts(entry.attempts)],
    ['First failure', timestamp(entry.startedAt, utc)],
    ['Latest failure', timestamp(entry.lastFailedAt, utc)],
    ['Last attempt duration', duration(entry.elapsedMs)],
    ['Retry delay after latest failure', duration(entry.retryInMs)],
    ['Last good local reading', timestamp(entry.lastGoodAt, utc)],
    ['Last known cloud measurement', timestamp(entry.cloudReportAt, utc)],
    ['Local readings resumed', entry.recoveredAt ? timestamp(entry.recoveredAt, utc) : 'No recovery recorded'],
  ];
}

function HistoryEntry({entry, expanded, onPress}: {
  entry: ConnectionEntry; expanded: boolean; onPress: () => void;
}) {
  const title = stages.get(entry.stage) ?? 'Unknown stage';
  const result = reasons.get(entry.reason) ?? 'Reason unavailable';
  const time = timestamp(entry.lastFailedAt, false);
  const status = entry.recoveredAt ? 'Recovered' : 'No recovery recorded';
  const summary = attempts(entry.attempts) + ' · ' + status;
  return (
    <View style={h.entry}>
      <Pressable accessibilityRole="button" accessibilityState={{expanded}}
        accessibilityLabel={[title, result, time, summary].join(', ')}
        style={h.entryHead} onPress={onPress}>
        <View style={s.grow}>
          <Text style={s.small}>{time}</Text>
          <Text style={s.h3}>{title + ' · ' + result}</Text>
          <Text style={s.small}>{summary}</Text>
        </View>
        <Icon name={expanded ? 'down' : 'right'} size={18} color={palette.muted} />
      </Pressable>
      {expanded && <View style={h.details}>
        {fields(entry, false).map(([label, value]) => <Row key={label} label={label} value={value} />)}
      </View>}
    </View>
  );
}

function HistoryList({onBack}: {onBack: () => void}) {
  const {connectionHistory, diagnosticsRevision, diagnosticsError} = useData();
  const [entries, setEntries] = useState<ConnectionEntry[] | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [readError, setReadError] = useState(false);
  const [shareError, setShareError] = useState(false);
  const [retry, setRetry] = useState(0);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const latest = await connectionHistory();
        if (active) {
          setEntries(latest);
          setReadError(false);
        }
      } catch {
        if (active) {
          setEntries(null);
          setReadError(true);
        }
      }
    }
    load();
    return () => { active = false; };
  }, [connectionHistory, diagnosticsRevision, retry]);

  async function share() {
    if (!mounted.current || !entries?.length) return;
    setShareError(false);
    const records = entries.map(entry => fields(entry, true)
      .map(([label, value]) => label + ': ' + value).join('\n'));
    const title = 'Local logger connection history';
    const os = Platform.OS === 'android' ? 'Android API ' + Platform.Version : 'iOS ' + Platform.Version;
    const header = [title + ' (UTC)', 'App version: ' + version, 'Operating system: ' + os].join('\n');
    const message = [header, ...(diagnosticsError ? [saveWarning] : []), ...records].join('\n\n');
    try {
      await Share.share({title, message});
    } catch {
      if (mounted.current) setShareError(true);
    }
  }

  return (
    <View style={s.page}>
      <Pressable accessibilityRole="button" accessibilityLabel="Back to Device" onPress={onBack} style={h.back}>
        <Text style={s.link}>‹ Back to Device</Text>
      </Pressable>
      <FlatList data={entries ?? []} keyExtractor={entry => String(entry.id)}
        contentContainerStyle={s.container}
        renderItem={({item}) => <HistoryEntry entry={item} expanded={item.id === expanded}
          onPress={() => setExpanded(item.id === expanded ? null : item.id)} />}
        ListHeaderComponent={<View style={s.gap}>
          <Text accessibilityRole="header" style={s.title}>Connection history</Text>
          <Text style={s.body}>This phone keeps up to 100 entries for this inverter. Each shows where a local connection attempt stopped. Times are local.</Text>
          {diagnosticsError && <Note error>{saveWarning}</Note>}
          {!!entries?.length && <Action title="Share report" accessibilityLabel="Share report" secondary onPress={share} />}
          {shareError && <Note error>Could not open the share sheet. Try again.</Note>}
        </View>}
        ListEmptyComponent={readError ? <View style={s.gap}>
          <Note error>Could not read connection history from this phone.</Note>
          <Action title="Try again" accessibilityLabel="Try again" secondary onPress={() => setRetry(n => n + 1)} />
        </View> : <Text style={s.body} accessibilityLiveRegion="polite">
          {entries === null ? 'Loading connection history…' : 'No local connection failures recorded on this phone.'}
        </Text>}
      />
    </View>
  );
}

export function ConnectionHistory({onBack}: {onBack: () => void}) {
  const {diagnosticsSerial} = useData();
  return <HistoryList key={diagnosticsSerial} onBack={onBack} />;
}

const h = StyleSheet.create({
  back: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 18, backgroundColor: palette.paper },
  entry: { backgroundColor: palette.paper, borderWidth: 1, borderColor: palette.line, borderRadius: 13 },
  entryHead: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14 },
  details: { paddingHorizontal: 14, paddingBottom: 4 },
});
