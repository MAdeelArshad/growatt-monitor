import type { CloudReading } from '../cloud/api';
import type { DeviceGroup } from '../model/useMonitor';

// Display aliases for the three channels on the owner's MOD 10KTL3-X.
const mosfet = 'MOSFET temperature';
const internalAir = 'Internal air temperature';
const heatsink = 'Heatsink temperature';

export const localTemperatureNames: ReadonlyMap<string, string> = new Map([
  ['Inverter temperature', mosfet], // input register 93
  ['Power module temperature', heatsink], // input register 94
  ['Boost converter temperature', internalAir], // input register 95
]);

export function localReportGroup(group: DeviceGroup): DeviceGroup {
  if (group.id !== 'inverter') return group;
  return {
    ...group,
    rows: group.rows.map(row => {
      const label = localTemperatureNames.get(row.label);
      return label ? { ...row, label } : row;
    }),
  };
}

const maxNames: Record<string, string> = {
  'Ambient sensor 1': mosfet,
  'Inverter temperature': heatsink,
  'Temperature sensor 3': internalAir,
  'Output temperature': 'Output temperature',
  'Ambient sensor 2': 'Ambient temperature 2',
  'Power module temperature': 'Power module temperature',
};
const optionalChannels = new Set(['Output temperature', 'Ambient sensor 2', 'Power module temperature']);
const order = Object.keys(maxNames);

export function cloudTemperatures(report: CloudReading | null) {
  const group = report?.groups.find(item => item.id === 'thermal');
  if (!group) return undefined;
  // Pre-1.0.5 caches omit family. A lone numbered probe is ambiguous.
  const isMax =
    report?.family === 'max' ||
    (!report?.family &&
      group.rows.some(
        row =>
          row.label !== 'Temperature sensor 3' &&
          Object.hasOwn(maxNames, row.label),
      ));
  if (!isMax) return group;
  const rows = group.rows
    .filter(row => row.value !== 0 || !optionalChannels.has(row.label))
    .sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label))
    .map(row => ({...row, label: maxNames[row.label] ?? row.label}));
  return rows.length ? {...group, rows} : undefined;
}
