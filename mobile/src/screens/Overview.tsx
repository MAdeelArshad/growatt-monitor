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
  observed,
  operatingState,
  within,
} from '../../../web/format';
import type { Equipment } from './Device';
import { Chart } from './Chart';
import {
  Icon,
  Note,
  palette,
  reading,
  Row,
  s,
  Stamp,
  useConnection,
  useData,
} from './ui';

const equipment = [
  {
    id: 'solar',
    title: 'Solar input',
    image: require('../../../web/public/solar-array.png'),
  },
  {
    id: 'inverter',
    title: 'Inverter AC',
    image: require('./assets/inverter.png'),
  },
  {
    id: 'grid',
    title: 'Grid',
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
function Flow({ open }: { open: (id: Equipment) => void }) {
  const { sample } = useData();
  const { live } = useConnection();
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
  const input = sample?.pvW ?? 0,
    output = sample?.acW ?? 0;
  const values = sample
    ? [
        (input / 1000).toFixed(2) + ' kW',
        (output / 1000).toFixed(2) + ' kW',
        sample.gridHz.toFixed(2) + ' Hz',
      ]
    : ['—', '—', '—'];
  return (
    <View style={o.flow}>
      <View accessible={false} pointerEvents="none" style={o.wires}>
        <FlowLink active={live && input > 0} watts={input} reduced={reduced} />
        <FlowLink
          active={live && output > 0}
          watts={output}
          reduced={reduced}
        />
      </View>
      {equipment.map((item, i) => (
        <Pressable
          key={item.id}
          accessibilityRole="button"
          accessibilityLabel={'View ' + item.title + ' details, ' + values[i]}
          onPress={() => open(item.id)}
          style={({ pressed }) => [o.meter, pressed && s.dim]}
        >
          <Image
            resizeMode="contain"
            accessible={false}
            source={item.image}
            style={o.machine}
          />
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
  const { sample, groups, status } = useData();
  const { now, live, label } = useConnection();
  const inverter = groups.find(group => group.id === 'inverter');
  const sameDay =
    sample?.energyAt &&
    new Date(sample.energyAt).toDateString() === new Date(now).toDateString();
  const yieldToday = sameDay ? sample?.todayKwh : null;
  const pct = sample ? Math.max(0, sample.acW / 100) : null;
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
  return (
    <ScrollView contentContainerStyle={s.container} style={s.page}>
      <View style={s.titleSpace}>
        <Text accessibilityRole="header" style={s.title}>
          Overview
        </Text>
        <Text style={s.body}>
          {sample
            ? 'Last local reading ' + observed(sample.at, now, true)
            : 'Awaiting the first local reading'}
        </Text>
      </View>
      {!live && (
        <Note
          error={status === 'storage_error' || status === 'identity_mismatch'}
        >
          {waiting}
        </Note>
      )}
      <View style={o.overview}>
        <View style={o.output}>
          <View style={s.between}>
            <Text style={o.lightText}>
              {live || !sample ? 'Current output' : 'Last recorded output'}
            </Text>
            <Text style={o.source}>Local logger · {label}</Text>
          </View>
          <Text style={o.power}>
            {sample ? (sample.acW / 1000).toFixed(2) : '—'}{' '}
            <Text style={o.unit}>kW</Text>
          </Text>
          <View style={o.capacity}>
            <View
              style={[
                o.utilization,
                { width: (Math.min(100, pct ?? 0) + '%') as `${number}%` },
              ]}
            />
          </View>
          <Text style={o.lightSmall}>
            {pct === null
              ? '10 kW rated capacity'
              : Math.round(pct) + '% of 10 kW rated capacity'}
          </Text>
        </View>
        <Flow open={open} />
      </View>
      <View style={s.card}>
        <View style={s.inline}>
          <Icon name="sun" />
          <Text style={s.h2}>Energy today</Text>
        </View>
        <Text style={o.energy}>
          {yieldToday == null
            ? '—'
            : yieldToday.toLocaleString(undefined, {
                minimumFractionDigits: 1,
                maximumFractionDigits: 1,
              })}{' '}
          <Text style={o.energyUnit}>kWh</Text>
        </Text>
        {yieldToday == null ? (
          <Text style={s.small}>Awaiting today’s energy reading</Text>
        ) : (
          <Stamp
            at={sample?.energyAt ?? null}
            live={live}
            now={now}
            lifetime={energyFreshMs}
          />
        )}
      </View>
      <View style={s.card}>
        <View style={s.between}>
          <Text style={s.h2}>Faults &amp; warnings</Text>
          <Pressable
            accessibilityRole="button"
            onPress={toEvents}
            style={s.linkTouch}
          >
            <Text style={s.link}>View history</Text>
          </Pressable>
        </View>
        <FaultSummary />
      </View>
      <Chart />
      <View style={s.card}>
        <View style={s.between}>
          <Text style={s.h2}>Inverter status</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="View inverter details"
            onPress={() => open('inverter')}
            style={s.linkTouch}
          >
            <Text style={s.link}>Details</Text>
          </Pressable>
        </View>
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
        <View style={s.inline}>
          <Icon name="temperature" size={17} />
          <Text style={s.h3}>Temperatures</Text>
        </View>
        <Stamp
          at={inverter?.at ?? null}
          live={live}
          now={now}
          lifetime={energyFreshMs}
        />
        <View>
          {['Inverter', 'Power module', 'Boost converter'].map(sensor => (
            <Row
              key={sensor}
              label={sensor}
              value={reading(
                inverter?.rows.find(r => r.label === sensor + ' temperature'),
              )}
            />
          ))}
        </View>
        <View>
          <Row
            label="Derating mode"
            value={reading(
              inverter?.rows.find(r => r.label === 'Derating mode'),
            )}
          />
          <Row
            label="Phase R voltage"
            value={sample ? sample.phaseV.toFixed(1) + ' V' : '—'}
          />
          <Row
            label="Grid frequency"
            value={sample ? sample.gridHz.toFixed(2) + ' Hz' : '—'}
          />
        </View>
      </View>
    </ScrollView>
  );
}
const o = StyleSheet.create({
  overview: {
    borderRadius: 21,
    overflow: 'hidden',
    backgroundColor: palette.paper,
  },
  output: { backgroundColor: palette.navy, padding: 21, gap: 7 },
  lightText: { fontWeight: '600', fontSize: 17, color: 'white' },
  source: { color: palette.gold, fontSize: 13, fontWeight: '600' },
  lightSmall: { fontSize: 13, color: '#d7e5ef' },
  power: {
    fontSize: 52,
    lineHeight: 63,
    letterSpacing: -2.2,
    color: 'white',
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  unit: { fontSize: 23, letterSpacing: 0, color: '#dbe8f0' },
  capacity: {
    height: 4,
    backgroundColor: '#425970',
    borderRadius: 3,
    width: '100%',
    overflow: 'hidden',
  },
  utilization: { height: 4, backgroundColor: palette.gold },
  flow: {
    flexDirection: 'row',
    paddingHorizontal: 6,
    paddingTop: 15,
    paddingBottom: 13,
    backgroundColor: '#f7fafd',
  },
  wires: {
    position: 'absolute',
    left: '19%',
    right: '19%',
    top: 53,
    flexDirection: 'row',
  },
  track: { height: 2, backgroundColor: palette.line, flex: 1 },
  onTrack: { backgroundColor: '#8eb5d0' },
  packet: {
    height: 6,
    width: 6,
    borderRadius: 3,
    backgroundColor: palette.blue,
    marginTop: -2,
  },
  meter: { flex: 1, alignItems: 'center', padding: 3, gap: 3 },
  machine: { height: 65, width: '92%', maxWidth: 140 },
  meterLabel: {
    flexDirection: 'row',
    gap: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 3,
  },
  meterText: {
    fontSize: 13,
    color: palette.blue,
    fontWeight: '600',
    flexShrink: 1,
  },
  meterValue: {
    fontSize: 15,
    fontVariant: ['tabular-nums'],
    fontWeight: '700',
    color: palette.ink,
    textAlign: 'center',
  },
  energy: {
    fontSize: 34,
    fontWeight: '700',
    color: palette.ink,
    letterSpacing: -1,
    fontVariant: ['tabular-nums'],
  },
  energyUnit: { fontSize: 18, color: palette.muted, letterSpacing: 0 },
  normal: {
    backgroundColor: palette.mint,
    color: palette.green,
    fontWeight: '700',
  },
  alert: { color: palette.rust },
});
