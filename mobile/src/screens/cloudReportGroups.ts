import { cloudTemperatures } from './temperatureLabels';
import type { DeviceGroup } from '../model/useMonitor';
import type { CloudReading } from '../cloud/api';

type Row = DeviceGroup['rows'][number];
const energyLabels = ['AC energy today', 'Lifetime AC energy'];

// Cloud responses combine energy and power, and send the operating state separately.
// Present them under the same section IDs as the local report, including cached responses.
export function cloudReportGroups(
  report: CloudReading | null,
  serial?: string,
): DeviceGroup[] {
  if (!serial) return [];
  const identity: DeviceGroup = {
    id: 'identity',
    title: 'Inverter identity',
    at: null,
    source: 'Selected Growatt account inverter',
    rows: [{ label: 'Inverter serial', value: serial }],
  };
  if (!report || report.serial !== serial) return [identity];
  const groups = report.groups.filter(
    group => !['output', 'status', 'thermal'].includes(group.id),
  );
  const output = report.groups.find(group => group.id === 'output');
  const status = report.groups.find(group => group.id === 'status');
  const thermal = cloudTemperatures(report);
  const power =
    output?.rows.filter(row => !energyLabels.includes(row.label)) ?? [];
  const energy =
    output?.rows.filter(row => energyLabels.includes(row.label)) ?? [];
  function addReported(
    rows: Row[],
    label: string,
    value: number | null,
    unit: string,
  ) {
    if (value != null && !rows.some(row => row.label === label))
      rows.push({ label, value, unit });
  }
  addReported(power, 'AC output power', report.acW, 'W');
  addReported(energy, 'AC energy today', report.todayKwh, 'kWh');
  addReported(energy, 'Lifetime AC energy', report.totalKwh, 'kWh');
  if (status) power.push(...status.rows);
  if (power.length)
    groups.push({
      id: 'output',
      title: 'Inverter output',
      at: report.at,
      rows: power,
    });
  if (energy.length)
    groups.push({
      id: 'energy',
      title: 'Generation',
      at: report.at,
      rows: energy,
    });
  if (thermal) {
    groups.push({ ...thermal, id: 'inverter', title: 'Inverter temperatures' });
  }
  groups.push(identity);
  return groups;
}
