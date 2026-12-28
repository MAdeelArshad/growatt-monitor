const {test} = require('node:test');
const assert = require('node:assert/strict');
const {mkdtempSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {averagePanelWatts} = require('../dist/server/panel-counts.js');
const {Store} = require('../dist/server/store.js');
const {Collector} = require('../dist/server/device.js');
const {createMonitorApp} = require('../dist/server/main.js');

test('watts per panel uses the measured input and preserves zero or unavailable values', () => {
  assert.equal(averagePanelWatts(693.1,10),69.31);
  assert.equal(averagePanelWatts(387.5,5),77.5);
  assert.equal(averagePanelWatts(0,5),0);
  for (const [watts,count] of [[693,null],[693,0],[693,-1],[693,1.5],[null,3],[Infinity,3]]) {
    assert.equal(averagePanelWatts(watts,count),null);
  }
});

test('local counts persist across restart and invalid updates leave both counts intact', async t => {
  const dir = mkdtempSync(join(tmpdir(),'growatt-counts-'));
  const path = join(dir,'test.sqlite');
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const store = new Store(path);
  try {
    const app = await createMonitorApp(store,new Collector(store,null));
    try {
      await app.listen(0,'127.0.0.1');
      const url = await app.getUrl();
      const set = (counts,origin=url) => fetch(url+'/api/device/panel-counts',{
        method:'PUT', headers:{'Content-Type':'application/json',Origin:origin}, body:JSON.stringify(counts),
      });
      const read = async () => (await (await fetch(url+'/api/device')).json()).panelCounts;
      assert.deepEqual(await read(),{pv1:null,pv2:null});
      assert.equal((await set({pv1:10,pv2:null})).status,200);
      assert.deepEqual(await read(),{pv1:10,pv2:null});
      for (const pv1 of [0,-1,1.5,1e20,'2']) assert.equal((await set({pv1,pv2:5})).status,400);
      assert.equal((await set({pv2:5})).status,400);
      assert.equal((await set({pv1:1,pv2:2},'https://external.example')).status,403);
      assert.deepEqual(await read(),{pv1:10,pv2:null});
      assert.equal((await set({pv1:null,pv2:5})).status,200);
      assert.equal(store.pendingCount(),0);
    } finally { await app.close(); }
  } finally { store.close(); }
  const restored = new Store(path);
  try { assert.deepEqual(restored.panelCounts(),{pv1:null,pv2:5}); }
  finally { restored.close(); }
});
