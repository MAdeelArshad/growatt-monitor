import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { open } from '@op-engineering/op-sqlite';
import { clearCloudCache, writeCloudCache } from './cloudCache';
import { createPowerArchiveReader } from './powerArchive';
import { emptyReadings, MonitorStore } from './store';

jest.mock('@op-engineering/op-sqlite', () => ({ open: jest.fn() }));

const serial = 'ARCHIVE01';
const region = 'eu';
const otherSerial = 'ARCHIVE02';
const base = Date.parse('2026-12-28T08:00:00Z');
const time = seconds => base + seconds * 1000;
const stamp = seconds => new Date(time(seconds)).toISOString();
const point = (seconds, acW, source, breakBefore) => ({
  at: time(seconds),
  acW,
  source,
  breakBefore,
});

function database(path = ':memory:') {
  const sqlite = new DatabaseSync(path);
  let pending = Promise.resolve();
  const execute = async (query, parameters = []) => ({
    rows: sqlite.prepare(query).all(...parameters),
    rowsAffected: sqlite.prepare('SELECT changes() AS count').get().count,
  });
  return {
    close: () => sqlite.close(),
    transaction(action) {
      const result = pending.then(async () => {
        sqlite.exec('BEGIN');
        try {
          await action({ execute });
          sqlite.exec('COMMIT');
        } catch (error) {
          sqlite.exec('ROLLBACK');
          throw error;
        }
      });
      pending = result.catch(() => {});
      return result;
    },
  };
}

async function saveLocal(store, seconds, acW, owner = serial) {
  await store.record(
    owner,
    {
      sample: {
        at: stamp(seconds),
        acW,
        pvW: 9900,
        phaseV: 231,
        gridHz: 50,
        state: 1,
        todayKwh: null,
        energyAt: null,
      },
    },
    emptyReadings(),
  );
}

function saveCloud(seconds, acW, owner = serial, server = region) {
  return writeCloudCache(
    server,
    owner,
    JSON.stringify({
      serial: owner,
      at: stamp(seconds),
      acW,
      receivedAt: stamp(1800),
    }),
  );
}

let cloudDb;

beforeAll(() => {
  cloudDb = database();
  open.mockReturnValue(cloudDb);
});

afterAll(() => cloudDb.close());

beforeEach(async () => {
  jest.spyOn(Date, 'now').mockReturnValue(time(1800));
  await clearCloudCache();
});

afterEach(() => jest.restoreAllMocks());

test('reads measurements committed before restart and returns exclusive window boundaries using only saved data', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'mobile-power-archive-'));
  const path = join(directory, 'monitor.sqlite');
  let localDb = database(path);
  const fetch = jest
    .spyOn(global, 'fetch')
    .mockRejectedValue(new Error('Unexpected Growatt request'));
  try {
    const writer = new MonitorStore(localDb);
    await writer.initialize();
    await saveLocal(writer, -1200, 150);
    await saveLocal(writer, -20, 250);
    await saveLocal(writer, 0, 300);
    await saveCloud(900, 500);
    localDb.close();
    localDb = database(path);
    const restarted = new MonitorStore(localDb);
    await restarted.initialize();
    const read = createPowerArchiveReader(restarted, region, serial);

    expect(await read(time(-900), time(0))).toEqual({
      points: [point(-20, 250, 'local', true)],
      earlierAt: time(-1200),
      laterAt: time(0),
    });
    expect(await read(time(0), time(900))).toEqual({
      points: [point(0, 300, 'local', true)],
      earlierAt: time(-20),
      laterAt: time(900),
    });
    expect(await read(time(900), time(1800))).toEqual({
      points: [point(900, 500, 'cloud', true)],
      earlierAt: time(0),
      laterAt: null,
    });
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    localDb.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('preserves real zero, prefers Wi-Fi at overlaps, and keeps gaps in recorded traces', async () => {
  const localDb = database();
  try {
    const store = new MonitorStore(localDb);
    await store.initialize();
    await saveLocal(store, 0, 0);
    await saveLocal(store, 3, 750);
    await saveLocal(store, 18, 800);
    await saveCloud(0, 1100);
    await saveCloud(1, 1150);
    await saveCloud(300, 0);
    await saveCloud(600, 1300);
    await saveCloud(1200, 1500);
    const read = createPowerArchiveReader(store, region, serial);

    expect(await read(time(0), time(900))).toEqual({
      points: [
        point(0, 0, 'local', true),
        point(3, 750, 'local', false),
        point(18, 800, 'local', true),
        point(300, 0, 'cloud', true),
        point(600, 1300, 'cloud', false),
      ],
      earlierAt: null,
      laterAt: time(1200),
    });
    const older = await read(time(450), time(1350));
    expect(older.points).toEqual([
      point(600, 1300, 'cloud', true),
      point(1200, 1500, 'cloud', true),
    ]);
  } finally {
    localDb.close();
  }
});

test('only same-device and same-region measurements can populate pages or enable navigation', async () => {
  const localDb = database();
  try {
    const store = new MonitorStore(localDb);
    await store.initialize();
    await saveLocal(store, -901, 1000, otherSerial);
    await saveLocal(store, -899, 2000, otherSerial);
    await saveCloud(-950, 4000, serial, 'us');
    await saveCloud(-850, 5000, serial, 'us');
    await saveCloud(30, 3000, otherSerial);
    await saveCloud(-1000, -1);
    await saveCloud(-900, null);
    await saveCloud(1801, 100);
    const read = createPowerArchiveReader(store, region, serial);

    expect(await read(time(-900), time(0))).toEqual({
      points: [],
      earlierAt: null,
      laterAt: null,
    });
  } finally {
    localDb.close();
  }
});
