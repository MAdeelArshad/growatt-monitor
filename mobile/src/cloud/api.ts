import type { DeviceGroup } from '../../../server/types';

const hosts = {
  global: 'https://openapi.growatt.com',
  us: 'https://openapi-us.growatt.com',
  au: 'https://openapi-au.growatt.com',
  cn: 'https://openapi-cn.growatt.com',
};
export type Region = keyof typeof hosts;
export const isRegion = (r: unknown): r is Region =>
  typeof r === 'string' && Object.hasOwn(hosts, r);
export const loginUrl = (region: Region) => hosts[region] + '/login';
type ApiVersion = 'v4' | 'v1';
export type InverterFamily = 'min' | 'max';
export interface CloudDevice {
  apiVersion?: ApiVersion;
  family: InverterFamily;
  serial: string;
  plant: string;
}
export interface CloudAlarm {
  code: number | null;
  message: string;
  started: string | null;
  ended: string | null;
}
export interface CloudReading {
  serial: string;
  at: string | null;
  plantTime: string | null;
  receivedAt: string;
  acW: number | null;
  todayKwh: number | null;
  totalKwh: number | null;
  groups: DeviceGroup[];
  alarms: CloudAlarm[] | null;
  alarmDay: string | null;
  alarmError: string | null;
  alarmRetryAt?: number;
  lastPower?: {acW: number; at: string | null; plantTime: string | null};
}
type Json = Record<string, unknown>;
function object(v: unknown): Json {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};
}
function text(v: unknown) {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}
function number(v: unknown) {
  if (typeof v !== 'number' && !(typeof v === 'string' && v.trim()))
    return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
export class GrowattRateLimitError extends Error {
  constructor(readonly retryAt: number) {
    super(
      'Growatt is limiting requests. Try again after ' +
        new Date(retryAt).toLocaleString() +
        '.',
    );
    this.name = 'GrowattRateLimitError';
  }
}

class UnsupportedRoute extends Error {}

function rateLimit(response: Response) {
  const now = Date.now();
  const value = response.headers?.get('Retry-After')?.trim() ?? '';
  const retryAt = /^\d+$/.test(value)
    ? now + Number(value) * 1000
    : /^(sun|mon|tue|wed|thu|fri|sat)/i.test(value)
    ? Date.parse(value)
    : NaN;
  const minimum = now + 5 * 60_000;
  return new GrowattRateLimitError(
    Number.isFinite(new Date(retryAt).getTime())
      ? Math.max(minimum, retryAt)
      : minimum,
  );
}

function rejectCode(code: number, response: Response) {
  if ([100, 102, 10012].includes(code)) throw rateLimit(response);
  if (code === 2)
    throw Error(
      'Growatt rejected this token. Check the token and the region selected for your account.',
    );
  if ([3, 12, 101, 10011].includes(code))
    throw Error(
      'Growatt denied permission. Check that the owner token can access this inverter in the selected region.',
    );
  if (code === 5) throw Error('Growatt reports that the inverter is offline.');
  throw Error('Growatt could not complete this request (code ' + code + ').');
}

async function request(
  region: Region,
  token: string,
  path: string,
  params: Record<string, string>,
  signal: AbortSignal,
  version: ApiVersion = 'v1',
  method: 'GET' | 'POST' = 'GET',
): Promise<Json> {
  if (signal.aborted) throw Error('Cancelled');
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort);
  const timer = setTimeout(abort, 18000);
  const query = Object.entries(params)
    .map(
      ([key, val]) => encodeURIComponent(key) + '=' + encodeURIComponent(val),
    )
    .join('&');
  const form = method === 'POST' && version === 'v1';
  const url =
    hosts[region] + '/' + version + '/' + path + (form ? '' : '?' + query);
  try {
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          token,
          Accept: 'application/json',
          ...(form
            ? { 'Content-Type': 'application/x-www-form-urlencoded' }
            : {}),
        },
        ...(form ? { body: query } : {}),
        signal: controller.signal,
      });
    } catch {
      if (signal.aborted) throw Error('Cancelled');
      throw Error(
        'Could not reach Growatt in the selected region. Check your connection and try again.',
      );
    }
    if (response.status === 429) throw rateLimit(response);
    if (response.status === 401 || response.status === 403)
      throw Error(
        'Growatt denied access. Check your owner token and the selected region.',
      );
    let result: Json = {};
    try {
      result = object(await response.json());
    } catch {
      if (controller.signal.aborted)
        throw Error('Growatt request interrupted.');
      if (response.ok) throw Error('Growatt returned an unreadable response.');
    }
    const code = number(version === 'v4' ? result.code : result.error_code);
    const errorCode = code ?? number(result.error_code ?? result.code);
    if (errorCode !== null && errorCode !== 0) rejectCode(errorCode, response);
    if (response.status === 404 || response.status === 405)
      throw new UnsupportedRoute(
        'This Growatt endpoint is unavailable in the selected region.',
      );
    if (!response.ok)
      throw Error('Growatt is unavailable (HTTP ' + response.status + ').');
    if (code !== 0) throw Error('Growatt returned an unreadable response.');
    return result;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}

