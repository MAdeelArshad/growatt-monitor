import React, { useContext, useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  AppState,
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
  preciseClock,
  within,
} from '../../../web/format';
import type { DeviceGroup } from '../model/useMonitor';
import { ratedAcKw } from '../../../server/nameplate';
import type { useGrowattCloud } from '../cloud/useGrowattCloud';
import type { PlantBestDay } from '../cloud/plantBestDay';
import type { ObservedPeak } from '../model/observedPeak';
import { useObservedPeak } from '../model/useObservedPeak';
import { offsetAt, type PlantClock } from '../model/productionEnergy';
import { usePlantOverviewTotals, type ReadPlantTotals } from './usePlantOverviewTotals';
import { useProductionEnergy } from './useProductionEnergy';
import type { Equipment } from './Device';
import { Chart } from './Chart';
import type { LivePowerSession } from '../livePowerSession';
import type { usePowerArchiveNavigation } from './usePowerArchiveNavigation';
import { SolarArtwork } from './SolarArtwork';
import { inverterEfficiency } from '../model/inverterEfficiency';
import { localTemperatureNames } from './temperatureLabels';
import {
  ClockContext,
  Icon,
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
const diagramAspectRatio = 3.7;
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
  solarFresh?: boolean;
  open: (id: Equipment) => void;
}

function power(watts: number | null) {
  return watts == null ? '—' : (watts / 1000).toFixed(2);
}

function Flow({ open, pvW, acW, gridHz, live, solarFresh = live }: FlowProps) {
  const [reduced, setReduced] = useState(true);
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  useEffect(() => {
    let waitingForInitialSetting = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then(value => {
        if (waitingForInitialSetting) setReduced(value);
      })
      .catch(() => {});
    const motion = AccessibilityInfo.addEventListener('reduceMotionChanged', value => {
      waitingForInitialSetting = false;
      setReduced(value);
    });
    const visibility = AppState.addEventListener('change', state => setForeground(state === 'active'));
    setForeground(AppState.currentState === 'active');
    return () => {
      waitingForInitialSetting = false;
      motion.remove();
      visibility.remove();
    };
  }, []);
  const animate = foreground && !reduced;
  const values = [
    pvW === null ? '—' : power(pvW) + ' kW',
    acW === null ? '—' : power(acW) + ' kW',
    gridHz === null ? '—' : gridHz.toFixed(2) + ' Hz',
  ];
  return (
    <View style={o.flow}>
      <View pointerEvents="none" style={o.landscape}>
        <View style={o.wires}>
          <View style={o.dc}>
            <FlowLink
              active={live && (pvW ?? 0) > 0}
              watts={pvW ?? 0}
              reduced={!animate}
            />
          </View>
          <View style={o.ac}>
            <FlowLink
              active={live && (acW ?? 0) > 0}
              watts={acW ?? 0}
              reduced={!animate}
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
          <View style={[o.figure, { aspectRatio: diagramAspectRatio * item.share }]}>
            {item.id === 'solar'
              ? <SolarArtwork producing={solarFresh && Number.isFinite(pvW) && (pvW ?? 0) > 0} animate={animate} />
              : <Image resizeMode="contain" accessible={false} source={item.image} style={o[item.id]} />}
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

const shortDate = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
const plantDate = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
});
const plantTime = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric', minute: '2-digit', timeZone: 'UTC',
});
const efficiencyFormat = new Intl.NumberFormat(undefined, {style: 'percent', maximumFractionDigits: 1});
type ProductionSource = Pick<ReturnType<typeof useGrowattCloud>, 'account' | 'cloud'>;

