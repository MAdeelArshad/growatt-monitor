import React, { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  energyFreshMs,
  faultFreshMs,
  longDate,
  observed,
  operatingState,
  within,
} from '../../../web/format';
import type { DeviceGroup } from '../model/useMonitor';
import type { Equipment } from './Device';
import { Chart } from './Chart';
import {
  Icon,
  Note,
  palette,
  reading,
  Row,
  s,
  useConnection,
  useData,
} from './ui';

const equipment = [
  {
    id: 'solar',
    title: 'Solar input',
    share: 0.44,
    image: require('../../../web/public/solar-array.png'),
  },
  {
    id: 'inverter',
    title: 'Inverter AC',
    share: 0.263,
    image: require('./assets/inverter.png'),
  },
  {
    id: 'grid',
    title: 'Grid',
    share: 0.297,
    image: require('../../../web/public/grid-tower.png'),
  },
] as const;
function FlowLink({
  active,
  watts,
  reduced,
}: {
  active: boolean;
  watts: number;
  reduced: boolean;
}) {
  const [width, setWidth] = useState(36);
  const phase = useRef(new Animated.Value(0)).current;
  const duration =
    3400 -
    Math.round(
      (Math.sqrt(Math.max(0, Math.min(1, watts / 10000))) * 2200) / 200,
    ) *
      200;
  useEffect(() => {
    if (!active || reduced) return;
    phase.setValue(0);
    const loop = Animated.loop(
      Animated.timing(phase, {
        toValue: 1,
        duration,
        easing: Easing.linear,
        useNativeDriver: true,
        isInteraction: false,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [active, reduced, phase, duration]);
  return (
    <View
      onLayout={e => setWidth(e.nativeEvent.layout.width)}
      style={[o.track, active && o.onTrack]}
    >
      {active && <View style={o.arrow} />}
      {active && !reduced && (
        <Animated.View
          style={[
            o.packet,
            {
              transform: [
                {
                  translateX: phase.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0, Math.max(1, width - 6)],
                  }),
                },
              ],
            },
          ]}
        />
      )}
    </View>
  );
}
interface FlowProps {
  pvW: number | null;
  acW: number | null;
  gridHz: number | null;
  live: boolean;
  open: (id: Equipment) => void;
}

function power(watts: number | null) {
  return watts == null ? '—' : (watts / 1000).toFixed(2);
}

function Flow({ open, pvW, acW, gridHz, live }: FlowProps) {
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then(value => {
        if (mounted) setReduced(value);
      })
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      setReduced,
    );
    return () => {
      mounted = false;
      sub.remove();
    };
  }, []);
  const values = [
    pvW === null ? '—' : power(pvW) + ' kW',
    acW === null ? '—' : power(acW) + ' kW',
    gridHz === null ? '—' : gridHz.toFixed(2) + ' Hz',
  ];
  return (
    <View style={o.flow}>
      <View pointerEvents="none" style={o.landscape}>
        <View style={o.sun}>
          <Icon
            name="sun"
            size={27}
            color={live && (pvW ?? 0) > 0 ? '#da9d30' : '#b3a386'}
          />
        </View>
        <View style={o.wires}>
          <View style={o.dc}>
            <FlowLink
              active={live && (pvW ?? 0) > 0}
              watts={pvW ?? 0}
              reduced={reduced}
            />
          </View>
          <View style={o.ac}>
            <FlowLink
              active={live && (acW ?? 0) > 0}
              watts={acW ?? 0}
              reduced={reduced}
            />
          </View>
        </View>
      </View>
      {equipment.map((item, i) => (
        <Pressable
          key={item.id}
          accessibilityRole="button"
          accessibilityLabel={'View ' + item.title + ' details, ' + values[i]}
          onPress={() => open(item.id)}
          style={({ pressed }) => [
            { flex: item.share },
            o.meter,
            pressed && s.dim,
          ]}
        >
          <View style={[o.figure, { aspectRatio: 3.15 * item.share }]}>
            <Image
              resizeMode="contain"
              accessible={false}
              source={item.image}
              style={o[item.id]}
            />
          </View>
          <View style={o.meterLabel}>
            <Text style={o.meterText}>{item.title}</Text>
            <Icon name="right" size={10} />
          </View>
          <Text style={o.meterValue}>{values[i]}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function ElectricalReadings({
  pvW,
  acW,
  gridHz,
  phaseV,
}: Pick<FlowProps, 'pvW' | 'acW' | 'gridHz'> & { phaseV: number | null }) {
  return (
    <>
      <Row label="AC output" value={acW === null ? '—' : power(acW) + ' kW'} />
      <Row label="PV input" value={pvW === null ? '—' : power(pvW) + ' kW'} />
      <Row
        label="Phase R voltage"
        value={phaseV === null ? '—' : phaseV.toFixed(1) + ' V'}
      />
      <Row
        label="Grid frequency"
        value={gridHz === null ? '—' : gridHz.toFixed(2) + ' Hz'}
      />
    </>
  );
}

export function OverviewHeading({ now }: { now: number }) {
  return (
    <View style={s.titleSpace}>
      <Text accessibilityRole="header" style={s.title}>
        Production overview
      </Text>
      <View style={s.inline}>
        <Icon name="calendar" size={15} color={palette.muted} />
        <Text style={s.small}>{longDate.format(now)}</Text>
      </View>
    </View>
  );
}

export function readingValue(
  group: DeviceGroup | undefined,
  label: string,
  unit: string,
) {
  const row = group?.rows.find(r => r.label === label && r.unit === unit);
  return typeof row?.value === 'number' && Number.isFinite(row.value)
    ? row.value
    : null;
}

export function ProductionSummary({
  heading,
  stamp,
  ratedKw,
  energyTitle,
  energyKwh,
  energyStamp,
  ...flow
}: FlowProps & {
  heading: string;
  stamp: string;
  ratedKw: number | null;
  energyTitle: string;
  energyKwh: number | null;
  energyStamp: string;
}) {
  const capacity = ratedKw !== null && ratedKw > 0 ? ratedKw : null;
  const utilization =
    capacity !== null && flow.acW !== null
      ? Math.max(0, flow.acW / (capacity * 10))
      : null;
  return (
    <>
      <View style={o.overview}>
        <View style={s.inline}>
          <Icon name="pulse" size={18} color={palette.ink} />
          <Text accessibilityRole="header" style={o.outputLabel}>
            {heading}
          </Text>
        </View>
        <View style={o.powerRow}>
          <Text style={o.power}>
            {power(flow.acW)} <Text style={o.unit}>kW</Text>
          </Text>
          <View style={o.capacity}>
            <Text style={o.capacityText}>
              {capacity === null
                ? 'Capacity unavailable'
                : utilization === null
                ? capacity + ' kW rated capacity'
                : Math.round(utilization) + '% of ' + capacity + ' kW capacity'}
            </Text>
            {capacity !== null && (
              <View style={o.bar}>
                <View
                  style={[
                    o.utilization,
                    {
                      width: (Math.min(100, utilization ?? 0) +
                        '%') as `${number}%`,
                    },
                  ]}
                />
              </View>
            )}
          </View>
        </View>
        <Text style={o.stamp}>{stamp}</Text>
        <Flow {...flow} />
      </View>
      <View style={o.yieldCard}>
        <View pointerEvents="none" style={o.rings}>
          {[120, 160, 200, 240].map(size => (
            <View
              key={size}
              style={[
                o.ring,
                { width: size, height: size, borderRadius: size / 2 },
              ]}
            />
          ))}
        </View>
        <View style={o.yieldCopy}>
          <View style={s.inline}>
            <View style={o.sunBadge}>
              <Icon name="sun" size={18} color={palette.gold} />
            </View>
            <Text accessibilityRole="header" style={o.energyTitle}>
              {energyTitle}
            </Text>
          </View>
          <Text style={o.energyStamp}>{energyStamp}</Text>
        </View>
        <Text style={o.energy}>
          {energyKwh == null
            ? '—'
            : energyKwh.toLocaleString(undefined, {
                minimumFractionDigits: 1,
                maximumFractionDigits: 1,
              })}{' '}
          <Text style={o.energyUnit}>kWh</Text>
        </Text>
      </View>
    </>
  );
}

export function TemperatureTiles({
  rows,
  stamp,
}: {
  rows: DeviceGroup['rows'];
  stamp: string;
}) {
  return (
    <View style={s.gap}>
      <View style={s.inline}>
        <Icon name="temperature" size={16} />
        <Text style={s.h3}>Temperatures</Text>
      </View>
      {rows.length > 0 && (
        <View style={o.temperatures}>
          {rows.map(row => (
            <View
              key={row.label}
              accessible
              accessibilityLabel={row.label + ', ' + reading(row)}
              style={o.sensor}
            >
              <Text style={o.sensorLabel}>{row.label}</Text>
              <Text style={o.temperature}>{reading(row)}</Text>
            </View>
          ))}
        </View>
      )}
      <Text style={s.small}>{stamp}</Text>
    </View>
  );
}

export function OverviewCardTitle({
  title,
  action,
  onPress,
}: {
  title: string;
  action: string;
  onPress: () => void;
}) {
  return (
    <View style={s.between}>
      <Text accessibilityRole="header" style={s.h2}>
        {title}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title + ', ' + action}
        onPress={onPress}
        style={s.linkTouch}
      >
        <Text style={s.link}>{action} ›</Text>
      </Pressable>
    </View>
  );
}

function measurementStamp(at: string, now: number, live: boolean) {
  return (
    (live && within(at, now, energyFreshMs) ? 'Measured ' : 'Last recorded ') +
    observed(at, now, true)
  );
}

export function FaultSummary() {
  const { events, faultAt } = useData();
  const { now, live } = useConnection();
  const open = events.filter(e => !e.endedAt);
  const recent = live && within(faultAt, now, faultFreshMs);
  const label = open.length
    ? open.length +
      ' ' +
      (recent ? 'open' : 'last observed open') +
      ' ' +
      (open.length === 1 ? 'event' : 'events')
    : !faultAt
    ? 'Awaiting a fault check'
    : recent
    ? 'No active faults or warnings'
    : 'No active events at last check';
  return (
    <View style={s.gap}>
      <Text style={[s.h3, open.length > 0 && o.alert]}>{label}</Text>
      {faultAt && (
        <Text style={s.small}>Last checked {observed(faultAt, now, true)}</Text>
      )}
    </View>
  );
}

export function Overview({
  open,
  toEvents,
}: {
  open: (id: Equipment) => void;
  toEvents: () => void;
}) {
  const { sample, groups, status, events } = useData();
  const { now, live } = useConnection();
  const meters = {
    pvW: sample?.pvW ?? null,
    acW: sample?.acW ?? null,
    gridHz: sample?.gridHz ?? null,
  };
  const inverter = groups.find(group => group.id === 'inverter');
  const sameDay =
    sample?.energyAt &&
    new Date(sample.energyAt).toDateString() === new Date(now).toDateString();
  const yieldToday = sameDay ? sample?.todayKwh : null;
  const ratedKw = readingValue(
    groups.find(group => group.id === 'nameplate'),
    'Rated AC output',
    'kW',
  );
  const sensors = ['Inverter', 'Power module', 'Boost converter'].map(label => {
    const row = inverter?.rows.find(r => r.label === label + ' temperature');
    return { label, value: row?.value ?? null, unit: row?.unit };
  });
  const waiting =
    status === 'identity_mismatch'
      ? 'The logger reported a different inverter serial. Check the logger address in Device.'
      : status === 'storage_error'
      ? 'Local storage is unavailable. Saved readings may be incomplete.'
      : status === 'paused'
      ? 'Local collection is paused.'
      : status === 'connecting'
      ? 'Connecting to the local logger…'
      : 'Waiting for the local logger on Wi-Fi.';
  const hasOpenEvents = events.some(event => !event.endedAt);
  const faultCard = (
    <View style={s.card}>
      <OverviewCardTitle
        title="Faults & warnings"
        action="View history"
        onPress={toEvents}
      />
      <FaultSummary />
    </View>
  );
  return (
    <ScrollView contentContainerStyle={s.container} style={s.page}>
      <OverviewHeading now={now} />
      {!live && (
        <Note
          error={status === 'storage_error' || status === 'identity_mismatch'}
        >
          {waiting}
        </Note>
      )}
      <ProductionSummary
        heading={live || !sample ? 'Current output' : 'Last recorded output'}
        stamp={
          sample
            ? 'Last local reading ' + observed(sample.at, now, true)
            : 'Awaiting first local reading'
        }
        ratedKw={ratedKw}
        energyTitle="Energy today"
        energyKwh={yieldToday ?? null}
        energyStamp={
          yieldToday != null && sample?.energyAt
            ? measurementStamp(sample.energyAt, now, live)
            : 'Awaiting today’s energy reading'
        }
        {...meters}
        open={open}
        live={live}
      />
      {hasOpenEvents && faultCard}
      <Chart />
      <View style={s.card}>
        <OverviewCardTitle
          title="Inverter status"
          action="Details"
          onPress={() => open('inverter')}
        />
        <Text
          style={[
            s.note,
            live && sample?.state === 1 && o.normal,
            live && sample?.state === 3 && s.error,
          ]}
        >
          {sample
            ? (live ? '' : 'Last state · ') + operatingState(sample.state)
            : 'Awaiting operating state'}
        </Text>
        <TemperatureTiles
          rows={sensors}
          stamp={
            inverter?.at
              ? measurementStamp(inverter.at, now, live)
              : 'Awaiting temperature readings'
          }
        />
        <View>
          <Row
            label="Derating mode"
            value={reading(
              inverter?.rows.find(r => r.label === 'Derating mode'),
            )}
          />
          <ElectricalReadings {...meters} phaseV={sample?.phaseV ?? null} />
        </View>
      </View>
      {!hasOpenEvents && faultCard}
    </ScrollView>
  );
}
const o = StyleSheet.create({
  overview: {
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#dae6ef',
    backgroundColor: '#e5f0fb',
    backgroundImage:
      'radial-gradient(ellipse at 86% 20%, #fff5d7 0%, transparent 42%), linear-gradient(110deg, #e7f2ff 0%, #e3effb 53%, #f1f4ee 100%)',
    paddingHorizontal: 16,
    paddingVertical: 14,
    overflow: 'hidden',
  },
  outputLabel: { fontSize: 16, fontWeight: '600', color: palette.ink },
  powerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 5,
  },
  power: {
    fontSize: 48,
    letterSpacing: -2.8,
    color: '#152d4e',
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  unit: { fontSize: 21, letterSpacing: -0.8, fontWeight: '500' },
  capacity: { flexGrow: 1, flexBasis: 116, maxWidth: 190, gap: 5 },
  capacityText: { fontSize: 12, fontWeight: '500', color: '#3c5470' },
  bar: {
    height: 4,
    borderRadius: 4,
    overflow: 'hidden',
    backgroundColor: '#c6d7e5',
  },
  utilization: { height: 4, borderRadius: 4, backgroundColor: '#286da6' },
  stamp: { fontSize: 11, color: '#465f78', marginTop: 3 },
  flow: {
    width: '100%',
    maxWidth: 410,
    alignSelf: 'center',
    flexDirection: 'row',
    marginTop: 5,
  },
  landscape: { position: 'absolute', top: 0, width: '100%', aspectRatio: 3.15 },
  sun: { position: 'absolute', left: '7%', top: 2 },
  wires: {
    position: 'absolute',
    left: '38%',
    right: '15%',
    top: '75%',
    flexDirection: 'row',
  },
  dc: { flex: 19 },
  ac: { flex: 28 },
  track: { height: 3, borderRadius: 3, backgroundColor: '#b8c8d2' },
  onTrack: { backgroundColor: '#88b9c0' },
  arrow: {
    position: 'absolute',
    left: '65%',
    top: -2,
    width: 7,
    height: 7,
    borderRightWidth: 2,
    borderTopWidth: 2,
    borderColor: '#277a8c',
    transform: [{ rotate: '45deg' }],
  },
  packet: {
    height: 6,
    width: 6,
    borderRadius: 3,
    backgroundColor: '#1d95a5',
    marginTop: -1.5,
  },
  meter: { alignItems: 'center', minHeight: 44 },
  figure: { width: '100%' },
  solar: {
    position: 'absolute',
    left: 0,
    bottom: '5%',
    width: '100%',
    height: '71%',
  },
  inverter: {
    position: 'absolute',
    alignSelf: 'center',
    bottom: '12%',
    width: '50%',
    height: '47%',
  },
  grid: {
    position: 'absolute',
    right: '10%',
    bottom: '4%',
    width: '77%',
    height: '90%',
  },
  meterLabel: {
    flexDirection: 'row',
    gap: 1,
    paddingHorizontal: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 3,
  },
  meterText: {
    fontSize: 12,
    color: '#315b7b',
    fontWeight: '600',
    flexShrink: 1,
    textAlign: 'center',
  },
  meterValue: {
    fontSize: 15,
    fontVariant: ['tabular-nums'],
    fontWeight: '700',
    color: palette.ink,
    textAlign: 'center',
  },
  yieldCard: {
    borderRadius: 18,
    overflow: 'hidden',
    minHeight: 83,
    paddingHorizontal: 18,
    paddingVertical: 12,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    alignItems: 'center',
    backgroundColor: '#192f4b',
  },
  rings: {
    position: 'absolute',
    width: 240,
    height: 240,
    top: -145,
    right: -117,
    justifyContent: 'center',
    alignItems: 'center',
  },
  ring: { position: 'absolute', borderWidth: 1, borderColor: '#ffffff17' },
  yieldCopy: { flexGrow: 1, flexBasis: 145, gap: 3 },
  sunBadge: {
    width: 27,
    height: 27,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#ffda8221',
  },
  energyTitle: {
    color: 'white',
    fontWeight: '600',
    fontSize: 15,
    flexShrink: 1,
  },
  energy: {
    fontSize: 32,
    fontWeight: '600',
    color: 'white',
    letterSpacing: -1.3,
    fontVariant: ['tabular-nums'],
  },
  energyUnit: {
    fontSize: 16,
    fontWeight: '500',
    letterSpacing: -0.3,
    color: '#d1deeb',
  },
  energyStamp: { fontSize: 11, color: '#ccdae8' },
  temperatures: { flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
  sensor: {
    minWidth: 75,
    flexBasis: '30%',
    flexGrow: 1,
    justifyContent: 'space-between',
    gap: 5,
    padding: 8,
    borderRadius: 10,
    backgroundColor: '#edf4fa',
  },
  sensorLabel: { fontSize: 12, color: palette.muted },
  temperature: {
    color: palette.ink,
    fontSize: 20,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  normal: {
    backgroundColor: palette.mint,
    color: palette.green,
    fontWeight: '700',
  },
  alert: { color: palette.rust },
});