async function list(
  region: Region,
  token: string,
  path: string,
  key: string,
  params: Record<string, string>,
  signal: AbortSignal,
) {
  const items: Json[] = [];
  for (let page = 1; ; page++) {
    const result = await request(
      region,
      token,
      path,
      { ...params, page: String(page), perpage: '100' },
      signal,
    );
    const data = object(result.data),
      rows = data[key];
    if (!Array.isArray(rows))
      throw Error('Growatt returned an unreadable device or plant list.');
    items.push(...rows.map(object));
    if (
      !rows.length ||
      items.length >= (number(data.count) ?? Infinity) ||
      rows.length < 100
    )
      return items;
    if (page >= 100)
      throw Error('Growatt returned too many items for this personal monitor.');
  }
}

async function legacyDevices(
  region: Region,
  token: string,
  signal: AbortSignal,
): Promise<CloudDevice[]> {
  const plants = await list(region, token, 'plant/list', 'plants', {}, signal);
  const devices = new Map<string, CloudDevice>();
  for (const plant of plants) {
    const id = number(plant.plant_id ?? plant.plantId);
    if (id === null) continue;
    const items = await list(
      region,
      token,
      'device/list',
      'devices',
      { plant_id: String(id) },
      signal,
    );
    for (const item of items) {
      const serial = text(item.device_sn ?? item.deviceSn);
      const type = number(item.type ?? item.deviceType);
      if (
        serial &&
        /^[A-Za-z0-9]{10}$/.test(serial) &&
        (type === 4 || type === 7)
      )
        devices.set(serial, {
          serial,
          plant: text(plant.name) ?? 'Plant ' + id,
          apiVersion: 'v1',
          family: type === 4 ? 'max' : 'min',
        });
    }
  }
  return [...devices.values()];
}

async function waitForNextPage(signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw Error('Cancelled');
  await new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(Error('Cancelled'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, 5000);
    signal.addEventListener('abort', abort);
  });
}

function lastDevicePage(
  data: Json,
  page: number,
  seen: number,
  length: number,
) {
  if (!length) return true;
  if (typeof data.lastPager === 'boolean') return data.lastPager;
  const pages = number(data.pages);
  if (pages !== null) return page >= pages;
  const count = number(data.count);
  if (count !== null) return seen >= count;
  return length < (number(data.pageSize) ?? 100);
}

