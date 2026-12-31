import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {MonitorController} from './controller';
import {MonitorStore} from './store';
import {clearCloudCache, readCloudCache, readCloudPeak, readRetryAfter, saveRetryAfter, writeCloudCache} from './cloudCache';

jest.mock('@op-engineering/op-sqlite', () => ({open: jest.fn()}));
const {open} = require('@op-engineering/op-sqlite');

// Exercise the app's SQL against a real SQLite file, with the same serialized
// transaction and asynchronous execute contract as the native driver.
function database(path = ':memory:') {
  const sqlite = new DatabaseSync(path);
  let previous = Promise.resolve();
  const execute = async (query, parameters = []) => {
    const rows = sqlite.prepare(query).all(...parameters);
    return {rows, rowsAffected: sqlite.prepare('SELECT changes() AS count').get().count};
  };
  return {
    close: () => sqlite.close(),
    transaction(action) {
      const result = previous.then(async () => {
        sqlite.exec('BEGIN');
        try {
          await action({execute});
          sqlite.exec('COMMIT');
        } catch (error) {
          sqlite.exec('ROLLBACK');
          throw error;
        }
      });
      previous = result.catch(() => {});
      return result;
    },
  };
}

const first = {serial: 'SYNTHETIC1', host: '192.0.2.1'};
const second = {serial: 'SYNTHETIC2', host: '192.0.2.2'};
const iso = ms => new Date(ms).toISOString();
const sample = (at, acW = 123) => ({at, acW, pvW: 150, phaseV: 231, gridHz: 50,
  state: 1, todayKwh: null, energyAt: null});
const codes = (at, fault, faultSub = 0, warning = 0, warningSub = 0) =>
  ({at, fault, faultSub, warning, warningSub});
const turn = () => new Promise(resolve => setImmediate(resolve));

test('SQLite restores readings, equipment, counts and continuous events for a verified serial after restart', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'mobile-monitor-'));
  const file = join(directory, 'monitor.sqlite');
  let db = database(file);
  try {
    let store = new MonitorStore(db);
    expect((await store.initialize()).expanded.solar).toBe(true);
    let view = await store.select(first);
    const at = iso(Date.now());
    const later = iso(Date.parse(at) + 3000);
    const group = {id: 'grid', title: 'Grid', at, rows: [{label: 'Voltage', value: 231, unit: 'V'}]};
    view = await store.record(first.serial, {sample: {...sample(at), energyAt: at, todayKwh: 2.1},
      groups: [group], codes: codes(at, 42, 1, 0, 3)}, view);
    view = await store.record(first.serial, {sample: sample(later), codes: codes(later, 42, 1, 0, 3)}, view);
    expect(view.events).toHaveLength(2);
    expect(view.sample).toMatchObject({at: later, energyAt: at, todayKwh: 2.1});
    expect(view.groups.find(g => g.id === 'grid').at).toBe(at);
    expect(view.groups.find(g => g.id === 'energy').at).toBe(at);
    const panelSetup = {pv1: 8, pv2: 9, ratedWatts: {pv1: 460, pv2: 415.5}};
    await store.saveCounts(first.serial, panelSetup);
    await store.toggleSection('solar');
    expect((await store.select(second)).events).toEqual([]);
    const other = await store.record(second.serial, {sample: sample(at, 900)}, await store.select(second));
    expect(other.sample.todayKwh).toBeNull();
    await store.select({...first, host: '192.0.2.3'});
    db.close();
    db = database(file);
    store = new MonitorStore(db);
    view = await store.initialize();
    expect(view.target).toEqual({...first, host: '192.0.2.3'});
    expect(view).toMatchObject({counts: panelSetup, expanded: {solar: false}, since: at, faultAt: later});
    expect(view.groups.find(g => g.id === 'nameplate').at).toBeNull();
    expect(view.groups.find(g => g.id === 'output').at).toBe(later);
    expect(view.events[0]).toMatchObject({startedAt: at, lastSeenAt: later, endedAt: null});
    const end = iso(Date.parse(later) + 12_000);
    view = await store.record(first.serial, {codes: codes(end, 42, 2)}, view);
    expect(view.events).toHaveLength(3);
    expect(view.events[0]).toMatchObject({kind: 'fault', code: 42, subcode: 2, startedAt: end, endedAt: null});
    expect(view.events.slice(1).every(event => event.endedAt === end && event.lastSeenAt === later)).toBe(true);
    const lateClear = await store.record(first.serial, {codes: codes(later, 0)}, view);
    expect(lateClear.events).toEqual(view.events);
    expect((await store.history(first.serial, '15m', Date.parse(end))).map(point => point.acW)).toEqual([123, 123]);
    expect(await store.history(second.serial, '15m', Date.parse(end))).toEqual([{at, acW: 900}]);
    await store.select(null);
    expect((await store.initialize()).sample).toBeNull();
    expect((await store.select(first)).events).toHaveLength(3);
  } finally {
    db.close();
    rmSync(directory, {recursive: true, force: true});
  }
});

