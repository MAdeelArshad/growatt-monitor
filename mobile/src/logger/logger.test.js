import {Buffer} from 'buffer';
import {EventEmitter} from 'events';
import NetInfo from '@react-native-community/netinfo';
import TcpSocket from 'react-native-tcp-socket';
import {NativeModules, PermissionsAndroid, Platform} from 'react-native';
import {discover, monitor, preparePairing, verify} from './index';
import {candidates, checkHost, wifiSubnet} from './network';

jest.mock('@react-native-community/netinfo', () => ({configure: jest.fn(), refresh: jest.fn()}));
jest.mock('react-native-tcp-socket', () => ({Socket: jest.fn()}));
jest.mock('react-native', () => ({
  Platform: {OS: 'ios', Version: 26},
  NativeModules: {LoggerWifi: {current: jest.fn(), connect: jest.fn(), readChunk: jest.fn(), close: jest.fn()}},
  PermissionsAndroid: {
    PERMISSIONS: {ACCESS_LOCAL_NETWORK: 'android.permission.ACCESS_LOCAL_NETWORK'},
    RESULTS: {GRANTED: 'granted'}, check: jest.fn(), request: jest.fn(),
  },
}));

const serial = 'SYNTHETIC0';
const host = '192.168.10.12';
const wifi = {
  type: 'wifi', isConnected: true, isInternetReachable: false,
  details: {ipAddress: '192.168.10.10', subnet: '255.255.255.248'},
};

function simulatedLogger(reply, connect) {
  const sockets = [];
  const requests = [];
  TcpSocket.Socket.mockImplementation(() => {
    const socket = new EventEmitter();
    sockets.push(socket);
    socket.destroyed = false;
    socket.destroy = jest.fn(() => {
      socket.destroyed = true;
      socket.emit('close');
    });
    socket.connect = (options, ready) => {
      socket.options = options;
      socket.localAddress = options.localAddress;
      if (connect) {
        connect(socket, ready);
      } else {
        ready();
      }
    };
    socket.write = request => {
      const fn = request[7];
      const start = request.readUInt16BE(8);
      const count = request.readUInt16BE(10);
      expect(request.length).toBe(12);
      expect(request.readUInt16BE(2)).toBe(0);
      expect(request.readUInt16BE(4)).toBe(6);
      expect(request[6]).toBe(1);
      requests.push({socket, fn, start, count});
      const frame = Buffer.alloc(9 + count * 2);
      request.copy(frame, 0, 0, 8);
      frame.writeUInt16BE(3 + count * 2, 4);
      frame[8] = count * 2;
      if (start === 23) {
        frame.write(serial, 9);
      }
      reply({socket, start, frame});
    };
    return socket;
  });
  return {sockets, requests};
}

beforeEach(() => {
  jest.clearAllMocks();
  Platform.OS = 'ios';
  Platform.Version = 26;
  NativeModules.LoggerWifi.current.mockResolvedValue({id: '17', address: wifi.details.ipAddress, prefix: 29});
  NetInfo.refresh.mockResolvedValue(wifi);
});

afterEach(() => jest.useRealTimers());

test('uses only peers on the local private subnet and limits automatic discovery on large networks', () => {
  expect(candidates(wifiSubnet('172.16.0.6', '255.255.255.252'))).toEqual(['172.16.0.5']);
  expect(candidates(wifiSubnet('192.168.0.2', '255.255.255.254'))).toEqual(['192.168.0.3']);
  for (const address of ['8.8.8.8', '169.254.1.2', '172.32.0.1', '0.0.0.0']) {
    expect(() => wifiSubnet(address, '255.255.255.0')).toThrow();
  }
  for (const mask of [null, '255.0.255.0', '0.0.0.0', '255.255.255.255']) {
    expect(() => wifiSubnet('10.0.0.4', mask)).toThrow();
  }
  const large = wifiSubnet('10.5.3.44', '255.255.0.0');
  const nearby = candidates(large);
  expect(nearby).toHaveLength(255);
  expect(nearby.every(candidate => candidate.startsWith('10.5.3.'))).toBe(true);
  expect(() => checkHost('10.5.9.200', large)).not.toThrow();
  for (const invalid of ['10.5.3.44', '10.5.0.0', '10.5.255.255', '10.6.0.1', '10.5.0.0001', 'logger.lan']) {
    expect(() => checkHost(invalid, large)).toThrow();
  }
});

