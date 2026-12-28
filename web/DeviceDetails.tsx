import React, { useContext, useState } from 'react';
import { Activity, Cable, ChevronDown, CircuitBoard, Clock3, Cpu, Gauge, Info, Radio, ShieldCheck, Sun, Thermometer, Zap } from 'lucide-react';
import { DeviceDataContext } from './data';
import { observed } from './format';
import { useReportSections } from './useReportSections';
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
  const sections = useReportSections();
  const nameplate = (filter === 'All' || filter === 'Equipment') && data?.groups.find(group => group.id === 'nameplate');
  const available = data?.groups ?? [];
  const reported = data && !available.some(group => group.id === 'solar')
    ? [...available, {id:'solar',title:'Solar inputs',at:null,rows:[]}] : available;
  const groups = reported.filter(g => g.id !== 'nameplate' && (filter === 'All' || categories[g.id] === filter))
    .sort((a,b) => (order.includes(a.id) ? order.indexOf(a.id) : 100) - (order.includes(b.id) ? order.indexOf(b.id) : 100));
  return <div className="device-view">
    <div className="device-filters" role="group" aria-label="Filter device details">{filters.map(name => <button key={name}
      type="button" aria-pressed={name === filter} onClick={() => setFilter(name)}>{name}</button>)}</div>
    {error && <p className="fetch-note" role="status">Device details could not refresh. Waiting for the local collector.</p>}
    {!data && !error && <p role="status">Loading device details…</p>}
    {data && !groups.length && !nameplate && <p className="fetch-note">Waiting for measurements in this group.</p>}
    <div className="detail-grid">{groups.map(group => {
      const Icon = icons[group.id as keyof typeof icons] ?? Activity;
      const open = !sections.mobile || sections.expanded(group.id);
      const bodyId = 'report-readings-' + group.id;
      return <section className="card detail-card" key={group.id} aria-label={group.title}>
        <header className="report-group-header">
          <div className="detail-heading"><span className="detail-icon"><Icon size={18} aria-hidden="true"/></span><h2>{group.title}</h2></div>
          {group.at && <p className="group-time"><Clock3 size={13}/>Observed <time dateTime={group.at}>{observed(group.at,now,true)}</time></p>}
          {sections.mobile && <button className="report-toggle" type="button" aria-expanded={open} aria-controls={bodyId}
            aria-label={(open ? 'Collapse ' : 'Expand ') + group.title} onClick={() => sections.toggle(group.id)}>
            <ChevronDown size={20} aria-hidden="true"/></button>}
        </header>
        <div id={bodyId} hidden={!open}><GroupReadings group={group}/></div>
      </section>;
    })}</div>
    {nameplate && <details key={sections.mobile ? 'mobile-plate' : 'desktop-plate'} className="card plate-card"
      open={sections.mobile ? sections.expanded('nameplate') : undefined}>
      <summary onClick={event => {
        if (sections.mobile) { event.preventDefault(); sections.toggle('nameplate'); }
      }}><span><Cpu size={18}/>{nameplate.title}</span><span className="plate-toggle" aria-hidden="true">⌄</span></summary>
      <p>{nameplate.source}</p><Rows rows={nameplate.rows}/>
    </details>}
  </div>;
}