export function OverviewHeading({ now }: { now: number }) {
  return (
    <View style={o.headingRow}>
      <Text accessibilityRole="header" style={o.heading}>
        Production overview
      </Text>
      <View style={s.inline}>
        <Icon name="calendar" size={13} color={palette.muted} />
        <Text accessibilityLabel={longDate.format(now)} style={s.small}>
          {shortDate.format(now)}
        </Text>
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

function ProductionRow({
  label, value, source, unit = 'kWh', missing = 'Unavailable', retrievedAt, detail,
}: {
  label: string;
  value: number | null;
  source: 'Inverter' | 'Plant';
  unit?: 'kWh' | 'kW';
  missing?: string;
  retrievedAt?: number;
  detail?: string;
}) {
  const digits = unit === 'kW' ? 2 : 1;
  const amount = value?.toLocaleString(undefined, {minimumFractionDigits: digits, maximumFractionDigits: unit === 'kW' ? 3 : 1});
  const stamp = retrievedAt !== undefined
    ? 'Retrieved ' + shortDate.format(retrievedAt) + ', ' + preciseClock.format(retrievedAt)
    : detail;
  const spoken = [source, label, amount === undefined ? missing : amount + ' ' + unit, stamp]
    .filter(Boolean).join(', ');
  return (
    <View accessible accessibilityLabel={spoken}>
      <View style={o.energyRow}>
        <Text style={o.energyLabel}>{label}</Text>
        {amount === undefined
          ? <Text style={o.energyLabel}>{missing}</Text>
          : <Text style={o.energy}>{amount}<Text style={o.energyUnit}> {unit}</Text></Text>}
      </View>
      {stamp && <Text style={o.energyStamp}>{stamp}</Text>}
    </View>
  );
}

function ObservedPeakRow({peak, clock}: {peak: ObservedPeak | null; clock: PlantClock}) {
  let detail;
  if (peak && clock !== null) {
    const instant = Date.parse(peak.at);
    const time = plantTime.format(instant + offsetAt(instant, clock) * 60_000);
    detail = time + ' plant time · ' + (peak.source === 'cloud' ? 'Growatt Cloud' : 'Local Wi-Fi');
  }
  return <ProductionRow source="Inverter" label="Today's observed peak" unit="kW"
    value={peak ? peak.acW / 1000 : null} detail={detail} missing="No observations yet" />;
}

function BestDayRow({best, missing}: {best?: PlantBestDay; missing: string}) {
  let detail;
  if (best) {
    const date = best.day && plantDate.format(Date.parse(best.day + 'T00:00:00Z'));
    const partial = best.day && best.coveredDays < best.elapsedDays;
    const coverage = best.coveredDays + ' of ' + best.elapsedDays + (best.elapsedDays === 1 ? ' day' : ' days') + ' reported';
    detail = [date, partial && 'Best of available days', coverage].filter(Boolean).join(' · ');
  }
  return <ProductionRow source="Plant" label="Best day this month" value={best?.kwh ?? null}
    detail={detail} missing={missing} />;
}

export function ProductionSummary({
  liveSession,
  archive,
  onChartDrag,
  heading,
  stamp,
  efficiency,
  account,
  cloud,
  readPlantTotals,
  ...flow
}: FlowProps & ProductionSource & {
  liveSession: LivePowerSession;
  archive?: ReturnType<typeof usePowerArchiveNavigation>;
  onChartDrag: (dragging: boolean) => void;
  heading: string;
  stamp: string;
  efficiency: number | null;
  readPlantTotals?: ReadPlantTotals;
}) {
  const monitor = useData();
  const {expanded, toggleSection} = monitor;
  const now = useContext(ClockContext);
  const report = cloud && cloud.serial === account?.serial ? cloud : null;
  const energy = useProductionEnergy(account?.serial, report, now);
  const energyStamp = energy.plantTime ? 'Plant time ' + energy.plantTime
    : energy.at ? 'Measured ' + observed(energy.at, now, true)
    : report ? 'Measurement time unavailable' : 'Awaiting a Growatt Cloud report';
  const peak = useObservedPeak(monitor, account, cloud, energy.clock ?? undefined, now);
  const showYear = !!expanded?.productionYear;
  const plant = usePlantOverviewTotals(energy.plantMonth, showYear, readPlantTotals, energy.plantDay);
  const missingPlant = plant.loading ? 'Loading…' : 'No cloud report';
  const missingBest = energy.plantDay
    ? plant.loading && !plant.bestDay ? 'Loading…' : 'No daily reports yet'
    : 'Waiting for plant time';
  const utilization = flow.acW === null ? null : (Math.max(0, flow.acW) / (ratedAcKw * 1000)) * 100;
  const efficiencyText = efficiency === null ? 'Unavailable' : efficiencyFormat.format(efficiency);
  let capacityLabel = ratedAcKw + ' kW rated capacity';
  if (utilization !== null) {
    const percent = utilization > 0 && utilization < 0.1 ? '<0.1' : Math.round(utilization * 10) / 10;
    capacityLabel = percent + '% of ' + ratedAcKw + ' kW capacity';
  }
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
            <Text style={o.capacityText}>{capacityLabel}</Text>
            {utilization !== null && (
              <View style={o.bar}>
                <View
                  style={[
                    o.utilization,
                    {
                      width: (Math.min(100, utilization) +
                        '%') as `${number}%`,
                    },
                  ]}
                />
              </View>
            )}
          </View>
        </View>
        <View style={o.powerMeta}>
          <Text style={o.stamp}>{stamp}</Text>
          <Text style={o.stamp} accessibilityLabel={'Inverter efficiency, ' + efficiencyText}>
            Inverter efficiency <Text style={o.efficiencyValue}>{efficiencyText}</Text>
          </Text>
        </View>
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
        <View style={s.inline}>
          <View style={o.sunBadge}>
            <Icon name="sun" size={18} color={palette.gold} />
          </View>
          <Text accessibilityRole="header" style={o.energyTitle}>Inverter production · Growatt Cloud</Text>
        </View>
        <View style={o.energyRows}>
          <ProductionRow source="Inverter" label={energy.dailyLabel} value={energy.today} />
          {energy.month !== null && <ProductionRow source="Inverter" label="This month" value={energy.month} />}
          {showYear && energy.year !== null && <ProductionRow source="Inverter" label="This year" value={energy.year} />}
          <ProductionRow source="Inverter" label="Total production" value={energy.total} />
        </View>
        <Text style={o.energyStamp}>{energyStamp}</Text>
        <ObservedPeakRow peak={peak} clock={energy.clock} />
        <View style={o.plantGroup}>
          <Text accessibilityRole="header" style={o.energyTitle}>Plant production · Growatt Cloud</Text>
          <ProductionRow source="Plant" label="This month" value={plant.month?.kwh ?? null}
            retrievedAt={plant.month?.retrievedAt} missing={missingPlant} />
          <BestDayRow best={plant.bestDay} missing={missingBest} />
          {showYear && <ProductionRow source="Plant" label="This year" value={plant.year?.kwh ?? null}
            retrievedAt={plant.year?.retrievedAt} missing={missingPlant} />}
        </View>
        <View style={s.between}>
          <Pressable accessibilityRole="button" accessibilityState={{expanded: showYear}}
            accessibilityLabel={showYear ? 'Hide yearly production' : 'Show yearly production'}
            style={s.linkTouch} onPress={() => toggleSection('productionYear')}>
            <Text style={o.energyLabel}>{showYear ? 'Hide this year' : 'Show this year'}</Text>
          </Pressable>
        </View>
      </View>
      <Chart session={liveSession} now={now} archive={archive} onDragChange={onChartDrag} />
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
  liveSession,
  archive,
  open,
  toEvents,
  account = null,
  cloud = null,
  readPlantTotals,
}: Partial<ProductionSource> & {
  liveSession: LivePowerSession;
  archive?: ReturnType<typeof usePowerArchiveNavigation>;
  open: (id: Equipment) => void;
  toEvents: () => void;
  readPlantTotals?: ReadPlantTotals;
}) {
  const { sample, groups, events } = useData();
  const [chartDragging, setChartDragging] = useState(false);
  const { now, live } = useConnection();
  const meters = {
    pvW: sample?.pvW ?? null,
    acW: sample?.acW ?? null,
    gridHz: sample?.gridHz ?? null,
  };
  const inverter = groups.find(group => group.id === 'inverter');
  const sensors = Array.from(localTemperatureNames, ([rawLabel, label]) => {
    const row = inverter?.rows.find(r => r.label === rawLabel);
    return { label, value: row?.value ?? null, unit: row?.unit };
  });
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
    <ScrollView contentContainerStyle={s.container} style={s.page} scrollEnabled={!chartDragging}>
      <OverviewHeading now={now} />
      <ProductionSummary
        liveSession={liveSession}
        archive={archive}
        onChartDrag={setChartDragging}
        account={account}
        cloud={cloud}
        readPlantTotals={readPlantTotals}
        heading={live || !sample ? 'Current output' : 'Last recorded output'}
        efficiency={live ? inverterEfficiency(meters.acW, meters.pvW) : null}
        stamp={
          sample
            ? 'Last local reading ' + observed(sample.at, now, true)
            : 'Awaiting first local reading'
        }
        {...meters}
        open={open}
        live={live}
      />
      {hasOpenEvents && faultCard}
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
  headingRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 10,
    rowGap: 2,
  },
  heading: { fontSize: 21, fontWeight: '700', color: palette.ink },
  overview: {
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#dae6ef',
    backgroundColor: '#e5f0fb',
    backgroundImage:
      'radial-gradient(ellipse at 86% 20%, #fff5d7 0%, transparent 42%), linear-gradient(110deg, #e7f2ff 0%, #e3effb 53%, #f1f4ee 100%)',
    paddingHorizontal: 16,
    paddingVertical: 11,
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
    fontSize: 40,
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
  powerMeta: {flexDirection: 'row', flexWrap: 'wrap', columnGap: 8, justifyContent: 'space-between'},
  efficiencyValue: {fontWeight: '700', fontVariant: ['tabular-nums'], color: palette.ink},
  flow: {
    width: '100%',
    maxWidth: 410,
    alignSelf: 'center',
    flexDirection: 'row',
    marginTop: 5,
  },
  landscape: { position: 'absolute', top: 0, width: '100%', aspectRatio: diagramAspectRatio },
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
    paddingHorizontal: 18,
    paddingVertical: 12,
    gap: 8,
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
  energyRows: {gap: 2},
  plantGroup: {gap: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#73859a', paddingTop: 10},
  energyRow: {flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', columnGap: 8},
  energyLabel: {fontSize: 14, color: '#f0f5fa'},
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
    fontSize: 23,
    fontWeight: '600',
    color: 'white',
    letterSpacing: -0.5,
    fontVariant: ['tabular-nums'],
  },
  energyUnit: {
    fontSize: 13,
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
