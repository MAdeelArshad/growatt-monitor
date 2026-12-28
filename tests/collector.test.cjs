const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createServer } = require('node:net');
const { once } = require('node:events');
const { Store } = require('../dist/server/store.js');
const { Device, Collector } = require('../dist/server/device.js');

const base = new Date(2026, 4, 5, 11, 59, 50).getTime();
const time = (seconds) => new Date(base + seconds * 1000).toISOString();
const power = { acW: 1234.5, pvW: 7456.7, phaseV: 231.1, gridHz: 49.99, state: 1 };
const sample = (at) => ({ ...power, at, todayKwh: null, energyAt: null });
const code = (fault, sub = 0) => ({fault, faultSub: sub, warning: 0, warningSub: 0});

test('samples, event transitions, dates and pending uploads survive a restart', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'monitor-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'monitor.sqlite');
  let store = new Store(file);
  store.saveSample(sample(time(0)));
  store.saveCodes(code(42, 2), time(1));
  const pending = store.pendingBatch(100);
  const event = store.events()[0];
  store.saveCodes(code(42, 2), time(3));
  store.acknowledge(pending, time(4));
  assert.equal(store.pendingCount(), 1, 'an in-flight acknowledgement cannot drop a newer event');
  store.close();
  store = new Store(file);
  t.after(() => store.close());
  assert.equal(store.monitoringSince(), time(0));
  assert.deepEqual(store.latestSample(), sample(time(0)));
  assert.deepEqual(store.events(true), [{...event, endedAt: null, lastSeenAt: time(3)}]);
  assert.equal(store.lastSyncedAt(), time(4));
  store.saveCodes(code(0), time(120));
  assert.deepEqual(store.events(true), []);
  assert.deepEqual(store.events(), [{...event, lastSeenAt: time(3), endedAt: time(120)}]);
  store.saveCodes(code(42, 2), time(121));
  store.saveCodes({fault: 42, faultSub: 5, warning: 77, warningSub: 1}, time(122));
  assert.equal(store.events().length, 4);
  assert.equal(store.events(true).length, 2);
  assert.equal(store.faultsCheckedAt(), time(122));
  store.saveEnergy(12.3, time(10));
  assert.deepEqual(store.energyAt(time(11)), {todayKwh: 12.3, energyAt: time(10)});
  assert.deepEqual(store.energyAt(time(86410)), {todayKwh: null, energyAt: null});
  store.saveSample(sample(time(165)));
  assert.deepEqual(store.history('15m', base + 901000), [{at: time(165), acW: power.acW}]);
  assert.equal(store.history('today', base + 901000).length, 2);
});

const SERIAL = 'SYNTHETIC0';
const long = (buffer, index, value) => buffer.writeUInt32BE(value, index * 2);
async function logger(t, respond, options = {}) {
  const requests = [];
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    let bytes = Buffer.alloc(0);
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      bytes = Buffer.concat([bytes, chunk]);
      while (bytes.length >= 12) {
        const req = bytes.subarray(0, 12);
        bytes = bytes.subarray(12);
        const start = req.readUInt16BE(8);
        const count = req.readUInt16BE(10);
        requests.push([req[7], start, count]);
        const values = Buffer.alloc(count * 2);
        if (start === 23) values.write(SERIAL);
        if (start === 0) {
          values.writeUInt16BE(1);
          long(values, 1, 74567);
          long(values, 35, 12345);
          values.writeUInt16BE(4999, 74);
          values.writeUInt16BE(2311, 76);
        }
        if (start === 53) long(values, 0, 123);
        if (start === 105) {
          values.writeUInt16BE(42);
          values.writeUInt16BE(5, 4);
          values.writeUInt16BE(7, 12);
          values.writeUInt16BE(80, 14);
        }
        const frame = Buffer.alloc(9 + values.length);
        req.copy(frame, 0, 0, 8);
        frame.writeUInt16BE(3 + values.length, 4);
        frame[8] = values.length;
        values.copy(frame, 9);
        respond({start, socket, frame});
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });
  const device = new Device({ host: '127.0.0.1', port: server.address().port, serial: SERIAL,
    connectTimeoutMs: 300, readTimeoutMs: 150, spacingMs: 1, ...options });
  t.after(() => device.close());
  return {device, requests};
}