async function discoverDevices(
  region: Region,
  token: string,
  signal: AbortSignal,
): Promise<CloudDevice[]> {
  const devices = new Map<string, CloudDevice>();
  const otherFamilies = new Set<string>();
  let seen = 0;
  for (let page = 1; page <= 100; page++) {
    let result: Json;
    try {
      result = await request(
        region,
        token,
        'new-api/queryDeviceList',
        { page: String(page) },
        signal,
        'v4',
        'POST',
      );
    } catch (err) {
      if (err instanceof UnsupportedRoute && page === 1 && !signal.aborted)
        return legacyDevices(region, token, signal);
      throw err;
    }
    const data = object(result.data);
    if (!Array.isArray(data.data))
      throw Error('Growatt returned an unreadable device list.');
    const rows = data.data;
    for (const entry of rows) {
      const device = object(entry);
      const serial = text(device.deviceSn);
      const family = text(device.deviceType)?.toLowerCase();
      if (
        (family === 'min' || family === 'max') &&
        serial &&
        /^[A-Za-z0-9]{10}$/.test(serial)
      )
        devices.set(serial, {
          serial,
          plant: text(device.plantName) ?? '',
          apiVersion: 'v4',
          family,
        });
      else if (
        family &&
        ['inv', 'storage', 'sph', 'spa', 'wit', 'sph-s', 'noah'].includes(
          family,
        )
      )
        otherFamilies.add(family);
    }
    seen += rows.length;
    if (lastDevicePage(data, page, seen, rows.length)) {
      if (!seen)
        throw Error(
          'Growatt returned no devices for this token in the selected region. Check the inverter under My device list in ShinePhone.',
        );
      if (!devices.size) {
        const types = otherFamilies.size
          ? ' (' + [...otherFamilies].join(', ') + ')'
          : '';
        throw Error(
          'Growatt returned ' +
            seen +
            (seen === 1 ? ' device' : ' devices') +
            types +
            '. None had a supported inverter family and serial number.',
        );
      }
      return [...devices.values()];
    }
    if (page < 100) await waitForNextPage(signal);
  }
  throw Error('Growatt returned too many devices for this personal monitor.');
}

export async function accountDevices(
  region: Region,
  token: string,
  signal: AbortSignal,
): Promise<CloudDevice[]> {
  const devices = await discoverDevices(region, token, signal);
  if (!devices.length)
    throw Error(
      'Growatt returned no supported inverters for the plants on this account. Check the inverter under My device list in ShinePhone.',
    );
  return devices;
}

function checkSerial(record: Json, serial: string) {
  for (const key of [
    'device_sn',
    'deviceSn',
    'tlx_sn',
    'max_sn',
    'serialNum',
  ]) {
    const sn = text(record[key]);
    if (sn && sn !== serial)
      throw Error('Growatt returned readings for another inverter.');
  }
}

export function decodeCloudReading(
  response: Json,
  serial: string,
  receivedAt: string,
  family: InverterFamily = 'min',
): CloudReading {
  const data = object(response.data);
  checkSerial(response, serial);
  checkSerial(data, serial);
  if (!Object.keys(data).length)
    throw Error('Growatt has no readings for this inverter yet.');
  const local = text(data.time);
  const plantTime = local && !/^\d+$/.test(local) ? local : null;
  const calendar = number(data.calendar ?? data.time);
  const epoch =
    calendar !== null && /^\d{13}$/.test(String(calendar)) ? calendar : NaN;
  const zoned =
    plantTime && /(?:Z|[+-]\d\d:\d\d)$/i.test(plantTime)
      ? Date.parse(plantTime)
      : NaN;
  const instant = Number.isFinite(epoch) ? epoch : zoned;
  const at = Number.isFinite(instant) ? new Date(instant).toISOString() : null;
  const groups: DeviceGroup[] = [];
  type Field = [string, string, string];
  const group = (id: string, title: string, fields: Field[]) => {
    const rows = fields.flatMap(([key, label, unit]) => {
      const value = number(data[key]);
      return value === null
        ? []
        : [{ label, value: Math.round(value * 1000) / 1000, unit }];
    });
    if (rows.length) groups.push({ id, title, at, rows });
  };
  group('solar', 'Solar inputs', [
    ['vpv1', 'PV1 voltage', 'V'],
    ['ipv1', 'PV1 current', 'A'],
    ['ppv1', 'PV1 input power', 'W'],
    ['vpv2', 'PV2 voltage', 'V'],
    ['ipv2', 'PV2 current', 'A'],
    ['ppv2', 'PV2 input power', 'W'],
  ]);
  group('grid', 'Three-phase grid', [
    ['fac', 'Grid frequency', 'Hz'],
    [family === 'max' ? 'vacr' : 'vac1', 'Phase R voltage', 'V'],
    [family === 'max' ? 'iacr' : 'iac1', 'Phase R current', 'A'],
    [family === 'max' ? 'vacs' : 'vac2', 'Phase S voltage', 'V'],
    [family === 'max' ? 'iacs' : 'iac2', 'Phase S current', 'A'],
    [family === 'max' ? 'vact' : 'vac3', 'Phase T voltage', 'V'],
    [family === 'max' ? 'iact' : 'iac3', 'Phase T current', 'A'],
  ]);
  group(
    'thermal',
    'Reported temperatures',
    family === 'max'
      ? [
          ['temperature2', 'Inverter temperature', '°C'],
          ['temperature', 'Ambient sensor 1', '°C'],
          ['temperature3', 'Temperature sensor 3', '°C'],
          ['temperature4', 'Output temperature', '°C'],
          ['temperature5', 'Ambient sensor 2', '°C'],
          ['ipmTemperature', 'Power module temperature', '°C'],
        ]
      : [
          ['temp1', 'Temperature sensor 1', '°C'],
          ['temp2', 'Temperature sensor 2', '°C'],
          ['temp3', 'Temperature sensor 3', '°C'],
        ],
  );
  group('output', 'Inverter output', [
    ['pac', 'AC output power', 'W'],
    ['ppv', 'Total PV input power', 'W'],
    ['eacToday', 'AC energy today', 'kWh'],
    ['eacTotal', 'Lifetime AC energy', 'kWh'],
  ]);
  const status = text(data.statusText) ?? number(data.status);
  if (status !== null)
    groups.push({
      id: 'status',
      title: 'Inverter status',
      at,
      rows: [{ label: 'Operating state', value: status }],
    });
  return {
    serial,
    at,
    plantTime,
    receivedAt,
    acW: number(data.pac),
    todayKwh: number(data.eacToday ?? data.eac_today),
    totalKwh: number(data.eacTotal ?? data.eac_total),
    groups,
    alarms: null,
    alarmDay: null,
    alarmError: null,
  };
}

