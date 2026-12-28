import React, { useState } from 'react';
import {
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { DeviceGroup, PanelCounts } from '../model/useMonitor';
import { averagePanelWatts, isPanelCounts } from '../../../server/panel-counts';
import { energyFreshMs, powerFreshMs } from '../../../web/format';
import {
  Action,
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

export type Equipment = 'solar' | 'inverter' | 'grid';
const order = [
  'solar',
  'grid',
  'output',
  'energy',
  'inverter',
  'protection',
  'diagnostics',
  'codes',
  'identity',
  'equipment',
  'equipment-type',
  'equipment-address',
  'connection',
  'nameplate',
];
const titles: Record<Equipment, string> = {
  solar: 'Solar inputs',
  inverter: 'Inverter',
  grid: 'Three-phase grid',
};
const waiting = (id: Equipment): DeviceGroup => ({
  id,
  title: titles[id],
  rows: [],
  at: null,
});
const groupLife: Record<string, number> = {
  solar: powerFreshMs,
  output: powerFreshMs,
  grid: 45000,
  codes: 32000,
  identity: 7200000,
  equipment: 7200000,
  'equipment-type': 7200000,
  'equipment-address': 7200000,
};
const category: Record<string, string> = {
  solar: 'Production',
  grid: 'Production',
  output: 'Production',
  energy: 'Production',
  inverter: 'Diagnostics',
  protection: 'Diagnostics',
  diagnostics: 'Diagnostics',
  codes: 'Diagnostics',
};
type CountsKey = keyof PanelCounts;

function CountEditor() {
  const { counts, saveCounts } = useData();
  const [editing, setEditing] = useState(false);
  const [values, setValues] = useState({ pv1: '', pv2: '' });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const begin = () => {
    setValues({
      pv1: counts.pv1?.toString() ?? '',
      pv2: counts.pv2?.toString() ?? '',
    });
    setEditing(true);
    setError('');
    setMessage('');
  };
  async function save() {
    const parse = (value: string) =>
      value.trim() === ''
        ? null
        : /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : NaN;
    const next = { pv1: parse(values.pv1), pv2: parse(values.pv2) };
    if (!isPanelCounts(next)) {
      setError(
        'Use a positive whole number for each string, or leave the count blank.',
      );
      return;
    }
    Keyboard.dismiss();
    setBusy(true);
    setError('');
    try {
      await saveCounts(next);
      setEditing(false);
      setMessage('Panel counts saved.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not save panel counts.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={s.gap}>
      {editing ? (
        <>
          <Text style={s.h3}>Panels on each input</Text>
          <Text style={s.small}>Leave a count blank if it is unknown.</Text>
          {(['pv1', 'pv2'] as CountsKey[]).map(key => (
            <View key={key} style={s.gap}>
              <Text style={s.rowLabel}>{key.toUpperCase()} panel count</Text>
              <TextInput
                value={values[key]}
                accessibilityLabel={key.toUpperCase() + ' panel count'}
                keyboardType="number-pad"
                inputMode="numeric"
                editable={!busy}
                returnKeyType="done"
                onChangeText={value =>
                  setValues(previous => ({ ...previous, [key]: value }))
                }
                style={s.field}
              />
            </View>
          ))}
          <Action
            title={busy ? 'Saving…' : 'Save counts'}
            onPress={save}
            disabled={busy}
          />
          <Action
            title="Cancel"
            secondary
            onPress={() => {
              setEditing(false);
              setError('');
            }}
            disabled={busy}
          />
        </>
      ) : (
        <Action
          title={
            counts.pv1 === null && counts.pv2 === null
              ? 'Set panel counts'
              : 'Edit panel counts'
          }
          secondary
          onPress={begin}
        />
      )}
      {!!message && (
        <Text accessibilityLiveRegion="polite" style={s.small}>
          {message}
        </Text>
      )}
      {!!error && <Note error>{error}</Note>}
    </View>
  );
}

export function Rows({ group }: { group: DeviceGroup }) {
  return (
    <View>
      {group.rows.map(row => (
        <Row key={row.label} label={row.label} value={reading(row)} />
      ))}
    </View>
  );
}
function Matrix({ group }: { group: DeviceGroup }) {
  const { counts } = useData();
  const solar = group.id === 'solar';
  const names = solar ? ['PV1', 'PV2'] : ['Phase R', 'Phase S', 'Phase T'];
  const metrics = solar
    ? ['voltage', 'current', 'input power']
    : ['voltage', 'current', 'apparent power'];
  const labels = solar
    ? ['Voltage', 'Current', 'String power']
    : ['Voltage', 'Current', 'Apparent power'];
  const used = new Set(
    names.flatMap(name => metrics.map(metric => name + ' ' + metric)),
  );
  return (
    <View style={s.gap}>
      {names.map((name, i) => {
        const cells = metrics.map(metric =>
          group.rows.find(row => row.label === name + ' ' + metric),
        );
        const count = i === 0 ? counts.pv1 : counts.pv2;
        const average = solar
          ? averagePanelWatts(cells[2]?.value, count)
          : null;
        return (
          <View key={name} style={d.input}>
            <View style={s.between}>
              <Text style={s.h3}>{name}</Text>
              {solar && (
                <Text style={s.small}>
                  {count === null
                    ? 'Panel count unknown'
                    : count + ' ' + (count === 1 ? 'panel' : 'panels')}
                </Text>
              )}
            </View>
            <View style={d.metrics}>
              {cells.map((cell, j) => (
                <View
                  key={metrics[j]}
                  style={d.metric}
                  accessible
                  accessibilityLabel={labels[j] + ', ' + reading(cell)}
                >
                  <Text style={s.small}>{labels[j]}</Text>
                  <Text style={d.figure}>{reading(cell)}</Text>
                </View>
              ))}
            </View>
            {solar && (
              <Row
                label="Average per panel"
                value={
                  average === null
                    ? '—'
                    : average.toLocaleString(undefined, {
                        maximumFractionDigits: 1,
                      }) + ' W'
                }
              />
            )}
          </View>
        );
      })}
      {solar && <CountEditor />}
      <Rows
        group={{
          ...group,
          rows: group.rows.filter(row => !used.has(row.label)),
        }}
      />
    </View>
  );
}
function GroupBody({ group }: { group: DeviceGroup }) {
  const { live, now } = useConnection();
  return (
    <View style={s.gap}>
      {group.source && <Text style={s.small}>{group.source}</Text>}
      {(group.at || group.id in groupLife) && (
        <Stamp
          at={group.at}
          now={now}
          live={live}
          lifetime={groupLife[group.id] ?? energyFreshMs}
        />
      )}
      {group.id === 'solar' || group.id === 'grid' ? (
        <Matrix group={group} />
      ) : group.rows.length ? (
        <Rows group={group} />
      ) : (
        <Text style={s.body}>Awaiting measurements.</Text>
      )}
    </View>
  );
}
export function GroupCard({
  group,
  children,
}: {
  group: DeviceGroup;
  children?: React.ReactNode;
}) {
  const { expanded, toggleSection } = useData();
  const open = expanded[group.id] ?? group.id === 'solar';
  return (
    <View style={d.section}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={(open ? 'Collapse ' : 'Expand ') + group.title}
        accessibilityState={{ expanded: open }}
        onPress={() => toggleSection(group.id)}
        style={d.sectionHead}
      >
        <Text style={[s.h3, s.grow]}>{group.title}</Text>
        <Icon name={open ? 'down' : 'right'} size={17} />
      </Pressable>
      {open && (
        <View style={d.sectionBody}>
          {children ?? <GroupBody group={group} />}
        </View>
      )}
    </View>
  );
}

export function Devices({
  connectionControls,
}: {
  connectionControls: React.ReactNode;
}) {
  const { groups } = useData();
  const [filter, setFilter] = useState('All');
  const sorted = groups.some(g => g.id === 'solar')
    ? [...groups]
    : [waiting('solar'), ...groups];
  const rank = (id: string) =>
    order.indexOf(id) < 0 ? order.length : order.indexOf(id);
  const filtered = sorted
    .filter(g => filter === 'All' || (category[g.id] ?? 'Equipment') === filter)
    .sort((a, b) => rank(a.id) - rank(b.id));
  return (
    <KeyboardAvoidingView
      style={s.page}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <FlatList
        data={filtered}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={s.container}
        keyExtractor={g => g.id}
        renderItem={({ item }) => <GroupCard group={item} />}
        ListHeaderComponent={
          <View style={s.gap}>
            <Text accessibilityRole="header" style={s.title}>
              Device details
            </Text>
            <Text style={s.small}>Measurements from the local logger</Text>
            <View style={d.filters}>
              {['All', 'Production', 'Diagnostics', 'Equipment'].map(label => (
                <Pressable
                  key={label}
                  accessibilityRole="button"
                  accessibilityState={{ selected: filter === label }}
                  style={[d.chip, filter === label && d.selected]}
                  onPress={() => setFilter(label)}
                >
                  <Text style={[s.small, filter === label && d.on]}>
                    {label}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
        }
        ListEmptyComponent={
          <Text style={s.body}>Awaiting measurements in this group.</Text>
        }
        ListFooterComponent={<>{connectionControls}</>}
      />
    </KeyboardAvoidingView>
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
    { id: 'inverter', title: 'Temperature and power limits' },
    { id: 'output', title: 'Operation' },
    { id: 'energy', title: 'Generation' },
    { id: 'equipment', title: 'Ratings and firmware' },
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
export function EquipmentDetails({ equipment }: { equipment: Equipment }) {
  const { groups } = useData();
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
          <Text style={s.body}>
            {equipment === 'grid'
              ? 'Measured at the inverter AC terminals'
              : equipment === 'inverter'
              ? 'Growatt MOD 10KTL3-X'
              : 'Two MPPT inputs'}
          </Text>
        </View>
        {detailSpecs[equipment].map(spec => {
          const original = groups.find(g => g.id === spec.id);
          const group = original ?? {
            id: spec.id,
            title: spec.title,
            at: null,
            rows: [],
          };
          const rows = spec.fields
            ? group.rows.filter(row => spec.fields!.includes(row.label))
            : group.rows;
          return (
            <View key={spec.id} style={s.card}>
              <Text style={s.h2}>{spec.title}</Text>
              <GroupBody group={{ ...group, rows }} />
            </View>
          );
        })}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
const d = StyleSheet.create({
  section: { backgroundColor: palette.paper, borderRadius: 15 },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 58,
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 8,
  },
  sectionBody: { padding: 16, paddingTop: 0 },
  input: {
    backgroundColor: palette.page,
    borderRadius: 11,
    padding: 12,
    gap: 9,
  },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  metric: { flexGrow: 1, flexBasis: 74 },
  figure: {
    fontSize: 16,
    fontWeight: '700',
    color: palette.ink,
    fontVariant: ['tabular-nums'],
  },
  filters: { flexDirection: 'row', gap: 4, flexWrap: 'wrap' },
  chip: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 9,
    borderRadius: 12,
  },
  selected: { backgroundColor: palette.navy },
  on: { color: 'white', fontWeight: '700' },
});
