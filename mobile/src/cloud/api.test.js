import { accountDevices, cloudReading, decodeCloudReading } from './api';

const serial = 'TEST001234';
const ok = data => ({
  ok: true,
  status: 200,
  json: async () => ({ error_code: 0, data }),
});
const signal = () => new AbortController().signal;
const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

test('authenticates only against the selected regional host and filters unrelated equipment', async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce(
      ok({ count: 1, plants: [{ plant_id: 8, name: 'Roof' }] }),
    )
    .mockResolvedValueOnce(
      ok({
        count: 2,
        devices: [
          { device_sn: serial, type: 7 },
          { device_sn: 'OTHER00000', type: 3 },
        ],
      }),
    );
  await expect(accountDevices('au', 'test-token', signal())).resolves.toEqual([
    { serial, plant: 'Roof' },
  ]);
  for (const [url, options] of fetch.mock.calls) {
    expect(url.startsWith('https://openapi-au.growatt.com/v1/')).toBe(true);
    expect(url).not.toContain('test-token');
    expect(options.headers.token).toBe('test-token');
  }
});
test('keeps remote measurements, timezone-free plant time and missing metrics distinct from receipt time', () => {
  const r = decodeCloudReading(
    {
      data: {
        serialNum: serial,
        pac: 0,
        eacToday: '0',
        time: '2025-07-11 07:53:00',
      },
    },
    serial,
    '2025-07-11T06:00:00Z',
  );
  expect(r).toMatchObject({
    acW: 0,
    todayKwh: 0,
    totalKwh: null,
    at: null,
    plantTime: '2025-07-11 07:53:00',
  });
  expect(() =>
    decodeCloudReading(
      { data: { serialNum: 'WRONG00000', pac: 514 } },
      serial,
      'now',
    ),
  ).toThrow('another inverter');
});
test('uses plant calendar date for remote alarms and keeps readings when the alarm endpoint fails', async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce(
      ok({ serialNum: serial, pac: 431, time: '2025-07-10 23:59:00' }),
    )
    .mockResolvedValueOnce({ ok: false, status: 429 });
  const result = await cloudReading('global', 'test-token', serial, signal());
  expect(result).toMatchObject({
    acW: 431,
    alarms: null,
    alarmDay: '2025-07-10',
  });
  expect(result.alarmError).toMatch(/limiting/);
  expect(fetch.mock.calls[1][1].body).toContain('date=2025-07-10');
});
test('rejects a token or a limited account request without logging it or trying another region', async () => {
  global.fetch = jest.fn().mockResolvedValueOnce({ ok: false, status: 401 });
  await expect(accountDevices('us', 'example-only', signal())).rejects.toThrow(
    'token',
  );
  expect(fetch).toHaveBeenCalledTimes(1);
});
