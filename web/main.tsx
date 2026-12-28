import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CalendarDays, Clock3, Cpu, History, LayoutDashboard, Radio, WifiOff } from 'lucide-react';
import type { Overview } from '../server/types';
import { DeviceDataContext, useResource, type DeviceData } from './data';
import { longDate, observed, powerFreshMs, within } from './format';
import { ProductionSummary } from './PlantSummary';
import { ProductionChart } from './ProductionChart';
import { FaultStatus, InverterStatus, StorageStatus, Timeline } from './Status';
import { DeviceDetails } from './DeviceDetails';
import './styles.css';

const titles = {overview: 'Production overview', device: 'Device details', faults: 'Fault history'};
function currentView(): keyof typeof titles {
  const path = window.location.pathname.replace(/\/$/, '');
  if (path === '/device') return 'device';
  if (path === '/faults' || path === '/fault-history') return 'faults';
  return 'overview';
}

function App() {
  const [view, setView] = useState(currentView);
  const [now, setNow] = useState(Date.now);
  const device = useResource<DeviceData>('/api/device', 3000);
  const heading = useRef<HTMLHeadingElement>(null);
  const {data: overview, error} = useResource<Overview>('/api/overview', 3000);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    const locationChanged = () => setView(currentView());
    window.addEventListener('popstate', locationChanged);
    return () => {clearInterval(timer); window.removeEventListener('popstate', locationChanged);};
  }, []);
  useEffect(() => {
    document.title = titles[view] + ' · Growatt Monitor';
  }, [view]);
  function navigate(event: React.MouseEvent<HTMLAnchorElement>) {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    const next = new URL(event.currentTarget.href).pathname;
    if (next !== window.location.pathname) {
      window.history.pushState(null, '', next);
      setView(currentView());
      window.scrollTo({top: 0, behavior: 'instant'});
      requestAnimationFrame(() => heading.current?.focus({preventScroll: true}));
    }
  }

  const sample = overview?.sample ?? null;
  const fresh = overview?.connection.status === 'live' && !error && within(sample?.at, now, powerFreshMs);
  const connecting = !error && (!overview || overview.connection.status === 'connecting');
  const summary = fresh ? 'Logger online' : error ? 'Monitor unavailable' : connecting ? 'Connecting' :
    overview?.connection.status === 'unconfigured' ? 'Logger unconfigured' :
    overview?.connection.status === 'identity_mismatch' ? 'Identity mismatch' : 'Logger delayed';
  const Icon = fresh || connecting ? Radio : WifiOff;
  const faultProps = {overview, now, navigate, error};
  const active = !!overview?.faults.length;
  return <DeviceDataContext.Provider value={device}>
    <a className="skip-link" href="#content">Skip to content</a>
    <header className="site-header"><div className="header-inner">
      <a className="brand" href="/" onClick={navigate} aria-label="Growatt Monitor overview">
        <img src="/sun.svg" width="38" height="38" alt=""/><span>Growatt <b>Monitor</b></span></a>
      <nav aria-label="Main navigation">
        <a href="/" onClick={navigate} aria-current={view === 'overview' ? 'page' : undefined}><LayoutDashboard size={16}/>Overview</a>
        <a href="/device" onClick={navigate} aria-current={view === 'device' ? 'page' : undefined}><Cpu size={16}/>Device details</a>
        <a href="/faults" onClick={navigate} aria-current={view === 'faults' ? 'page' : undefined}><History size={16}/>Fault history</a>
      </nav>
      <span key={fresh ? sample?.at : 'waiting'} className={'connection-badge ' + (fresh ? 'green reading-pulse' : connecting ? 'neutral' : 'amber')}><Icon size={15}/>{summary}</span>
    </div></header>
    <main key={view} id="content" className={'page view-enter' + (view === 'device' ? ' device-report' : '')}>
      <div className="page-heading">
        <div><h1 tabIndex={-1} ref={heading}>{titles[view]}</h1>
          <p className="page-date"><CalendarDays size={15}/>{longDate.format(now)}</p></div>
        <div className="page-time"><Clock3 size={16}/><span>{sample ? 'Last reading ' + observed(sample.at, now, true) : 'Awaiting first reading'}</span></div>
      </div>
      {(error || (overview && !fresh && !connecting)) && <div className="connection-note" role="status"><WifiOff size={18}/><span>
        {error ? 'Local monitor unavailable. Reconnecting automatically.' :
          overview?.connection.status === 'unconfigured' ? 'The collector is waiting for its logger configuration.' :
          overview?.connection.message || 'Waiting for a fresh inverter reading.'}
        {sample && ' Showing the last recorded measurements.'}</span></div>}
      {view === 'device' ? <DeviceDetails now={now}/> : view === 'faults' ? <div className="history-layout"><Timeline overview={overview} now={now} error={error}/>
        <div className="history-context"><InverterStatus sample={sample} live={fresh}/><StorageStatus overview={overview} now={now} error={error}/></div></div> : <>
        <ProductionSummary sample={sample} live={fresh}/>
        {active && <div className="active-fault"><FaultStatus {...faultProps}/></div>}
        <div className="dashboard-grid">
          <ProductionChart sample={sample} now={now}/><InverterStatus sample={sample} live={fresh}/>
          {!active && <FaultStatus {...faultProps}/>}<StorageStatus overview={overview} now={now} error={error}/>
        </div>
      </>}
      <footer className="page-footer"><span><Radio size={14}/>ShineWiFi-X logger</span><span>Modbus TCP · Unit 1</span></footer>
    </main>
  </DeviceDataContext.Provider>;
}

createRoot(document.getElementById('root')!).render(<App/>);
