import { eventTimeline } from './eventTimeline';

test('absolute event starts stay newest first across a repeated plant clock hour', () => {
  const events = [
    {...local, id:'earlier', startedAt:'2026-11-01T05:55:00Z'},
    {...local, id:'later', startedAt:'2026-11-01T06:10:00Z'},
  ];
  const entries = eventTimeline(events, [], 'TEST000001', 'America/New_York', '2026-11-01', '2026-11-01');
  expect(entries.map(entry => entry.local.id)).toEqual(['later','earlier']);
});

const startedAt = '2026-01-03T22:30:00.000Z',
  endedAt = '2026-01-03T22:35:00.000Z';
const local = {
  id: 'one',
  kind: 'fault',
  code: 302,
  subcode: 7,
  startedAt,
  lastSeenAt: endedAt,
  endedAt,
};
const alarm = {
  kind: 'fault',
  code: 302,
  message: 'Grid',
  started: startedAt,
  ended: endedAt,
};
function timeline(locals, alarms, day = '2026-01-04') {
  return eventTimeline(locals, [{ day, alarms }], 'TEST000001', 120, day, day);
}
test('uses plant dates for local boundaries and sorts reports newest first, including undated alarms', () => {
  const later = { ...local, id: 'two', startedAt: '2026-01-04T11:00:00Z' };
  const earlier = { ...local, id: 'three', startedAt: '2026-01-02T23:00:00Z' };
  const result = timeline(
    [local, later, earlier],
    [{ ...alarm, started: null }],
  );
  expect(result.map(item => item.local?.id)).toEqual(['two', 'one', undefined]);
  expect(result[2].cloud.message).toBe('Grid');
});
test('a unique same-kind fault with a matching reported end can corroborate missing cloud subcode', () => {
  expect(timeline([local], [alarm])).toHaveLength(1);
  expect(timeline([local], [{ ...alarm, ended: null }])).toHaveLength(2);
  expect(timeline([local], [{ ...alarm, subcode: 2 }])).toHaveLength(2);
  expect(timeline([local, { ...local, id: 'two' }], [alarm])).toHaveLength(3);
});