test('split TCP replies decode the power, PV, energy and code blocks with high word first', async (t) => {
  const {device, requests} = await logger(t, ({socket, frame}) => {
    socket.write(frame.subarray(0, 3));
    setImmediate(() => socket.write(frame.subarray(3)));
  });
  await device.identify();
  const reading = await device.power();
  assert.deepEqual(reading.power, power);
  assert.deepEqual(reading.solar, {pv1V: 0, pv1A: 0, pv1W: 0, pv2V: 0, pv2A: 0, pv2W: 0});
  assert.equal((await device.measure('energy')).values.todayKwh, 12.3);
  assert.deepEqual((await device.measure('codes')).values,
    {fault: 42, faultSub: 5, warning: 80, warningSub: 7, warningBitsHigh: 0});
  assert.deepEqual(requests, [[3,23,5], [4,0,39], [4,53,14], [4,105,8]]);
});

test('the first sample waits for its energy read and persists its final upload when collection stops', async (t) => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const {device} = await logger(t, ({socket, frame, start}) => {
    if (start === 53) release(() => socket.write(frame));
    else socket.write(frame);
  });
  const dir = mkdtempSync(join(tmpdir(), 'monitor-energy-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const file = join(dir, 'monitor.sqlite');
  const store = new Store(file);
  const collector = new Collector(store, device);
  const poll = collector.poll();
  const sendEnergy = await waiting;
  // A cloud worker can inspect the outbox while the serial read is in flight.
  const pendingBeforeEnergy = store.pendingBatch(1);
  sendEnergy();
  await poll;
  await collector.stop();
  store.close();

  const restarted = new Store(file);
  t.after(() => restarted.close());
  const measured = restarted.latestSample();
  assert.deepEqual(pendingBeforeEnergy, []);
  assert.equal(measured.todayKwh, 12.3);
  assert.ok(Date.parse(measured.energyAt) >= Date.parse(measured.at));
  const [entry, solar, energy] = restarted.pendingBatch(4);
  assert.equal(restarted.pendingCount(), 3);
  assert.equal(solar.payload.at, measured.at);
  assert.equal(energy.payload.at, measured.energyAt);
  assert.equal(energy.payload.values.todayKwh, measured.todayKwh);
  assert.equal(entry.key, measured.at);
  assert.deepEqual(entry.payload, measured);
});

test('a failed secondary energy read still commits the measured power and its last verified energy', async (t) => {
  const {device} = await logger(t, ({socket, frame, start}) => {
    if (start === 53) socket.end(frame.subarray(0, 6));
    else socket.write(frame);
  });
  const store = new Store(':memory:');
  t.after(() => store.close());
  const energyAt = new Date().toISOString();
  store.saveEnergy(7.6, energyAt);
  const collector = new Collector(store, device);
  await collector.poll();
  const measured = store.latestSample();
  assert.equal(measured.acW, power.acW);
  assert.equal(measured.todayKwh, 7.6);
  assert.equal(measured.energyAt, energyAt);
  assert.deepEqual(collector.connection(), {status: 'stale', lastSeenAt: measured.at,
    message: 'Waiting to reconnect to the logger.'});
  assert.deepEqual(store.pendingBatch(1)[0].payload, measured);
});

test('a different device cannot contribute samples, then reconnect verifies the corrected identity', async (t) => {
  let correct = false;
  const {device, requests} = await logger(t, ({socket, frame, start}) => {
    if (start === 23 && !correct) frame.write('MISMATCH00', 9);
    socket.write(frame);
  });
  const store = new Store(':memory:');
  t.after(() => store.close());
  const collector = new Collector(store, device);
  await collector.poll();
  assert.equal(collector.connection().status, 'identity_mismatch');
  assert.equal(store.latestSample(), null);
  assert.deepEqual(requests, [[3,23,5]]);
  correct = true;
  await collector.poll();
  assert.equal(collector.connection().status, 'live');
  assert.equal(store.latestSample().acW, power.acW);
  assert.deepEqual(requests.slice(1,3), [[3,23,5], [4,0,39]]);
});

test('a lost power read keeps the last sample and open alarm, then reconnect resumes collection', async (t) => {
  let offline = false;
  const {device, requests} = await logger(t, ({socket, frame, start}) => {
    if (offline && start === 0) socket.end(frame.subarray(0, 6));
    else socket.write(frame);
  });
  const store = new Store(':memory:');
  t.after(() => store.close());
  const collector = new Collector(store, device);
  await collector.poll();
  store.saveCodes(code(42), new Date().toISOString());
  const first = store.latestSample();
  offline = true;
  await collector.poll();
  assert.equal(collector.connection().status, 'stale');
  assert.deepEqual(store.latestSample(), first);
  assert.equal(store.events(true)[0].endedAt, null);
  offline = false;
  await collector.poll();
  assert.equal(collector.connection().status, 'live');
  assert.equal(requests.filter(([fc]) => fc === 3).length, 3);
});

for (const [reason, mutate] of Object.entries({
  protocol: (frame) => frame.writeUInt16BE(1, 2),
  transaction: (frame) => frame.writeUInt16BE(frame.readUInt16BE(0) + 1),
  unit: (frame) => frame[6] = 2,
  function: (frame) => frame[7] = 4,
  bytes: (frame) => frame[8]--,
  length: (frame) => frame.writeUInt16BE(0xFFFF, 4),
  surplus: (frame, socket) => {socket.write(Buffer.concat([frame, Buffer.from([0xff])])); return true;},
  truncated: (frame, socket) => {socket.end(frame.subarray(0, 8)); return true;},
  timeout: () => true,
})) {
  test('rejects an invalid Modbus reply: ' + reason, async (t) => {
    const {device} = await logger(t, ({socket, frame}) => {
      if (mutate(frame, socket) !== true) socket.write(frame);
    });
    await assert.rejects(device.identify());
  });
}

test('all scheduled blocks preserve register units, independent timestamps, and private identity across restarts', async (t) => {
  t.mock.timers.enable({apis: ['Date'], now: base});
  const directory = mkdtempSync(join(tmpdir(), 'monitor-detail-'));
  t.after(() => rmSync(directory, {recursive: true, force: true}));
  const file = join(directory, 'monitor.sqlite');
  let store = new Store(file);
  t.after(() => store.close());
  let failGrid = false;
  let failPower = false;
  const {device, requests} = await logger(t, ({socket, frame, start}) => {
    const word = (addr, value) => frame.writeUInt16BE(value & 0xffff, 9 + 2 * (addr - start));
    const dword = (addr, value) => frame.writeUInt32BE(value >>> 0, 9 + 2 * (addr - start));
    if (start === 0) {
      if (failPower) return socket.end(frame.subarray(0, 6));
      word(3, 3201); word(4, 103); dword(5, 0x10002);
      word(7, 4052); word(8, 42); dword(9, 12095);
    } else if (start === 38) {
      if (failGrid) return; // No reply to the optional grid read.
      word(38, 2301); word(39, 45); dword(40, 12011);
      word(42, 2290); word(43, 43); dword(44, 11229);
      word(46, 2310); word(47, 50); dword(48, 11798);
      word(50, 3981); word(51, 4000); word(52, 4012);
    } else if (start === 53) {
      dword(55, 0x20003); dword(57, 247); dword(59, 36); dword(61, 402);
      dword(63, 88); dword(65, 1033);
    } else if (start === 91) {
      dword(91, 123456); word(93, -87); word(94, 302); word(95, 416); word(98, 3301); word(99, 3319);
      word(100, 20000); word(101, 0); dword(102, 100000); word(104, 0);
    } else if (start === 200) {
      word(200, 843); word(201, 59); word(202, 65); word(203, 0xfff2); word(205, 38);
    } else if (start === 229) {
      word(229, 4); dword(230, 70001); dword(232, -127); dword(234, 7000);
      dword(236, 98113); word(238, 2); word(239, 88); word(240, 99);
    } else if (start === 6) {
      dword(6, 100000); word(8, 1600);
      frame.write('DL1.0', 15); frame.write('ZBAA', 21); word(14, 0x14);
    } else if (start === 34) {
      frame.write('PV Inverter', 9);
    } else if (start === 28) {
      dword(28, 0); word(30, 1);
    }
    socket.write(frame);
  });
  const collector = new Collector(store, device);
  const expected = [[4,53,14], [4,105,8], [4,38,15], [4,91,14], [4,200,6], [4,105,8], [4,229,12],
    [3,6,9], [3,34,8], [4,105,8], [4,53,14], [3,28,3]];
  for (const [index, secondary] of expected.entries()) {
    const before = requests.length;
    await Promise.all([collector.poll(), collector.poll()]);
    const cycle = requests.slice(before);
    assert.deepEqual(cycle.shift(), [3,23,5], 'verify the inverter on each new socket');
    assert.deepEqual(cycle, [[4,0,39], secondary], 'cycle ' + index);
    t.mock.timers.tick(3000);
  }
  assert.equal(collector.connection().status, 'live');
  const groups = Object.fromEntries(collector.deviceGroups().map(group => [group.id, group]));
  const row = (group, label) => groups[group].rows.find(item => item.label === label);
  assert.equal(groups.connection.at, null);
  assert.equal(row('identity', 'Inverter serial').value, SERIAL);
  assert.equal(row('equipment', 'Rated apparent power').value, 10000);
  assert.equal(row('equipment', 'Normal operating PV voltage (reg. 8)').value, 160);
  assert.equal(row('equipment', 'Firmware version').value, 'DL1.0');
  assert.match(row('equipment', 'Control firmware version').value, /ZBAA.*0x0014/);
  assert.equal(row('equipment-type', 'Equipment description').value, 'PV Inverter');
  assert.equal(row('equipment-address', 'Reported Modbus address').value, 1);
  assert.equal(row('solar', 'PV1 input power').value, 6553.8);
  assert.equal(row('solar', 'PV2 voltage').value, 405.2);
  assert.equal(row('grid', 'Phase S current').value, 4.3);
  assert.deepEqual(row('grid', 'Phase T apparent power'), {label:'Phase T apparent power', value:1179.8, unit:'VA'});
  assert.equal(row('grid', 'T–R line voltage').value, 401.2);
  assert.equal(row('energy', 'Lifetime AC energy').value, 13107.5);
  assert.equal(row('energy', 'Lifetime operating time').value, 123.5);
  assert.equal(row('energy', 'Lifetime PV2 energy').value, 103.3);
  assert.equal(row('inverter', 'Inverter temperature').value, -8.7);
  assert.equal(row('inverter', 'Output power factor (encoded)').value, 20000);
  assert.equal(row('inverter', 'Inverter-reported output percentage (reg. 101)').value, 0);
  assert.equal(row('inverter', 'Maximum output power limit').value, 10000);
  assert.equal(row('protection', 'Phase R DC injection current').value, 5.9);
  assert.deepEqual(row('protection', 'Phase T DC injection current (raw register)'),
    {label: 'Phase T DC injection current (raw register)', value: 65522});
  assert.equal(row('diagnostics', 'Output reactive power').value, -12.7);
  assert.equal(row('diagnostics', 'Cumulative reactive register (raw)').value, 98113);
  assert.equal(row('diagnostics', 'Arc-fault detector status').value, 'Arc monitoring (2)');
  assert.equal(row('codes', 'Fault subcode').value, 5);
  assert.equal(groups.solar.at, time(33));
  assert.equal(groups.grid.at, time(6));
  assert.equal(groups.codes.at, time(27));
  assert.equal(groups.energy.at, time(30));
  assert.equal(groups.identity.at, time(33));

  failGrid = true;
  await collector.poll();
  assert.deepEqual(collector.connection(), {status: 'live', lastSeenAt: time(36), message: null});
  assert.equal(collector.deviceGroups().find(group => group.id === 'grid').at, time(6));
  failPower = true;
  t.mock.timers.tick(3000);
  await collector.poll();
  assert.deepEqual(requests.slice(-2), [[3,23,5], [4,0,39]]);
  assert.deepEqual(collector.connection(), {status: 'stale', lastSeenAt: time(36), message: 'Waiting to reconnect to the logger.'});
  const saved = collector.deviceGroups().filter(group => group.id !== 'connection');
  assert.equal(saved.find(group => group.id === 'grid').at, time(6));
  const pending = store.pendingBatch(200);
  assert.doesNotMatch(JSON.stringify(pending), /SYNTHETIC0|127\.0\.0\.1|DL1\.0|ZBAA|PV Inverter|ShineWiFi/);
  const observations = pending.filter(entry => entry.kind === 'observation');
  for (const entry of observations) {
    assert.equal(entry.key, entry.payload.groupId + '/' + entry.payload.at);
    assert.ok(Object.values(entry.payload.values).every(value => typeof value === 'number'));
  }
  store.close();
  store = new Store(file);
  assert.deepEqual(new Collector(store, null).deviceGroups(), saved);
  assert.deepEqual(store.pendingBatch(200), pending);
  store.saveObservation(observations[0].payload);
  assert.deepEqual(store.pendingBatch(200), pending, 'immutable observation replay is idempotent');
});

test('equipment retries a failed initial read on a free cycle before resuming its hourly interval', async (t) => {
  t.mock.timers.enable({apis: ['Date'], now: base});
  const attempts = [];
  const {device, requests} = await logger(t, ({start, socket, frame}) => {
    if (start === 6) {
      attempts.push(Date.now() - base);
      if (attempts.length === 1) return socket.end(frame.subarray(0, 6));
    }
    socket.write(frame);
  });
  const store = new Store(':memory:');
  t.after(() => store.close());
  const collector = new Collector(store, device);
  for (let seconds = 0; seconds <= 90; seconds += 3) {
    await collector.poll();
    t.mock.timers.tick(3000);
  }
  assert.equal(attempts.length, 2);
  const retryDelay = attempts[1] - attempts[0];
  assert.ok(retryDelay >= 15_000 && retryDelay <= 24_000);
  assert.equal(store.deviceGroups().find(group => group.id === 'equipment').at, time(attempts[1] / 1000));
  assert.equal(requests.filter(([fn, start]) => fn === 4 && start === 0).length, 31);
  assert.ok(requests.filter(([fn, start]) => fn === 4 && start === 105).length >= 7);
});

test('energy and fault reads time out within the remaining power cycle and retain confirmed state', async (t) => {
  const {device} = await logger(t, ({start, socket, frame}) => {
    if (start !== 53 && start !== 105) socket.write(frame);
  }, {readTimeoutMs: 8_000});
  const store = new Store(':memory:');
  t.after(() => store.close());
  const confirmed = new Date().toISOString();
  store.saveEnergy(2.3, confirmed);
  store.saveCodes(code(42, 2), confirmed);
  const collector = new Collector(store, device);
  // Advance the collector's monotonic clock after each successful primary read,
  // leaving about one second of the normal three-second cycle for the secondary.
  const clock = performance.now.bind(performance);
  let elapsed = 0;
  t.mock.method(performance, 'now', () => clock() + elapsed);
  const readPower = device.power.bind(device);
  t.mock.method(device, 'power', async () => {
    const result = await readPower();
    elapsed += 2000;
    return result;
  });
  for (const group of ['energy', 'codes']) {
    const started = clock();
    await collector.poll();
    assert.ok(clock() - started < 2500, group + ' exceeded its remaining cycle budget');
  }
  assert.equal(store.latestSample().acW, power.acW);
  assert.equal(store.latestSample().todayKwh, 2.3);
  assert.equal(store.latestSample().energyAt, confirmed);
  assert.equal(store.faultsCheckedAt(), confirmed);
  assert.equal(store.events(true)[0].code, 42);
  assert.equal(store.events(true)[0].lastSeenAt, confirmed);
  const pending = store.pendingBatch(100);
  assert.deepEqual(pending.filter(entry => entry.kind === 'sample').map(entry => entry.payload.todayKwh), [2.3, 2.3]);
  assert.deepEqual(pending.filter(entry => entry.kind === 'observation').map(entry => entry.payload.groupId), ['solar', 'solar']);
});
