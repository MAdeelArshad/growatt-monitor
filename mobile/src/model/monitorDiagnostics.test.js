import { MonitorController } from './controller';
import { emptyReadings } from './store';

const target = { serial: 'SYNTHETIC1', host: '192.168.1.40' };
const lastGood = '2026-12-29T06:44:00.000Z';
const cloudTime = '2026-12-29T06:43:00.000Z';
const failure = {
  stage: 'connect',
  reason: 'timeout',
  elapsedMs: 4010,
  retryInMs: 3000,
};
const tick = () => new Promise(resolve => setImmediate(resolve));

async function running() {
  let publish;
  const sample = { at: lastGood, acW: 123 };
  const store = {
    initialize: async () => ({
      ...emptyReadings(),
      sample,
      target,
      expanded: {},
    }),
    preferences: async () => ({ expanded: {}, setupDone: true }),
    recordConnectionFailure: jest.fn().mockResolvedValue(undefined),
    observeCloudReport: jest.fn().mockResolvedValue(false),
    recoverConnection: jest.fn().mockResolvedValue(true),
    connectionHistory: jest.fn().mockResolvedValue([]),
    record: async (_serial, next) => ({
      ...emptyReadings(),
      sample: next.sample,
    }),
  };
  const model = new MonitorController(() => store, {
    monitor: async (_target, signal, update) => {
      publish = update;
      await new Promise(resolve =>
        signal.addEventListener('abort', resolve, { once: true }),
      );
    },
  });
  model.setAccountSerial(target.serial);
  model.setForeground(true);
  await tick();
  return { model, store, send: next => publish(next) };
}

test('a failed local attempt records the last local and cloud measurements; recovery requires fresh power', async () => {
  const { model, store, send } = await running();
  try {
    model.setCloudReport(target.serial, cloudTime);
    await send({
      status: 'unreachable',
      failure,
      message: 'unsanitized detail',
    });
    expect(store.recordConnectionFailure).toHaveBeenCalledWith(
      target.serial,
      target.host,
      failure,
      lastGood,
      cloudTime,
      expect.any(String),
    );
    await send({ status: 'connecting' });
    await send({ status: 'live', sample: { at: lastGood, acW: 0 } });
    expect(store.recoverConnection).not.toHaveBeenCalled();
    const at = new Date().toISOString();
    await send({ status: 'live', sample: { at, acW: 0 } });
    expect(store.recoverConnection).toHaveBeenCalledWith(
      target.serial,
      at,
      cloudTime,
    );
    await send({ status: 'live', sample: { at, acW: 0 } });
    expect(store.recoverConnection).toHaveBeenCalledTimes(1);
  } finally {
    model.setForeground(false);
  }
});

test('a background cancellation does not record a failure and a journal write error does not stop monitoring', async () => {
  const { model, store, send } = await running();
  store.recordConnectionFailure.mockRejectedValueOnce(new Error('disk'));
  await send({ status: 'unreachable', failure });
  expect(model.snapshot()).toMatchObject({
    status: 'unreachable',
    diagnosticsError: true,
  });
  model.setForeground(false);
  await send({ status: 'unreachable', failure });
  expect(store.recordConnectionFailure).toHaveBeenCalledTimes(1);
  expect(model.snapshot().status).toBe('paused');
});

test('an account switch hides a pending history read and ignores another account’s cloud date', async () => {
  const { model, store, send } = await running();
  try {
    model.setCloudReport('OTHER00001', cloudTime);
    model.setCloudReport(target.serial, 'untrusted value');
    await send({ status: 'unreachable', failure });
    expect(store.recordConnectionFailure.mock.calls[0][4]).toBeNull();
    let complete;
    store.connectionHistory.mockImplementation(
      () =>
        new Promise(resolve => {
          complete = resolve;
        }),
    );
    const old = model.connectionHistory();
    model.setAccountSerial('OTHER00001');
    complete([{ id: 7 }]);
    expect(await old).toEqual([]);
    expect(model.snapshot().diagnosticsSerial).toBe('OTHER00001');
  } finally {
    model.setForeground(false);
  }
});
