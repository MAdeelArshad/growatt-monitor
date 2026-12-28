import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {MonitorController} from './controller';
import {MonitorStore} from './store';
import {clearCloudCache, readCloudCache, readRetryAfter, saveRetryAfter, writeCloudCache} from './cloudCache';

jest.mock('@op-engineering/op-sqlite', () => ({open: jest.fn()}));
const {open} = require('@op-engineering/op-sqlite');

// Exercise the app's SQL against a real SQLite file, with the same serialized
// transaction and asynchronous execute contract as the native driver.
function database(path = ':memory:') {
  const sqlite = new DatabaseSync(path);
  let previous = Promise.resolve();
  const execute = async (query, parameters = []) => ({rows: sqlite.prepare(query).all(...parameters)});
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
    await store.saveCounts(first.serial, {pv1: 8, pv2: 9});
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
    expect(view).toMatchObject({counts: {pv1: 8, pv2: 9}, expanded: {solar: false}, since: at, faultAt: later});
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

test('cache distinguishes regions and serials, and sign-out removes every cloud observation', async () => {
  const db = database();
  open.mockReturnValue(db);
  try {
    await Promise.all([
      writeCloudCache('eu', first.serial, 'EU first'), writeCloudCache('us', first.serial, 'US first'),
      writeCloudCache('eu', second.serial, 'EU second'),
    ]);
    expect(await readCloudCache('eu', first.serial)).toBe('EU first');
    expect(await readCloudCache('us', first.serial)).toBe('US first');
    expect(await readCloudCache('eu', second.serial)).toBe('EU second');
    expect(await readCloudCache('us', second.serial)).toBeNull();
    expect(await readRetryAfter('login')).toBe(0);
    await saveRetryAfter('login', 420000);
    await saveRetryAfter('login', 300000);
    await clearCloudCache();
    expect(await readRetryAfter('login')).toBe(420000);
    expect(await readCloudCache('eu', first.serial)).toBeNull();
    expect(await readCloudCache('us', first.serial)).toBeNull();
  } finally { db.close(); }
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
    model.toggleSection('grid');
    await turn();
    expect(model.snapshot()).toMatchObject({loggerSetup:'done', counts:{pv1:7,pv2:5}, expanded:{grid:true}});
    model.setAccountSerial(second.serial);
    await turn();
    expect(model.snapshot()).toMatchObject({loggerSetup:'offer', counts:{pv1:null,pv2:null}});
    expect(model.snapshot().expanded.grid).not.toBe(true);
    model.setAccountSerial(first.serial);
    await turn();
    expect(model.snapshot()).toMatchObject({loggerSetup:'done', counts:{pv1:7,pv2:5}, expanded:{grid:true}});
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
