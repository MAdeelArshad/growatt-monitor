import {Buffer} from 'buffer';
import {Platform} from 'react-native';
import {androidWifi} from './androidWifi';
import {createTcpSocket} from './tcpSocket';
import {
  blocks, decode, decodePower, equipmentBlocks, equipmentGroup, type EquipmentId,
} from '../../../server/measurements';
import type {MeasurementId, Observation} from '../../../server/types';
import {aborted, checkLocalIo, checkHost, checkSerial, nowMs, pause, permissionError, wifiChanged, type WifiNetwork} from './network';

export interface Target {
  host: string;
  serial: string;
}

type SocketFailureReason = 'timeout' | 'refused' | 'no_route' | 'closed' | 'protocol' | 'unknown';

export class SocketFailure extends Error {
  constructor(readonly reason: SocketFailureReason, message: string) {
    super(message);
  }
}

function networkError(error: Error & {code?: string}) {
  if (error.code === 'WifiChanged') return wifiChanged();
  // Android's bridge supplies Java exception names. The iOS socket library
  // only supplies a localized description. Keep unrecognized causes unknown.
  const description = [error.code, error.name, error.message].join(' ');
  if (/\b(EACCES|EPERM|permission denied|access denied|not permitted|prohibited)\b/i.test(description)) {
    return permissionError();
  }
  let reason: SocketFailureReason = 'unknown';
  if (/\b(ETIMEDOUT|SocketTimeoutException|timed out)\b/i.test(description)) reason = 'timeout';
  else if (/\b(ECONNREFUSED|connection refused)\b/i.test(description)) reason = 'refused';
  else if (/\b(ENETUNREACH|EHOSTUNREACH|NoRouteToHostException|no route to host|network is unreachable)\b/i.test(description)) reason = 'no_route';
  else if (error.code === 'Closed' || /\b(EOFException|ECONNRESET|EPIPE|broken pipe|connection reset|socket closed|closed the connection|socket disconnected)\b/i.test(description)) reason = 'closed';
  return new SocketFailure(reason, 'Cannot reach the logger. Check its IP address, Wi-Fi connection and local network permission.');
}

let nextAndroidId = 0;

export class LoggerSession {
  private readonly androidId = Platform.OS === 'android' ? ++nextAndroidId : undefined;
  private readonly socket = this.androidId === undefined ? createTcpSocket() : undefined;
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
    this.socket.on('close', () => this.finish(new SocketFailure('closed', 'The logger closed the connection.')));
    this.socket.on('data', chunk => {
      if (!this.receive || typeof chunk === 'string') {
        this.close(new SocketFailure('protocol', 'Unexpected data from the logger.'));
      } else {
        this.receive(chunk);
      }
    });
  }

  static async open(target: Target, network: WifiNetwork, signal: AbortSignal, timeout = 4000) {
    checkLocalIo(signal);
    checkHost(target.host, network);
    checkSerial(target.serial);
    const session = new LoggerSession(signal);
    let connected = false;
    try {
      await session.waitFor<void>(timeout + 300, ready => {
        const confirm = (actual?: string) => {
          if (actual !== network.address) {
            session.close(wifiChanged());
            return;
          }
          connected = true;
          ready();
        };
        if (session.androidId !== undefined && network.id) {
          androidWifi.connect(session.androidId, network.id, network.address, target.host, timeout)
            .then(confirm, error => session.close(networkError(error)));
        } else if (session.socket) {
          session.socket.connect({
            host: target.host, port: 502, localAddress: network.address,
            // The iOS bridge truncates milliseconds to whole seconds; JS enforces the shorter deadline.
            connectTimeout: Math.ceil(timeout / 1000) * 1000,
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
      checkLocalIo(signal);
      return session;
    } catch (error) {
      session.close();
      if (!connected && error instanceof Error && error.name === 'Error') error.name = 'LoggerUnreachable';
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

  close(error: Error = new SocketFailure('closed', 'Logger connection closed.')) {
    if (!this.failure) {
      this.finish(error);
      if (this.androidId !== undefined) androidWifi.close(this.androidId);
      this.socket?.destroy();
    }
  }

  private waitFor<T>(timeout: number, start: (done: (value: T) => void) => void): Promise<T> {
    checkLocalIo(this.signal);
    if (this.failure) {
      throw this.failure;
    }
    if (this.rejectPending) {
      throw new Error('A logger read is already in progress.');
    }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => this.close(new SocketFailure('timeout', 'The logger did not reply in time. Check Wi-Fi and local network access.')),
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
    checkLocalIo(this.signal);
    const remaining = deadline - nowMs();
    if (remaining <= 0) {
      throw new SocketFailure('timeout', 'The logger read exceeded its polling interval.');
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
          this.close(new SocketFailure('protocol', 'Unexpected logger response length.'));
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
          this.close(new SocketFailure('protocol', 'Invalid logger response header.'));
          return;
        }
        if (received < size) {
          return;
        }
        if (size !== frame.length || frame[7] !== fn || frame[8] !== count * 2) {
          this.close(new SocketFailure('protocol', 'The logger rejected the register read or returned invalid data.'));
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
