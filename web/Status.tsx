import React, { useContext, useState } from 'react';
import { Activity, AlertTriangle, ArrowUpRight, Check, CircleAlert, CircleCheck, Cloud, CloudCheck,
  Database, Gauge, History, PlugZap, Radio, Server, ShieldCheck, Timer, Waves, Zap } from 'lucide-react';
import type { FaultEvent, Overview, Sample } from '../server/types';
import { faultFreshMs, observed, operatingState, shortDate, within } from './format';
import { DeviceDataContext, useResource } from './data';
import { EquipmentPanel } from './EquipmentPanel';
import { InverterTemperatures } from './InverterTemperatures';
import { reading } from './DeviceReadings';
import { describeCode } from './fault-codes';

export function InverterStatus({sample, live}: {sample: Sample | null; live: boolean}) {
  const [detailsOpen,setDetailsOpen] = useState(false);
  const {data,error} = useContext(DeviceDataContext);
  const inverter = data?.groups.find(group => group.id === 'inverter');
  const derating = inverter?.rows.find(row => row.label === 'Derating mode');
  const normal = sample?.state === 1;
  const state = sample ? operatingState(sample.state) : 'Awaiting a reading';
  const Icon = sample?.state === 3 ? CircleAlert : normal ? CircleCheck : Timer;
  const tone = !sample || !live ? 'neutral' : normal ? 'green' : sample.state === 3 ? 'red' : 'amber';
  return <section className="card inverter-card" aria-labelledby="inverter-title">
    <div className="section-title"><h2 id="inverter-title">Inverter status</h2><button type="button" className="status-details" aria-haspopup="dialog" onClick={() => setDetailsOpen(true)}>Details <ArrowUpRight size={15}/></button></div>
    <div className={'state-strip ' + tone}><Icon size={20}/><strong>{sample && !live ? 'Last state · ' + state : state}</strong></div>
    <InverterTemperatures group={inverter} delayed={error || !live}/>
    {error && <p className="fetch-note" role="status">Inverter details could not refresh. Reconnecting…</p>}
    <dl className="readings">
      <div><dt><Gauge/>Derating mode</dt><dd>{derating ? reading(derating) : '—'}</dd></div>
      <div><dt><Activity/>AC output</dt><dd>{sample ? (sample.acW / 1000).toFixed(2) : '—'} <span>kW</span></dd></div>
      <div><dt><Zap/>PV input</dt><dd>{sample ? (sample.pvW / 1000).toFixed(2) : '—'} <span>kW</span></dd></div>
      <div><dt><PlugZap/>Phase R voltage</dt><dd>{sample ? sample.phaseV.toFixed(1) : '—'} <span>V</span></dd></div>
      <div><dt><Waves/>Grid frequency</dt><dd>{sample ? sample.gridHz.toFixed(2) : '—'} <span>Hz</span></dd></div>
    </dl>
    <div className="device-model"><Server size={15}/><span>Growatt MOD 10KTL3-X</span></div>
    {detailsOpen && <EquipmentPanel equipment="inverter" live={live} onDismiss={() => setDetailsOpen(false)}/>}
  </section>;
}

function eventName(event: FaultEvent) {
  return (event.kind === 'fault' ? 'Fault ' : 'Warning ') + event.code + ' / ' + event.subcode;
}

export function FaultStatus({overview, now, navigate, error}: {
  overview: Overview | null; now: number; navigate: React.MouseEventHandler<HTMLAnchorElement>; error: boolean;
}) {
  const checked = overview?.faultsCheckedAt;
  const recent = within(checked, now, faultFreshMs) && !error;
  const active = overview?.faults || [];
  const tone = active.length ? active.some(e => e.kind === 'fault') ? 'red' : 'amber' : recent ? 'green' : 'neutral';
  const Icon = active.length ? AlertTriangle : recent ? ShieldCheck : Timer;
  const summary = active.length ? active.length + ' open ' + (active.length === 1 ? 'event' : 'events') :
    !checked ? 'Awaiting a fault check' : recent ? 'No active faults or warnings' : 'No faults at the last check';
  return <section className={'card fault-card ' + (active.length ? 'has-events' : '')} aria-labelledby="fault-title">
    <div className="section-title"><h2 id="fault-title">Faults &amp; warnings</h2>
      <a className="history-link" href="/faults" onClick={navigate}>View history <ArrowUpRight size={15}/></a></div>
    <div className="status-summary"><div className={'status-icon ' + tone}><Icon size={22}/></div><div>
      <h3>{summary}</h3>
      <p>{checked ? (recent ? 'Checked at ' : 'Last checked at ') + observed(checked, now, true)
        : 'Waiting for the inverter’s fault registers.'}</p>
    </div></div>
    {active.length > 0 && <div className="open-events">{active.map(event => <div className="open-event" key={event.id}>
      <strong>{eventName(event)}</strong> · {describeCode(event.kind,event.code)}
      <span>First seen {observed(event.startedAt, now, true)} · Last confirmed {observed(event.lastSeenAt, now, true)}</span>
    </div>)}</div>}
    {checked && !recent && <p className="fetch-note">Waiting for a fresh fault check.</p>}
  </section>;
}

