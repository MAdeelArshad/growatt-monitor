import React from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { stringPerformance } from '../model/panelSettings';
import { PanelSettingsEditor } from './PanelSettingsEditor';
import type { DeviceGroup } from '../model/useMonitor';
import { palette, reading, s, useData } from './ui';

type DeviceRow = DeviceGroup['rows'][number];
const inputs = ['pv1', 'pv2'] as const;
const watts = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

const percent = new Intl.NumberFormat(undefined, {style: 'percent', maximumFractionDigits: 1});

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
  headers: ['Input', 'Voltage', 'Current', 'Power', 'Avg. per panel', 'Rated output'],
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
      const {averageW, ratedFraction} = stringPerformance(power?.unit === 'W' ? power.value : null, inputs[i], counts);
      values.push(averageW === null ? '—' : watts.format(averageW) + ' W');
      values.push(ratedFraction === null ? '—' : percent.format(ratedFraction));
    }
    const panels =
      count === null ? '' : count + (count === 1 ? ' panel' : ' panels');
    const spoken = [name, panels, ...values.map((value, index) => headers[index + 1] + ' ' + value)].filter(Boolean).join(', ');
    return { name, values, panels, spoken };
  });
  if (solar) return (
    <View style={s.gap}>
      {table.map(({name, values, panels, spoken}) => (
        <View key={name} accessible accessibilityLabel={spoken} style={d.string}>
          <View style={d.stringHeading}>
            <Text style={d.rowName}>{[name, panels].filter(Boolean).join(' · ')}</Text>
            <Text style={d.rowValue}>{values[2]}</Text>
          </View>
          <View style={d.stringMetrics}>
            {values.map((value, i) => i === 2 ? null : (
              <View key={headers[i + 1]} style={[d.metric, {flexBasis: 60 * Math.max(1, fontScale)}]}>
                <Text style={d.panels}>{headers[i + 1]}</Text>
                <Text style={d.metricValue}>{value}</Text>
              </View>
            ))}
          </View>
        </View>
      ))}
      <PanelSettingsEditor />
      {remaining.size > 0 && <Rows rows={[...remaining.values()]} />}
    </View>
  );
  return (
    <View style={s.gap}>
      <ScrollView horizontal contentContainerStyle={d.tableScroll}>
        <View
          style={[
            d.table,
            { minWidth: 244 * Math.max(1, fontScale) },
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
          {table.map(({ name, values, spoken }) => (
            <View
              key={name}
              style={d.tableRow}
              accessible
              accessibilityLabel={spoken}
            >
              <View style={d.cell}>
                <Text style={d.rowName}>{name}</Text>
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
  string: {borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line, paddingVertical: 5, gap: 6},
  stringHeading: {flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', gap: 5},
  stringMetrics: {flexDirection: 'row', flexWrap: 'wrap', columnGap: 6, rowGap: 3},
  metric: {flexGrow: 1, flexShrink: 1},
  metricValue: {fontWeight: '600', fontSize: 13, fontVariant: ['tabular-nums'], color: palette.ink},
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
