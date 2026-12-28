import {Buffer} from 'buffer';
import {Platform} from 'react-native';
import {androidWifi} from './androidWifi';
import TcpSocket from 'react-native-tcp-socket';
import {
  blocks, decode, decodePower, equipmentBlocks, equipmentGroup, type EquipmentId,
} from '../../../server/measurements';
import type {MeasurementId, Observation} from '../../../server/types';
import {aborted, checkActive, checkHost, checkSerial, nowMs, pause, permissionError, type WifiNetwork} from './network';

export interface Target {
  host: string;
  serial: string;
}

function networkError(error: Error) {
  if ((error as Error & {code?: string}).code === 'WifiChanged') {
    error.name = 'WifiChanged';
    return error;
  }
  if (/permission|denied|not permitted|EACCES|EPERM/i.test(error.message)) {
    return permissionError();
  }
  return new Error('Cannot reach the logger. Check its IP address, Wi-Fi connection and local network permission.');
}

let nextAndroidId = 0;

export class LoggerSession {
  private readonly androidId = Platform.OS === 'android' ? ++nextAndroidId : undefined;
  private readonly socket = Platform.OS === 'android' ? undefined : new TcpSocket.Socket();
  private failure?: Error;
  private rejectPending?: (error: Error) => void;
  private receive?: (chunk: Uint8Array) => void;
  private transaction = 0;
  private lastReply = -Infinity;
  private readonly cancel = () => this.close(aborted());

  private constructor(private readonly signal: AbortSignal) {
    signal.addEventListener('abort', this.cancel);
    if (!this.socket) return;
    this.socket.allowHalfOpen = true;
    this.socket.on('error', error => this.close(networkError(error)));
    this.socket.on('end', () => this.close());
    this.socket.on('close', () => this.finish(new Error('The logger closed the connection.')));
    this.socket.on('data', chunk => {
      if (!this.receive || typeof chunk === 'string') {
        this.close(new Error('Unexpected data from the logger.'));
      } else {
        this.receive(chunk);
      }
    });
  }

  static async open(target: Target, network: WifiNetwork, signal: AbortSignal, timeout = 4000) {
    checkActive(signal);
    checkHost(target.host, network);
    checkSerial(target.serial);
    const session = new LoggerSession(signal);
    try {
      await session.waitFor<void>(timeout + 300, connected => {
        const confirm = (actual?: string) => {
          if (actual !== network.address) {
            const error = new Error('Wi-Fi changed. Search again on the logger’s network.');
            error.name = 'WifiChanged';
            session.close(error);
            return;
          }
          connected();
        };
        if (session.androidId !== undefined && network.id) {
          androidWifi.connect(session.androidId, network.id, network.address, target.host, timeout)
            .then(confirm, error => session.close(networkError(error)));
        } else if (session.socket) {
          session.socket.connect({
            host: target.host, port: 502, localAddress: network.address, connectTimeout: timeout,
          }, () => confirm(session.socket?.localAddress));
        } else {
          throw new Error('Missing Wi-Fi connection.');
        }
      });
      let identity: Buffer;
      try {
        identity = await session.read(3, 23, 5);
      } catch (error) {
        if (error instanceof Error && error.name === 'Error') error.name = 'IdentityUnavailable';
        throw error;
      }
      if (!identity.equals(Buffer.from(target.serial, 'ascii'))) {
        const error = new Error('The responding inverter’s serial does not match the inverter label you entered.');
        error.name = 'IdentityMismatch';
        throw error;
      }
      checkActive(signal);
      return session;
    } catch (error) {
      session.close();
      throw error;
    }
  }

  private finish(error: Error) {
    if (this.failure) {
      return;
    }
    this.failure = error;
    this.signal.removeEventListener('abort', this.cancel);
    this.rejectPending?.(error);
  }

  close(error = new Error('Logger connection closed.')) {
    if (!this.failure) {
      this.finish(error);
      if (this.androidId !== undefined) androidWifi.close(this.androidId);
      this.socket?.destroy();
    }
  }

  private waitFor<T>(timeout: number, start: (done: (value: T) => void) => void): Promise<T> {
    checkActive(this.signal);
    if (this.failure) {
      throw this.failure;
    }
    if (this.rejectPending) {
      throw new Error('A logger read is already in progress.');
    }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => this.close(new Error('The logger did not reply in time. Check Wi-Fi and local network access.')),
        Math.max(1, Math.ceil(timeout)),
      );
      const clear = () => {
        clearTimeout(timer);
        this.rejectPending = undefined;
        this.receive = undefined;
      };
      this.rejectPending = error => { clear(); reject(error); };
      try {
        start(value => { clear(); resolve(value); });
      } catch (error) {
        this.close(error instanceof Error ? networkError(error) : new Error('Logger connection failed.'));
      }
    });
  }

  private async readAndroid(id: number, request: Buffer) {
    let chunk = await androidWifi.readChunk(id, request.toString('base64'));
    while (this.receive && !this.failure) {
      this.receive(Buffer.from(chunk, 'base64'));
      if (!this.receive || this.failure) return;
      chunk = await androidWifi.readChunk(id, null);
    }
  }

  private async read(fn: 3 | 4, start: number, count: number, deadline = Infinity) {
    await pause(60 - (nowMs() - this.lastReply), this.signal);
    const remaining = deadline - nowMs();
    if (remaining <= 0) {
      throw new Error('The logger read exceeded its polling interval.');
    }
    const transaction = (this.transaction + 1) % 65536;
    this.transaction = transaction;
    const request = Buffer.alloc(12);
    request.writeUInt16BE(transaction, 0);
    request.writeUInt16BE(6, 4);
    request[6] = 1;
    request[7] = fn;
    request.writeUInt16BE(start, 8);
    request.writeUInt16BE(count, 10);

    return this.waitFor<Buffer>(Math.min(remaining, 4000), done => {
      const frame = Buffer.alloc(9 + count * 2);
      let received = 0;
      this.receive = chunk => {
        if (received + chunk.length > frame.length) {
          this.close(new Error('Unexpected logger response length.'));
          return;
        }
        frame.set(chunk, received);
        received += chunk.length;
        if (received < 7) {
          return;
        }
        const size = 6 + frame.readUInt16BE(4);
        if (frame.readUInt16BE(0) !== transaction || frame.readUInt16BE(2) !== 0 || frame[6] !== 1 ||
            (size !== frame.length && size !== 9) || received > size) {
          this.close(new Error('Invalid logger response header.'));
          return;
        }
        if (received < size) {
          return;
        }
        if (size !== frame.length || frame[7] !== fn || frame[8] !== count * 2) {
          this.close(new Error('The logger rejected the register read or returned invalid data.'));
          return;
        }
        this.lastReply = nowMs();
        done(Buffer.from(frame.subarray(9)));
      };
      if (this.androidId !== undefined) {
        this.readAndroid(this.androidId, request).catch(error => this.close(networkError(error)));
      } else {
        this.socket?.write(request);
      }
    });
  }

  async power() {
    const {start, count} = blocks.solar;
    return decodePower(await this.read(4, start, count));
  }

  async measure(id: Exclude<MeasurementId, 'solar'>, deadline: number): Promise<Observation> {
    const {start, count} = blocks[id];
    const words = await this.read(4, start, count, deadline);
    return {groupId: id, at: new Date().toISOString(), values: decode(id, words)};
  }

  async equipment(id: EquipmentId, deadline: number) {
    const {start, count} = equipmentBlocks[id];
    return equipmentGroup(id, await this.read(3, start, count, deadline));
  }
}
