import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Path, Text as Axis } from 'react-native-svg';
import type { HistoryRange, Sample } from '../model/useMonitor';
import { clock, preciseClock } from '../../../web/format';
import {
  drawSegments,
  nearestIndex,
  powerScale,
  rangeStart,
  toPoints,
  type Point,
} from '../../../web/plot';
import { palette, s, useConnection, useData } from './ui';

const ranges: Record<HistoryRange, string> = {
  '15m': '15 min',
  '1h': '1 hour',
  today: 'Today',
};
export function Chart({ source }: { source?: string }) {
  const [range, setRange] = useState<HistoryRange>('15m');
  const { target, sample } = useData();
  return (
    <View style={s.card}>
      <Text accessibilityRole="header" style={s.h2}>
        Production over time
      </Text>
      {!!source && <Text style={s.small}>{source}</Text>}
      <View style={c.segment}>
        {(Object.keys(ranges) as HistoryRange[]).map(item => (
          <Pressable
            key={item}
            accessibilityRole="button"
            accessibilityState={{ selected: range === item }}
            style={[c.option, range === item && c.selected]}
            onPress={() => setRange(item)}
          >
            <Text style={[s.small, range === item && c.selectedText]}>
              {ranges[item]}
            </Text>
          </Pressable>
        ))}
      </View>
      <Plot
        key={(target?.serial ?? '') + range}
        range={range}
        sample={sample}
      />
    </View>
  );
}

