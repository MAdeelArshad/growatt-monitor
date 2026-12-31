import {
  accountDevices,
  cloudReading,
  decodeCloudReading,
  GrowattRateLimitError,
} from './api';

jest.mock('./plantUtcOffsets', () => ({plantUtcOffsets: {PLANT00001: '+05:00'}}));

test('uses the configured plant clock for measurement time despite a conflicting server calendar', () => {
  const received = '2026-12-29T06:15:23.865Z';
  const data = {pac: 3288.5, time: '2026-12-29 11:15:04', calendar: Date.parse('2026-12-29T03:15:04.062Z')};
  const report = decodeCloudReading({data}, 'PLANT00001', received);
  expect(report.at).toBe('2026-12-29T06:15:04.000Z');
  expect(report.groups[0].at).toBe(report.at);
  expect(decodeCloudReading({data}, 'OTHER00001', received).at).toBe('2026-12-29T03:15:04.062Z');
  const overnight = decodeCloudReading({data: {...data, time: '2026-12-28 17:00:11'}}, 'PLANT00001', received);
  expect(overnight.at).toBe('2026-12-28T12:00:11.000Z');
  const explicit = decodeCloudReading({data: {...data, time: '2026-12-29T10:15:04+04:00'}}, 'PLANT00001', received);
  expect(explicit.at).toBe(report.at);
});

const serial = 'TEST001234';
const ok = data => ({
  ok: true,
  status: 200,
  json: async () => ({ error_code: 0, data }),
});
const v4 = (data, code = 0) => ({
  ok: true,
  status: 200,
  json: async () => ({ code, message: 'synthetic message', data }),
});
const signal = () => new AbortController().signal;
const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test('discovers homeowner inverters on the selected v4 host using the token header', async () => {
  global.fetch = jest.fn().mockResolvedValue(
    v4({
      data: [
        { deviceSn: 'OTHER00000', deviceType: 'storage' },
        { deviceSn: serial, deviceType: 'min' },
        { deviceSn: serial, deviceType: 'min' },
        { datalogSn: 'LOGGER0000', deviceType: 'min' },
      ],
      lastPager: true,
    }),
  );
  await expect(accountDevices('au', 'example-only', signal())).resolves.toEqual(
    [{ serial, plant: '', apiVersion: 'v4', family: 'min' }],
  );
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(
    'https://openapi-au.growatt.com/v4/new-api/queryDeviceList?page=1',
    expect.objectContaining({
      method: 'POST',
      credentials: 'omit',
      headers: expect.objectContaining({ token: 'example-only' }),
    }),
  );
});

