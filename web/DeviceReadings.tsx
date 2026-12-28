import React, { useContext } from 'react';
import { averagePanelWatts } from '../server/panel-counts';
import { DeviceDataContext } from './data';
import { PanelCountEditor } from './PanelCountEditor';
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

const watts = new Intl.NumberFormat(undefined,{maximumFractionDigits:1});

export function GroupReadings({group}: {group: DeviceGroup}) {
  const {data,refresh} = useContext(DeviceDataContext);
  if (group.id !== 'solar' && group.id !== 'grid') return <Rows rows={group.rows}/>;
  const solar = group.id === 'solar';
  const names = solar ? ['PV1','PV2'] : ['Phase R','Phase S','Phase T'];
  const metrics = solar ? ['voltage','current','input power'] : ['voltage','current','apparent power'];
  const byLabel = new Map(group.rows.map(row => [row.label, row]));
  const values = names.map(name => metrics.map(metric => byLabel.get(name + ' ' + metric)));
  const counts = data?.panelCounts ?? {pv1:null,pv2:null};
  const used = new Set(values.flat().map(cell => cell?.label));
  const other = group.rows.filter(row => !used.has(row.label));
  return <><table className={'phase-matrix' + (solar ? ' solar-matrix' : '')} aria-label={group.title}><thead><tr>
    <th scope="col">{solar ? 'Input' : 'Phase'}</th><th scope="col">Voltage</th>
    <th scope="col">Current</th><th scope="col">{solar ? 'Power' : 'Apparent power'}</th>
    {solar && <th scope="col">Avg. per panel</th>}
  </tr></thead><tbody>{values.map((row,i) => {
    const count = i === 0 ? counts.pv1 : counts.pv2;
    const average = solar ? averagePanelWatts(row[2]?.value,count) : null;
    return <tr key={names[i]}><th scope="row">{names[i]}
      {solar && count !== null && <small>{count} {count === 1 ? 'panel' : 'panels'}</small>}</th>
      {row.map((cell,j) => <td key={metrics[j]}>{cell ? reading(cell) : '—'}</td>)}
      {solar && <td>{average === null ? '—' : watts.format(average) + ' W'}</td>}
    </tr>;
  })}</tbody></table>{solar && <PanelCountEditor counts={counts} onSaved={refresh}/>}
    {other.length > 0 && <Rows rows={other}/>}</>;
}
