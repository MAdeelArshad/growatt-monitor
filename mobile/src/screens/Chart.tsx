import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
} from 'react-native';
import Svg, { Circle, Line, Path, Text as Axis } from 'react-native-svg';
import { clock, preciseClock, shortDate } from '../../../web/format';
import { nearestIndex, powerScale, type Point } from '../../../web/plot';
import {
  LIVE_POWER_WINDOW_MS,
  type LivePowerPoint,
  type LivePowerSession,
} from '../livePowerSession';
import { palette, s } from './ui';
import type { usePowerArchiveNavigation } from './usePowerArchiveNavigation';

type ChartPoint = Point & { source: LivePowerPoint['source'] };
interface ChartProps {
  session: LivePowerSession;
  now: number;
  onDragChange?: (dragging: boolean) => void;
  archive?: ReturnType<typeof usePowerArchiveNavigation>;
}
interface PlotTouch {
  pageX: number;
  pageY: number;
  locationX: number;
  intent: 'pending' | 'vertical' | 'dragging';
}
const sourceName = { local: 'Local Wi-Fi', cloud: 'Growatt Cloud' };
const sourceColor = { local: '#22794f', cloud: '#124f40' };
const areaColor = { local: '#d9f1e2', cloud: '#e4f1e9' };
const cloudDash = '6 5';
const left = 38,
  top = 10,
  bottom = 116;

function RangeButton({
  title,
  disabled,
  selected,
  onPress,
}: {
  title: string;
  disabled?: boolean;
  selected?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: !!disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        c.rangeButton,
        selected && c.activeButton,
        pressed && s.dim,
      ]}
    >
      <Text style={selected ? c.activeText : disabled ? s.small : s.link}>
        {title}
      </Text>
    </Pressable>
  );
}

function archiveRange(start: number, end: number) {
  const day = shortDate.format(start);
  const endDay = shortDate.format(end);
  const until =
    endDay === day ? clock.format(end) : endDay + ', ' + clock.format(end);
  return day + ', ' + clock.format(start) + ' – ' + until;
}

export function Chart({ session, now, onDragChange, archive }: ChartProps) {
  const page = archive?.page;
  const points = !page
    ? session.points
    : page.status === 'ready'
    ? page.data.points
    : [];
  const lastAt = session.points[session.points.length - 1]?.at ?? now;
  const end = page?.end ?? Math.max(now, lastAt);
  const start = page
    ? end - LIVE_POWER_WINDOW_MS
    : end -
      Math.min(LIVE_POWER_WINDOW_MS, Math.max(15_000, end - session.startedAt));
  return (
    <View style={s.card}>
      <View style={s.between}>
        <Text accessibilityRole="header" style={s.h2}>
          {page ? 'Recorded AC output' : 'Live AC output'}
        </Text>
        <Text style={s.small}>
          {page ? archiveRange(start, end) : 'Up to 15 minutes'}
        </Text>
      </View>
      {archive && (
        <View style={c.navigation}>
          <RangeButton
            title="Earlier"
            onPress={archive.earlier}
            disabled={
              !!page &&
              (page.status !== 'ready' || page.data.earlierAt === null)
            }
          />
          <RangeButton
            title="Later"
            onPress={archive.later}
            disabled={page?.status !== 'ready'}
          />
          <RangeButton
            title="Live"
            onPress={archive.live}
            disabled={!page}
            selected={!page}
          />
        </View>
      )}
      {points.length ? (
        <Plot
          key={page ? 'archive-' + end : 'live-' + session.startedAt}
          points={points}
          start={start}
          end={end}
          onDragChange={onDragChange}
        />
      ) : page?.status === 'error' && archive ? (
        <View style={s.between}>
          <Text accessibilityRole="alert" style={s.small}>
            Couldn’t load recorded readings.
          </Text>
          <RangeButton title="Retry" onPress={archive.retry} />
        </View>
      ) : (
        <Text accessibilityLiveRegion="polite" style={s.small}>
          {!page
            ? 'Waiting for a new inverter reading.'
            : page.status === 'loading'
            ? 'Loading recorded readings…'
            : 'No recorded readings in this window.'}
        </Text>
      )}
    </View>
  );
}