test('today starts at local midnight while rolling windows include both endpoints and preserve gaps', async () => {
  const db = database();
  try {
    const store = new MonitorStore(db);
    await store.initialize();
    let view = await store.select(first);
    const now = new Date(2026, 5, 3, 0, 11, 0).getTime();
    const offsets = [-61, -60, -15, -12, -11, -2, 0, 1];
    for (const offset of offsets) {
      const at = iso(now + offset * 60_000);
      const observed = offset === -12 ? {...sample(at), energyAt: at, todayKwh: 21.8} : sample(at);
      view = await store.record(first.serial, {sample: observed}, view);
      if (offset === -11) expect(view.sample.energyAt).toBeNull();
    }
    for (const [range, minutes] of [['today', [-11, -2, 0]], ['15m', [-15, -12, -11, -2, 0]], ['1h', [-60, -15, -12, -11, -2, 0]]]) {
      expect((await store.history(first.serial, range, now)).map(row => row.at)).toEqual(minutes.map(min => iso(now + min * 60_000)));
    }
  } finally { db.close(); }
});

const timeout = {stage: 'connect', reason: 'timeout', elapsedMs: 2600, retryInMs: 3000};
const outageTime = seconds => iso(Date.UTC(2026, 11, 28, 10, 0, seconds));

test('connection journal groups concurrent retries and resumes the same run after reopening SQLite', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'mobile-connections-'));
  const file = join(directory, 'monitor.sqlite');
  let db = database(file);
  try {
    let store = new MonitorStore(db);
    await store.initialize();
    const write = (seconds, failure = timeout, cloud = null) =>
      store.recordConnectionFailure(first.serial, first.host, failure, outageTime(-10), cloud, outageTime(seconds));
    await Promise.all([write(0, timeout, outageTime(-20)), write(5)]);
    db.close();
    db = database(file);
    store = new MonitorStore(db);
    await store.initialize();
    await write(12, {...timeout, elapsedMs: 2400, retryInMs: 12000, detail: 'private transport message'});
    const [entry] = await store.connectionHistory(first.serial);
    expect(await store.connectionHistory(first.serial)).toEqual([{
      id: expect.any(Number), host: first.host, stage: 'connect', reason: 'timeout',
      startedAt: outageTime(0), lastFailedAt: outageTime(12), attempts: 3, lastGoodAt: outageTime(-10),
      recoveredAt: null, elapsedMs: 2400, retryInMs: 12000, cloudReportAt: outageTime(-20),
    }]);
    const mismatch = {...timeout, stage: 'identity', reason: 'different_serial'};
    await write(25, mismatch);
    await write(40);
    await write(55, {...timeout, reason: 'refused'});
    await store.recordConnectionFailure(first.serial, second.host, {...timeout, reason: 'refused'},
      outageTime(-10), null, outageTime(70));
    const runs = await store.connectionHistory(first.serial);
    expect(runs.map(row => [row.host, row.stage, row.reason, row.attempts])).toEqual([
      [second.host, 'connect', 'refused', 1], [first.host, 'connect', 'refused', 1],
      [first.host, 'connect', 'timeout', 1], [first.host, 'identity', 'different_serial', 1],
      [first.host, 'connect', 'timeout', 3],
    ]);
    expect(runs[4].id).toBe(entry.id);
    expect(runs.every(row => row.recoveredAt === null)).toBe(true);
    expect(await store.recoverConnection(first.serial, outageTime(72), null)).toBe(true);
    expect(await store.recoverConnection(first.serial, outageTime(80), null)).toBe(false);
    expect((await store.connectionHistory(first.serial)).every(row => row.recoveredAt === outageTime(72))).toBe(true);
    await store.recordConnectionFailure(first.serial, second.host, {...timeout, reason: 'refused'},
      outageTime(72), outageTime(60), outageTime(90));
    const after = await store.connectionHistory(first.serial);
    expect(after).toHaveLength(6);
    expect(after[0]).toMatchObject({attempts: 1, recoveredAt: null, cloudReportAt: outageTime(60)});
  } finally {
    db.close();
    rmSync(directory, {recursive: true, force: true});
  }
});

