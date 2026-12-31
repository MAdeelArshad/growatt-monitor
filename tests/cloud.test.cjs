const {test} = require('node:test');
const assert = require('node:assert/strict');
const {mkdtempSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {setImmediate: nextTurn} = require('node:timers/promises');
const {CloudSync} = require('../dist/server/cloud.js');
const {Store} = require('../dist/server/store.js');

const env = {
  SUPABASE_URL: 'https://monitor.example/',
  SUPABASE_PUBLISHABLE_KEY: 'publishable-test-key',
  GROWATT_INGEST_TOKEN: 'a'.repeat(64),
};

function sample(sequence = 0) {
  const at = new Date(Date.UTC(2020, 0, 1) + sequence * 3000).toISOString();
  return {at, acW: sequence, pvW: sequence, todayKwh: null, energyAt: null, gridHz: 50, phaseV: 230, state: 1};
}

test('lost confirmation replays the identical keyed records after a SQLite and worker restart', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'growatt-cloud-'));
  const db = join(directory, 'local.sqlite');
  let store = new Store(db);
  let cloud;
  t.after(async () => {
    await cloud?.stop();
    store.close();
    rmSync(directory, {recursive: true, force: true});
  });
  const measured = sample();
  store.saveSample(measured);
  store.saveCodes({fault: 1, faultSub: 3, warning: 0, warningSub: 0}, measured.at);
  const observation = {groupId: 'grid', at: measured.at, values: {rV: 232.1}};
  store.saveObservation(observation);
  const expected = [{kind: 'sample', payload: measured}, {kind: 'event', payload: store.events()[0]},
    {kind: 'observation', payload: observation}];
  const requests = [];
  const remoteRows = new Map();
  const request = async (url, options) => {
    requests.push({url, options});
    for (const {kind, payload} of JSON.parse(options.body).records) {
      remoteRows.set(kind + '/' + (payload.groupId ?? '') + '/' + (payload.at ?? payload.id), payload);
    }
    if (requests.length === 1) throw new Error('Connection lost after the remote commit');
    return Response.json(expected.length);
  };
  cloud = new CloudSync(store, env, request);
  cloud.start();
  await nextTurn();
  assert.deepEqual(cloud.status(), {status: 'error', pending: expected.length, lastSyncedAt: null});
  await cloud.stop();
  store.close();
  store = new Store(db);
  cloud = new CloudSync(store, env, request);
  assert.equal(cloud.status().status, 'pending');
  cloud.start();
  await nextTurn();
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, 'https://monitor.example/rest/v1/rpc/ingest_growatt_batch');
  const options = requests[0].options;
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  assert.deepEqual(options.headers, {'Content-Type': 'application/json', apikey: env.SUPABASE_PUBLISHABLE_KEY,
    'x-growatt-token': env.GROWATT_INGEST_TOKEN});
  assert.deepEqual(JSON.parse(options.body), {records: expected});
  assert.equal(requests[1].options.body, options.body);
  assert.deepEqual([...remoteRows.values()], expected.map(row => row.payload));
  const syncedAt = store.lastSyncedAt();
  assert.ok(Number.isFinite(Date.parse(syncedAt)));
  assert.deepEqual(cloud.status(), {status: 'synced', pending: 0, lastSyncedAt: syncedAt});
  store.saveSample(sample(1));
  assert.deepEqual(cloud.status(), {status: 'pending', pending: 1, lastSyncedAt: syncedAt});
});

