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
export interface CloudDevice {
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
async function request(
  region: Region,
  token: string,
  path: string,
  params: Record<string, string>,
  signal: AbortSignal,
  post = false,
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
  const url = hosts[region] + '/v1/' + path + (post ? '' : '?' + query);
  try {
    const response = await fetch(url, {
      method: post ? 'POST' : 'GET',
      headers: {
        token,
        Accept: 'application/json',
        ...(post
          ? { 'Content-Type': 'application/x-www-form-urlencoded' }
          : {}),
      },
      ...(post ? { body: query } : {}),
      signal: controller.signal,
    });
    if (response.status === 401 || response.status === 403)
      throw Error(
        'Growatt declined access. Check the token and server region.',
      );
    if (response.status === 429)
      throw Error('Growatt is limiting requests. Please try again later.');
    if (!response.ok)
      throw Error('Growatt is unavailable (HTTP ' + response.status + ').');
    const result = object(await response.json());
    const code = number(result.error_code);
    if (code !== 0)
      throw Error(
        code === 10012
          ? 'Growatt is limiting requests. Please try again later.'
          : 'Growatt could not complete this request' +
              (code === null
                ? '.'
                : ' (code ' + code + '). Check your token and region.'),
      );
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

export async function accountDevices(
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
      if (
        serial &&
        /^[A-Za-z0-9]{10}$/.test(serial) &&
        number(item.type ?? item.deviceType) === 7
      )
        devices.set(serial, {
          serial,
          plant: text(plant.name) ?? 'Plant ' + id,
        });
    }
  }
  if (!devices.size)
    throw Error(
      'This account has no TL-X/MOD-family inverter in the selected region. Check the account owner and token in ShinePhone.',
    );
  return [...devices.values()];
}

function checkSerial(record: Json, serial: string) {
  for (const key of ['device_sn', 'deviceSn', 'tlx_sn', 'serialNum']) {
    const sn = text(record[key]);
    if (sn && sn !== serial)
      throw Error('Growatt returned readings for another inverter.');
  }
}

export function decodeCloudReading(
  response: Json,
  serial: string,
  receivedAt: string,
): CloudReading {
  const data = object(response.data);
  checkSerial(response, serial);
  checkSerial(data, serial);
  if (!Object.keys(data).length)
    throw Error('Growatt has no readings for this inverter yet.');
  const plantTime = text(data.time);
  const zoned =
    plantTime && /(?:Z|[+-]\d\d:\d\d)$/i.test(plantTime)
      ? Date.parse(plantTime)
      : NaN;
  const at = Number.isFinite(zoned) ? new Date(zoned).toISOString() : null;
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
    ['vac1', 'Phase R voltage', 'V'],
    ['iac1', 'Phase R current', 'A'],
    ['vac2', 'Phase S voltage', 'V'],
    ['iac2', 'Phase S current', 'A'],
    ['vac3', 'Phase T voltage', 'V'],
    ['iac3', 'Phase T current', 'A'],
  ]);
  group('thermal', 'Reported temperatures', [
    ['temp1', 'Temperature sensor 1', '°C'],
    ['temp2', 'Temperature sensor 2', '°C'],
    ['temp3', 'Temperature sensor 3', '°C'],
  ]);
  group('output', 'Inverter output', [
    ['pac', 'AC output power', 'W'],
    ['ppv', 'Total PV input power', 'W'],
    ['eacToday', 'AC energy today', 'kWh'],
    ['eacTotal', 'Lifetime AC energy', 'kWh'],
  ]);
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
) {
  const reply = await request(
    region,
    token,
    'device/tlx/tlx_last_data',
    { tlx_sn: serial },
    signal,
    true,
  );
  const sample = decodeCloudReading(reply, serial, new Date().toISOString());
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
        'device/tlx/alarm_data',
        { tlx_sn: serial, date: day, page: String(page), perpage: '100' },
        signal,
        true,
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
    sample.alarmError =
      err instanceof Error
        ? err.message
        : 'Cloud alarm history is unavailable.';
  }
  return sample;
}