test('connection journal tracks newer cloud measurements for the active stage and keeps recovered evidence', async () => {
  const db = database();
  try {
    const store = new MonitorStore(db);
    await store.initialize();
    await store.recordConnectionFailure(first.serial, first.host, timeout, null, 'invalid', outageTime(0));
    expect((await store.connectionHistory(first.serial))[0].cloudReportAt).toBeNull();
    expect(await store.observeCloudReport(first.serial, 'invalid')).toBe(false);
    expect(await store.observeCloudReport(first.serial, outageTime(5))).toBe(true);
    expect(await store.observeCloudReport(first.serial, outageTime(5))).toBe(false);
    expect(await store.observeCloudReport(first.serial, outageTime(2))).toBe(false);
    await store.recordConnectionFailure(first.serial, first.host, timeout, null, outageTime(1), outageTime(10));
    await store.recordConnectionFailure(first.serial, first.host, {...timeout, stage: 'power'}, null, null, outageTime(20));
    expect(await store.observeCloudReport(first.serial, '2026-12-28T14:00:23+04:00')).toBe(true);
    await store.recoverConnection(first.serial, outageTime(30), outageTime(28));
    expect(await store.observeCloudReport(first.serial, outageTime(34))).toBe(false);
    const rows = await store.connectionHistory(first.serial);
    expect(rows.map(row => row.cloudReportAt)).toEqual([outageTime(28), outageTime(5)]);
  } finally { db.close(); }
});

test('connection journal retains 100 recent rows per serial and isolates cloud updates and recoveries', async () => {
  const db = database();
  try {
    const store = new MonitorStore(db);
    await store.initialize();
    await store.recordConnectionFailure(second.serial, first.host, timeout, null, null, outageTime(0));
    for (let i = 0; i < 105; i++) {
      const failure = {...timeout, reason: i % 2 ? 'refused' : 'timeout'};
      await store.recordConnectionFailure(first.serial, first.host, failure, null, null, outageTime(i));
    }
    await store.observeCloudReport(first.serial, outageTime(103));
    await store.recoverConnection(first.serial, outageTime(106), null);
    const recent = await store.connectionHistory(first.serial);
    expect(recent).toHaveLength(100);
    expect(recent[0]).toMatchObject({startedAt: outageTime(104), cloudReportAt: outageTime(103)});
    expect(recent[99].startedAt).toBe(outageTime(5));
    expect(await store.connectionHistory(second.serial)).toEqual([expect.objectContaining({
      host: first.host, stage: 'connect', attempts: 1, recoveredAt: null, cloudReportAt: null,
    })]);
    // A result limit alone would leave unbounded diagnostics on the phone.
    await db.transaction(async tx => {
      const {rows} = await tx.execute('SELECT count(*) AS count FROM connection_history');
      expect(rows[0].count).toBe(101);
    });
  } finally { db.close(); }
});

