import React, { useState } from 'react';
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { DeviceGroup } from '../model/useMonitor';
import {
  energyFreshMs,
  faultFreshMs,
  observed,
  powerFreshMs,
  within,
} from '../../../web/format';
import { GroupReadings } from './DeviceReadings';
import { TemperatureTiles } from './Overview';
import { localReportGroup } from './temperatureLabels';
import { Icon, palette, s, useConnection, useData } from './ui';

export type Equipment = 'solar' | 'inverter' | 'grid';
const filters = ['All', 'Production', 'Diagnostics', 'Equipment'] as const;
type Filter = (typeof filters)[number];
type IconName = React.ComponentProps<typeof Icon>['name'];
// Keeping category, icon and display order together gives every source the same report layout.
const sections: ReadonlyArray<readonly [string, Filter, IconName]> = [
  ['solar', 'Production', 'sun'],
  ['grid', 'Production', 'grid'],
  ['output', 'Production', 'pulse'],
  ['energy', 'Production', 'calendar'],
  ['inverter', 'Diagnostics', 'temperature'],
  ['protection', 'Diagnostics', 'check'],
  ['diagnostics', 'Diagnostics', 'pulse'],
  ['codes', 'Diagnostics', 'device'],
  ['identity', 'Equipment', 'device'],
  ['equipment', 'Equipment', 'device'],
  ['equipment-type', 'Equipment', 'device'],
  ['equipment-address', 'Equipment', 'device'],
  ['connection', 'Equipment', 'wifi'],
  ['nameplate', 'Equipment', 'device'],
];
const layout = new Map(
  sections.map(([id, filter, icon], order) => [id, { filter, icon, order }]),
);
const titles: Record<Equipment, string> = {
  solar: 'Solar inputs',
  inverter: 'Inverter',
  grid: 'Three-phase grid',
};
const groupLife: Record<string, number> = {
  solar: powerFreshMs,
  output: powerFreshMs,
  grid: 45000,
  codes: faultFreshMs,
  identity: 7200000,
  equipment: 7200000,
  'equipment-type': 7200000,
  'equipment-address': 7200000,
};
const emptySolar: DeviceGroup = {
  id: 'solar',
  title: titles.solar,
  at: null,
  rows: [],
};

export interface DeviceReportData {
  groups: DeviceGroup[];
  source: string;
  groupTime: (group: DeviceGroup) => string | null;
  cloud?: boolean;
  notice?: React.ReactNode;
}

function useLocalReport(): DeviceReportData {
  const { groups, target } = useData();
  const { now, live } = useConnection();
  return {
    groups: groups.map(localReportGroup),
    source: target ? 'Local logger · ' + target.serial : 'Local logger',
    groupTime: group => {
      if (!group.at) return null;
      const fresh =
        live && within(group.at, now, groupLife[group.id] ?? energyFreshMs);
      return (
        (fresh ? 'Measured ' : 'Last recorded ') + observed(group.at, now, true)
      );
    },
  };
}

function GroupCard({
  group,
  time,
}: {
  group: DeviceGroup;
  time: string | null;
}) {
  const { expanded, toggleSection } = useData();
  const open = expanded[group.id] ?? group.id === 'solar';
  return (
    <View style={d.section}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={(open ? 'Collapse ' : 'Expand ') + group.title}
        accessibilityHint={time ?? undefined}
        accessibilityState={{ expanded: open }}
        onPress={() => toggleSection(group.id)}
        style={d.sectionHead}
      >
        <View style={d.icon}>
          <Icon name={layout.get(group.id)?.icon ?? 'pulse'} size={17} />
        </View>
        <View style={s.grow}>
          <Text style={s.h3}>{group.title}</Text>
          {!!time && <Text style={d.stamp}>{time}</Text>}
        </View>
        <Icon name={open ? 'down' : 'right'} color={palette.muted} size={16} />
      </Pressable>
      {open && (
        <View style={d.sectionBody}>
          {!!group.source && <Text style={s.small}>{group.source}</Text>}
          <GroupReadings group={group} />
        </View>
      )}
    </View>
  );
}

export function DeviceReport({
  report,
  controls,
  onOpenConnectionHistory,
}: {
  report: DeviceReportData;
  controls: React.ReactNode;
  onOpenConnectionHistory?: () => void;
}) {
  const [filter, setFilter] = useState<Filter>('All');
  const groups = report.groups.some(g => g.id === 'solar')
    ? report.groups
    : [emptySolar, ...report.groups];
  const visible = groups
    .filter(
      g =>
        filter === 'All' ||
        (layout.get(g.id)?.filter ?? 'Equipment') === filter,
    )
    .sort(
      (a, b) =>
        (layout.get(a.id)?.order ?? sections.length) -
        (layout.get(b.id)?.order ?? sections.length),
    );
  return (
    <KeyboardAvoidingView
      style={s.page}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <FlatList
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[s.container, d.report]}
        data={visible}
        keyExtractor={g => g.id}
        renderItem={({ item }) => (
          <GroupCard group={item} time={report.groupTime(item)} />
        )}
        ListHeaderComponent={
          <View style={s.gap}>
            <View style={s.titleSpace}>
              <Text accessibilityRole="header" style={s.title}>
                Device details
              </Text>
              <Text style={s.small}>{report.source}</Text>
            </View>
            {report.notice}
            <View style={d.filters}>
              {filters.map(label => (
                <Pressable
                  key={label}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  accessibilityState={{ selected: filter === label }}
                  onPress={() => setFilter(label)}
                  style={[d.chip, filter === label && d.selected]}
                >
                  <Text style={[d.chipText, filter === label && d.on]}>
                    {label}
                  </Text>
                </Pressable>
              ))}
            </View>
            {(filter === 'Diagnostics' || filter === 'All') && onOpenConnectionHistory && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Connection history"
                onPress={onOpenConnectionHistory}
                style={[d.section, d.sectionHead]}
              >
                <View style={d.icon}>
                  <Icon name="wifi" size={17} />
                </View>
                <View style={s.grow}>
                  <Text style={s.h3}>Connection history</Text>
                  <Text style={d.stamp}>Local logger attempts saved on this phone</Text>
                </View>
                <Icon name="right" color={palette.muted} size={16} />
              </Pressable>
            )}
          </View>
        }
        ListEmptyComponent={
          <Text style={s.body}>
            No {filter.toLowerCase()} readings available from this source.
          </Text>
        }
        ListFooterComponent={<>{controls}</>}
      />
    </KeyboardAvoidingView>
  );
}

