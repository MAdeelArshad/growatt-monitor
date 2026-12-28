import React from 'react';
import type { DeviceGroup } from '../server/types';

type DeviceRow = DeviceGroup['rows'][number];

const numeric = new Intl.NumberFormat(undefined, {maximumFractionDigits:3});

export function reading(row: DeviceRow): string {
  if (row.value == null) return '—';
  if (typeof row.value === 'number' && row.label === 'Lifetime operating time' && row.unit === 's') {
    const hours = Math.floor(row.value / 3600);
    return numeric.format(Math.floor(hours / 24)) + ' d ' + hours % 24 + ' h (' + numeric.format(row.value) + ' s)';
  }
  const value = typeof row.value === 'number' ? numeric.format(row.value) : row.value;
  return value + (row.unit ? ' ' + row.unit : '');
}

export function Rows({rows}: {rows: DeviceRow[]}) {
  return <dl className="measurements">{rows.map(row => <div key={row.label}>
    <dt>{row.label}</dt><dd>{reading(row)}</dd>
  </div>)}</dl>;
}

export function GroupReadings({group}: {group: DeviceGroup}) {
  if (group.id !== 'solar' && group.id !== 'grid') return <Rows rows={group.rows}/>;
  const solar = group.id === 'solar';
  const names = solar ? ['PV1','PV2'] : ['Phase R','Phase S','Phase T'];
  const metrics = solar ? ['voltage','current','input power'] : ['voltage','current','apparent power'];
  const byLabel = new Map(group.rows.map(row => [row.label, row]));
  const values = names.map(name => metrics.map(metric => byLabel.get(name + ' ' + metric)));
  if (values.some(row => row.some(cell => !cell))) return <Rows rows={group.rows}/>;
  const used = new Set(values.flat().map(cell => cell?.label));
  const other = group.rows.filter(row => !used.has(row.label));
  return <><table className="phase-matrix" aria-label={group.title}><thead><tr>
    <th scope="col">{solar ? 'Input' : 'Phase'}</th><th scope="col">Voltage</th>
    <th scope="col">Current</th><th scope="col">{solar ? 'Power' : 'Apparent power'}</th>
  </tr></thead><tbody>{values.map((row,i) => <tr key={names[i]}>
    <th scope="row">{names[i]}</th>{row.map(cell => <td key={cell!.label}>{reading(cell!)}</td>)}
  </tr>)}</tbody></table>{other.length > 0 && <Rows rows={other}/>}</>;
}
