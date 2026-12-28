import React, { useContext, useState } from 'react';
import { Activity, Cable, CircuitBoard, Clock3, Cpu, Gauge, Info, Radio, ShieldCheck, Sun, Thermometer, Zap } from 'lucide-react';
import { DeviceDataContext } from './data';
import { observed } from './format';
import { GroupReadings, Rows } from './DeviceReadings';
import './device.css';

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
export function DeviceDetails({now}: {now:number}) {
  const {data,error} = useContext(DeviceDataContext);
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
