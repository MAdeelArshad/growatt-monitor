import React, { useContext, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { DeviceGroup } from '../server/types';
import { DeviceDataContext } from './data';
import { GroupReadings } from './DeviceReadings';
import { InverterTemperatures, MeasurementTime } from './InverterTemperatures';
import { energyFreshMs, powerFreshMs } from './format';
import './equipment.css';

export type Equipment = 'solar' | 'inverter' | 'grid';

interface Section {
  id: string;
  title: string;
  fields?: readonly string[];
  freshness: number;
}

const sections: Record<Equipment, Section[]> = {
  solar: [
    {id:'solar', title:'PV1 and PV2', freshness:powerFreshMs},
    {id:'energy', title:'Energy by input', fields:['PV1 energy today','PV2 energy today','Lifetime PV1 energy','Lifetime PV2 energy'], freshness:energyFreshMs},
  ],
  inverter: [
    {id:'output', title:'Operation', fields:['Operating state','AC output power','Total PV input power'], freshness:powerFreshMs},
    {id:'inverter', title:'Power limits', fields:['Maximum output power limit','Derating mode'], freshness:energyFreshMs},
    {id:'energy', title:'Generation', fields:['AC energy today','Lifetime AC energy','Lifetime operating time'], freshness:energyFreshMs},
    {id:'equipment', title:'Firmware', fields:['Firmware version','Control firmware version'], freshness:2 * 60 * 60_000},
  ],
  grid: [
    {id:'grid', title:'Three-phase readings', freshness:45_000},
    {id:'output', title:'Inverter grid connection', fields:['Grid frequency','AC output power'], freshness:powerFreshMs},
  ],
};

const titles: Record<Equipment,string> = {solar:'Solar inputs', inverter:'Inverter', grid:'Grid'};
const subtitles: Record<Equipment,string> = {solar:'Two MPPT inputs', inverter:'Growatt MOD 10KTL3-X', grid:'Measured at the inverter AC terminals'};

function EquipmentSection({section, group, delayed}: {section:Section; group?:DeviceGroup; delayed:boolean}) {
  const rows = section.fields
    ? section.fields.map(label => group?.rows.find(row => row.label === label) ?? {label,value:null})
    : group?.rows ?? [];
  const at = group?.at;
  const readings = group ?? (section.id === 'solar' ? {id:'solar',title:'Solar inputs',at:null,rows:[]} : undefined);
  return <section className="equipment-section">
    <div className="equipment-section-head">
      <h3>{section.title}</h3>
      {at && <MeasurementTime at={at} freshness={section.freshness} delayed={delayed}/>}
    </div>
    {!readings || (!rows.length && section.id !== 'solar') ? <p className="equipment-wait">Awaiting measurements.</p>
      : <GroupReadings group={{...readings, rows}}/>}
  </section>;
}

export function EquipmentPanel({equipment, live, onDismiss}: {equipment:Equipment; live:boolean; onDismiss:()=>void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const {data,error} = useContext(DeviceDataContext);
  useEffect(() => {
    const element = dialog.current!;
    const opener = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({preventScroll:true});
    };
  }, []);
  return createPortal(<dialog className="equipment-dialog" ref={dialog} aria-labelledby="equipment-title"
    onCancel={e => { e.preventDefault(); onDismiss(); }}
    onClick={e => { if (e.target === e.currentTarget) onDismiss(); }}>
    <div className="equipment-sheet">
      <header className="equipment-header">
        {equipment === 'inverter' && <img className="equipment-photo" src="/growatt-mod-inverter.webp" alt="Growatt MOD 10KTL3-X inverter"/>}
        <div><h2 id="equipment-title">{titles[equipment]}</h2><p>{subtitles[equipment]}</p></div>
        <button className="equipment-close" type="button" aria-label="Close details" onClick={onDismiss}><X size={20}/></button>
      </header>
      <div className="equipment-body">
        {error && <p className="fetch-note" role="status">Local readings could not refresh. Reconnecting…</p>}
        {!data && !error && <p className="equipment-wait" role="status">Loading measurements…</p>}
        {data && equipment === 'inverter' && <InverterTemperatures group={data.groups.find(group => group.id === 'inverter')} delayed={error || !live}/>}
        {data && sections[equipment].map(section => <EquipmentSection key={section.title} section={section}
          group={data.groups.find(group => group.id === section.id)} delayed={error || !live}/>)}
      </div>
    </div>
  </dialog>, document.body);
}
