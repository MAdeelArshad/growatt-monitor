import type { DeviceGroup, MeasurementId, Observation, Power, Values } from './types';

// Growatt RTU protocol v1.24, FC04 pp. 47–55. This MOD has two PV inputs.
// Divisors express register counts per displayed unit. Keep ambiguous encodings raw.
type Format = 'u16' | 's16' | 'u32' | 's32' | 'dci';
type Field = readonly [key: string, register: number, format: Format, divisor: number, label: string, unit?: string];
interface Block {title: string; start: number; count: number; fields: readonly Field[]}

export const blocks = {
  solar: {title: 'Solar inputs', start: 0, count: 39, fields: [
    ['pv1V', 3, 'u16', 10, 'PV1 voltage', 'V'], ['pv1A', 4, 'u16', 10, 'PV1 current', 'A'],
    ['pv1W', 5, 'u32', 10, 'PV1 input power', 'W'],
    ['pv2V', 7, 'u16', 10, 'PV2 voltage', 'V'], ['pv2A', 8, 'u16', 10, 'PV2 current', 'A'],
    ['pv2W', 9, 'u32', 10, 'PV2 input power', 'W'],
  ]},
  grid: {title: 'Three-phase grid', start: 38, count: 15, fields: [
    ['rV', 38, 'u16', 10, 'Phase R voltage', 'V'], ['rA', 39, 'u16', 10, 'Phase R current', 'A'],
    ['rVA', 40, 'u32', 10, 'Phase R apparent power', 'VA'],
    ['sV', 42, 'u16', 10, 'Phase S voltage', 'V'], ['sA', 43, 'u16', 10, 'Phase S current', 'A'],
    ['sVA', 44, 'u32', 10, 'Phase S apparent power', 'VA'],
    ['tV', 46, 'u16', 10, 'Phase T voltage', 'V'], ['tA', 47, 'u16', 10, 'Phase T current', 'A'],
    ['tVA', 48, 'u32', 10, 'Phase T apparent power', 'VA'],
    ['rsV', 50, 'u16', 10, 'R–S line voltage', 'V'], ['stV', 51, 'u16', 10, 'S–T line voltage', 'V'],
    ['trV', 52, 'u16', 10, 'T–R line voltage', 'V'],
  ]},
  energy: {title: 'Generation and operating time', start: 53, count: 14, fields: [
    ['todayKwh', 53, 'u32', 10, 'AC energy today', 'kWh'], ['totalKwh', 55, 'u32', 10, 'Lifetime AC energy', 'kWh'],
    ['runSeconds', 57, 'u32', 2, 'Lifetime operating time', 's'],
    ['pv1TodayKwh', 59, 'u32', 10, 'PV1 energy today', 'kWh'], ['pv1TotalKwh', 61, 'u32', 10, 'Lifetime PV1 energy', 'kWh'],
    ['pv2TodayKwh', 63, 'u32', 10, 'PV2 energy today', 'kWh'], ['pv2TotalKwh', 65, 'u32', 10, 'Lifetime PV2 energy', 'kWh'],
  ]},
  inverter: {title: 'Inverter and power limits', start: 91, count: 14, fields: [
    ['pvTotalKwh', 91, 'u32', 10, 'Lifetime PV energy', 'kWh'],
    ['inverterC', 93, 's16', 10, 'Inverter temperature', '°C'], ['ipmC', 94, 's16', 10, 'Power module temperature', '°C'],
    ['boostC', 95, 's16', 10, 'Boost converter temperature', '°C'],
    ['pBusV', 98, 'u16', 10, 'Positive DC bus voltage', 'V'], ['nBusV', 99, 'u16', 10, 'Negative DC bus voltage', 'V'],
    ['powerFactorRaw', 100, 'u16', 1, 'Output power factor (encoded)'],
    ['reportedPercent', 101, 'u16', 1, 'Inverter-reported output percentage (reg. 101)', '%'],
    ['maxW', 102, 'u32', 10, 'Maximum output power limit', 'W'], ['derating', 104, 'u16', 1, 'Derating mode'],
  ]},
  protection: {title: 'Insulation and leakage', start: 200, count: 6, fields: [
    ['insulationKohm', 200, 'u16', 1, 'PV insulation resistance', 'kΩ'],
    ['rDciMa', 201, 'dci', 10, 'Phase R DC injection current', 'mA'],
    ['sDciMa', 202, 'dci', 10, 'Phase S DC injection current', 'mA'],
    ['tDciMa', 203, 'dci', 10, 'Phase T DC injection current', 'mA'],
    ['residualMa', 205, 'u16', 1, 'Residual current', 'mA'],
  ]},
  diagnostics: {title: 'Output and arc diagnostics', start: 229, count: 12, fields: [
    ['fanBits', 229, 'u16', 1, 'Fan fault bits'],
    ['apparentVA', 230, 'u32', 10, 'Output apparent power', 'VA'], ['reactiveVar', 232, 's32', 10, 'Output reactive power', 'var'],
    ['nominalVar', 234, 'u32', 10, 'Nominal reactive power', 'var'],
    ['reactiveTotalRaw', 236, 'u32', 1, 'Cumulative reactive register (raw)'],
    ['afci', 238, 'u16', 1, 'Arc-fault detector status'],
    ['fftA', 239, 'u16', 1, 'FFT channel A (raw)'], ['fftB', 240, 'u16', 1, 'FFT channel B (raw)'],
  ]},
  codes: {title: 'Fault and warning codes', start: 105, count: 8, fields: [
    ['fault', 105, 'u16', 1, 'Fault main code'], ['faultSub', 107, 'u16', 1, 'Fault subcode'],
    ['warning', 112, 'u16', 1, 'Warning main code'], ['warningSub', 111, 'u16', 1, 'Warning subcode'],
    ['warningBitsHigh', 110, 'u16', 1, 'Warning bits (high word)'],
  ]},
} as const satisfies Record<MeasurementId, Block>;


