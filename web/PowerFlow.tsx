import React, { type CSSProperties } from 'react';
import type { Sample } from '../server/types';
import './power-flow.css';

function PowerLink({ side, watts, live }: { side: 'dc' | 'ac'; watts: number; live: boolean }) {
  const load = Math.min(1, Math.max(0, watts / 10_000));
  const style = { '--travel-time': (3.4 - 2.2 * Math.sqrt(load)) + 's' } as CSSProperties;
  return <div className={'power-link link-' + side} data-flowing={live && watts > 0} style={style}>
    <i className="power-packet"/><i className="power-packet"/>
  </div>;
}

function Meter({ label, value, unit }: {label: string; value: number | undefined; unit: string}) {
  return <div><dt>{label}</dt><dd>{value === undefined ? '—' : value.toFixed(2)}
    {value !== undefined && <small> {unit}</small>}</dd></div>;
}

export function PowerFlow({ sample, live }: { sample: Sample | null; live: boolean }) {
  const pv = sample?.pvW;
  const ac = sample?.acW;
  return <figure className="power-flow" aria-label="Solar power flow">
    <div className="flow-landscape" aria-hidden="true" data-sunlit={live && (pv ?? 0) > 0}>
      <span className="flow-sun"/><span className="flow-sunlight"/>
      <PowerLink side="dc" watts={pv ?? 0} live={live}/>
      <PowerLink side="ac" watts={ac ?? 0} live={live}/>
      <img className="flow-array" src="/solar-array.png" alt=""/>
      <span className="flow-inverter"><i/><b/></span>
      <img className="flow-tower" src="/grid-tower.png" alt=""/>
    </div>
    <figcaption>
      <span className="sr-only">{live ? 'Current readings' : sample ? 'Last recorded readings' : 'Awaiting readings'}.
        Solar input feeds the inverter. AC output is measured at the inverter’s grid connection.</span>
      <dl className="flow-meters">
        <Meter label="Solar input" value={pv === undefined ? undefined : pv / 1000} unit="kW"/>
        <Meter label="Inverter AC" value={ac === undefined ? undefined : ac / 1000} unit="kW"/>
        <Meter label="Grid" value={sample?.gridHz} unit="Hz"/>
      </dl>
    </figcaption>
  </figure>;
}