export function StorageStatus({overview, now, error}: {overview: Overview | null; now: number; error: boolean}) {
  const sync = overview?.sync;
  const labels = {
    synced: 'Up to date', pending: 'Sync pending', error: 'Retrying sync',
    unconfigured: 'Not configured', config_error: 'Check cloud configuration',
  };
  const status = sync ? labels[sync.status] : 'Awaiting status';
  const Icon = sync?.status === 'synced' ? CloudCheck : Cloud;
  return <section className="card storage-card" aria-labelledby="storage-title">
    <div className="section-title"><h2 id="storage-title">Storage &amp; sync</h2><Database size={18} className="muted-icon"/></div>
    <dl className="storage-rows">
      <div><dt><Database/>Local database</dt><dd>{overview?.sample ? 'Saved on this Mac' : 'SQLite'}</dd></div>
      <div><dt><Icon/>Cloud sync</dt><dd className={sync?.status === 'synced' ? 'sync-green' : ''}>{status}</dd></div>
    </dl>
    <p className="storage-note">{sync ? (error ? 'Last reported · ' : '') +
      (sync.pending > 0 ? sync.pending.toLocaleString() + ' queued · ' : '') +
      (sync.lastSyncedAt ? 'Last synced ' + observed(sync.lastSyncedAt, now) : 'No confirmed upload yet') : 'Awaiting the local monitor.'}</p>
  </section>;
}

export function Timeline({overview, now, error}: {overview: Overview | null; now: number; error: boolean}) {
  const {data, error: historyError} = useResource<{events: FaultEvent[]}>('/api/faults', 6000);
  const checked = overview?.faultsCheckedAt;
  const recent = within(checked, now, faultFreshMs) && !error;
  return <section className="card timeline" aria-labelledby="events-title">
    <div className="section-title"><h2 id="events-title">Observed events</h2><History size={19} className="muted-icon"/></div>
    <div className="coverage-line"><Radio size={16}/><span>{overview?.monitoringSince ?
      'Monitoring since ' + shortDate.format(Date.parse(overview.monitoringSince)) + ' at ' + observed(overview.monitoringSince, Date.parse(overview.monitoringSince)) :
      'Waiting for the first recorded inverter reading.'}</span></div>
    {historyError && <p className="fetch-note">Fault history could not refresh. The monitor will retry automatically.</p>}
    {checked && !recent && <p className="fetch-note">Fault monitoring is delayed. Last confirmed check at {observed(checked, now, true)}.</p>}
    {data?.events.length ? <ol className="timeline-list">{data.events.map(event => {
      const open = !event.endedAt;
      const tone = open ? event.kind === 'fault' ? 'red' : 'amber' : 'neutral';
      const Icon = open ? CircleAlert : Check;
      return <li key={event.id}>
        <span className={'event-icon ' + tone}><Icon size={17}/></span>
        <div><div className="event-heading"><h3>{eventName(event)}</h3><span className={'event-label ' + tone}>{open ? 'Open' : 'Cleared'}</span></div>
          <p className="event-description">{describeCode(event.kind,event.code)}</p>
          <p>First seen {observed(event.startedAt, now, true)} · Last confirmed {observed(event.lastSeenAt, now, true)}</p>
          {event.endedAt && <p>Cleared {observed(event.endedAt, now, true)}</p>}
          <details className="event-details"><summary>Event details</summary>
            <dl className="measurements"><div><dt>Main code</dt><dd>{event.code}</dd></div>
              <div><dt>Subcode</dt><dd>{event.subcode}</dd></div>
              <div><dt>First observed</dt><dd>{new Date(event.startedAt).toLocaleString()}</dd></div>
              <div><dt>Last confirmed</dt><dd>{new Date(event.lastSeenAt).toLocaleString()}</dd></div>
              <div><dt>First observed clear</dt><dd>{event.endedAt ? new Date(event.endedAt).toLocaleString() : 'Awaiting clear'}</dd></div>
            </dl></details>
        </div>
      </li>;
    })}</ol> : <div className="timeline-empty"><span className="empty-icon"><History size={26}/></span>
      <h3>{data ? 'No events recorded' : historyError ? 'History unavailable' : 'Loading fault history…'}</h3>
      {data && <p>Faults and warnings appear here when the collector observes them.</p>}
    </div>}
  </section>;
}