function Plot({
  points,
  start,
  end,
  onDragChange,
}: {
  points: readonly LivePowerPoint[];
  start: number;
  end: number;
  onDragChange?: ChartProps['onDragChange'];
}) {
  const [width, setWidth] = useState(300);
  const [cursor, setCursor] = useState<ChartPoint | null>(null);
  const touch = useRef<PlotTouch | null>(null);
  const finishTouch = useCallback(() => {
    if (touch.current?.intent === 'dragging') onDragChange?.(false);
    touch.current = null;
  }, [onDragChange]);
  useEffect(() => finishTouch, [finishTouch]);
  const { data, segments, scale } = useMemo(() => {
    const lines: ChartPoint[][] = [];
    const readings = points.map(({ at, acW, source, breakBefore }) => {
      const point = { time: at, watts: acW, source };
      if (!lines.length || breakBefore) lines.push([]);
      lines[lines.length - 1].push(point);
      return point;
    });
    return { data: readings, segments: lines, scale: powerScale(readings) };
  }, [points]);

  const last = data.length - 1;
  const duration = end - start;
  const axisClock = duration < 60_000 ? preciseClock : clock;
  const right = Math.max(left + 1, width - 6);
  const x = useCallback(
    (time: number) => left + ((time - start) / duration) * (right - left),
    [start, duration, right],
  );
  const y = useCallback(
    (watts: number) =>
      bottom -
      ((watts - scale.low) / (scale.high - scale.low)) * (bottom - top),
    [scale],
  );
  const traces = useMemo(
    () =>
      segments.map(line => {
        if (line.length < 2) return null;
        const first = line[0];
        const d = line
          .map(
            (p, i) =>
              (i ? 'L' : 'M') +
              x(p.time).toFixed(1) +
              ' ' +
              y(p.watts).toFixed(1),
          )
          .join(' ');
        const firstX = x(first.time).toFixed(1);
        const lastX = x(line[line.length - 1].time).toFixed(1);
        const area = `${d} L${lastX} ${bottom} L${firstX} ${bottom} Z`;
        return (
          <React.Fragment key={first.source + first.time}>
            <Path d={area} fill={areaColor[first.source]} />
            <Path
              d={d}
              stroke={sourceColor[first.source]}
              fill="none"
              strokeWidth={2.5}
              strokeDasharray={first.source === 'cloud' ? cloudDash : undefined}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          </React.Fragment>
        );
      }),
    [segments, x, y],
  );
  const ticks = Array.from(
    { length: Math.round((scale.high - scale.low) / scale.step) + 1 },
    (_, i) => scale.low + i * scale.step,
  );
  const picked = cursor
    ? data.findIndex(p => p.time === cursor.time && p.source === cursor.source)
    : -1;
  const index = picked < 0 ? last : picked;
  const point = data[index];
  const power = (point.watts / 1000).toFixed(3) + ' kW';
  const time = preciseClock.format(point.time);
  const source = sourceName[point.source];
  const showLegend = segments.some(line => line[0].source !== data[0].source);

  function selectAt(locationX: number) {
    if (!Number.isFinite(locationX)) return;
    const timeAtFinger =
      start + ((locationX - left) / (right - left)) * duration;
    setCursor(data[nearestIndex(data, timeAtFinger)]);
  }

  function startTouch({ nativeEvent }: GestureResponderEvent) {
    finishTouch();
    if (nativeEvent.touches.length === 1) {
      const { pageX, pageY, locationX } = nativeEvent;
      touch.current = { pageX, pageY, locationX, intent: 'pending' };
    }
    return false;
  }

  function shouldDrag({ nativeEvent }: GestureResponderEvent) {
    const origin = touch.current;
    if (
      !origin ||
      origin.intent !== 'pending' ||
      nativeEvent.touches.length !== 1
    )
      return false;
    const dx = Math.abs(nativeEvent.pageX - origin.pageX);
    const dy = Math.abs(nativeEvent.pageY - origin.pageY);
    if (Math.max(dx, dy) < 6) return false;
    if (dx > dy) return true;
    origin.intent = 'vertical';
    return false;
  }

  function inspectDrag({ nativeEvent }: GestureResponderEvent) {
    if (nativeEvent.touches.length > 1) {
      finishTouch();
      return;
    }
    const origin = touch.current;
    if (origin?.intent === 'dragging') {
      selectAt(origin.locationX + nativeEvent.pageX - origin.pageX);
    }
  }

  return (
    <>
      <View style={s.between}>
        <Text style={s.small}>kW</Text>
        <Text style={s.small}>Phone time</Text>
      </View>
      <View
        testID="live-power-gesture"
        onStartShouldSetResponderCapture={startTouch}
        onMoveShouldSetResponderCapture={shouldDrag}
        onResponderGrant={event => {
          if (!touch.current) return false;
          touch.current.intent = 'dragging';
          onDragChange?.(true);
          inspectDrag(event);
          return true;
        }}
        onResponderMove={inspectDrag}
        onResponderRelease={event => {
          inspectDrag(event);
          finishTouch();
        }}
        onResponderTerminationRequest={() =>
          touch.current?.intent !== 'dragging'
        }
        onResponderReject={finishTouch}
        onResponderTerminate={finishTouch}
        onTouchCancel={finishTouch}
      >
        <Pressable
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="Inverter AC output in kilowatts"
          accessibilityValue={{
            min: 1,
            max: data.length,
            now: index + 1,
            text: [power, time, source].join(', '),
          }}
          accessibilityHint={
            last > 0 ? 'Adjust to hear earlier or later readings.' : undefined
          }
          accessibilityActions={
            last > 0 ? [{ name: 'increment' }, { name: 'decrement' }] : []
          }
          onAccessibilityAction={({ nativeEvent }) => {
            if (nativeEvent.actionName === 'increment')
              setCursor(data[Math.min(last, index + 1)]);
            if (nativeEvent.actionName === 'decrement')
              setCursor(data[Math.max(0, index - 1)]);
          }}
          onLayout={event => {
            const nextWidth = event.nativeEvent.layout.width;
            if (nextWidth !== width) {
              finishTouch();
              setWidth(nextWidth);
            }
          }}
          onPress={event => {
            if (touch.current?.intent !== 'vertical')
              selectAt(event.nativeEvent.locationX);
            finishTouch();
          }}
        >
          <View pointerEvents="none">
            <Svg accessible={false} width="100%" height={126}>
              {ticks.map(tick => (
                <React.Fragment key={tick}>
                  <Line
                    x1={left}
                    x2={right}
                    y1={y(tick)}
                    y2={y(tick)}
                    stroke={palette.line}
                    strokeDasharray="3 4"
                  />
                  <Axis
                    x={left - 5}
                    y={y(tick) + 3}
                    textAnchor="end"
                    fontSize={10}
                    fill={palette.muted}
                  >
                    {Number((tick / 1000).toFixed(3))}
                  </Axis>
                </React.Fragment>
              ))}
              {traces}
              {segments.map(line => {
                const first = line[0];
                return (
                  line.length === 1 &&
                  first !== point && (
                    <Circle
                      key={first.source + first.time}
                      cx={x(first.time)}
                      cy={y(first.watts)}
                      r={3}
                      fill={sourceColor[first.source]}
                    />
                  )
                );
              })}
              {picked >= 0 && (
                <Line
                  x1={x(point.time)}
                  x2={x(point.time)}
                  y1={top}
                  y2={bottom}
                  stroke={palette.navy}
                  strokeDasharray="2 4"
                />
              )}
              <Circle
                cx={x(point.time)}
                cy={y(point.watts)}
                r={4}
                fill={sourceColor[point.source]}
                stroke={palette.paper}
                strokeWidth={1}
              />
            </Svg>
          </View>
        </Pressable>
      </View>
      <View style={[s.between, c.axis]}>
        <Text style={s.small}>{axisClock.format(start)}</Text>
        <Text style={s.small}>{axisClock.format(end)}</Text>
      </View>
      {showLegend && (
        <View style={c.legend}>
          {(['local', 'cloud'] as const).map(id => (
            <View key={id} style={s.inline}>
              <Svg accessible={false} width={17} height={6}>
                <Line
                  x1={0}
                  x2={17}
                  y1={3}
                  y2={3}
                  strokeWidth={3}
                  stroke={sourceColor[id]}
                  strokeDasharray={id === 'cloud' ? cloudDash : undefined}
                />
              </Svg>
              <Text style={s.small}>{sourceName[id]}</Text>
            </View>
          ))}
        </View>
      )}
      <View style={c.readout}>
        <View style={s.between}>
          <Text style={s.small}>
            {picked < 0 ? 'Latest reading' : 'Selected reading'}
          </Text>
          <Text style={s.h3}>{power}</Text>
        </View>
        <View style={s.between}>
          <Text style={s.small}>
            {source} · {time}
          </Text>
          {picked >= 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Show latest reading"
              style={s.linkTouch}
              onPress={() => setCursor(null)}
            >
              <Text style={s.link}>Show latest reading</Text>
            </Pressable>
          ) : (
            last > 0 && <Text style={s.small}>Tap or drag to inspect</Text>
          )}
        </View>
      </View>
    </>
  );
}

const c = StyleSheet.create({
  navigation: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  rangeButton: {
    flexGrow: 1,
    minWidth: 64,
    minHeight: 44,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    backgroundColor: palette.page,
  },
  activeButton: { backgroundColor: palette.mint },
  activeText: { color: palette.green, fontSize: 15, fontWeight: '700' },
  axis: { paddingLeft: left, paddingRight: 6, marginTop: -10 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 4 },
  readout: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: palette.line,
    paddingTop: 8,
    gap: 2,
  },
});