test('saved local peak includes pre-upgrade samples for the selected inverter and streams new commits', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'observed-peak-'));
  const file = join(directory, 'monitor.sqlite');
  const now = Date.parse('2026-12-29T11:00:00Z');
  const earliest = '2026-12-28T19:00:00.000Z';
  const earlyPeak = '2026-12-28T19:30:00.000Z';
  const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
  let db = database(file);
  try {
    await db.transaction(async tx => {
      await tx.execute('CREATE TABLE samples (serial TEXT, at TEXT, acW REAL NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(serial, at))');
      for (const [serial, at, watts] of [
        [first.serial, '2026-12-28T18:59:00.000Z', 999],
        [first.serial, earlyPeak, 40],
        [first.serial, '2026-12-29T07:10:00.000Z', 40],
        [first.serial, '2026-12-29T10:15:00.000Z', 0],
        [first.serial, '2026-12-29T12:15:00.000Z', 999],
        [second.serial, earlyPeak, 800],
      ]) await tx.execute('INSERT INTO samples VALUES (?,?,?,?)', [serial, at, watts, JSON.stringify(sample(at, watts))]);
    });
    db.close();
    db = database(file);
    const store = new MonitorStore(db);
    const view = await store.initialize();
    const receive = jest.fn();
    const stop = store.watchLocalPeak(first.serial, earliest, now, receive);
    await db.transaction(async () => {});
    expect(receive.mock.calls).toEqual([[{acW: 40, at: earlyPeak, source: 'local'}]]);
    const at = '2026-12-29T10:59:00.000Z';
    await store.record(first.serial, {sample: sample(at, 70)}, view);
    await store.record(first.serial, {sample: sample(at, 9999)}, view);
    await store.record(second.serial, {sample: sample(at, 90)}, view);
    expect(receive).toHaveBeenCalledTimes(2);
    expect(receive).toHaveBeenLastCalledWith({acW: 70, at, source: 'local'});
    stop();
    await store.record(first.serial, {sample: sample(iso(now), 110)}, view);
    expect(receive).toHaveBeenCalledTimes(2);
  } finally { clock.mockRestore(); db.close(); rmSync(directory, {recursive: true, force: true}); }
});

test('cloud cache migrates measured power and isolates plant-day readings, regions, serials and sign-out', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'cloud-peak-'));
  const file = join(directory, 'cache.sqlite');
  const db = database(file);
  open.mockReturnValue(db);
  const now = Date.parse('2026-12-29T08:00:00Z');
  const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
  const start = '2026-12-28T19:00:00.000Z';
  const at = '2026-12-29T07:45:00.000Z';
  const report = (serial, watts, time = at) => JSON.stringify({serial, acW: watts, at: time, receivedAt: iso(now)});
  try {
    const previous = report(first.serial, 150, '2026-12-28T23:30:00+04:00');
    await db.transaction(async tx => {
      await tx.execute('CREATE TABLE observations(region TEXT, serial TEXT, payload TEXT, PRIMARY KEY(region, serial))');
      await tx.execute('INSERT INTO observations VALUES (?,?,?)', ['eu', first.serial, previous]);
    });
    const best = {acW: 150, at: '2026-12-28T19:30:00.000Z', source: 'cloud'};
    expect(await readCloudPeak('eu', first.serial, start, now)).toEqual(best);
    await Promise.all([
      writeCloudCache('eu', first.serial, report(first.serial, 75)),
      writeCloudCache('us', first.serial, report(first.serial, 0)),
      writeCloudCache('eu', second.serial, report(second.serial, 500)),
    ]);
    expect(await readCloudCache('eu', first.serial)).toBe(report(first.serial, 75));
    expect(await readCloudCache('us', first.serial)).toBe(report(first.serial, 0));
    expect(await readCloudCache('eu', second.serial)).toBe(report(second.serial, 500));
    expect(await readCloudCache('us', second.serial)).toBeNull();
    for (const other of [report(first.serial, 999, '2026-12-28T18:59:59Z'), report(first.serial, 900, iso(now + 1)),
      report(first.serial, 900, null), report(second.serial, 990), report(first.serial, 999, '2026-12-29T07:40:00')]) {
      await writeCloudCache('eu', first.serial, other);
    }
    expect(await readCloudPeak('eu', first.serial, start, now)).toEqual(best);
    expect(await readCloudPeak('us', first.serial, start, now)).toEqual({acW: 0, at, source: 'cloud'});
    expect(await readCloudPeak('eu', second.serial, start, now)).toEqual({acW: 500, at, source: 'cloud'});
    expect(await readCloudPeak('us', second.serial, start, now)).toBeNull();
    const reopened = database(file);
    try {
      await jest.isolateModulesAsync(async () => {
        require('@op-engineering/op-sqlite').open.mockReturnValue(reopened);
        expect(await require('./cloudCache').readCloudPeak('eu', first.serial, start, now)).toEqual(best);
      });
    } finally { reopened.close(); }
    expect(await readRetryAfter('login')).toBe(0);
    await saveRetryAfter('login', 420000);
    await saveRetryAfter('login', 300000);
    await clearCloudCache();
    expect(await readRetryAfter('login')).toBe(420000);
    expect(await readCloudCache('eu', first.serial)).toBeNull();
    expect(await readCloudCache('us', first.serial)).toBeNull();
    expect(await readCloudPeak('eu', first.serial, start, now)).toBeNull();
  } finally { clock.mockRestore(); db.close(); rmSync(directory, {recursive: true, force: true}); }
});