function Plot({
  range,
  sample,
}: {
  range: HistoryRange;
  sample: Sample | null;
}) {
  const { history } = useData();
  const { now } = useConnection();
  const [recorded, setRecorded] = useState<Point[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [width, setWidth] = useState(300);
  const [cursor, setCursor] = useState<number | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let cancelled = false;
    async function refresh() {
      try {
        const data = toPoints(await history(range));
        if (cancelled) return;
        const cutoff = rangeStart(range, Date.now());
        const last = data[data.length - 1]?.time ?? 0;
        setRecorded(previous =>
          data.concat(previous.filter(p => p.time > last && p.time >= cutoff)),
        );
        setState('ready');
      } catch {
        if (!cancelled) setState('error');
      }
    }
    refresh();
    return () => {
      cancelled = true;
    };
  }, [history, range, retry]);
  const at = sample?.at;
  const watts = sample?.acW;
  useEffect(() => {
    if (!at || watts === undefined) return;
    const point = { time: Date.parse(at), watts };
    const cutoff = rangeStart(range, Date.now());
    if (point.time < cutoff) return;
    setRecorded(previous =>
      (previous[previous.length - 1]?.time ?? 0) >= point.time
        ? previous
        : previous.filter(p => p.time >= cutoff).concat(point),
    );
  }, [at, watts, range]);
  const end = Math.max(
    Math.floor(now / 3000) * 3000,
    Math.min(now, recorded[recorded.length - 1]?.time ?? 0),
  );
  const start = rangeStart(range, end);
  const data = useMemo(
    () => recorded.filter(p => p.time >= start && p.time <= end),
    [recorded, start, end],
  );
  const scale = useMemo(() => powerScale(data), [data]);
  const left = 32,
    right = Math.max(left + 1, width - 6),
    top = 10,
    bottom = 109;
  const lines = useMemo(
    () => drawSegments(data, start, end, right - left),
    [data, start, end, right],
  );
  const x = (time: number) =>
    left + ((time - start) / Math.max(1, end - start)) * (right - left);
  const y = (power: number) =>
    bottom - ((power - scale.low) / (scale.high - scale.low)) * (bottom - top);
  const ticks = Array.from(
    { length: Math.round((scale.high - scale.low) / scale.step) + 1 },
    (_, i) => scale.low + i * scale.step,
  );
  const index = cursor === null ? data.length - 1 : nearestIndex(data, cursor);
  const point = data[index];
  return (
    <>
      <View style={s.between}>
        <Text style={s.small}>AC output (kW)</Text>
        <Text style={s.small}>Local time</Text>
      </View>
      <Pressable
        accessible
        accessibilityRole={data.length ? 'adjustable' : 'image'}
        accessibilityLabel="Recorded AC output"
        accessibilityValue={
          point
            ? {
                min: 1,
                max: data.length,
                now: index + 1,
                text:
                  (point.watts / 1000).toFixed(3) +
                  ' kW, ' +
                  preciseClock.format(point.time),
              }
            : undefined
        }
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={({ nativeEvent }) => {
          if (data.length)
            setCursor(
              data[
                Math.min(
                  data.length - 1,
                  Math.max(
                    0,
                    index + (nativeEvent.actionName === 'increment' ? 1 : -1),
                  ),
                )
              ].time,
            );
        }}
        onLayout={event => setWidth(event.nativeEvent.layout.width)}
        onPress={event => {
          if (data.length) {
            const time =
              start +
              ((event.nativeEvent.locationX - left) / (right - left)) *
                (end - start);
            setCursor(data[nearestIndex(data, time)].time);
          }
        }}
      >
        <View pointerEvents="none">
          <Svg accessible={false} width="100%" height={123}>
            {ticks.map(t => (
              <React.Fragment key={t}>
                <Line
                  x1={left}
                  x2={right}
                  y1={y(t)}
                  y2={y(t)}
                  stroke={palette.line}
                  strokeDasharray="3 4"
                />
                <Axis
                  x={left - 4}
                  y={y(t) + 3}
                  textAnchor="end"
                  fontSize={10}
                  fill={palette.muted}
                >
                  {Number((t / 1000).toFixed(3))}
                </Axis>
              </React.Fragment>
            ))}
            {lines.map(line =>
              line.length === 1 ? (
                <Circle
                  key={line[0].time}
                  cx={x(line[0].time)}
                  cy={y(line[0].watts)}
                  r={2.3}
                  fill={palette.blue}
                />
              ) : (
                <Path
                  key={line[0].time}
                  d={line
                    .map(
                      (p, i) =>
                        (i ? 'L' : 'M') +
                        x(p.time).toFixed(1) +
                        ' ' +
                        y(p.watts).toFixed(1),
                    )
                    .join(' ')}
                  stroke={palette.blue}
                  fill="none"
                  strokeWidth={2.5}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              ),
            )}
            {point && (
              <Circle
                cx={x(point.time)}
                cy={y(point.watts)}
                r={3.5}
                fill={palette.blue}
                stroke="white"
                strokeWidth={1}
              />
            )}
          </Svg>
        </View>
      </Pressable>
      <View style={s.between}>
        <Text style={s.small}>{clock.format(start)}</Text>
        <Text style={s.small}>{clock.format(end)}</Text>
      </View>
      {point ? (
        <View style={s.between}>
          <Text style={s.small}>
            {cursor === null ? 'Latest' : 'Selected'} reading
          </Text>
          <Text style={s.h3}>
            {(point.watts / 1000).toFixed(3)} kW ·{' '}
            {preciseClock.format(point.time)}
          </Text>
        </View>
      ) : (
        <Text style={s.small}>
          {state === 'loading'
            ? 'Loading saved readings…'
            : state === 'ready'
            ? 'No local readings in this period.'
            : 'Could not load local history.'}
        </Text>
      )}
      {cursor !== null && (
        <Pressable
          accessibilityRole="button"
          style={s.linkTouch}
          onPress={() => setCursor(null)}
        >
          <Text style={s.link}>Show latest reading</Text>
        </Pressable>
      )}
      {state === 'error' && (
        <Pressable
          accessibilityRole="button"
          style={s.linkTouch}
          onPress={() => setRetry(retry + 1)}
        >
          <Text style={s.link}>Retry history</Text>
        </Pressable>
      )}
    </>
  );
}
const c = StyleSheet.create({
  segment: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: 12,
    backgroundColor: palette.page,
  },
  option: {
    minHeight: 42,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 4,
    flex: 1,
    borderRadius: 9,
  },
  selected: { backgroundColor: palette.navy },
  selectedText: { color: 'white', fontWeight: '700' },
});