// Both the Node and React Native transports supply big-endian register buffers.
interface RegisterWords extends Uint8Array {
  readUInt16BE(offset: number): number;
  readInt16BE(offset: number): number;
  readUInt32BE(offset: number): number;
  readInt32BE(offset: number): number;
}

const readers = {
  dci: (buffer: RegisterWords, offset: number) => buffer.readUInt16BE(offset),
  u16: (buffer: RegisterWords, offset: number) => buffer.readUInt16BE(offset),
  s16: (buffer: RegisterWords, offset: number) => buffer.readInt16BE(offset),
  u32: (buffer: RegisterWords, offset: number) => buffer.readUInt32BE(offset),
  s32: (buffer: RegisterWords, offset: number) => buffer.readInt32BE(offset),
};

export function decode(id: MeasurementId, bytes: RegisterWords): Values {
  const block: Block = blocks[id];
  return Object.fromEntries(block.fields.map(([key, register, format, divisor]) => {
    const raw = readers[format](bytes, (register - block.start) * 2);
    // The protocol gives 0.1 mA for DC injection without defining the sign bit.
    if (format === 'dci' && raw >= 0x8000) return [key + 'Raw', raw];
    return [key, raw / divisor];
  }));
}

const descriptions: Record<string, Record<number, string>> = {
  afci: {0: 'Waiting', 1: 'Self-check', 2: 'Arc monitoring', 3: 'Fault', 4: 'Updating'},
  derating: {0: 'No derating', 1: 'PV input', 3: 'Grid voltage', 4: 'Grid frequency', 5: 'Boost temperature',
    6: 'Inverter temperature', 7: 'Control'},
};