test('reports a refused redirect before trying the legacy lookup', async () => {
  global.fetch = jest.fn().mockResolvedValue({status: 307});
  await expect(accountDevices('us', 'example-only', signal())).rejects.toThrow(/redirected/);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('rejects a legacy plant page larger than the requested 100 entries', async () => {
  global.fetch = jest.fn()
    .mockResolvedValueOnce({status: 404})
    .mockResolvedValueOnce(ok({plants: Array(101).fill({plant_id: 1})}));
  await expect(accountDevices('us', 'example-only', signal())).rejects.toThrow(/page size/);
  expect(fetch).toHaveBeenCalledTimes(2);
});

test.each([404, 405])(
  'uses legacy plant/device discovery when v4 is unavailable (HTTP %i)',
  async status => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({ ok: false, status })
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
    await expect(accountDevices('au', 'test-token', signal())).resolves.toEqual(
      [{ serial, plant: 'Roof', apiVersion: 'v1', family: 'min' }],
    );
    for (const [url, options] of fetch.mock.calls) {
      expect(url.startsWith('https://openapi-au.growatt.com/')).toBe(true);
      expect(url).not.toContain('test-token');
      expect(options.headers.token).toBe('test-token');
    }
  },
);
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
  expect(result.alarmRetryAt).toBeGreaterThan(Date.now());
  expect(fetch.mock.calls[1][1].body).toContain('date=2025-07-10');
});
test('rejects a token or a limited account request without logging it or trying another region', async () => {
  global.fetch = jest.fn().mockResolvedValueOnce({ ok: false, status: 401 });
  await expect(accountDevices('us', 'example-only', signal())).rejects.toThrow(
    'token',
  );
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('paces additional v4 pages at the documented five-second interval', async () => {
  jest.useFakeTimers();
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce(
      v4({
        lastPager: false,
        data: [{ deviceType: 'storage', deviceSn: 'OTHER00000' }],
      }),
    )
    .mockResolvedValueOnce(
      v4({ lastPager: true, data: [{ deviceType: 'min', deviceSn: serial }] }),
    );
  const results = accountDevices('cn', 'example-only', signal());
  await jest.advanceTimersByTimeAsync(4999);
  expect(fetch).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1);
  await expect(results).resolves.toEqual([
    { serial, apiVersion: 'v4', plant: '', family: 'min' },
  ]);
  expect(fetch.mock.calls[1][0]).toBe(
    'https://openapi-cn.growatt.com/v4/new-api/queryDeviceList?page=2',
  );
});

test.each([['serialNum'], ['deviceSn']])(
  'loads only the selected v4 MIN by %s and requests alarms using the plant date',
  async serialKey => {
    const epoch = Date.UTC(2025, 6, 12, 0, 12);
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        v4({
          min: [
            { serialNum: 'OTHER00000', pac: 100 },
            {
              [serialKey]: serial,
              pac: 0,
              vpv1: '330',
              eacToday: 2,
              eacTotal: 300,
              calendar: epoch,
              time: '2025-07-11 19:12:00',
            },
          ],
        }),
      )
      .mockResolvedValueOnce(ok({ alarms: [] }));
    const reading = await cloudReading(
      'us',
      'example-only',
      serial,
      signal(),
      'v4',
    );
    expect(reading).toMatchObject({
      serial,
      acW: 0,
      todayKwh: 2,
      totalKwh: 300,
      at: new Date(epoch).toISOString(),
      plantTime: '2025-07-11 19:12:00',
      alarmDay: '2025-07-11',
      alarms: [],
    });
    expect(reading.groups[0]).toMatchObject({
      id: 'solar',
      rows: [{ value: 330, unit: 'V' }],
    });
    expect(fetch.mock.calls[0][0]).toBe(
      'https://openapi-us.growatt.com/v4/new-api/queryLastData?deviceSn=' +
        serial +
        '&deviceType=min',
    );
    expect(fetch.mock.calls[0][1].method).toBe('POST');
    expect(fetch.mock.calls[1][0]).toBe(
      'https://openapi-us.growatt.com/v1/device/tlx/alarm_data',
    );
    expect(fetch.mock.calls[1][1].body).toContain('date=2025-07-11');
  },
);