test('background aborts scans and samples, and switching serials waits for teardown and discards late callbacks', async () => {
  const db = database();
  const runs = [];
  const network = {
    preparePairing: jest.fn(async () => {}),
    verify: jest.fn(async () => {}),
    monitor: jest.fn(async (target, signal, emit) => {
      runs.push({target, signal, emit});
      await new Promise(resolve => signal.addEventListener('abort', resolve));
    }),
    discover: jest.fn(async (serial, signal, progress) => {
      progress(2, 15);
      await new Promise(resolve => signal.addEventListener('abort', resolve));
      return [first];
    }),
  };
  const monitor = new MonitorController(() => new MonitorStore(db), network);
  try {
    monitor.setAccountSerial(first.serial);
    monitor.setForeground(true);
    await turn();
    expect(monitor.snapshot().status).toBe('unconfigured');
    await monitor.connect(first);
    await turn();
    const at = iso(Date.now());
    await runs[0].emit({status: 'live', sample: sample(at)});
    expect(monitor.snapshot().status).toBe('live');
    const scanning = monitor.scan(first.serial);
    await turn();
    expect(runs[0].signal.aborted).toBe(true);
    expect(monitor.snapshot().progress).toEqual({checked: 2, total: 15});
    monitor.setForeground(false);
    await expect(scanning).rejects.toMatchObject({name: 'AbortError'});
    expect(monitor.snapshot()).toMatchObject({status: 'paused', progress: null, sample: {at}});
    monitor.setForeground(true);
    await turn();
    expect(runs).toHaveLength(2);
    expect(monitor.snapshot().status).toBe('connecting');
    monitor.setAccountSerial(second.serial);
    await monitor.connect(second);
    await turn();
    await runs[1].emit({status: 'live', sample: sample(at, 999)});
    expect(monitor.snapshot()).toMatchObject({target: second, sample: null, status: 'connecting'});
    expect(await monitor.history('1h')).toEqual([]);
    await monitor.disconnect();
    expect(runs[2].signal.aborted).toBe(true);
    expect(monitor.snapshot().status).toBe('unconfigured');
  } finally {
    monitor.setForeground(false);
    db.close();
  }
});