export function Devices({
  connectionControls,
  onOpenConnectionHistory,
}: {
  connectionControls: React.ReactNode;
  onOpenConnectionHistory?: () => void;
}) {
  const report = useLocalReport();
  return (
    <DeviceReport
      key={report.source}
      report={report}
      controls={connectionControls}
      onOpenConnectionHistory={onOpenConnectionHistory}
    />
  );
}

const detailSpecs: Record<
  Equipment,
  Array<{ id: string; title: string; fields?: string[] }>
> = {
  solar: [
    { id: 'solar', title: 'PV1 and PV2' },
    {
      id: 'energy',
      title: 'Energy by input',
      fields: [
        'PV1 energy today',
        'PV2 energy today',
        'Lifetime PV1 energy',
        'Lifetime PV2 energy',
      ],
    },
  ],
  inverter: [
    {
      id: 'output',
      title: 'Operation',
      fields: ['Operating state', 'AC output power', 'Total PV input power'],
    },
    {
      id: 'inverter',
      title: 'Power limits',
      fields: ['Maximum output power limit', 'Derating mode'],
    },
    {
      id: 'energy',
      title: 'Generation',
      fields: [
        'AC energy today',
        'Lifetime AC energy',
        'Lifetime operating time',
      ],
    },
    {
      id: 'equipment',
      title: 'Firmware',
      fields: ['Firmware version', 'Control firmware version'],
    },
  ],
  grid: [
    { id: 'grid', title: 'Three-phase readings' },
    {
      id: 'output',
      title: 'Inverter grid connection',
      fields: ['Grid frequency', 'AC output power'],
    },
  ],
};

export function EquipmentReport({
  equipment,
  report,
}: {
  equipment: Equipment;
  report: DeviceReportData;
}) {
  const { groups, cloud, groupTime } = report;
  const inverter = groups.find(group => group.id === 'inverter');
  const temperatures =
    inverter?.rows.filter(row => row.unit === '°C') ?? [];
  return (
    <KeyboardAvoidingView
      style={s.page}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={s.container}
      >
        <View style={s.titleSpace}>
          <Text accessibilityRole="header" style={s.title}>
            {titles[equipment]}
          </Text>
          <Text style={s.small}>{report.source}</Text>
        </View>
        {report.notice}
        {equipment === 'inverter' && (
          <View style={s.card}>
            <TemperatureTiles
              rows={temperatures}
              stamp={
                temperatures.length && inverter
                  ? groupTime(inverter) ?? 'Measurement time unavailable'
                  : 'Awaiting temperature readings'
              }
            />
          </View>
        )}
        {detailSpecs[equipment].map(({ id, title, fields }) => {
          const group = groups.find(g => g.id === id) ?? {
            id,
            title,
            at: null,
            rows: [],
          };
          const rows = fields
            ? group.rows.filter(row => fields.includes(row.label))
            : group.rows;
          // Cloud families expose different fields. Only the primary equipment view needs an empty state.
          const primary = equipment === 'inverter' ? 'output' : equipment;
          if (cloud && !rows.length && id !== primary) return null;
          const time = rows.length ? groupTime(group) : null;
          return (
            <View key={id} style={s.card}>
              <Text style={s.h3}>{title}</Text>
              {!!time && <Text style={d.stamp}>{time}</Text>}
              <GroupReadings group={{ ...group, rows }} />
            </View>
          );
        })}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

export function EquipmentDetails({ equipment }: { equipment: Equipment }) {
  const report = useLocalReport();
  return (
    <EquipmentReport
      key={report.source}
      equipment={equipment}
      report={report}
    />
  );
}

const d = StyleSheet.create({
  report: { gap: 10 },
  section: {
    backgroundColor: palette.paper,
    borderRadius: 13,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.line,
  },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 55,
    paddingHorizontal: 13,
    paddingVertical: 10,
    gap: 8,
  },
  sectionBody: { paddingHorizontal: 13, paddingBottom: 12, gap: 7 },
  icon: {
    width: 27,
    height: 27,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: palette.wash,
    borderRadius: 8,
  },
  stamp: { color: palette.muted, fontSize: 12, marginTop: 2 },
  filters: { flexDirection: 'row', gap: 5, flexWrap: 'wrap' },
  chip: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 12,
    backgroundColor: palette.paper,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: palette.line,
  },
  chipText: { color: palette.muted, fontSize: 13, fontWeight: '600' },
  selected: { backgroundColor: palette.navy, borderColor: palette.navy },
  on: { color: palette.paper },
});