test.each([
  [{ serialNum: 'OTHER00000' }],
  [{}],
  [{ serialNum: 'OTHER00000', deviceSn: serial }],
])(
  'refuses a v4 reading with absent, conflicting or other device identity',
  async row => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(v4({ min: [{ ...row, pac: 100 }] }));
    await expect(
      cloudReading('global', 'example-only', serial, signal(), 'v4'),
    ).rejects.toThrow(/inverter/);
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

test('an epoch without a plant-local date cannot determine the alarm day', async () => {
  const calendar = Date.UTC(2025, 6, 12, 0, 12);
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce(
      v4({ min: [{ deviceSn: serial, pac: 1, calendar: String(calendar) }] }),
    );
  const result = await cloudReading(
    'us',
    'example-only',
    serial,
    signal(),
    'v4',
  );
  expect(result).toMatchObject({
    at: new Date(calendar).toISOString(),
    plantTime: null,
    alarmDay: null,
    alarms: null,
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});

test.each([
  [2, /rejected this token/i],
  [3, /permission/i],
  [12, /permission/i],
  [101, /permission/i],
  [5, /offline/i],
])('does not fall back for v4 application error %i', async (code, message) => {
  global.fetch = jest.fn().mockResolvedValueOnce(v4(null, code));
  await expect(
    accountDevices('global', 'example-only', signal()),
  ).rejects.toThrow(message);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test.each([
  [() => ok({ count: 0 }), /unreadable/i],
  [() => v4({ data: [] }), /no devices/i],
  [() => v4({ data: {} }), /unreadable/i],
  [() => ({ ok: false, status: 503 }), /unavailable/i],
  [() => ({ ...v4(null, 3), ok: false, status: 404 }), /permission/i],
  [() => Promise.reject(Error('example-only')), /connection/i],
])(
  'unsupported payloads, account errors and transport failures stay on the selected v4 route',
  async (response, message) => {
    global.fetch = jest.fn().mockImplementation(response);
    const result = accountDevices('cn', 'example-only', signal());
    await expect(result).rejects.toThrow(message);
    await expect(result).rejects.not.toThrow('example-only');
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

test('legacy permission denied from the plant list stops discovery', async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce({ ok: false, status: 405 })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ error_code: 10011 }),
    });
  await expect(
    accountDevices('global', 'example-only', signal()),
  ).rejects.toThrow(/permission/i);
  expect(fetch).toHaveBeenCalledTimes(2);
});

const now = Date.UTC(2025, 6, 11, 19, 0, 0);
test.each([
  [429, null, null, 300],
  [429, null, 'invalid', 300],
  [429, null, '-1', 300],
  [429, null, '5', 300],
  [429, null, '600', 600],
  [429, null, new Date(now + 1800_000).toUTCString(), 1800],
  [200, 100, null, 300],
  [200, 102, '900', 900],
])(
  'exposes a cooldown for HTTP %i or v4 code %s, Retry-After %s',
  async (status, code, header, seconds) => {
    jest.spyOn(Date, 'now').mockReturnValue(now);
    global.fetch = jest.fn().mockResolvedValueOnce({
      ...v4(null, code),
      status,
      ok: status === 200,
      headers: {
        get: key => (key.toLowerCase() === 'retry-after' ? header : null),
      },
    });
    const result = accountDevices('au', 'example-only', signal());
    await expect(result).rejects.toBeInstanceOf(GrowattRateLimitError);
    await expect(result).rejects.toMatchObject({
      retryAt: now + seconds * 1000,
      message: expect.stringContaining('limiting'),
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);
test('a saved v1 session receives a typed throttle on latest data without requesting alarms', async () => {
  jest.spyOn(Date, 'now').mockReturnValue(now);
  global.fetch = jest.fn().mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => ({ error_code: 10012 }),
  });
  await expect(
    cloudReading('global', 'example-only', serial, signal()),
  ).rejects.toMatchObject({
    name: 'GrowattRateLimitError',
    retryAt: now + 300_000,
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][0]).toBe(
    'https://openapi.growatt.com/v1/device/tlx/tlx_last_data',
  );
});

test('discovers a MOD advertised as MAX and reads its measurements and alarms by the selected serial', async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce(
      v4({ data: [{ deviceSn: serial, deviceType: 'max' }], lastPager: true }),
    )
    .mockResolvedValueOnce(
      v4({
        max: [
          { serialNum: 'WRONG00000', pac: 320 },
          {
            serialNum: serial,
            pac: 0,
            vacr: 228,
            iacs: 0.5,
            temperature2: 36.5,
            time: '2026-07-24 19:30:00',
          },
        ],
      }),
    )
    .mockResolvedValueOnce(
      ok({
        max_sn: serial,
        alarms: [{ alarmCode: 25, alarmMessage: 'No utility' }],
      }),
    );
  const [device] = await accountDevices('global', 'example-only', signal());
  expect(device).toMatchObject({ serial, family: 'max' });
  const reading = await cloudReading(
    'global',
    'example-only',
    serial,
    signal(),
    device.apiVersion,
    device.family,
  );
  expect(reading.acW).toBe(0);
  expect(reading.groups.flatMap(g => g.rows)).toEqual(
    expect.arrayContaining([
      { label: 'Inverter temperature', value: 36.5, unit: '°C' },
      { label: 'Phase R voltage', value: 228, unit: 'V' },
      { label: 'Phase S current', value: 0.5, unit: 'A' },
    ]),
  );
  expect(reading.alarms).toEqual([
    expect.objectContaining({ code: 25, message: 'No utility' }),
  ]);
  expect(fetch.mock.calls[1][0]).toContain('deviceType=max');
  expect(fetch.mock.calls[2][0]).toContain('/device/max/alarm_data');
  expect(fetch.mock.calls[2][1].body).toContain('max_sn=' + serial);
});

test('distinguishes an unsupported device from an empty list without echoing its serial', async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValue(
      v4({ data: [{ deviceSn: serial, deviceType: 'storage' }] }),
    );
  await expect(
    accountDevices('global', 'example-only', signal()),
  ).rejects.toThrow(/returned 1 device.*storage/i);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('legacy MAX uses type 4 and max_sn in its latest-data and alarm requests', async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce({ ok: false, status: 404 })
    .mockResolvedValueOnce(ok({ plants: [{ plant_id: 1, name: 'Roof' }] }))
    .mockResolvedValueOnce(ok({ devices: [{ type: 4, device_sn: serial }] }))
    .mockResolvedValueOnce(
      ok({ max_sn: serial, pac: 301, time: '2026-07-24 19:30:00' }),
    )
    .mockResolvedValueOnce(ok({ max_sn: 'WRONG00000', alarms: [] }));
  const [device] = await accountDevices('us', 'example-only', signal());
  expect(device).toMatchObject({ family: 'max', apiVersion: 'v1', serial });
  const reading = await cloudReading(
    'us',
    'example-only',
    serial,
    signal(),
    device.apiVersion,
    device.family,
  );
  expect(fetch.mock.calls[3][0]).toContain('/device/max/max_last_data');
  expect(fetch.mock.calls[3][1].body).toContain('max_sn=' + serial);
  expect(reading).toMatchObject({
    acW: 301,
    alarms: null,
    alarmError: expect.stringMatching(/another inverter/i),
  });
});

test('polls only current power and alarms while retaining verified period openings from previous reports', async () => {
  const day = '2026-06-12';
  const latest = v4({max: [{deviceSn: serial, time: day + ' 16:00:00', eacToday: 10, eacTotal: 1250.1}]});
  const currentUrl = 'https://openapi.growatt.com/v4/new-api/queryLastData?deviceSn=' + serial + '&deviceType=max';
  const alarmsUrl = 'https://openapi.growatt.com/v1/device/max/alarm_data';
  global.fetch = jest.fn()
    .mockResolvedValueOnce(latest).mockResolvedValueOnce(ok({alarms: []}))
    .mockResolvedValueOnce(latest).mockResolvedValueOnce(ok({alarms: []}));
  const args = ['global', 'test-only', serial, signal(), 'v4', 'max'];
  const report = await cloudReading(...args);
  expect(report.energyBaseline).toEqual({day, startKwh: 1240.1});
  expect(report.yearEnergyBaseline).toBeNull();
  const previous = {...report, energyBaseline: {day: '2026-06-01', startKwh: 1200},
    yearEnergyBaseline: {day: '2026-01-01', startKwh: 900}};
  const next = await cloudReading(...args, previous);
  expect(next.energyBaseline).toEqual(previous.energyBaseline);
  expect(next.yearEnergyBaseline).toEqual(previous.yearEnergyBaseline);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([currentUrl, alarmsUrl, currentUrl, alarmsUrl]);
});

test('carries the saved January month opening into later annual totals for an older cached report', async () => {
  const previous = {serial, energyBaseline: {day: '2026-01-01', startKwh: 10}};
  global.fetch = jest.fn()
    .mockResolvedValueOnce(ok({max_sn: serial, time: '2026-02-12 13:00:00', eacTotal: 110, eacToday: 5}))
    .mockResolvedValueOnce(ok({alarms: []}));
  const report = await cloudReading('global', 'test-only', serial, signal(), 'v1', 'max', previous);
  expect(report.yearEnergyBaseline).toEqual(previous.energyBaseline);
  expect(report.energyBaseline).toEqual({day: '2026-02-12', startKwh: 105});
  expect(fetch).toHaveBeenCalledTimes(2);
});

test('calculates an opening from the selected inverter when cached counters belong to another serial', async () => {
  const day = '2026-06-17';
  const latest = v4({max: [{deviceSn: serial, time: day + ' 12:00:00', eacToday: 0, eacTotal: 300}]});
  global.fetch = jest.fn().mockResolvedValueOnce(latest).mockResolvedValueOnce(ok({alarms: []}));
  const report = await cloudReading('global', 'test-only', serial, signal(), 'v4', 'max', {
    serial: 'OTHER00000', energyBaseline: {day: '2026-06-01', startKwh: 3},
    yearEnergyBaseline: {day: '2026-01-01', startKwh: 0},
  });
  expect(report.energyBaseline).toEqual({day, startKwh: 300});
  expect(report.yearEnergyBaseline).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
});

test('uses an explicit monthly AC counter without a history request and accepts a legacy calendar instant', async () => {
  const wall = '2026-12-18 13:20:11';
  const at = '2026-12-18T09:20:11.000Z';
  const record = {deviceSn: serial, time: wall, calendar: {timeInMillis: Date.parse(at)},
    eacToday: 4, eacMonth: '150.1', eacTotal: 800.1};
  global.fetch = jest.fn().mockResolvedValueOnce(v4({max: [record]})).mockResolvedValueOnce(ok({alarms: []}));
  const report = await cloudReading('global', 'test-only', serial, signal(), 'v4', 'max');
  expect(report).toMatchObject({at, monthKwh: 150.1, energyBaseline: {day: '2026-12-01', startKwh: 650}});
  expect(fetch).toHaveBeenCalledTimes(2);
});

test.each([[true, true], ['1', true], [false, false], ['0', false], [null, undefined], [2, undefined]])(
  'decodes loss indicator %p independently of operating state and measured power', (lost, expected) => {
    const report = decodeCloudReading({data: {lost, status: 1, statusText: 'Normal', pac: 16.6}}, 'TEST000001', new Date().toISOString(), 'max');
    expect(report.loggerLost).toBe(expected);
    expect(report.acW).toBe(16.6);
  },
);

test('retains an annual opening through an undated reading, then invalidates historical openings on a later confirmed meter reset', async () => {
  const previous = {serial, plantTime:'2026-06-10 11:00:00', totalKwh:1100,
    energyBaseline:{day:'2026-06-01',startKwh:1000}, yearEnergyBaseline:{day:'2026-01-01',startKwh:800}};
  global.fetch = jest.fn().mockResolvedValueOnce(ok({max_sn:serial,pac:14}))
    .mockResolvedValueOnce(ok({max_sn:serial,time:'2026-06-11 12:00:00',eacTotal:1040,eacToday:5}))
    .mockResolvedValueOnce(ok({alarms:[]}));
  const args = ['global','test-only',serial,signal(),'v1','max'];
  expect((await cloudReading(...args,previous)).yearEnergyBaseline).toEqual(previous.yearEnergyBaseline);
  const reset = await cloudReading(...args,previous);
  expect(reset.energyResetDay).toBe('2026-06-11');
  expect(reset.yearEnergyBaseline).toBeNull();
  expect(reset.energyBaseline?.day).not.toBe('2026-06-01');
});
