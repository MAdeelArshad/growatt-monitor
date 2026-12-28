import React, { useState } from 'react';
import {
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { averagePanelWatts, isPanelCounts } from '../../../server/panel-counts';
import type { DeviceGroup } from '../model/useMonitor';
import { Action, Note, palette, reading, s, useData } from './ui';

type DeviceRow = DeviceGroup['rows'][number];
const inputs = ['pv1', 'pv2'] as const;
const watts = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

function parseCount(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return null;
  return /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
}

function CountEditor() {
  const { counts, saveCounts } = useData();
  const [editing, setEditing] = useState(false);
  const [values, setValues] = useState({ pv1: '', pv2: '' });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const begin = () => {
    setValues({ pv1: String(counts.pv1 ?? ''), pv2: String(counts.pv2 ?? '') });
    setMessage('');
    setError('');
    setEditing(true);
  };
  async function save() {
    if (busy) return;
    const next = { pv1: parseCount(values.pv1), pv2: parseCount(values.pv2) };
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
  const button =
    counts.pv1 === null && counts.pv2 === null
      ? 'Set panel counts'
      : 'Edit panel counts';
  return (
    <View style={s.gap}>
      {editing ? (
        <>
          <Text style={s.h3}>Panels on each input</Text>
          <View style={d.fields}>
            {inputs.map(key => (
              <View key={key} style={d.field}>
                <Text style={s.small}>{key.toUpperCase()} panels</Text>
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
          </View>
          <Text style={s.small}>Leave an unknown count blank.</Text>
          <View style={d.actions}>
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
          </View>
        </>
      ) : (
        <View style={d.summary}>
          <Text style={[s.small, d.summaryText]}>
            {counts.pv1 !== null && counts.pv2 !== null
              ? 'Average = string power ÷ panel count.'
              : 'Enter panel counts to see average W/panel.'}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={button}
            onPress={begin}
            style={s.linkTouch}
          >
            <Text style={s.link}>{button}</Text>
          </Pressable>
        </View>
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

function Rows({ rows }: { rows: DeviceRow[] }) {
  return (
    <View>
      {rows.map(row => (
        <View
          key={row.label}
          style={d.row}
          accessible
          accessibilityLabel={row.label + ', ' + reading(row)}
        >
          <Text style={d.rowLabel}>{row.label}</Text>
          <Text style={d.rowValue}>{reading(row)}</Text>
        </View>
      ))}
    </View>
  );
}

const pv = {
  headers: ['Input', 'Voltage', 'Current', 'Power', 'Avg. per panel'],
  names: ['PV1', 'PV2'],
  metrics: ['voltage', 'current', 'input power'],
};
const grid = {
  headers: ['Phase', 'Voltage', 'Current', 'Apparent power'],
  names: ['Phase R', 'Phase S', 'Phase T'],
  metrics: ['voltage', 'current', 'apparent power'],
};

function Matrix({ group }: { group: DeviceGroup }) {
  const { counts } = useData();
  const { fontScale } = useWindowDimensions();
  const solar = group.id === 'solar';
  const { headers, names, metrics } = solar ? pv : grid;
  const remaining = new Map(group.rows.map(row => [row.label, row]));
  const table = names.map((name, i) => {
    const cells = metrics.map(metric => {
      const label = name + ' ' + metric;
      const cell = remaining.get(label);
      remaining.delete(label);
      return cell;
    });
    const values = cells.map(cell => reading(cell));
    const count = solar ? counts[inputs[i]] : null;
    if (solar) {
      const power = cells[2];
      const average = averagePanelWatts(
        power?.unit === 'W' ? power.value : null,
        count,
      );
      values.push(average === null ? '—' : watts.format(average) + ' W');
    }
    const panels =
      count === null ? '' : count + (count === 1 ? ' panel' : ' panels');
    return { name, values, panels };
  });
  return (
    <View style={s.gap}>
      <ScrollView horizontal contentContainerStyle={d.tableScroll}>
        <View
          style={[
            d.table,
            { minWidth: (solar ? 283 : 244) * Math.max(1, fontScale) },
          ]}
        >
          <View style={[d.tableRow, d.tableHead]}>
            {headers.map((header, i) => (
              <Text
                key={header}
                style={[d.cell, d.heading, i === 0 && d.first]}
              >
                {header}
              </Text>
            ))}
          </View>
          {table.map(({ name, values, panels }) => (
            <View
              key={name}
              style={d.tableRow}
              accessible
              accessibilityLabel={[
                name,
                panels,
                ...values.map((value, i) => headers[i + 1] + ' ' + value),
              ]
                .filter(Boolean)
                .join(', ')}
            >
              <View style={d.cell}>
                <Text style={d.rowName}>{name}</Text>
                {!!panels && <Text style={d.panels}>{panels}</Text>}
              </View>
              {values.map((value, i) => (
                <Text key={headers[i + 1]} style={[d.cell, d.value]}>
                  {value}
                </Text>
              ))}
            </View>
          ))}
        </View>
      </ScrollView>
      {solar && <CountEditor />}
      {remaining.size > 0 && <Rows rows={[...remaining.values()]} />}
    </View>
  );
}

export function GroupReadings({ group }: { group: DeviceGroup }) {
  if (group.id === 'solar' || group.id === 'grid')
    return <Matrix group={group} />;
  return group.rows.length ? (
    <Rows rows={group.rows} />
  ) : (
    <Text style={s.small}>Awaiting measurements.</Text>
  );
}

const d = StyleSheet.create({
  fields: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  field: { flexGrow: 1, flexBasis: 117, gap: 3 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  summary: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 8,
  },
  summaryText: { flexGrow: 1, flexBasis: 135 },
  tableScroll: { flexGrow: 1 },
  table: { flexGrow: 1 },
  tableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: palette.line,
  },
  tableHead: { backgroundColor: '#f4f7fa' },
  cell: { flex: 1, minWidth: 0, paddingVertical: 7, paddingHorizontal: 3 },
  heading: {
    textAlign: 'right',
    fontSize: 12,
    color: palette.muted,
    fontWeight: '600',
  },
  first: { textAlign: 'left' },
  value: {
    textAlign: 'right',
    color: palette.ink,
    fontVariant: ['tabular-nums'],
    fontSize: 13,
    fontWeight: '600',
  },
  rowName: { color: palette.ink, fontSize: 13, fontWeight: '700' },
  panels: { color: palette.muted, fontSize: 11, marginTop: 1 },
  row: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: palette.line,
    paddingVertical: 6,
  },
  rowLabel: { flex: 1, color: palette.muted, fontSize: 14 },
  rowValue: {
    flexShrink: 1,
    maxWidth: '60%',
    color: palette.ink,
    fontVariant: ['tabular-nums'],
    fontWeight: '600',
    fontSize: 14,
    textAlign: 'right',
  },
});
