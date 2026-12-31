import React from 'react';
import Renderer, {act} from 'react-test-renderer';
import {AppState} from 'react-native';
import {usePlantOverviewTotals} from './usePlantOverviewTotals';

jest.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: jest.fn(),
  },
}));

const now = Date.parse('2026-12-28T09:00:00Z');
const december = '2026-12';
const january = '2027-01';
let result;
let tree;
let appStateListeners;

function Probe({month, includeYear, read}) {
  result = usePlantOverviewTotals(month, includeYear, read);
  return null;
}

async function render(props) {
  await act(async () => {
    const element = <Probe month={december} includeYear={false} {...props} />;
    if (tree) tree.update(element);
    else tree = Renderer.create(element);
  });
}

function changeAppState(state) {
  AppState.currentState = state;
  for (const listener of appStateListeners) listener(state);
}

function deferred() {
  let resolve;
  const promise = new Promise(complete => { resolve = complete; });
  return {promise, resolve};
}

beforeEach(() => {
  jest.useFakeTimers({now});
  AppState.currentState = 'active';
  appStateListeners = new Set();
  AppState.addEventListener.mockImplementation((event, listener) => {
    if (event === 'change') appStateListeners.add(listener);
    return {remove: () => appStateListeners.delete(listener)};
  });
});

afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = null;
  jest.useRealTimers();
});

test('keeps one read through live sample updates and preserves a measured zero and a missing year', async () => {
  const pending = deferred();
  const read = jest.fn(() => pending.promise);
  await render({read, sample: {acW: 200}});
  expect(result.loading).toBe(true);
  await render({read, sample: {acW: 250}});
  await act(async () => pending.resolve({month: {kwh: 0, retrievedAt: now}, year: null}));
  await render({read, sample: {acW: 300}});

  expect(read).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith(december, true, expect.anything());
  expect(result).toMatchObject({month: {kwh: 0, retrievedAt: now}, year: null, loading: false});
});

test('expanding or hiding the annual total reuses the same plant read', async () => {
  const month = {kwh: 32, retrievedAt: now};
  const year = {kwh: 487, retrievedAt: now};
  const request = deferred();
  const read = jest.fn(() => request.promise);
  await render({read});
  const signal = read.mock.calls[0][2];
  await render({read, includeYear: true});
  expect(signal.aborted).toBe(false);
  await act(async () => request.resolve({month, year}));
  expect(result).toMatchObject({month, year});
  await render({read, includeYear: false});
  expect(result).toMatchObject({month, year: null});
  expect(read).toHaveBeenCalledTimes(1);
});

test('aborts an active read in the background and resumes on foregrounding', async () => {
  const pending = deferred();
  const resumed = {month: {kwh: 52, retrievedAt: now}, year: null};
  const read = jest.fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue(resumed);
  await render({read});
  const signal = read.mock.calls[0][2];

  await act(async () => changeAppState('background'));
  expect(signal.aborted).toBe(true);
  await act(async () => pending.resolve({month: {kwh: 99, retrievedAt: now}, year: null}));
  expect(result.month).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);

  await act(async () => changeAppState('active'));
  expect(read).toHaveBeenCalledTimes(2);
  expect(result).toMatchObject(resumed);
});

test.each(['reader', 'month'])('discards a late response after changing the %s', async changed => {
  const pending = deferred();
  const stale = {month: {kwh: 80, retrievedAt: now}, year: null};
  const current = {month: {kwh: 2, retrievedAt: now}, year: null};
  const originalRead = jest.fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue(current);
  const read = changed === 'reader' ? jest.fn().mockResolvedValue(current) : originalRead;
  const month = changed === 'month' ? january : december;

  await render({read: originalRead});
  const signal = originalRead.mock.calls[0][2];
  await render({read, month});
  expect(signal.aborted).toBe(true);
  expect(read).toHaveBeenLastCalledWith(month, true, expect.anything());
  expect(result).toMatchObject(current);

  await act(async () => pending.resolve(stale));
  expect(result).toMatchObject(current);
});

test('schedules the next read for the retry time returned by the API', async () => {
  const delay = 2 * 60 * 60_000;
  const read = jest.fn()
    .mockResolvedValueOnce({month: null, year: null, retryAt: now + delay})
    .mockResolvedValue({month: {kwh: 7, retrievedAt: now + delay}, year: null});
  await render({read});
  expect(result).toMatchObject({month: null, year: null, loading: false});

  await act(async () => changeAppState('background'));
  await act(async () => jest.advanceTimersByTime(delay / 2));
  expect(read).toHaveBeenCalledTimes(1);

  await act(async () => changeAppState('active'));
  await act(async () => jest.advanceTimersByTime(delay / 2 - 1));
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => jest.advanceTimersByTime(1));
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.month).toEqual({kwh: 7, retrievedAt: now + delay});
});

test('refreshes a four-minute-old cached card at its original expiry across background and resume', async () => {
  const previous = {kwh: 33, retrievedAt: now - 240000};
  const updated = {kwh: 37, retrievedAt: now + 60000};
  const read = jest.fn()
    .mockResolvedValueOnce({month: previous, year: null, refreshAt: now + 60000})
    .mockResolvedValue({month: updated, year: null, refreshAt: now + 360000});
  await render({read});
  expect(result.month).toEqual(previous);
  await act(async () => changeAppState('background'));
  await act(async () => jest.advanceTimersByTime(55000));
  await act(async () => changeAppState('active'));
  await act(async () => jest.advanceTimersByTime(4999));
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => jest.advanceTimersByTime(1));
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.month).toEqual(updated);
});
