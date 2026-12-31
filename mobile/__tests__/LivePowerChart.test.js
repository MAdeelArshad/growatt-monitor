import React from 'react';
import { Text } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import Renderer, { act } from 'react-test-renderer';
import { preciseClock } from '../../web/format';
import { Chart } from '../src/screens/Chart';

const startedAt = Date.parse('2026-12-28T08:00:00Z');
const now = startedAt + 30_000;
const measure = (seconds, acW, source = 'local', breakBefore = false) => ({
  at: startedAt + seconds * 1000,
  acW,
  source,
  breakBefore,
});
const mixedReadings = [
  measure(3, 1050),
  measure(6, 1375),
  measure(22, 1680, 'cloud', true),
  measure(28, 2075, 'cloud'),
];

let tree;

async function show(points, onDragChange) {
  await act(async () => {
    const element = (
      <Chart
        session={{ startedAt, points }}
        now={now}
        onDragChange={onDragChange}
      />
    );
    if (tree) tree.update(element);
    else tree = Renderer.create(element);
  });
}

function plot() {
  return tree.root.findAll(
    node =>
      node.props.accessibilityLabel === 'Inverter AC output in kilowatts' &&
      typeof node.props.onAccessibilityAction === 'function',
  )[0];
}

function gesture() {
  return tree.root.findAllByProps({ testID: 'live-power-gesture' })[0].props;
}

function touch(locationX, locationY, active = true) {
  const contact = {
    locationX,
    locationY,
    pageX: 24 + locationX,
    pageY: 100 + locationY,
  };
  return { nativeEvent: { ...contact, touches: active ? [contact] : [] } };
}

afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = null;
});

test('waits without displaying a graph and draws a real zero as an isolated reading', async () => {
  await show([]);
  const display = tree.root
    .findAllByType(Text)
    .map(node => node.props.children);
  expect(display).toContain('Live AC output');
  expect(display).toContain('Up to 15 minutes');
  expect(display).toContain('Waiting for a new inverter reading.');
  expect(tree.root.findAllByType(Svg)).toHaveLength(0);

  const zero = measure(5, 0);
  await show([zero]);
  expect(tree.root.findAllByType(Path)).toHaveLength(0);
  expect(tree.root.findAllByType(Circle)).toHaveLength(1);
  expect(plot().props.accessibilityValue).toEqual({
    min: 1,
    max: 1,
    now: 1,
    text: `0.000 kW, ${preciseClock.format(zero.at)}, Local Wi-Fi`,
  });
});

test('draws separate paths across breaks and announces the selected measurement and source', async () => {
  const points = mixedReadings;
  await show(points);
  const paths = tree.root.findAllByType(Path).map(node => node.props);
  const lines = paths.filter(path => path.fill === 'none');
  const areas = paths.filter(path => path.fill !== 'none');
  expect(lines).toHaveLength(2);
  expect(areas).toHaveLength(2);
  for (const [i, area] of areas.entries()) {
    expect(area.d.startsWith(lines[i].d + ' ')).toBe(true);
    expect(area.d).toMatch(/Z$/);
  }
  expect(plot().props.accessibilityRole).toBe('adjustable');
  expect(plot().props.accessibilityValue).toEqual({
    min: 1,
    max: 4,
    now: 4,
    text: `2.075 kW, ${preciseClock.format(points[3].at)}, Growatt Cloud`,
  });
  const adjust = async actionName => {
    await act(async () =>
      plot().props.onAccessibilityAction({ nativeEvent: { actionName } }),
    );
  };
  await adjust('decrement');
  await adjust('decrement');
  expect(plot().props.accessibilityValue).toMatchObject({
    now: 2,
    text: `1.375 kW, ${preciseClock.format(points[1].at)}, Local Wi-Fi`,
  });
  await adjust('increment');
  expect(plot().props.accessibilityValue).toMatchObject({
    now: 3,
    text: `1.680 kW, ${preciseClock.format(points[2].at)}, Growatt Cloud`,
  });

  await act(async () =>
    plot().props.onPress({ nativeEvent: { locationX: 90 } }),
  );
  expect(plot().props.accessibilityValue).toMatchObject({ now: 2 });

  await show(points.slice(3));
  expect(plot().props.accessibilityValue).toMatchObject({
    max: 1,
    now: 1,
    text: `2.075 kW, ${preciseClock.format(points[3].at)}, Growatt Cloud`,
  });
});

