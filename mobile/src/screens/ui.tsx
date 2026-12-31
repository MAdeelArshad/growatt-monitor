import React, { createContext, useContext } from 'react';
import {
  Image,
  Pressable,
  StyleSheet,
  Text,
  View,
  type PressableProps,
} from 'react-native';
import {version} from '../../package.json';
import {displayName} from '../../app.json';
import Svg, { Circle, Path } from 'react-native-svg';
import type { DeviceGroup, MonitorModel } from '../model/useMonitor';
import { observed, powerFreshMs, within } from '../../../web/format';

export const palette = {
  navy: '#172d48',
  ink: '#132941',
  muted: '#55677a',
  line: '#dce4ed',
  page: '#f7f9fc',
  paper: '#ffffff',
  blue: '#2366b2',
  wash: '#eaf3fc',
  gold: '#ffd18a',
  green: '#176650',
  mint: '#e4f4e9',
  rust: '#8b4423',
  amber: '#fff0da',
  danger: '#a62f32',
};

type GlyphName =
  | 'sun'
  | 'wifi'
  | 'overview'
  | 'device'
  | 'events'
  | 'right'
  | 'down'
  | 'close'
  | 'pulse'
  | 'calendar'
  | 'grid'
  | 'temperature'
  | 'check';
const paths: Record<GlyphName, string> = {
  sun: 'M12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.5 1.5m11.2 11.2 1.5 1.5m0-14.2-1.5 1.5M6.4 17.6l-1.5 1.5',
  wifi: 'M2 8.5c5.6-5.1 14.4-5.1 20 0M5.3 12c3.8-3.5 9.6-3.5 13.4 0M8.8 15.5a4.8 4.8 0 0 1 6.4 0M12 19h.01',
  overview: 'M3 3h7v8H3zM14 3h7v4h-7zM14 11h7v10h-7zM3 15h7v6H3z',
  device:
    'M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM9 7h6m-6 4h6m-4 6h2',
  events: 'M4 6v5h5M4.5 10a8 8 0 1 1 .8 7M12 7v5l3 2',
  right: 'm9 5 7 7-7 7',
  down: 'm5 9 7 7 7-7',
  close: 'm6 6 12 12M18 6 6 18',
  calendar: 'M4 5h16v16H4zM4 10h16M8 3v4m8-4v4',
  pulse: 'M2 12h4l3-7 5 14 3-7h5',
  grid: 'm8 2 8 0-4 7h6L8 22l3-10H6z',
  temperature: 'M9 14V5a3 3 0 0 1 6 0v9a5 5 0 1 1-6 0zM12 8v8',
  check: 'm4 12 5 5L20 6',
};
export function Icon({
  name,
  size = 21,
  color = palette.blue,
}: {
  name: GlyphName;
  size?: number;
  color?: string;
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" accessible={false}>
      {name === 'sun' && <Circle cx={12} cy={12} r={4} fill={color} />}
      <Path
        d={paths[name]}
        fill="none"
        stroke={color}
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function AppCredit() {
  return (
    <View style={s.card}>
      <Text accessibilityRole="header" style={s.h2}>About this app</Text>
      <View style={s.between}>
        <Brand />
        <Text style={s.small}>Version {version}</Text>
      </View>
      <View style={s.credit}>
        <Text style={s.h3}>Built by Adeel</Text>
        <Text style={s.small}>© 2026 Adeel. All rights reserved.</Text>
      </View>
    </View>
  );
}

export function Brand() {
  return (
    <View accessible accessibilityLabel={displayName} style={s.brand}>
      <Image accessible={false} source={require('./assets/app-mark.png')} style={s.brandIcon} />
      <Text style={s.brandText}>{displayName}</Text>
    </View>
  );
}
export function Action({
  title,
  onPress,
  secondary = false,
  disabled = false,
  accessibilityLabel,
}: Pick<PressableProps, 'onPress' | 'disabled' | 'accessibilityLabel'> & {
  title: string;
  secondary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        s.action,
        secondary && s.secondary,
        (pressed || disabled) && s.dim,
      ]}
    >
      <Text style={[s.actionText, secondary && s.secondaryText]}>{title}</Text>
    </Pressable>
  );
}
export function Note({
  children,
  error = false,
}: {
  children: React.ReactNode;
  error?: boolean;
}) {
  return (
    <Text
      accessibilityRole={error ? 'alert' : undefined}
      accessibilityLiveRegion="polite"
      style={[s.note, error && s.error]}
    >
      {children}
    </Text>
  );
}