test('foreground resume during a target commit opens only the newly selected serial', async () => {
  const db = database();
  const store = new MonitorStore(db);
  let release, notify;
  const pending = new Promise(resolve => { release = resolve; });
  const began = new Promise(resolve => { notify = resolve; });
  const select = store.select.bind(store);
  jest.spyOn(store, 'select').mockImplementation(async target => {
    if (target.serial === second.serial) {
      notify();
      await pending;
    }
    return select(target);
  });
  const reads = [];
  const network = {
    preparePairing: jest.fn(async () => {}),
    verify: async () => {},
    monitor: async (target, signal) => {
      reads.push(target);
      await new Promise(resolve => signal.addEventListener('abort', resolve));
    },
  };
  const monitor = new MonitorController(() => store, network);
  try {
    monitor.setAccountSerial(first.serial);
    monitor.setForeground(true);
    await turn();
    await monitor.connect(first);
    await turn();
    monitor.setAccountSerial(second.serial);
    const switchTarget = monitor.connect(second);
    await began;
    monitor.setForeground(false);
    monitor.setForeground(true);
    release();
    await switchTarget;
    await turn();
    expect(reads).toEqual([first, second]);
    expect(monitor.snapshot().target).toEqual(second);
  } finally {
    monitor.setForeground(false);
    db.close();
  }
});

test('a remembered logger waits for its account, and changing or clearing the account cancels network work', async () => {
  const db = database();
  const store = new MonitorStore(db);
  const active = [];
  const untilCancelled = signal => new Promise(resolve => signal.addEventListener('abort', resolve));
  const network = {
    preparePairing: jest.fn(async () => {}),
    verify: jest.fn(async (host, serial, signal) => { await untilCancelled(signal); }),
    discover: jest.fn(async (serial, signal) => { await untilCancelled(signal); return [first]; }),
    monitor: jest.fn(async (target, signal) => {
      active.push({target, signal});
      await untilCancelled(signal);
    }),
  };
  const monitor = new MonitorController(() => store, network);
  try {
    await store.initialize();
    const cached = await store.select(first);
    const at = iso(Date.now());
    await store.record(first.serial, {sample: sample(at)}, cached);

    monitor.setForeground(true);
    await turn();
    expect(monitor.snapshot()).toMatchObject({ready: true, target: null, sample: null, status: 'unconfigured'});
    await expect(monitor.scan(first.serial)).rejects.toThrow('Growatt account');
    await expect(monitor.connect(first)).rejects.toThrow('Growatt account');
    monitor.setAccountSerial(second.serial);
    monitor.setForeground(false);
    monitor.setForeground(true);
    await turn();
    await expect(monitor.scan(first.serial)).rejects.toThrow('Growatt account');
    await expect(monitor.connect(first)).rejects.toThrow('Growatt account');
    expect(network.discover).not.toHaveBeenCalled();
    expect(network.verify).not.toHaveBeenCalled();
    expect(network.monitor).not.toHaveBeenCalled();
    expect(network.preparePairing).not.toHaveBeenCalled();

    const connecting = monitor.connect(second);
    await turn();
    expect(network.verify).toHaveBeenCalledTimes(1);
    monitor.setAccountSerial(first.serial);
    await expect(connecting).rejects.toMatchObject({name: 'AbortError'});
    await turn();
    expect(active.map(run => run.target)).toEqual([first]);
    expect(monitor.snapshot()).toMatchObject({target: first, status: 'connecting', sample: {at}});

    monitor.setAccountSerial(null);
    expect(active[0].signal.aborted).toBe(true);
    expect(monitor.snapshot()).toMatchObject({target: null, sample: null, status: 'unconfigured'});
    monitor.setForeground(false);
    monitor.setAccountSerial(first.serial);
    await turn();
    expect(active).toHaveLength(1);
    monitor.setForeground(true);
    await turn();
    expect(active).toHaveLength(2);
    const scanning = monitor.scan(first.serial);
    await turn();
    monitor.setAccountSerial(null);
    await expect(scanning).rejects.toMatchObject({name: 'AbortError'});
    expect(monitor.snapshot().progress).toBeNull();
    expect(await monitor.history('1h')).toEqual([]);
    expect(active).toHaveLength(2);
  } finally {
    monitor.setForeground(false);
    db.close();
  }
});