export function measurementGroup({groupId, values, at}: Observation): DeviceGroup {
  const {title, fields}: Block = blocks[groupId];
  const rows: DeviceGroup['rows'] = [];
  for (const [key, , format, , label, unit] of fields) {
    if (format === 'dci' && Object.hasOwn(values, key + 'Raw')) {
      rows.push({label: label + ' (raw register)', value: values[key + 'Raw']});
      continue;
    }
    if (!Object.hasOwn(values, key)) continue;
    const numeric = values[key];
    const description = descriptions[key]?.[numeric];
    const value = description ? description + ' (' + numeric + ')' : numeric;
    rows.push(unit ? {label, value, unit} : {label, value});
  }
  return {id: groupId, title, at, rows};
}

export type EquipmentId = 'equipment' | 'equipment-type' | 'equipment-address';
export type DetailId = 'grid' | 'inverter' | 'protection' | 'diagnostics' | EquipmentId;
export const detailIntervals: Record<DetailId, number> = {
  grid: 15_000, inverter: 30_000, protection: 30_000, diagnostics: 30_000,
  equipment: 3_600_000, 'equipment-type': 3_600_000, 'equipment-address': 3_600_000,
};

export const equipmentBlocks = {
  equipment: {start: 6, count: 9},
  'equipment-type': {start: 34, count: 8},
  'equipment-address': {start: 28, count: 3},
} as const;

function registerText(bytes: Uint8Array): string | null {
  const index = bytes.findIndex(byte => byte < 32 || byte > 126);
  const prefix = index === -1 ? bytes : bytes.subarray(0, index);
  const text = String.fromCharCode(...prefix).trim();
  const suffix = bytes.subarray(prefix.length);
  if (!suffix.some(byte => byte !== 0)) return text || null;
  const hex = Array.from(suffix, byte => byte.toString(16).padStart(2, '0')).join('');
  return [text, '0x' + hex].filter(Boolean).join(' · ');
}

export function connectionGroup(host: string, port = 502, loggerSerial?: string): DeviceGroup {
  const rows: DeviceGroup['rows'] = [
    {label: 'Inverter model', value: 'MOD 10KTL3-X'},
    {label: 'Logger model', value: 'ShineWiFi-X'},
    {label: 'Logger host', value: host},
    {label: 'Modbus TCP port', value: port},
  ];
  if (loggerSerial) rows.push({label: 'Configured logger serial', value: loggerSerial});
  return {id: 'connection', title: 'Local connection configuration', at: null, rows};
}

export function identityGroup(serial: string): DeviceGroup {
  return {id: 'identity', title: 'Verified inverter identity', at: new Date().toISOString(),
    rows: [{label: 'Inverter serial', value: serial}]};
}

export function decodePower(words: RegisterWords): {power: Power; solar: Values} {
  const power = {
    state: words.readUInt16BE(0),
    pvW: words.readUInt32BE(2) / 10,
    acW: words.readUInt32BE(35 * 2) / 10,
    gridHz: words.readUInt16BE(37 * 2) / 100,
    phaseV: words.readUInt16BE(38 * 2) / 10,
  };
  return {power, solar: decode('solar', words)};
}

export function equipmentGroup(id: EquipmentId, words: RegisterWords): DeviceGroup {
  let title: string;
  let rows: DeviceGroup['rows'];
  if (id === 'equipment') {
    title = 'Inverter ratings and firmware';
    rows = [
      {label: 'Rated apparent power', value: words.readUInt32BE(0) / 10, unit: 'VA'},
      {label: 'Normal operating PV voltage (reg. 8)', value: words.readUInt16BE(4) / 10, unit: 'V'},
      {label: 'Firmware version', value: registerText(words.subarray(6, 12))},
      {label: 'Control firmware version', value: registerText(words.subarray(12, 18))},
    ];
  } else if (id === 'equipment-type') {
    title = 'Manufacturer information';
    rows = [{label: 'Equipment description', value: registerText(words)}];
  } else {
    title = 'Inverter addressing';
    rows = [{label: 'Model identifier (raw)', value: words.readUInt32BE(0)},
      {label: 'Reported Modbus address', value: words.readUInt16BE(4)}];
  }
  return {id, title, at: new Date().toISOString(), rows};
}
