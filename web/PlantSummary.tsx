import React from 'react';
import { Activity, Sun } from 'lucide-react';
import type { Sample } from '../server/types';
import { energyFreshMs, observed, within } from './format';
import { PowerFlow } from './PowerFlow';
import './plant.css';

interface ProductionSummaryProps {
  sample: Sample | null;
  live: boolean;
}

const localTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

export function ProductionSummary({ sample, live }: ProductionSummaryProps) {
  const utilization = sample ? Math.max(0, sample.acW / 100) : null;
  const energyTime = sample?.energyAt ? new Date(sample.energyAt) : null;
  const now = Date.now();
  const energyDelayed = energyTime && !within(sample?.energyAt, now, energyFreshMs);
  const sameDay = energyTime?.toDateString() === new Date().toDateString();
  const energy = sameDay ? sample?.todayKwh : null;

  return <section className="plant-summary" aria-label="Production summary">
    <article className="plant-output">
      <div className="plant-output-inner">
        <div className="plant-output-copy">
          <h2><Activity size={18} aria-hidden="true" />{!sample || live ? 'Current output' : 'Last known output'}</h2>
          <p className="plant-number">{sample ? (sample.acW / 1000).toFixed(2) : '—'} <span>kW</span></p>
          <div className="plant-capacity">
            <p>{utilization === null ? '10 kW rated capacity' : Math.round(utilization) + '% of 10 kW capacity'}</p>
            <div className="plant-bar" aria-hidden="true"><i style={{ width: Math.min(100,utilization ?? 0) + '%' }} /></div>
          </div>
          <p className="plant-mobile-time">{sample ? 'Last reading ' + observed(sample.at, now, true) : 'Awaiting first reading'}</p>
        </div>
        <PowerFlow sample={sample} live={live}/>
      </div>
    </article>
    <article className="plant-yield">
      <div className="plant-yield-title"><span className="plant-sun"><Sun size={20} aria-hidden="true" /></span><h2>Energy today</h2></div>
      <p className="plant-number">{energy == null ? '—' : energy.toLocaleString(undefined, {minimumFractionDigits: 1, maximumFractionDigits: 1})} <span>kWh</span></p>
      <p className={'plant-energy-time' + (energyDelayed ? ' energy-delayed' : '')}>{energy == null || !energyTime ? 'Awaiting today’s energy reading' : (energyDelayed ? 'Delayed · Last measured ' : 'Measured at ') + localTime.format(energyTime)}</p>
    </article>
  </section>;
}