test('discovery reports progress and probes only the identity block of each candidate', async () => {
  const {sockets, requests} = simulatedLogger(({socket, frame}) => {
    if (socket.options.host !== host) {
      frame.write('OTHERUNIT0', 9);
    }
    socket.emit('data', frame.subarray(0, 4));
    socket.emit('data', frame.subarray(4));
  });
  const progress = jest.fn();
  await expect(discover(serial, new AbortController().signal, progress)).resolves.toEqual([{host, serial}]);
  expect(progress).toHaveBeenNthCalledWith(1, 0, 5);
  expect(progress.mock.calls.at(-1)[0]).toBeGreaterThan(0);
  expect(requests.every(({fn, start, count}) => fn === 3 && start === 23 && count === 5)).toBe(true);
  for (const socket of sockets) {
    expect(socket.options).toMatchObject({localAddress: wifi.details.ipAddress, port: 502});
    expect(socket.destroy).toHaveBeenCalledTimes(1);
  }
});

test('aborting discovery closes pending connections and prevents the next batch', async () => {
  const controller = new AbortController();
  let ready;
  const attempted = new Promise(resolve => { ready = resolve; });
  const {sockets, requests} = simulatedLogger(() => {}, () => ready());
  const result = discover(serial, controller.signal, jest.fn());
  await attempted;
  controller.abort();
  await expect(result).rejects.toMatchObject({name: 'AbortError'});
  expect(sockets).toHaveLength(5);
  expect(sockets.every(socket => socket.destroyed)).toBe(true);
  expect(requests).toEqual([]);
});

test('a changed Wi-Fi stops the next batch and cellular cannot open any sockets', async () => {
  NetInfo.refresh.mockResolvedValueOnce({...wifi, details: {...wifi.details, subnet: '255.255.255.0'}})
    .mockResolvedValue({type: 'cellular', isConnected: true});
  const {sockets} = simulatedLogger(({socket, frame}) => {
    frame.write('OTHERUNIT0', 9);
    socket.emit('data', frame);
  });
  await expect(discover(serial, new AbortController().signal, jest.fn())).rejects.toThrow('Wi-Fi');
  expect(sockets).toHaveLength(24);
  await expect(verify(host, serial, new AbortController().signal)).rejects.toThrow('Wi-Fi');
  expect(sockets).toHaveLength(24);
});

test('rejects an invalid nameplate serial before asking for network access', async () => {
  await expect(discover('short', new AbortController().signal, jest.fn())).rejects.toThrow('ten characters');
  expect(NetInfo.refresh).not.toHaveBeenCalled();
  expect(TcpSocket.Socket).not.toHaveBeenCalled();
});

test('only explicit pairing requests the Android LAN permission on API 37', async () => {
  Platform.OS = 'android';
  Platform.Version = 37;
  const signal = new AbortController().signal;
  const onPrompt = jest.fn();
  PermissionsAndroid.check.mockResolvedValue(false);
  PermissionsAndroid.request.mockResolvedValue('denied');
  await expect(preparePairing(serial, signal, onPrompt)).rejects.toMatchObject({name: 'LocalNetworkPermission'});
  expect(onPrompt).toHaveBeenCalledTimes(1);
  expect(PermissionsAndroid.request).toHaveBeenCalledWith('android.permission.ACCESS_LOCAL_NETWORK');
  PermissionsAndroid.request.mockClear();
  await expect(verify(host, serial, signal)).rejects.toMatchObject({name: 'LocalNetworkPermission'});
  await expect(discover(serial, signal, jest.fn())).rejects.toMatchObject({name: 'LocalNetworkPermission'});
  const reconnect = new AbortController();
  await monitor({host, serial}, reconnect.signal, async update => {
    if (update.status === 'stale') reconnect.abort();
  });
  expect(TcpSocket.Socket).not.toHaveBeenCalled();
  expect(PermissionsAndroid.request).not.toHaveBeenCalled();
  PermissionsAndroid.check.mockResolvedValue(true);
  onPrompt.mockClear();
  await preparePairing(serial, signal, onPrompt);
  expect(onPrompt).not.toHaveBeenCalled();

});

