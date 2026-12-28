import React, { useState } from 'react';
import { Activity, Cable, CircuitBoard, Clock3, Cpu, Gauge, Info, Radio, ShieldCheck, Sun, Thermometer, Zap } from 'lucide-react';
import { useResource } from './data';
import { observed } from './format';
import type { DeviceGroup } from '../server/types';
import './device.css';

type DeviceRow = DeviceGroup['rows'][number];

const filters = ['All', 'Production', 'Diagnostics', 'Equipment'] as const;
type Filter = typeof filters[number];
const categories: Record<string, Exclude<Filter,'All'>> = {
  output:'Production', solar:'Production', grid:'Production', energy:'Production',
  inverter:'Diagnostics', protection:'Diagnostics', diagnostics:'Diagnostics', codes:'Diagnostics',
  connection:'Equipment', identity:'Equipment', equipment:'Equipment', 'equipment-address':'Equipment', 'equipment-type':'Equipment',
};
const icons = {output:Activity,solar:Sun,grid:Zap,energy:Gauge,inverter:Thermometer,protection:ShieldCheck,diagnostics:Activity,
  codes:CircuitBoard,connection:Radio,identity:Info,equipment:Cpu,'equipment-address':CircuitBoard,'equipment-type':Cable};
const order = ['solar','grid','output','energy','inverter','protection','diagnostics','codes','identity','equipment','equipment-type','equipment-address','connection'];
const numeric = new Intl.NumberFormat(undefined, {maximumFractionDigits:3});

function reading(row: DeviceRow): string {
  if (row.value == null) return '—';
  if (typeof row.value === 'number' && row.label === 'Lifetime operating time' && row.unit === 's') {
    const hours = Math.floor(row.value / 3600);
    return numeric.format(Math.floor(hours / 24)) + ' d ' + hours % 24 + ' h (' + numeric.format(row.value) + ' s)';
  }
  const value = typeof row.value === 'number' ? numeric.format(row.value) : row.value;
  return value + (row.unit ? ' ' + row.unit : '');
}

function Rows({rows}: {rows: DeviceRow[]}) {
  return <dl className="measurements">{rows.map(row => <div key={row.label}>
    <dt>{row.label}</dt><dd>{reading(row)}</dd>
  </div>)}</dl>;
}

function GroupReadings({group}: {group: DeviceGroup}) {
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

export function DeviceDetails({now}: {now:number}) {
  const {data,error} = useResource<{groups:DeviceGroup[]}>('/api/device',3000);
  const [filter,setFilter] = useState<Filter>('All');
  const nameplate = (filter === 'All' || filter === 'Equipment') && data?.groups.find(group => group.id === 'nameplate');
  const groups = (data?.groups ?? []).filter(g => g.id !== 'nameplate' && (filter === 'All' || categories[g.id] === filter))
    .sort((a,b) => (order.includes(a.id) ? order.indexOf(a.id) : 100) - (order.includes(b.id) ? order.indexOf(b.id) : 100));
  return <div className="device-view">
    <div className="device-filters" role="group" aria-label="Filter device details">{filters.map(name => <button key={name}
      type="button" aria-pressed={name === filter} onClick={() => setFilter(name)}>{name}</button>)}</div>
    {error && <p className="fetch-note" role="status">Device details could not refresh. Waiting for the local collector.</p>}
    {!data && !error && <p role="status">Loading device details…</p>}
    {data && !groups.length && !nameplate && <p className="fetch-note">Waiting for measurements in this group.</p>}
    <div className="detail-grid">{groups.map(group => {
      const Icon = icons[group.id as keyof typeof icons] ?? Activity;
      return <section className="card detail-card" key={group.id} aria-label={group.title}>
        <div className="detail-heading"><span className="detail-icon"><Icon size={18}/></span><h2>{group.title}</h2></div>
        {group.at && <p className="group-time"><Clock3 size={13}/>Observed {observed(group.at,now,true)}</p>}
        <GroupReadings group={group}/>
      </section>;
    })}</div>
    {nameplate && <details className="card plate-card">
      <summary><span><Cpu size={18}/>{nameplate.title}</span><span className="plate-toggle" aria-hidden="true">⌄</span></summary>
      <p>{nameplate.source}</p><Rows rows={nameplate.rows}/>
    </details>}
  </div>;
}
