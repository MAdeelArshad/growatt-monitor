import React from 'react';
import { Clock3 } from 'lucide-react';
import type { DeviceGroup } from '../server/types';
import { reading } from './DeviceReadings';
import { energyFreshMs, observed, within } from './format';

export function MeasurementTime({at, freshness, delayed = false}: {at:string; freshness:number; delayed?:boolean}) {
  const now = Date.now();
  const old = delayed || !within(at, now, freshness);
  return <span className={'equipment-time' + (old ? ' delayed' : '')}><Clock3 size={12} aria-hidden="true"/>
    {old ? 'Last recorded' : 'Measured'} <time dateTime={at}>{observed(at,now,true)}</time></span>;
}

const sensors = ['Inverter', 'Power module', 'Boost converter'];

export function InverterTemperatures({group, delayed = false}: {group?:DeviceGroup; delayed?:boolean}) {
  return <section className="equipment-section thermal-section" aria-label="Inverter temperatures">
    <div className="equipment-section-head"><h3>Temperatures</h3>
      {group?.at && <MeasurementTime at={group.at} freshness={energyFreshMs} delayed={delayed}/>}
    </div>
    {group ? <dl className="temperature-readings">{sensors.map(sensor => {
      const row = group.rows.find(row => row.label === sensor + ' temperature');
      return <div key={sensor}><dt>{sensor}</dt><dd>{row ? reading(row) : '—'}</dd></div>;
    })}</dl> : <p className="equipment-wait">Awaiting temperature readings.</p>}
  </section>;
}