test.each([35, 36, 37])('uses the selected physical Wi-Fi for Android API %i and verifies a split native reply', async version => {
  Platform.OS = 'android';
  Platform.Version = version;
  PermissionsAndroid.check.mockResolvedValue(true);
  const native = NativeModules.LoggerWifi;
  native.connect.mockResolvedValue(wifi.details.ipAddress);
  let frame;
  native.readChunk.mockImplementation(async (id, request) => {
    if (!request) return frame.subarray(5).toString('base64');
    const packet = Buffer.from(request, 'base64');
    expect([...packet.subarray(2)]).toEqual([0, 0, 0, 6, 1, 3, 0, 23, 0, 5]);
    frame = Buffer.alloc(19);
    packet.copy(frame, 0, 0, 8);
    frame.writeUInt16BE(13, 4);
    frame[8] = 10;
    frame.write(serial, 9);
    return frame.subarray(0, 5).toString('base64');
  });
  await expect(discover(serial, new AbortController().signal, jest.fn(), host)).resolves.toEqual([{host, serial}]);
  expect(native.connect).toHaveBeenCalledTimes(1);
  const [id] = native.connect.mock.calls[0];
  expect(native.connect).toHaveBeenCalledWith(id, '17', wifi.details.ipAddress, host, 1500);
  expect(native.close).toHaveBeenCalledWith(id);
  expect(PermissionsAndroid.check).toHaveBeenCalledTimes(version === 37 ? 1 : 0);
  expect(NetInfo.refresh).not.toHaveBeenCalled();
});

test('a saved host outside the Wi-Fi subnet is skipped and a different serial is reported', async () => {
  const {sockets} = simulatedLogger(({socket, frame}) => {
    frame.write('OTHERUNIT0', 9);
    socket.emit('data', frame);
  });
  await expect(discover(serial, new AbortController().signal, jest.fn(), '192.168.20.42'))
    .rejects.toThrow('different serial');
  expect(sockets.map(socket => socket.options.host)).toEqual(candidates(wifiSubnet(wifi.details.ipAddress, wifi.details.subnet)));
});

test('retries an identity read once when a competing reader releases the logger', async () => {
  jest.useFakeTimers();
  let attempts = 0;
  simulatedLogger(({socket, frame}) => {
    if (socket.options.host === host && ++attempts === 2) socket.emit('data', frame);
  }, (socket, ready) => {
    if (socket.options.host === host) ready();
    else socket.emit('error', new Error('Connection refused.'));
  });
  const result = discover(serial, new AbortController().signal, jest.fn(), host);
  await jest.advanceTimersByTimeAsync(4900);
  await expect(result).resolves.toEqual([{host, serial}]);
  expect(attempts).toBe(2);
  expect(jest.getTimerCount()).toBe(0);
});

test('finishes an unresponsive /24 within the bounded budget and releases every socket', async () => {
  jest.useFakeTimers();
  NetInfo.refresh.mockResolvedValue({...wifi, details: {...wifi.details, subnet: '255.255.255.0'}});
  const {sockets} = simulatedLogger(() => {}, () => {});
  const result = discover(serial, new AbortController().signal, jest.fn()).catch(error => error);
  await jest.advanceTimersByTimeAsync(15_000);
  expect((await result).message).toContain('No logger answered');
  expect(sockets).toHaveLength(253);
  expect(sockets.every(socket => socket.destroyed)).toBe(true);
  expect(jest.getTimerCount()).toBe(0);
});

