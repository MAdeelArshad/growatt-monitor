import React from 'react';
import Renderer, {act} from 'react-test-renderer';
import {readCloudPeak} from './cloudCache';
import {useObservedPeak} from './useObservedPeak';

jest.mock('./cloudCache', () => ({readCloudPeak: jest.fn()}));
const now = Date.parse('2026-12-29T07:30:00Z');
const account = {region: 'us', serial: 'INVERTER'};
const at = '2026-12-29T06:12:00.000Z';
const report = {serial: account.serial, acW: null, receivedAt: new Date(now).toISOString(),
  at: new Date(now).toISOString(), lastPower: {at, acW: 425.5}};
let tree, result, receive, monitor, stop;

function Probe({account: selected, cloud, clock, time}) {
  result = useObservedPeak(monitor, selected, cloud, clock, time);
  return null;
}
async function render(props = {}) {
  await act(async () => {
    const element = <Probe account={account} cloud={report} clock={300} time={now} {...props} />;
    if (tree) tree.update(element);
    else tree = Renderer.create(element);
  });
}
beforeEach(() => {
  readCloudPeak.mockReset().mockResolvedValue(null);
  stop = jest.fn();
  monitor = {ready: true, watchLocalPeak: jest.fn((_serial, _start, _now, callback) => { receive = callback; return stop; })};
});
afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = null;
});

test('combines both measured sources, preserves the original cloud time and keeps the earliest equal maximum', async () => {
  await render();
  expect(result).toEqual({acW: 425.5, at, source: 'cloud'});
  expect(monitor.watchLocalPeak).toHaveBeenCalledWith(account.serial, '2026-12-28T19:00:00.000Z', now, expect.any(Function));
  await act(async () => { receive({acW: 425.5, at, source: 'local'}); });
  expect(result.source).toBe('local');
  await act(async () => { receive({acW: 9000, at: '2026-12-28T18:59:59Z', source: 'local'}); });
  await render({cloud: {...report, at: '2026-12-29T06:00:00Z', acW: 425.5}});
  expect(result).toEqual({acW: 425.5, at: '2026-12-29T06:00:00.000Z', source: 'cloud'});
  await render({cloud: {...report, at: '2026-12-29T07:00:00Z', acW: 30}, time: now + 5000});
  expect(result.at).toBe('2026-12-29T06:00:00.000Z');
  expect(monitor.watchLocalPeak).toHaveBeenCalledTimes(1);
  expect(readCloudPeak).toHaveBeenCalledTimes(1);
  await render({time: Date.parse('2026-12-29T19:00:00Z')});
  expect(result).toBeNull();
  expect(stop).toHaveBeenCalledTimes(1);
});

test('withholds a peak without a plant day and ignores delayed reads from the previous account or day', async () => {
  let finish;
  readCloudPeak.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await render({clock: undefined});
  expect(result).toBeNull();
  expect(readCloudPeak).not.toHaveBeenCalled();
  await render({cloud: {...report, lastPower: undefined, acW: 0}});
  expect(result?.acW).toBe(0);
  await render({account: {...account, region: 'eu'}, cloud: null});
  expect(result).toBeNull();
  await act(async () => { finish({acW: 5000, at, source: 'cloud'}); });
  expect(result).toBeNull();
  await render({account: {...account, serial: 'OTHER'}, cloud: report});
  expect(result).toBeNull();
});
