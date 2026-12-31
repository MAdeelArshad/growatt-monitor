const {test} = require('node:test');
const assert = require('node:assert/strict');
const {mkdtempSync, rmSync, writeFileSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {Store} = require('../dist/server/store.js');
const {Collector} = require('../dist/server/device.js');
const {createMonitorApp} = require('../dist/server/main.js');

test('Nest serves the dashboard, typed overview, recent history and observed events', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'growatt-web-'));
  t.after(() => rmSync(directory, {recursive: true, force: true}));
  writeFileSync(join(directory, 'index.html'), '<html>Dashboard fixture</html>');
  const store = new Store(':memory:');
  t.after(() => store.close());
  const app = await createMonitorApp(store, new Collector(store, null), undefined, directory);
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const url = await app.getUrl();
  const get = (route) => fetch(url + route);
  const statusWithHost = (path, host) => new Promise((resolve, reject) => {
    const request = require('node:http').get(url + path, {headers: {Host: host}}, (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    request.on('error', reject);
  });
  for (const host of ['localhost', 'localhost:4173', '127.0.0.1', '[::1]:4173']) {
    assert.equal(await statusWithHost('/api/overview', host), 200);
  }
  for (const host of ['monitor.example', 'localhost:65536', 'localhost:abc']) {
    assert.equal(await statusWithHost('/api/overview', host), 403);
    assert.equal(await statusWithHost('/', host), 403);
  }
  const dashboard = await get('/');
  assert.match(dashboard.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(dashboard.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(dashboard.headers.get('x-content-type-options'), 'nosniff');
  assert.match(await dashboard.text(), /Dashboard fixture/);
  assert.match(await (await get('/faults')).text(), /Dashboard fixture/);
  assert.match(await (await get('/device')).text(), /Dashboard fixture/);
  const device = await get('/api/device');
  assert.equal(device.headers.get('cache-control'), 'no-store');
  const {groups: offlineGroups} = await device.json();
  assert.equal(offlineGroups.length, 1);
  const [nameplate] = offlineGroups;
  assert.equal(nameplate.id, 'nameplate');
  assert.equal(nameplate.at, null);
  assert.equal(nameplate.source, 'Growatt MOD 10KTL3-X · Equipment label');
  assert.equal(nameplate.rows.length, 16);
  const ranges = Object.fromEntries(nameplate.rows.filter(row => typeof row.value === 'string' && row.unit)
    .map(row => [row.label, row.value + ' ' + row.unit]));
  assert.deepEqual(ranges, {'Nominal AC voltage': '230 / 400 V', 'Nominal grid frequency': '50 / 60 Hz',
    'MPPT range': '140–1,000 V', 'Ambient operating range': '−25 to +60 °C'});
  assert.equal(store.pendingCount(), 0);
  const empty = await (await get('/api/overview')).json();
  assert.deepEqual(empty, {
    sample:null, faults:[], faultsCheckedAt:null, monitoringSince:null,
    connection:{status:'unconfigured',lastSeenAt:null,message:null},
    sync:{status:'unconfigured',pending:0,lastSyncedAt:null},
  });
  const at = new Date().toISOString();
  const sample = {at, acW:1234, pvW:1500, todayKwh:12.3, energyAt:at, gridHz:49.99, phaseV:229, state:1};
  store.saveSample(sample);
  store.saveCodes({fault:0, faultSub:0, warning:77, warningSub:2}, at);
  // A database containing only legacy samples still exposes its measured values and original timestamps.
  const details = await (await get('/api/device')).json();
  assert.deepEqual(details.groups.map(group => [group.id, group.at]), [['output', at], ['energy', at], ['nameplate', null]]);
  assert.deepEqual(details.groups[1].rows, [{label: 'AC energy today', value: 12.3, unit: 'kWh'}]);
  assert.equal(await statusWithHost('/api/device', 'monitor.example'), 403);
  const overview = await (await get('/api/overview')).json();
  assert.deepEqual(overview.sample, sample);
  assert.equal(overview.sync.pending, 2);
  assert.equal(overview.faults[0].kind, 'warning');
  assert.equal(overview.faultsCheckedAt, at);
  assert.deepEqual(await (await get('/api/history?range=1h')).json(), {points:[{at, acW:1234}]});
  assert.equal((await get('/api/history?range=month')).status, 400);
  assert.equal((await get('/api/unknown')).status, 404);
  assert.deepEqual(await (await get('/api/faults')).json(), {events: overview.faults});
});