function permissionFixture() {
  const db = database();
  let grant, deny;
  const response = new Promise((resolve, reject) => { grant = resolve; deny = reject; });
  const network = {
    preparePairing: jest.fn(async (serial, signal, onPrompt) => {
      onPrompt();
      await response;
    }),
    discover: jest.fn(async () => [first]),
    verify: jest.fn(async () => first),
    monitor: jest.fn(async (target, signal) => {
      await new Promise(resolve => signal.addEventListener('abort', resolve));
    }),
  };
  const model = new MonitorController(() => new MonitorStore(db), network);
  model.setAccountSerial(first.serial);
  model.setForeground(true);
  return {
    model, network, grant, deny,
    close: () => { model.setAccountSerial(null); model.setForeground(false); db.close(); },
  };
}

test.each(['scan', 'connect'])('%s continues once after Android grants permission and restores the activity', async kind => {
  const {model, network, grant, close} = permissionFixture();
  try {
    await turn();
    const attempt = kind === 'scan' ? model.scan(first.serial) : model.connect(first);
    await turn();
    model.setForeground(false);
    // Android may deliver these callbacks in either order.
    if (kind === 'scan') grant();
    else model.setForeground(true);
    await turn();
    expect(network.discover).not.toHaveBeenCalled();
    expect(network.verify).not.toHaveBeenCalled();
    if (kind === 'scan') model.setForeground(true);
    else grant();
    await attempt;
    expect(network.preparePairing).toHaveBeenCalledTimes(1);
    expect(kind === 'scan' ? network.discover : network.verify).toHaveBeenCalledTimes(1);
  } finally { close(); }
});

test('denial is reported without searching or requesting permission again on resume', async () => {
  const {model, network, deny, close} = permissionFixture();
  try {
    await turn();
    const attempt = model.scan(first.serial);
    await turn();
    model.setForeground(false);
    deny(new Error('Nearby devices access denied'));
    await expect(attempt).rejects.toThrow('Nearby devices access denied');
    model.setForeground(true);
    await turn();
    expect(network.discover).not.toHaveBeenCalled();
    expect(network.preparePairing).toHaveBeenCalledTimes(1);
    expect(model.snapshot().progress).toBeNull();
  } finally { close(); }
});

test('leaving the app again while the permission result is pending cancels pairing', async () => {
  const {model, network, grant, close} = permissionFixture();
  try {
    await turn();
    const attempt = model.connect(first);
    await turn();
    model.setForeground(false);
    model.setForeground(true);
    model.setForeground(false);
    grant();
    await expect(attempt).rejects.toMatchObject({name: 'AbortError'});
    model.setForeground(true);
    await turn();
    expect(network.verify).not.toHaveBeenCalled();
    expect(network.preparePairing).toHaveBeenCalledTimes(1);
  } finally { close(); }
});

test('changing the selected serial cancels a grant that is waiting for foreground', async () => {
  const {model, network, grant, close} = permissionFixture();
  try {
    await turn();
    const attempt = model.scan(first.serial);
    await turn();
    model.setForeground(false);
    grant();
    await turn();
    model.setAccountSerial(second.serial);
    await expect(attempt).rejects.toMatchObject({name: 'AbortError'});
    model.setForeground(true);
    await turn();
    expect(network.discover).not.toHaveBeenCalled();
    expect(model.snapshot().progress).toBeNull();
  } finally { close(); }
});

