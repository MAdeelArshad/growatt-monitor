import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChartNoAxesCombined, Clock3 } from 'lucide-react';
import type { HistoryRange, Sample } from '../server/types';
import { useHistory } from './data';
import { clock, preciseClock } from './format';
import { drawSegments, nearestIndex, powerScale, rangeStart } from './plot';

const ranges: {key: HistoryRange; label: string; accessible: string}[] = [
  {key: '15m', label: '15 min', accessible: 'Last 15 minutes'},
  {key: '1h', label: '1 hour', accessible: 'Last hour'},
  {key: 'today', label: 'Today', accessible: 'Today'},
];

export function ProductionChart({sample, now}: {sample: Sample | null; now: number}) {
  const [range, setRange] = useState<HistoryRange>('15m');
  return <section className="card production-chart" aria-labelledby="chart-title">
    <div className="chart-heading">
      <h2 id="chart-title">Production over time</h2>
      <div className="range-control" role="group" aria-label="Chart time range">
        {ranges.map(item => <button key={item.key} type="button" aria-label={item.accessible}
          aria-pressed={range === item.key} onClick={() => setRange(item.key)}>{item.label}</button>)}
      </div>
    </div>
    <MeasuredPlot key={range} range={range} sample={sample} now={now}/>
  </section>;
}

