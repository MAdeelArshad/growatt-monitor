export interface PanelCounts { pv1: number | null; pv2: number | null }

const validCount = (value:unknown) => value === null ||
  (typeof value === 'number' && Number.isSafeInteger(value) && value > 0);

export function isPanelCounts(value:unknown): value is PanelCounts {
  if (!value || typeof value !== 'object') return false;
  return 'pv1' in value && 'pv2' in value && validCount(value.pv1) && validCount(value.pv2);
}

export function averagePanelWatts(watts:unknown, count:number | null): number | null {
  if (typeof watts !== 'number' || !Number.isFinite(watts) || !count || !validCount(count)) return null;
  return watts / count;
}
