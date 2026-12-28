import type { HistoryPoint, HistoryRange } from '../server/types';

export interface Point {time: number; watts: number}
// Allow half a polling interval of jitter before breaking the line.
const pollIntervalMs = 3000;
const gapMs = pollIntervalMs * 1.5;

export function rangeStart(range: HistoryRange, end: number) {
  return range === 'today' ? new Date(end).setHours(0, 0, 0, 0) : end - (range === '1h' ? 60 : 15) * 60_000;
}

export function toPoints(raw: HistoryPoint[]): Point[] {
  return raw.map(point => ({time: Date.parse(point.at), watts: point.acW}));
}

export function nearestIndex(points: Point[], time: number) {
  let low = 0;
  let high = points.length - 1;
  if (high < 0) return -1;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (points[middle].time < time) low = middle + 1;
    else high = middle;
  }
  return low > 0 && time - points[low - 1].time <= points[low].time - time ? low - 1 : low;
}

// Retain first, last and both extrema in each horizontal bucket without bridging outages.
export function drawSegments(points: Point[], start: number, end: number, width: number): Point[][] {
  const bucketMs = Math.max(1, (end - start) / Math.max(1, width / 2));
  const segments: Point[][] = [];
  let line: Point[] = [];
  let bucket = -1;
  let first: Point | undefined, min: Point | undefined, max: Point | undefined, last: Point | undefined;
  function flush() {
    if (!first || !min || !max || !last) return;
    line.push(...Array.from(new Set([first, min, max, last])).sort((a, b) => a.time - b.time));
  }
  for (const p of points) {
    const bin = Math.floor((p.time - start) / bucketMs);
    if (last && p.time - last.time > gapMs) {
      flush();
      segments.push(line);
      line = [];
      first = undefined;
    }
    if (!first || bin !== bucket) {
      if (first) flush();
      bucket = bin;
      first = min = max = p;
    } else {
      if (p.watts < min!.watts) min = p;
      if (p.watts > max!.watts) max = p;
    }
    last = p;
  }
  flush();
  if (line.length) segments.push(line);
  return segments;
}

export function powerScale(points: Point[]) {
  let min = Infinity;
  let max = -Infinity;
  for (const point of points) { min = Math.min(min, point.watts); max = Math.max(max, point.watts); }
  if (!points.length) return {low: 0, high: 1000, step: 250};
  const span = Math.max(max - min, max * 0.12, 100);
  const target = span / 3;
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const step = ([1, 2, 2.5, 5, 10].find(unit => unit * magnitude >= target) ?? 10) * magnitude;
  const low = Math.max(0, Math.floor((min - span * .12) / step) * step);
  const high = Math.max(low + 3 * step, Math.ceil((max + span * .12) / step) * step);
  return {low, high, step};
}
