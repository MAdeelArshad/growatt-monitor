import React from 'react';
import Renderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { FlatList, Platform, Share, Text } from 'react-native';
import { version } from '../package.json';
import type { ConnectionEntry } from '../src/model/connectionJournal';
import { ConnectionHistory } from '../src/screens/ConnectionHistory';
import { DeviceReport } from '../src/screens/Device';
import { MonitorContext } from '../src/screens/ui';
import type { MonitorModel } from '../src/model/useMonitor';

jest.mock('../src/model/useObservedPeak', () => ({useObservedPeak: jest.fn()}));

let tree: ReactTestRenderer;

function control(label: string) {
  return tree.root.findAll(
    node =>
      node.props.accessibilityLabel === label &&
      typeof node.props.onPress === 'function',
  )[0];
}

afterEach(async () => {
  if (tree) await act(async () => tree.unmount());
  jest.restoreAllMocks();
});

const sample = {
  id: 3, host: '192.168.1.12', stage: 'connect', reason: 'timeout',
  startedAt: '2026-12-28T11:03:02.000Z', lastFailedAt: '2026-12-28T11:03:12.000Z',
  attempts: 2, lastGoodAt: '2026-12-28T11:03:01.000Z',
  cloudReportAt: '2026-12-28T11:02:00.000Z', recoveredAt: null,
  elapsedMs: 4025, retryInMs: 6000,
} as const;
function context(read: () => Promise<ConnectionEntry[]>, serial = 'SYNTHETIC1') {
  return {
    diagnosticsRevision: 0, diagnosticsError: false,
    diagnosticsSerial: serial, connectionHistory: read,
  };
}
const back = jest.fn();
const dismissed = {action: Share.dismissedAction, activityType: undefined};
function screen(model: ReturnType<typeof context>) {
  return <MonitorContext.Provider value={model as MonitorModel}>
    <ConnectionHistory onBack={back} />
  </MonitorContext.Provider>;
}
const texts = () => tree.root.findAllByType(Text).map(node => node.props.children);

test('shows observed evidence and manually shares all records, including entries beyond the visible list', async () => {
  const recoveredAt = '2026-12-28T11:05:00.000Z';
  const entries = Array.from({length: 100}, (_, i) =>
    ({...sample, id: 100 - i, recoveredAt: i ? recoveredAt : null}));
  const read = async () => entries;
  const share = jest.spyOn(Share, 'share').mockResolvedValue(dismissed);
  await act(async () => { tree = Renderer.create(screen(context(read))); });
  expect(tree.root.findByType(FlatList).props.data).toHaveLength(100);
  const entry = tree.root.findAll(node => typeof node.props.onPress === 'function' &&
    node.props.accessibilityLabel?.includes('TCP connection'))[0];
  expect(entry).toBeDefined();
  await act(async () => entry.props.onPress());
  expect(texts()).toEqual(expect.arrayContaining([
    '192.168.1.12', 'Logger port', '502', 'Timed out', 'Last good local reading', 'Last known cloud measurement',
    'First failure', 'Latest failure', 'Last attempt duration', 'Retry delay after latest failure',
    '4.025 s', '6 s', 'No recovery recorded',
  ]));
  expect(share).not.toHaveBeenCalled();
  await act(async () => control('Share report').props.onPress());
  const report = share.mock.calls[0][0].message!;
  expect(report.match(/Logger address/g)).toHaveLength(100);
  expect(report).toContain('Logger port: 502');
  expect(report).toContain('App version: ' + version);
  expect(report).toContain(Platform.OS === 'ios' ? 'iOS' : 'Android');
  for (const value of [sample.startedAt, sample.lastFailedAt, sample.lastGoodAt, sample.cloudReportAt, recoveredAt, '2 attempts']) {
    expect(report).toContain(value);
  }
  expect(report).not.toContain('SYNTHETIC1');
});

test('shares only recognized values when a stored row contains unexpected data', async () => {
  const secret = 'secret-auth-text';
  const unsafe = {
    ...sample, host: '192.168.1.1/' + secret, reason: secret, stage: secret,
    cloudReportAt: secret, accountId: secret, rawError: secret,
  } as unknown as ConnectionEntry;
  const share = jest.spyOn(Share, 'share').mockResolvedValue(dismissed);
  await act(async () => { tree = Renderer.create(screen(context(async () => [unsafe]))); });
  await act(async () => control('Share report').props.onPress());
  const report = share.mock.calls[0][0].message!;
  expect(report).not.toContain(secret);
  expect(report).toContain('Unknown');
});

test('hides old entries on account switch and ignores their late refresh', async () => {
  let complete!: (entries: ConnectionEntry[]) => void;
  const pending = new Promise<ConnectionEntry[]>(resolve => { complete = resolve; });
  const read = jest.fn().mockResolvedValueOnce([sample]).mockReturnValueOnce(pending);
  const first = context(read);
  await act(async () => { tree = Renderer.create(screen(first)); });
  expect(control('Share report')).toBeDefined();
  await act(async () => tree.update(screen({...first, diagnosticsRevision: 1})));
  await act(async () => tree.update(screen(context(async () => [], 'SYNTHETIC2'))));
  await act(async () => complete([sample]));
  expect(texts()).toContain('No local connection failures recorded on this phone.');
  expect(control('Share report')).toBeUndefined();
});

test('distinguishes unreadable history from an empty history and lets the reader retry', async () => {
  const read = jest.fn().mockRejectedValueOnce(new Error('private-raw-error')).mockResolvedValueOnce([]);
  await act(async () => { tree = Renderer.create(screen(context(read))); });
  expect(texts()).toContain('Could not read connection history from this phone.');
  expect(texts()).not.toContain('No local connection failures recorded on this phone.');
  expect(texts()).not.toContain('private-raw-error');
  await act(async () => control('Try again').props.onPress());
  expect(texts()).toContain('No local connection failures recorded on this phone.');
});

test('warns when some evidence could not be saved and keeps recorded entries accessible', async () => {
  const model = {...context(async () => [sample]), diagnosticsError: true};
  await act(async () => { tree = Renderer.create(screen(model)); });
  expect(texts()).toContain('Some connection history could not be saved on this phone.');
  expect(control('Share report')).toBeDefined();
});

test.each(['Local logger', 'Growatt Cloud'])('%s offers connection history under Diagnostics even without readings', async source => {
  const open = jest.fn();
  const model: Pick<MonitorModel, 'expanded'> = {expanded: {solar: false}};
  await act(async () => {
    tree = Renderer.create(
      <MonitorContext.Provider value={model as MonitorModel}>
        <DeviceReport
          report={{source, groups: [], groupTime: () => null}}
          controls={null}
          onOpenConnectionHistory={open}
        />
      </MonitorContext.Provider>,
    );
  });
  await act(async () => control('Diagnostics').props.onPress());
  expect(control('Connection history')).toBeDefined();
  await act(async () => control('Connection history').props.onPress());
  expect(open).toHaveBeenCalledTimes(1);
});