function MeasuredPlot({range, sample, now}: {range: HistoryRange; sample: Sample | null; now: number}) {
  const {points, status} = useHistory(range, sample);
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(560);
  const [cursor, setCursor] = useState<number | null>(null);
  const hint = useId();
  const fillId = useId();
  useEffect(() => {
    if (!container.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(1, entry.contentRect.width)));
    observer.observe(container.current);
    return () => observer.disconnect();
  }, []);

  // Move the window with collection and during an outage. Never place a sample
  // outside the graph when the browser clock tick precedes the newest observation.
  const end = Math.max(Math.floor(now / 3000) * 3000, Math.min(points.at(-1)?.time ?? 0, now));
  const start = rangeStart(range, end);
  const data = useMemo(() => points.filter(p => p.time >= start && p.time <= end), [points, start, end]);
  const scale = useMemo(() => powerScale(data), [data]);
  const height = 193, left = 35, right = Math.max(left + 1, width - 5), top = 10, bottom = 158;
  const rangeWidth = right - left;
  const segments = useMemo(() => drawSegments(data, start, end, rangeWidth), [data, start, end, rangeWidth]);
  const x = (time: number) => left + (time - start) / Math.max(1, end - start) * rangeWidth;
  const y = (watts: number) => bottom - (watts - scale.low) / (scale.high - scale.low) * (bottom - top);
  const selected = cursor === null ? data.length - 1 : nearestIndex(data, cursor);
  const point = data[selected];
  const latest = data.at(-1);
  const active = cursor !== null && !!point;
  const yTicks = Array.from({length: Math.round((scale.high - scale.low) / scale.step) + 1}, (_, n) => scale.low + n * scale.step);
  const xTickCount = width < 430 ? 3 : 5;
  const xTicks = Array.from({length: xTickCount}, (_, i) => start + (end - start) * i / (xTickCount - 1));

  function inspect(event: React.PointerEvent<SVGSVGElement>) {
    if (!data.length) return;
    const pixel = event.clientX - event.currentTarget.getBoundingClientRect().left;
    const time = start + (pixel - left) / rangeWidth * (end - start);
    setCursor(data[nearestIndex(data, time)].time);
  }
  function keyboard(event: React.KeyboardEvent<SVGSVGElement>) {
    if (!data.length) return;
    const jump = Math.max(1, Math.round(data.length / 10));
    const offsets: Record<string, number> = {ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageUp: jump, PageDown: -jump};
    if (event.key === 'Escape') { setCursor(null); return; }
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? data.length - 1 : selected + offsets[event.key];
    if (!Number.isFinite(next)) return;
    event.preventDefault();
    setCursor(data[Math.max(0, Math.min(data.length - 1, next))].time);
  }

  const centered = status === 'loading' ? 'Loading recorded output…' :
    status === 'error' ? 'Recorded output is unavailable' : 'No readings in this period';
  return <>
    <div className="plot-meta"><span className="curve-key">AC output <span>(kW)</span></span><span className="plot-time"><Clock3 size={13}/> Local time</span></div>
    <div className="plot-wrap" ref={container}>
      <svg className="plot" width="100%" height={height} viewBox={'0 0 ' + width + ' ' + height}
        tabIndex={data.length ? 0 : undefined} role={data.length ? 'slider' : 'img'} aria-label="Recorded AC output"
        aria-describedby={data.length ? hint : undefined}
        aria-valuemin={data.length ? 1 : undefined} aria-valuemax={data.length || undefined}
        aria-valuenow={point ? selected + 1 : undefined}
        aria-valuetext={point ? (point.watts / 1000).toFixed(3) + ' kW at ' + preciseClock.format(point.time) : undefined}
        onKeyDown={keyboard} onBlur={() => setCursor(null)} onPointerMove={inspect} onPointerDown={inspect}
        onPointerLeave={event => { if (event.pointerType === 'mouse') setCursor(null); }}>
        <defs><linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1" gradientUnits="objectBoundingBox">
          <stop offset="0%" stopColor="#80b6e1" stopOpacity=".34"/><stop offset="100%" stopColor="#b5d7ef" stopOpacity=".10"/>
        </linearGradient></defs>
        {yTicks.map(watts => <g key={watts} aria-hidden="true">
          <line className="grid-line" x1={left} x2={right} y1={y(watts)} y2={y(watts)}/>
          <text className="axis-label" x={left - 7} y={y(watts) + 3} textAnchor="end">
            {Number((watts / 1000).toFixed(3))}
          </text></g>)}
        {xTicks.map((time, i) => <text key={i} className="axis-label" x={x(time)} y={height - 9}
          textAnchor={i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'} aria-hidden="true">
          {clock.format(time)}
        </text>)}
        {segments.map(line => {
          const first = line[0], last = line[line.length - 1];
          if (line.length === 1) return <circle key={first.time} cx={x(first.time)} cy={y(first.watts)} r="2.5" fill="#2366b2"/>;
          const stroke = line.map((p, i) => (i ? 'L' : 'M') + x(p.time).toFixed(2) + ' ' + y(p.watts).toFixed(2)).join(' ');
          return <g key={first.time}>
            <path d={stroke + ' L' + x(last.time) + ' ' + bottom + ' H' + x(first.time) + ' Z'} fill={'url(#' + fillId + ')'}/>
            <path d={stroke} fill="none" stroke="#286bb4" strokeWidth="2.35" strokeLinejoin="round" strokeLinecap="round"/>
          </g>;
        })}
        {point && <g aria-hidden="true">
          {active && <line x1={x(point.time)} x2={x(point.time)} y1={top} y2={bottom} className="cursor-line"/>}
          <circle cx={x(point.time)} cy={y(point.watts)} r="6.5" fill="#2c73bb" fillOpacity=".15"/>
          <circle cx={x(point.time)} cy={y(point.watts)} r="3.5" fill="#286bb4" stroke="white" strokeWidth="1.5"/>
        </g>}
      </svg>
      {!latest && <div className="plot-empty"><ChartNoAxesCombined size={19}/><span>{centered}</span></div>}
    </div>
    <p id={hint} className="sr-only">Use arrow keys to inspect readings. Home and End jump to the first and latest reading.</p>
    <div className="plot-footer">
      <span className="sample-readout"><i/>{active ? 'Selected' : 'Latest'} reading</span>
      <span>{point ? <><b>{(point.watts / 1000).toFixed(active ? 3 : 2)} kW</b><span className="readout-divider">·</span>{preciseClock.format(point.time)}</> : '—'}</span>
    </div>
    {latest && status === 'error' && <p className="fetch-note">History refresh interrupted. Showing available readings.</p>}
  </>;
}