export async function cloudReading(
  region: Region,
  token: string,
  serial: string,
  signal: AbortSignal,
  version: ApiVersion = 'v1',
  family: InverterFamily = 'min',
) {
  const legacyFamily = family === 'max' ? 'max' : 'tlx';
  const serialParam = legacyFamily + '_sn';
  let reply: Json;
  if (version === 'v4') {
    const result = await request(
      region,
      token,
      'new-api/queryLastData',
      { deviceSn: serial, deviceType: family },
      signal,
      'v4',
      'POST',
    );
    const rows = object(result.data)[family];
    if (!Array.isArray(rows))
      throw Error('Growatt returned an unreadable inverter reading.');
    const selected = rows
      .map(object)
      .find(row => row.serialNum === serial || row.deviceSn === serial);
    if (!selected)
      throw Error('Growatt has no readings for the selected inverter.');
    reply = { data: selected };
  } else {
    reply = await request(
      region,
      token,
      'device/' + legacyFamily + '/' + legacyFamily + '_last_data',
      { [serialParam]: serial },
      signal,
      'v1',
      'POST',
    );
  }
  const sample = decodeCloudReading(
    reply,
    serial,
    new Date().toISOString(),
    family,
  );
  // Growatt supplies the plant-local calendar time. Traveling phones can be in a different time zone.
  const day = sample.plantTime?.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  if (!day) return sample;
  sample.alarmDay = day;
  try {
    const rows: CloudAlarm[] = [];
    for (let page = 1; ; page++) {
      const response = await request(
        region,
        token,
        'device/' + legacyFamily + '/alarm_data',
        {
          [serialParam]: serial,
          date: day,
          page: String(page),
          perpage: '100',
        },
        signal,
        'v1',
        'POST',
      );
      const data = object(response.data);
      checkSerial(data, serial);
      if (!Array.isArray(data.alarms))
        throw Error('Growatt did not return the alarm list.');
      rows.push(
        ...data.alarms.map(item => {
          const a = object(item);
          return {
            code: number(a.alarmCode ?? a.alarm_code),
            message:
              text(a.alarmMessage ?? a.alarm_message) ?? 'Reported alarm',
            started: text(a.startTime ?? a.start_time),
            ended: text(a.endTime ?? a.end_time),
          };
        }),
      );
      if (
        data.alarms.length < 100 ||
        rows.length >= (number(data.count) ?? Infinity)
      )
        break;
      if (page >= 100)
        throw Error('The alarm list exceeded the supported page count.');
    }
    sample.alarms = rows;
  } catch (err) {
    if (signal.aborted) throw err;
    if (err instanceof GrowattRateLimitError) sample.alarmRetryAt = err.retryAt;
    sample.alarmError =
      err instanceof Error
        ? err.message
        : 'Cloud alarm history is unavailable.';
  }
  return sample;
}