test.each([
  ['transaction', frame => frame.writeUInt16BE(0, 0)],
  ['protocol', frame => frame.writeUInt16BE(1, 2)],
  ['unit', frame => { frame[6] = 2; }],
  ['function', frame => { frame[7] = 4; }],
  ['byte count', frame => { frame[8] = 6; }],
  ['frame length', frame => frame.writeUInt16BE(900, 4)],
  ['extra data', (frame, socket) => socket.emit('data', Buffer.concat([frame, Buffer.from([0])]))],
  ['partial frame', (frame, socket) => { socket.emit('data', frame.subarray(0, 7)); socket.emit('end'); }],
])('rejects incorrect %s in the identity reply', async (label, mutate) => {
  const {sockets, requests} = simulatedLogger(({socket, frame}) => {
    mutate(frame, socket);
    if (!socket.destroyed) {
      socket.emit('data', frame);
    }
  });
  await expect(verify(host, serial, new AbortController().signal)).rejects.toThrow();
  expect(requests).toHaveLength(2);
  expect(sockets[0].destroyed).toBe(true);
});

test('preserves confirmed power through optional failure and rechecks the original serial before subsequent reads', async () => {
  jest.useFakeTimers();
  const controller = new AbortController();
  const updates = [];
  let identities = 0;
  const {sockets, requests} = simulatedLogger(({socket, start, frame}) => {
    if (start === 23 && ++identities === 2) {
      frame.write('OTHERUNIT0', 9);
    }
    if (start === 0) {
      frame.writeUInt32BE(43210, 9 + 35 * 2);
    }
    if (start === 53) {
      frame.writeUInt32BE(98, 9);
    }
    if (start === 38 && identities < 10) {
      socket.emit('end');
      return;
    }
    socket.emit('data', frame);
  });
  const running = monitor({host, serial}, controller.signal, async update => {
    if (update.sample) expect(sockets.every(socket => socket.destroyed)).toBe(true);
    updates.push(update);
  });
  await jest.advanceTimersByTimeAsync(60_000);
  controller.abort();
  await running;
  const samples = updates.filter(update => update.sample);
  expect(samples.length).toBeGreaterThanOrEqual(18);
  expect(samples.every(({sample}) => sample.acW === 4321 && sample.todayKwh === 9.8)).toBe(true);
  expect(updates.some(update => update.status === 'identity_mismatch' && !update.sample)).toBe(true);
  expect(requests.filter(request => request.socket === sockets[1]).map(request => request.start)).toEqual([23]);
  expect(requests.filter(request => request.socket === sockets[2])[0].start).toBe(23);
  const groups = samples.flatMap(update => update.groups.map(group => group.id));
  for (const id of ['identity', 'connection', 'grid', 'energy', 'codes', 'solar', 'inverter', 'protection',
    'diagnostics', 'equipment', 'equipment-type', 'equipment-address']) {
    expect(groups).toContain(id);
  }
  expect(groups.filter(id => id === 'identity')).toHaveLength(2);
  expect(requests.filter(r => r.start === 23)).toHaveLength(sockets.length);
  expect(updates.filter(update => update.codes).length).toBeGreaterThanOrEqual(4);
  expect(sockets.every(socket => socket.destroyed)).toBe(true);
  expect(jest.getTimerCount()).toBe(0);
});

test('an offline logger backs off without creating readings, then resumes three-second reads', async () => {
  jest.useFakeTimers();
  const controller = new AbortController();
  let online = false;
  const updates = [];
  const {sockets} = simulatedLogger(({socket, frame}) => socket.emit('data', frame), (socket, ready) => {
    if (online) ready();
    else socket.emit('error', new Error('Unavailable'));
  });
  const running = monitor({host, serial}, controller.signal, async update => { updates.push(update); });
  try {
    await jest.advanceTimersByTimeAsync(62_000);
    expect(sockets.length).toBeLessThanOrEqual(6);
    expect(updates.filter(u => u.sample || u.codes)).toHaveLength(0);
    online = true;
    await jest.advanceTimersByTimeAsync(65_000);
    const samples = updates.filter(u => u.sample);
    expect(samples.length).toBeGreaterThanOrEqual(2);
    expect(samples[0].status).toBe('live');
    expect(samples[0].sample.acW).toBe(0);
    expect(Date.parse(samples[1].sample.at) - Date.parse(samples[0].sample.at)).toBe(3000);
  } finally { controller.abort(); await running; }
});
