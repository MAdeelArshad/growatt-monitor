import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { AppState, FlatList, Text } from 'react-native';
import { CloudContext } from '../src/screens/Cloud';
import { Events } from '../src/screens/Events';
import { ClockContext, MonitorContext } from '../src/screens/ui';

jest.mock('../src/cloud/useGrowattCloud', () => ({ loginUrl: jest.fn() }));
jest.mock('../src/model/useObservedPeak', () => ({useObservedPeak: jest.fn()}));
const serial = 'TEST000001',
  now = Date.parse('2026-01-03T10:00:00Z');
const started = '2026-01-02T11:00:00.000Z';
const localEvent = {
  id: 'one',
  kind: 'fault',
  code: 302,
  subcode: 7,
  startedAt: started,
  lastSeenAt: started,
  endedAt: null,
};
const local = {
  events: [localEvent],
  target: { serial },
  groups: [],
  since: started,
  faultAt: started,
};
const report = {
  serial,
  at: '2026-01-03T10:00:00Z',
  plantTime: '2026-01-03 11:00:00',
  alarmDay: '2026-01-02',
  alarms: [
    {
      message: 'Reported trip',
      code: 302,
      kind: 'fault',
      subcode: 7,
      started: '2026-01-02T12:00:00+01:00',
      ended: null,
    },
  ],
};
const remote = { account: { serial, region: 'global' }, cloud: report };
let tree;
async function show(cloud, model = local) {
  const element = (
    <ClockContext.Provider value={now}>
      <MonitorContext.Provider value={model}>
        <CloudContext.Provider value={cloud}>
          <Events />
        </CloudContext.Provider>
      </MonitorContext.Provider>
    </ClockContext.Provider>
  );
  await act(async () => {
    if (tree) tree.update(element);
    else tree = Renderer.create(element);
  });
}
const texts = () => tree.root.findAllByType(Text).map(t => t.props.children);
const control = label =>
  tree.root.findAll(
    n =>
      n.props.accessibilityLabel === label &&
      typeof n.props.onPress === 'function',
  )[0];
afterEach(async () => {
  if (tree) await act(async () => tree.unmount());
  tree = undefined;
});

test('keeps local and saved cloud evidence together during a history error, merges only a confirmed match', async () => {
  const alarmHistory = jest
    .fn()
    .mockRejectedValue(new Error('untrusted server error'));
  await show({ ...remote, alarmHistory });
  expect(alarmHistory).toHaveBeenCalledWith(
    '2025-12-05',
    '2026-01-03',
    expect.anything(),
  );
  expect(texts()).toContain('Local logger + Growatt Cloud');
  expect(texts()).toContain('Reported trip');
  expect(texts()).toContain('Cloud history checked for 1 of 30 days.');
  expect(texts()).toContain('Could not refresh cloud alarm history.');
  expect(texts()).not.toContain('untrusted server error');
  expect(tree.root.findByType(FlatList).props.data).toHaveLength(1);
});

test('preserves differing subcodes, ambiguous candidates, unzoned alarms and severity differences', async () => {
  const alarm = report.alarms[0];
  const alarms = [
    alarm,
    { ...alarm, message: 'Second same-time alarm' },
    { ...alarm, subcode: 8 },
    { ...alarm, kind: 'warning' },
    { ...alarm, started: '2026-01-02 12:00:00' },
    { ...alarm, kind: undefined },
  ];
  await show({
    ...remote,
    alarmHistory: async () => ({ days: [{ day: '2026-01-02', alarms }] }),
  });
  expect(tree.root.findByType(FlatList).props.data).toHaveLength(7);
  expect(texts()).not.toContain('Local logger + Growatt Cloud');
  expect(texts()).toContain('Local logger');
  expect(texts()).toContain('Growatt Cloud');
});

test('older windows remain inspectable without claiming an incomplete window was clear', async () => {
  let finish;
  const read = jest
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise(r => {
          finish = r;
        }),
    )
    .mockResolvedValue({ days: [] });
  await show({ ...remote, alarmHistory: read });
  expect(control('Next 30 days').props.disabled).toBe(true);
  await act(async () => control('Previous 30 days').props.onPress());
  expect(read).toHaveBeenLastCalledWith(
    '2025-11-05',
    '2025-12-04',
    expect.anything(),
  );
  expect(read.mock.calls[0][2].aborted).toBe(true);
  await act(async () =>
    finish({ days: [{ day: '2026-01-02', alarms: report.alarms }] }),
  );
  expect(tree.root.findByType(FlatList).props.data).toHaveLength(0);
  expect(texts()).toContain('Cloud history checked for 0 of 30 days.');
  expect(texts()).not.toContain('No events recorded');
});

test('an account change hides previous-device local and cloud records immediately', async () => {
  const newest = jest.fn().mockResolvedValue({ days: [] });
  await show({ ...remote, alarmHistory: newest });
  await show({
    ...remote,
    account: { serial: 'TEST000002', region: 'global' },
    alarmHistory: newest,
  });
  expect(tree.root.findByType(FlatList).props.data).toHaveLength(0);
  expect(texts()).not.toContain('Reported trip');
});

test('waits for the server deadline and resumes a partial window only while foregrounded', async () => {
  jest.useFakeTimers();
  jest.setSystemTime(now);
  const read = jest
    .fn()
    .mockResolvedValueOnce({ days: [], retryAt: now + 60000 })
    .mockResolvedValueOnce({ days: [{ day: '2026-01-01', alarms: [] }] });
  try {
    await show({ ...remote, alarmHistory: read });
    const onChange = AppState.addEventListener.mock.calls
      .filter(([name]) => name === 'change')
      .at(-1)[1];
    await act(async () => jest.advanceTimersByTime(59000));
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => onChange('background'));
    await act(async () => jest.advanceTimersByTime(2000));
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => onChange('active'));
    expect(read).toHaveBeenCalledTimes(2);
    expect(texts()).toContain('Cloud history checked for 2 of 30 days.');
  } finally {
    jest.useRealTimers();
  }
});
