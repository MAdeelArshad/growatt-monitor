import { useEffect, useState, useSyncExternalStore } from 'react';

const mobileReport = window.matchMedia('(max-width: 720px)');
const preferenceKey = 'growatt.mobile-report-sections.v1';

function subscribe(notify: () => void) {
  mobileReport.addEventListener('change', notify);
  return () => mobileReport.removeEventListener('change', notify);
}

function readChoices(): Record<string,boolean> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(preferenceKey) || '{}');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {};
    return Object.fromEntries(Object.entries(saved).filter(([,value]) => typeof value === 'boolean'));
  } catch { return {}; }
}

export function useReportSections() {
  const mobile = useSyncExternalStore(subscribe, () => mobileReport.matches);
  const [choices,setChoices] = useState(readChoices);
  useEffect(() => {
    try { localStorage.setItem(preferenceKey, JSON.stringify(choices)); }
    catch { /* The in-memory choices still apply when browser storage is unavailable. */ }
  }, [choices]);
  const expanded = (id:string) => choices[id] ?? (id === 'solar');
  const toggle = (id:string) => setChoices(previous => ({...previous,[id]:!(previous[id] ?? (id === 'solar'))}));
  return { mobile, expanded, toggle };
}