export const MonitorContext = createContext<MonitorModel | null>(null);
export function useData() {
  const model = useContext(MonitorContext);
  if (!model) throw new Error('The monitor context is missing.');
  return model;
}
export const ClockContext = createContext(Date.now());
export function useConnection() {
  const model = useData();
  const now = useContext(ClockContext);
  const live =
    model.status === 'live' && within(model.sample?.at, now, powerFreshMs);
  return { now, live };
}
export function reading(row?: DeviceGroup['rows'][number]) {
  if (row?.value == null) return '—';
  if (
    typeof row.value === 'number' &&
    row.label === 'Lifetime operating time' &&
    row.unit === 's'
  ) {
    const hours = Math.floor(row.value / 3600);
    return (
      Math.floor(hours / 24).toLocaleString() +
      ' d ' +
      (hours % 24) +
      ' h (' +
      row.value.toLocaleString() +
      ' s)'
    );
  }
  const value =
    typeof row.value === 'number'
      ? row.value.toLocaleString(undefined, { maximumFractionDigits: 3 })
      : row.value;
  return value + (row.unit ? ' ' + row.unit : '');
}
export function Stamp({
  at,
  live,
  now,
  lifetime,
}: {
  at: string | null;
  live: boolean;
  now: number;
  lifetime: number;
}) {
  return (
    <Text style={s.small}>
      {at
        ? (live && within(at, now, lifetime) ? 'Measured ' : 'Last recorded ') +
          observed(at, now, true)
        : 'Awaiting a reading'}
    </Text>
  );
}
export function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={s.row} accessible accessibilityLabel={label + ', ' + value}>
      <Text style={s.rowLabel}>{label}</Text>
      <Text style={s.rowValue}>{value}</Text>
    </View>
  );
}
export const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: palette.page },
  container: {
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 28,
    gap: 14,
  },
  card: {
    backgroundColor: palette.paper,
    borderWidth: 1,
    borderColor: palette.line,
    borderRadius: 18,
    padding: 18,
    gap: 12,
  },
  brand: { alignItems: 'center', flexDirection: 'row', gap: 8 },
  brandIcon: { width: 30, height: 30, borderRadius: 7 },
  brandText: {
    fontSize: 17,
    fontWeight: '700',
    letterSpacing: -0.45,
    color: palette.ink,
  },
  title: {
    fontSize: 33,
    fontWeight: '700',
    letterSpacing: -1.2,
    color: palette.ink,
  },
  h2: {
    fontSize: 21,
    fontWeight: '700',
    letterSpacing: -0.5,
    color: palette.ink,
  },
  h3: { fontSize: 16, fontWeight: '700', color: palette.ink },
  body: { fontSize: 16, lineHeight: 23, color: palette.muted },
  small: { fontSize: 13, lineHeight: 19, color: palette.muted },
  credit: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.line, paddingTop: 12, gap: 3 },
  action: {
    backgroundColor: palette.blue,
    minHeight: 48,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionText: {
    fontWeight: '700',
    fontSize: 16,
    textAlign: 'center',
    color: palette.paper,
  },
  secondary: { backgroundColor: palette.wash },
  secondaryText: { color: palette.blue },
  dim: { opacity: 0.6 },
  note: {
    fontSize: 14,
    lineHeight: 20,
    color: palette.ink,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 10,
    backgroundColor: palette.wash,
    overflow: 'hidden',
  },
  error: { color: '#852f25', backgroundColor: '#ffece6' },
  field: {
    borderWidth: 1,
    borderColor: '#8396a5',
    borderRadius: 9,
    fontSize: 17,
    minHeight: 50,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: palette.ink,
    backgroundColor: palette.paper,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    gap: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: palette.line,
    paddingVertical: 10,
  },
  rowLabel: { flex: 1, fontSize: 15, color: palette.muted },
  rowValue: {
    flexShrink: 1,
    maxWidth: '61%',
    textAlign: 'right',
    color: palette.ink,
    fontWeight: '600',
    fontSize: 15,
    fontVariant: ['tabular-nums'],
  },
  between: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    flexWrap: 'wrap',
  },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  grow: { flex: 1 },
  gap: { gap: 8 },
  titleSpace: { gap: 3, paddingBottom: 3 },
  link: { fontSize: 15, fontWeight: '600', color: palette.blue },
  linkTouch: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 2 },
});
