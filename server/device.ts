import { createConnection, Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from './store';
import { blocks, decode } from './measurements';
import type { Connection, DeviceGroup, MeasurementId, Observation, Power, Values } from './types';

export interface DeviceOptions {
  host: string;
  serial: string;
  port?: number;
  loggerSerial?: string;
  connectTimeoutMs?: number;
  readTimeoutMs?: number;
  spacingMs?: number;
}

type EquipmentId = 'equipment' | 'equipment-type' | 'equipment-address';
type DetailId = 'grid' | 'inverter' | 'protection' | 'diagnostics' | EquipmentId;
const detailIntervals: Record<DetailId, number> = {
  grid: 15_000, inverter: 30_000, protection: 30_000, diagnostics: 30_000,
  equipment: 3_600_000, 'equipment-type': 3_600_000, 'equipment-address': 3_600_000,
};

function registerText(bytes: Buffer): string | null {
  const index = bytes.findIndex(byte => byte < 32 || byte > 126);
  if (index === -1) return bytes.toString('ascii').trim() || null;
  const text = bytes.subarray(0, index).toString('ascii').trim();
  const suffix = bytes.subarray(index);
  if (!suffix.some(byte => byte !== 0)) return text || null;
  return [text, '0x' + suffix.toString('hex')].filter(Boolean).join(' · ');
}

class IdentityMismatch extends Error {}
class LoggerReadError extends Error {}

export class Device {
  private socket: Socket | null = null;
  private verified = false;
  private transactionId = 0;
  private lastReply = -Infinity;
  private receive: ((chunk: Buffer) => void) | null = null;

  constructor(private readonly config: DeviceOptions) {}

  private async connect(): Promise<void> {
    this.close();
    const socket = createConnection({ host: this.config.host, port: this.config.port ?? 502 });
    this.socket = socket;
    socket.setNoDelay(true);
    socket.on('error', () => socket.destroy());
    socket.on('data', (chunk: Buffer) => {
      if (this.socket === socket && this.receive) this.receive(chunk);
      else socket.destroy();
    });
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => fail(), this.config.connectTimeoutMs ?? 4000);
      const cleanup = () => {
        clearTimeout(timeout);
        socket.off('connect', connected);
        socket.off('close', fail);
      };
      const fail = () => {
        cleanup();
        socket.destroy();
        reject(new Error('Cannot connect to the logger.'));
      };
      const connected = () => { cleanup(); resolve(); };
      socket.once('connect', connected);
      socket.once('close', fail);
    });
  }

  connectionGroup(): DeviceGroup {
    const rows: DeviceGroup['rows'] = [
      {label: 'Inverter model', value: 'MOD 10KTL3-X'},
      {label: 'Logger model', value: 'ShineWiFi-X'},
      {label: 'Logger host', value: this.config.host},
      {label: 'Modbus TCP port', value: this.config.port ?? 502},
    ];
    if (this.config.loggerSerial) rows.push({label: 'Configured logger serial', value: this.config.loggerSerial});
    return {id: 'connection', title: 'Local connection configuration', at: null, rows};
  }

  async identify(): Promise<DeviceGroup | null> {
    if (this.verified && this.socket && !this.socket.destroyed && !this.socket.readableEnded) return null;
    await this.connect();
    const identity = await this.read(3, 23, 5);
    if (!identity.equals(Buffer.from(this.config.serial, 'ascii'))) {
      this.close();
      throw new IdentityMismatch('Inverter identity does not match the configured serial.');
    }
    this.verified = true;
    return {id: 'identity', title: 'Verified inverter identity', at: new Date().toISOString(),
      rows: [{label: 'Inverter serial', value: identity.toString('ascii')}]};
  }

  private async read(fn: 3 | 4, start: number, count: number, deadline = Infinity): Promise<Buffer> {
    const socket = this.socket;
    if (!socket || (fn === 4 && !this.verified)) throw new Error('Inverter identity is unverified.');
    const wait = (this.config.spacingMs ?? 60) - (performance.now() - this.lastReply);
    if (wait > 0) await delay(Math.ceil(wait));
    if (socket.destroyed || socket.readableEnded) throw new LoggerReadError('Logger connection closed.');
    if (this.receive) throw new Error('A logger request is already pending.');
    this.transactionId = (this.transactionId + 1) & 0xffff;
    const request = Buffer.alloc(12);
    request.writeUInt16BE(this.transactionId, 0);
    request.writeUInt16BE(6, 4);
    request[6] = 1;
    request[7] = fn;
    request.writeUInt16BE(start, 8);
    request.writeUInt16BE(count, 10);
    const expectedSize = 9 + count * 2;
    return new Promise<Buffer>((resolve, reject) => {
      let bytes = Buffer.alloc(0);
      const remaining = Math.max(1, deadline - performance.now());
      const timeout = setTimeout(() => fail('Logger response timed out.'), Math.min(remaining, this.config.readTimeoutMs ?? 8000));
      const cleanup = () => {
        clearTimeout(timeout);
        this.receive = null;
        socket.off('close', closed);
      };
      const fail = (message: string) => {
        cleanup();
        socket.destroy();
        reject(new LoggerReadError(message));
      };
      const closed = () => fail('Incomplete logger response.');
      socket.once('close', closed);
      this.receive = (chunk) => {
        if (bytes.length + chunk.length > expectedSize) return fail('Unexpected logger response length.');
        bytes = Buffer.concat([bytes, chunk]);
        if (bytes.length < 7) return;
        if (bytes.readUInt16BE(0) !== request.readUInt16BE(0) ||
            bytes.readUInt16BE(2) !== 0 || bytes[6] !== 1)
          return fail('Unexpected logger response header.');
        const frameLength = 6 + bytes.readUInt16BE(4);
        if (frameLength !== expectedSize && frameLength !== 9) return fail('Unexpected logger response length.');
        if (bytes.length < frameLength) return;
        if (frameLength === 9 && bytes[7] === (fn | 0x80)) return fail('Logger returned a Modbus exception.');
        if (frameLength !== expectedSize || bytes[7] !== fn || bytes[8] !== count * 2)
          return fail('Invalid logger response data.');
        cleanup();
        this.lastReply = performance.now();
        resolve(bytes.subarray(9));
      };
      socket.write(request);
    });
  }

  async power(): Promise<{power: Power; solar: Values}> {
    const words = await this.read(4, blocks.solar.start, blocks.solar.count);
    const power = {
      state: words.readUInt16BE(0),
      pvW: words.readUInt32BE(2) / 10,
      acW: words.readUInt32BE(35 * 2) / 10,
      gridHz: words.readUInt16BE(37 * 2) / 100,
      phaseV: words.readUInt16BE(38 * 2) / 10,
    };
    return {power, solar: decode('solar', words)};
  }

  async measure(groupId: Exclude<MeasurementId, 'solar'>, deadline = Infinity): Promise<Observation> {
    const {start, count} = blocks[groupId];
    const words = await this.read(4, start, count, deadline);
    return {groupId, at: new Date().toISOString(), values: decode(groupId, words)};
  }

  async equipment(id: EquipmentId, deadline: number): Promise<DeviceGroup> {
    if (!this.verified) throw new Error('Inverter identity is unverified.');
    let title: string;
    let rows: DeviceGroup['rows'];
    if (id === 'equipment') {
      const words = await this.read(3, 6, 9, deadline);
      title = 'Inverter ratings and firmware';
      rows = [
        {label: 'Rated apparent power', value: words.readUInt32BE(0) / 10, unit: 'VA'},
        {label: 'Normal operating PV voltage (reg. 8)', value: words.readUInt16BE(4) / 10, unit: 'V'},
        {label: 'Firmware version', value: registerText(words.subarray(6, 12))},
        {label: 'Control firmware version', value: registerText(words.subarray(12, 18))},
      ];
    } else if (id === 'equipment-type') {
      const words = await this.read(3, 34, 8, deadline);
      title = 'Manufacturer information';
      rows = [{label: 'Equipment description', value: registerText(words)}];
    } else {
      const words = await this.read(3, 28, 3, deadline);
      title = 'Inverter addressing';
      rows = [{label: 'Model identifier (raw)', value: words.readUInt32BE(0)},
        {label: 'Reported Modbus address', value: words.readUInt16BE(4)}];
    }
    return {id, title, at: new Date().toISOString(), rows};
  }

  close(): void {
    this.socket?.destroy();
    this.socket = null;
    this.verified = false;
  }
}