test('drains the backlog in FIFO batches and retains an event revised during upload', async (t) => {
  const store = new Store(':memory:');
  const batches = [];
  const firstRequest = Promise.withResolvers();
  const cloud = new CloudSync(store, env, async (_url, options) => {
    const {records} = JSON.parse(options.body);
    batches.push(records);
    if (batches.length === 1) await firstRequest.promise;
    return Response.json(records.length);
  });
  t.after(async () => { firstRequest.resolve(); await cloud.stop(); store.close(); });
  const codes = {fault: 2, faultSub: 0, warning: 0, warningSub: 0};
  store.saveCodes(codes, sample().at);
  for (let i = 0; i < 403; i++) store.saveSample(sample(i));
  cloud.start();
  cloud.start();
  await nextTurn();
  assert.equal(batches.length, 1);
  store.saveCodes({...codes, fault: 0}, sample(403).at);
  firstRequest.resolve();
  await nextTurn();
  assert.deepEqual(batches.map(batch => batch.length), [200, 200, 5]);
  const rows = batches.flat();
  const firstEvent = rows[0].payload;
  assert.equal(firstEvent.endedAt, null);
  assert.deepEqual(rows.slice(1, -1).map(row => row.payload), Array.from({length: 403}, (_, i) => sample(i)));
  assert.deepEqual(rows.at(-1).payload, {...firstEvent, endedAt: sample(403).at});
  assert.equal(cloud.status().pending, 0);
});

test('invalid confirmations retain the batch through capped retries and a subsequent recovery', async (t) => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const store = new Store(':memory:');
  store.saveSample(sample());
  const replies = [() => new Response(null, {status: 503}), () => Response.json(0), () => Response.json('1'),
    () => new Response('invalid json'), () => Response.json(2), () => Response.json(null), () => Response.json(false)];
  let attempts = 0;
  const cloud = new CloudSync(store, env, async () => {
    const reply = replies[attempts++];
    return reply ? reply() : Response.json(1);
  });
  t.after(async () => { await cloud.stop(); store.close(); });
  cloud.start();
  for (const [index, wait] of [15000, 30000, 60000, 120000, 240000, 300000, 300000].entries()) {
    await nextTurn();
    assert.deepEqual(cloud.status(), {status: 'error', pending: 1, lastSyncedAt: null});
    t.mock.timers.tick(wait - 1);
    await nextTurn();
    assert.equal(attempts, index + 1);
    t.mock.timers.tick(1);
  }
  await nextTurn();
  assert.equal(attempts, 8);
  assert.equal(cloud.status().status, 'synced');
  store.saveSample(sample(1));
  t.mock.timers.tick(15000);
  await nextTurn();
  assert.equal(attempts, 9);
  assert.equal(store.pendingCount(), 0);
});

test('shutdown aborts a hanging request and leaves its batch pending', async (t) => {
  const store = new Store(':memory:');
  store.saveSample(sample());
  let active;
  const cloud = new CloudSync(store, env, (_url, {signal}) => {
    active = signal;
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}));
  });
  t.after(async () => { await cloud.stop(); store.close(); });
  cloud.start();
  assert.equal(active.aborted, false);
  await cloud.stop();
  assert.equal(active.aborted, true);
  assert.deepEqual(cloud.status(), {status: 'pending', pending: 1, lastSyncedAt: null});
});

test('an oversized acknowledgment leaves the upload queued', async (t) => {
  const store = new Store(':memory:');
  store.saveSample(sample());
  const cloud = new CloudSync(store, env, async () => new Response(' '.repeat(32) + '1'));
  t.after(async () => { await cloud.stop(); store.close(); });
  cloud.start();
  await nextTurn();
  assert.equal(cloud.status().status, 'error');
  assert.equal(store.pendingCount(), 1);
});

test('absent or invalid configuration leaves local collection available without making any request', async (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const settings = [{}, {...env, GROWATT_INGEST_TOKEN: ''}, {...env, GROWATT_INGEST_TOKEN: 'invalid'}, ...[
    'http://monitor.example', 'https://user:pass@monitor.example', 'https://monitor.example/?token=x',
    'https://monitor.example/#token', 'https://monitor.example/rest/v1', 'bad url',
  ].map(SUPABASE_URL => ({...env, SUPABASE_URL}))];
  let requests = 0;
  for (const [index, config] of settings.entries()) {
    const cloud = new CloudSync(store, config, () => { requests++; });
    cloud.start();
    store.saveSample(sample(index));
    assert.deepEqual(cloud.status(), {status: index === 0 ? 'unconfigured' : 'config_error', pending: index + 1, lastSyncedAt: null});
    await cloud.stop();
  }
  assert.equal(requests, 0);
});