test('follows a horizontal drag across the gap, clamps to observed readings and retains the selection', async () => {
  const dragChanged = jest.fn();
  await show(mixedReadings, dragChanged);
  const highlightX = () =>
    tree.root.findAllByType(Circle).find(node => node.props.strokeWidth === 1)
      .props.cx;
  const latestX = highlightX();

  const start = touch(67, 50);
  const firstMove = touch(100, 51);
  expect(gesture().onStartShouldSetResponderCapture(start)).toBe(false);
  expect(gesture().onMoveShouldSetResponderCapture(firstMove)).toBe(true);
  await act(async () => gesture().onResponderGrant(firstMove));
  expect(plot().props.accessibilityValue).toMatchObject({ now: 2 });
  expect(dragChanged.mock.calls).toEqual([[true]]);
  const localX = highlightX();
  expect(localX).toBeLessThan(latestX);

  await act(async () => gesture().onResponderMove(touch(146, 52)));
  expect(plot().props.accessibilityValue).toMatchObject({ now: 2 });
  await act(async () => gesture().onResponderMove(touch(180, 52)));
  expect(plot().props.accessibilityValue).toMatchObject({
    now: 3,
    text: `1.680 kW, ${preciseClock.format(
      mixedReadings[2].at,
    )}, Growatt Cloud`,
  });

  expect(highlightX()).toBeGreaterThan(localX);

  await act(async () => gesture().onResponderMove(touch(340, 52)));
  expect(plot().props.accessibilityValue).toMatchObject({ now: 4 });
  await act(async () => gesture().onResponderMove(touch(-35, 52)));
  expect(plot().props.accessibilityValue).toMatchObject({ now: 1 });
  await act(async () => gesture().onResponderMove(touch(100, 52)));
  expect(plot().props.accessibilityValue).toMatchObject({ now: 2 });
  await act(async () => gesture().onResponderRelease(touch(100, 52, false)));
  expect(plot().props.accessibilityValue).toMatchObject({ now: 2 });
  expect(highlightX()).toBe(localX);
  expect(dragChanged.mock.calls).toEqual([[true], [false]]);

  const [latest] = tree.root.findAll(
    node =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === 'Show latest reading' &&
      typeof node.props.onPress === 'function',
  );
  expect(latest).toBeDefined();
  await act(async () => latest.props.onPress());
  expect(plot().props.accessibilityValue).toMatchObject({ now: 4 });
  expect(highlightX()).toBe(latestX);
});

test('leaves a vertical swipe to the scrolling parent without changing the selected reading', async () => {
  const dragChanged = jest.fn();
  await show(mixedReadings, dragChanged);
  await act(async () =>
    plot().props.onPress({ nativeEvent: { locationX: 90 } }),
  );
  expect(plot().props.accessibilityValue).toMatchObject({ now: 2 });
  expect(gesture().onStartShouldSetResponderCapture(touch(100, 50))).toBe(
    false,
  );
  expect(gesture().onMoveShouldSetResponderCapture(touch(103, 51))).toBe(false);
  expect(gesture().onMoveShouldSetResponderCapture(touch(102, 84))).toBe(false);
  expect(gesture().onMoveShouldSetResponderCapture(touch(200, 100))).toBe(
    false,
  );
  expect(plot().props.accessibilityValue).toMatchObject({ now: 2 });
  expect(dragChanged).not.toHaveBeenCalled();
});