export class Collector {
  private status: Connection['status'];
  private message: string | null = null;
  private lastSeenAt: string | null;
  private timer?: NodeJS.Timeout;
  private running = false;
  private inFlight: Promise<void> | null = null;
  private nextEnergy = 0;
  private nextCodes = 0;
  private readonly detailDue = new Map<DetailId, number>((Object.keys(detailIntervals) as DetailId[]).map(id => [id, 0]));

  constructor(private readonly store: Store, private readonly device: Device | null) {
    this.status = device ? 'connecting' : 'unconfigured';
    this.lastSeenAt = store.latestSample()?.at ?? null;
  }

  connection(): Connection {
    if (this.status === 'live' && this.lastSeenAt && Date.now() - Date.parse(this.lastSeenAt) > 10_000) {
      return {status: 'stale', lastSeenAt: this.lastSeenAt, message: 'Waiting for a fresh inverter reading.'};
    }
    return {status: this.status, lastSeenAt: this.lastSeenAt, message: this.message};
  }

  deviceGroups(): DeviceGroup[] {
    const groups = this.store.deviceGroups();
    if (this.device) groups.push(this.device.connectionGroup());
    return groups;
  }

  private async refreshDetail(device: Device, now: number, deadline: number): Promise<void> {
    // Use the idle part of a power cycle for at most one optional read. A slow
    // primary read or a due energy/fault check takes precedence over details.
    if (deadline - performance.now() < 500) return;
    const next = [...this.detailDue].sort((a, b) => a[1] - b[1])[0];
    const [id, due] = next;
    if (now < due) return;
    try {
      if (id === 'equipment' || id === 'equipment-type' || id === 'equipment-address') {
        this.store.saveLocalGroup(await device.equipment(id, deadline));
      } else {
        this.store.saveObservation(await device.measure(id, deadline));
      }
      this.detailDue.set(id, now + detailIntervals[id]);
    } catch (error) {
      if (!(error instanceof LoggerReadError)) throw error;
      // Keep the successful power observation live and the detail group's original
      // timestamp. The next core poll reconnects and verifies the logger identity.
      this.detailDue.set(id, now + 15_000);
      device.close();
    }
  }