test('cloud-only setup choice and PV counts persist separately for each inverter', async () => {
  const db = database();
  const store = new MonitorStore(db);
  await store.initialize();
  const network = { monitor: jest.fn(), discover: jest.fn(), verify: jest.fn(), preparePairing: jest.fn() };
  const model = new MonitorController(() => store, network);
  try {
    model.setAccountSerial(first.serial);
    model.setForeground(true);
    await turn();
    expect(model.snapshot().loggerSetup).toBe('offer');
    await model.deferLoggerSetup();
    await model.saveCounts({pv1: 7, pv2: 5});
    const ratedWatts = {pv1: 525, pv2: 405.5};
    await model.saveCounts({pv1: 7, pv2: 5, ratedWatts});
    await expect(model.saveCounts({pv1: 7, pv2: 5, ratedWatts:{pv1: 0, pv2:null}})).rejects.toThrow();
    await model.saveCounts({pv1: 8, pv2: 5});
    expect(model.snapshot().counts).toEqual({pv1: 8, pv2: 5, ratedWatts});
    model.toggleSection('grid');
    await turn();
    expect(model.snapshot()).toMatchObject({loggerSetup:'done', counts:{pv1:8,pv2:5,ratedWatts}, expanded:{grid:true}});
    model.setAccountSerial(second.serial);
    await turn();
    expect(model.snapshot()).toMatchObject({loggerSetup:'offer', counts:{pv1:null,pv2:null}});
    expect(model.snapshot().expanded.grid).not.toBe(true);
    model.setAccountSerial(first.serial);
    await turn();
    expect(model.snapshot()).toMatchObject({loggerSetup:'done', counts:{pv1:8,pv2:5,ratedWatts}, expanded:{grid:true}});
    const reopened = new MonitorStore(db);
    expect((await reopened.preferences(first.serial)).counts.ratedWatts).toEqual(ratedWatts);
    expect((await reopened.preferences(second.serial)).counts.ratedWatts).toBeUndefined();
    await model.saveCounts({pv1:8, pv2:5, ratedWatts:{pv1:null, pv2:null}});
    expect((await reopened.preferences(first.serial)).counts.ratedWatts).toEqual({pv1:null, pv2:null});
    expect(network.monitor).not.toHaveBeenCalled();
  } finally { model.setForeground(false); db.close(); }
});

test('changing the logger address preserves the last verified target until its replacement matches', async () => {
  const {model, network, grant, close} = permissionFixture();
  try {
    await turn();
    grant();
    await model.connect(first);
    const replacement = {...first, host: '192.0.2.3'};
    network.verify.mockRejectedValueOnce(Object.assign(new Error('Different inverter'), {name:'IdentityMismatch'}));
    await expect(model.connect(replacement)).rejects.toThrow('Different inverter');
    expect(model.snapshot().target).toEqual(first);
    await model.scan(first.serial);
    expect(network.discover.mock.lastCall[3]).toBe(first.host);
    await model.connect(replacement);
    expect(model.snapshot().target).toEqual(replacement);
    expect(model.snapshot().loggerSetup).toBe('done');
  } finally { close(); }
});

test('a single serial-verified discovery is saved before monitoring without another pairing handshake', async () => {
  const {model, network, grant, close} = permissionFixture();
  try {
    await turn();
    grant();
    network.discover.mockResolvedValueOnce([second]);
    expect(await model.scan(first.serial)).toEqual([]);
    expect(model.snapshot().target).toBeNull();
    await expect(model.scan(first.serial)).resolves.toEqual([first]);
    expect(model.snapshot()).toMatchObject({target: first, loggerSetup: 'done'});
    expect(network.verify).not.toHaveBeenCalled();
    expect(network.monitor).toHaveBeenCalledWith(first, expect.anything(), expect.any(Function));
  } finally { close(); }
});

test('month-start counters use the earliest energy group for the selected serial, including pre-upgrade data', async () => {
  const db = database();
  try {
    const store = new MonitorStore(db);
    await store.initialize();
    const start = '2026-12-01T00:00:00.000Z';
    const dates = ['2026-11-30T23:30:00.000Z', '2026-12-01T13:15:00.000Z', '2026-12-20T13:00:00.000Z'];
    for (const [i, at] of dates.entries()) {
      const group = {id: 'energy', at, rows: [
        {label: 'Lifetime AC energy', value: 89 + i, unit: 'kWh'},
        {label: 'AC energy today', value: i, unit: 'kWh'},
      ]};
      await db.transaction(tx => tx.execute('INSERT INTO group_readings VALUES (?, ?, ?, ?)', [first.serial, 'energy', at, JSON.stringify(group)]));
    }
    expect((await store.firstEnergy(first.serial, start)).at).toBe(dates[1]);
    expect(await store.firstEnergy(second.serial, start)).toBeNull();
    expect(await store.firstEnergy(first.serial, '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z')).toBeNull();
    expect(await store.firstEnergy(first.serial, start, dates[1])).toBeNull();
  } finally { db.close(); }
});