  poll(): Promise<void> {
    if (!this.inFlight) this.inFlight = this.collect().finally(() => {this.inFlight = null;});
    return this.inFlight;
  }

  private async collect(): Promise<void> {
    if (!this.device) return;
    try {
      const deadline = performance.now() + 3000;
      const identity = await this.device.identify();
      if (identity) this.store.saveLocalGroup(identity);
      const {power, solar} = await this.device.power();
      const at = new Date().toISOString();
      const now = Date.now();
      const secondaryFits = deadline - performance.now() >= 500;
      const refreshEnergy = secondaryFits && this.nextEnergy <= now && this.nextEnergy <= this.nextCodes;
      const observations: Observation[] = [{groupId: 'solar', at, values: solar}];
      let energy = this.store.energyAt(at);
      try {
        // Advance the deadline before the attempt to leave the other secondary
        // block a turn when this one fails.
        if (refreshEnergy) {
          this.nextEnergy = now + 30_000;
          const observed = await this.device.measure('energy', deadline);
          observations.push(observed);
          energy = {todayKwh: observed.values.todayKwh, energyAt: observed.at};
        }
      } finally {
        // Power was observed even when the secondary read lost its connection.
        // Publish the immutable sample once, after the optional energy result.
        this.store.saveSample({...power, at, ...energy}, observations);
        this.lastSeenAt = at;
      }
      this.status = 'live';
      this.message = null;
      if (!secondaryFits) return;
      if (!refreshEnergy && this.nextCodes <= now) {
        this.nextCodes = now + 12_000;
        const observed = await this.device.measure('codes', deadline);
        const {fault, faultSub, warning, warningSub} = observed.values;
        this.store.saveCodes({fault, faultSub, warning, warningSub}, observed.at, observed);
      } else if (!refreshEnergy) {
        await this.refreshDetail(this.device, now, deadline);
      }
    } catch (error) {
      this.status = error instanceof IdentityMismatch ? 'identity_mismatch' : 'stale';
      this.message = error instanceof IdentityMismatch ? error.message : 'Waiting to reconnect to the logger.';
      this.device.close();
      // Report storage errors as well as unexpected application failures locally.
      if (!(error instanceof Error) || !/logger|Modbus|identity/i.test(error.message)) {
        console.error('Collector could not save the observation:', error);
      }
    }
  }

  start(): void {
    if (!this.device || this.running) return;
    this.running = true;
    const run = async () => {
      const started = performance.now();
      await this.poll();
      if (this.running) this.timer = setTimeout(run, Math.max(0, 3000 - (performance.now() - started)));
    };
    void run();
  }

  async stop(): Promise<void> {
    this.running = false;
    clearTimeout(this.timer);
    this.device?.close();
    await this.inFlight;
  }
}
