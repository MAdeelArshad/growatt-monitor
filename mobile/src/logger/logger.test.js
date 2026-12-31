import {Buffer} from 'buffer';
import {EventEmitter} from 'events';
import NetInfo from '@react-native-community/netinfo';
import TcpSocket from 'react-native-tcp-socket';
import {AppState, NativeModules, PermissionsAndroid, Platform} from 'react-native';
import {discover, monitor, preparePairing, verify} from './index';
import {candidates, checkHost, wifiSubnet} from './network';

jest.mock('@react-native-community/netinfo', () => ({configure: jest.fn(), refresh: jest.fn(), fetch: jest.fn()}));
jest.mock('react-native-tcp-socket', () => ({Socket: jest.fn()}));
jest.mock('react-native', () => ({
  AppState: {currentState: 'active'},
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
  AppState.currentState = 'active';
  Platform.OS = 'ios';
  Platform.Version = 26;
  NativeModules.LoggerWifi.current.mockResolvedValue({id: '17', address: wifi.details.ipAddress, prefix: 29});
  NetInfo.fetch.mockResolvedValue(wifi);
});

afterEach(() => jest.useRealTimers());

test('a Wi-Fi lookup completing after backgrounding cannot open a logger socket; foreground can reconnect', async () => {
  const {sockets} = simulatedLogger(({socket, frame}) => socket.emit('data', frame));
  NetInfo.fetch.mockImplementationOnce(async () => {
    AppState.currentState = 'background';
    return wifi;
  });
  await expect(verify(host, serial, new AbortController().signal)).rejects.toMatchObject({name:'AbortError'});
  expect(sockets).toHaveLength(0);
  AppState.currentState = 'active';
  await expect(verify(host, serial, new AbortController().signal)).resolves.toEqual({host, serial});
  expect(sockets).toHaveLength(1);
});

test('iPhone verifies its on-link Wi-Fi logger even when cellular provides its default internet route', async () => {
  NetInfo.refresh.mockResolvedValue({type: 'cellular', isConnected: true});
  NetInfo.fetch.mockImplementation(async requested => {
    expect(requested).toBe('wifi');
    return {...wifi, isConnected: false};
  });
  const {sockets, requests} = simulatedLogger(({socket, frame}) => socket.emit('data', frame));
  await expect(verify(host, serial, new AbortController().signal)).resolves.toEqual({host, serial});
  expect(sockets[0].options.localAddress).toBe(wifi.details.ipAddress);
  expect(requests.map(request => request.start)).toEqual([23]);
});

test('iPhone with cellular only and an unassigned Wi-Fi interface never opens a socket', async () => {
  NetInfo.refresh.mockResolvedValue({type: 'cellular', isConnected: true});
  NetInfo.fetch.mockResolvedValue({...wifi, isConnected: false, details: {ipAddress: '0.0.0.0', subnet: '0.0.0.0'}});
  const {sockets} = simulatedLogger(() => {});
  await expect(verify(host, serial, new AbortController().signal)).rejects.toThrow('Wi-Fi');
  expect(sockets).toHaveLength(0);
});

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
    expect(socket.options).toMatchObject({localAddress: wifi.details.ipAddress, port: 502, connectTimeout: 1000});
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

test('backgrounding during a pending power read closes the verified socket and makes no retries', async () => {
  jest.useFakeTimers();
  const controller = new AbortController();
  const updates = [];
  const {sockets, requests} = simulatedLogger(({socket, start, frame}) => {
    if (start === 23) socket.emit('data', frame);
  });
  const running = monitor({host, serial}, controller.signal, async update => { updates.push(update); });
  await jest.advanceTimersByTimeAsync(200);
  expect(requests.map(({start}) => start)).toEqual([23, 0]);
  AppState.currentState = 'background';
  controller.abort();
  await running;
  expect(sockets[0].destroyed).toBe(true);
  await jest.advanceTimersByTimeAsync(120_000);
  expect(sockets).toHaveLength(1);
  expect(requests).toHaveLength(2);
  expect(updates.some(update => update.sample)).toBe(false);
  expect(updates.some(update => update.failure)).toBe(false);
});

test('a changed Wi-Fi stops the next batch and cellular cannot open any sockets', async () => {
  NetInfo.fetch.mockResolvedValueOnce({...wifi, details: {...wifi.details, subnet: '255.255.255.0'}})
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
  expect(NetInfo.fetch).not.toHaveBeenCalled();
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
  const statuses = [];
  await monitor({host, serial}, reconnect.signal, async update => {
    statuses.push(update.status);
    if (update.status !== 'connecting') reconnect.abort();
  });
  expect(statuses).toEqual(['connecting', 'permission_denied']);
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
  expect(NetInfo.fetch).not.toHaveBeenCalled();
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
  NetInfo.fetch.mockResolvedValue({...wifi, details: {...wifi.details, subnet: '255.255.255.0'}});
  const {sockets} = simulatedLogger(() => {}, () => {});
  const result = discover(serial, new AbortController().signal, jest.fn()).catch(error => error);
  await jest.advanceTimersByTimeAsync(10_000);
  expect((await result).message).toContain('No logger answered');
  expect(sockets).toHaveLength(253);
  expect(sockets.every(socket => socket.destroyed)).toBe(true);
  expect(jest.getTimerCount()).toBe(0);
});

test('continues discovery past a slow peer while checking the selected serial', async () => {
  jest.useFakeTimers();
  NetInfo.fetch.mockResolvedValue({...wifi, details: {...wifi.details, subnet: '255.255.255.0'}});
  const changedHost = '192.168.10.39';
  const {sockets} = simulatedLogger(({socket, frame}) => socket.emit('data', frame), (socket, ready) => {
    if (socket.options.host === changedHost) ready();
    else if (socket.options.host !== '192.168.10.1') socket.emit('error', Error('Unreachable'));
  });
  const result = discover(serial, new AbortController().signal, jest.fn());
  await jest.advanceTimersByTimeAsync(80);
  expect(sockets.some(socket => socket.options.host === changedHost)).toBe(true);
  await expect(result).resolves.toEqual([{host: changedHost, serial}]);
  expect(sockets.every(socket => socket.destroyed)).toBe(true);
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
  expect(samples.every(update => !update.failure)).toBe(true);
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
    expect(updates[0].status).toBe('connecting');
    expect(updates.slice(1).map(u => u.status)).toEqual(sockets.map(() => 'unreachable'));
    expect(updates.slice(1).map(u => u.failure?.retryInMs)).toEqual([3000, 6000, 12000, 24000, 48000]);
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

async function firstAttempt() {
  const controller = new AbortController();
  const updates = [];
  const running = monitor({host, serial}, controller.signal, async update => {
    updates.push(update);
    if (update.status !== 'connecting') controller.abort();
  });
  try {
    await jest.advanceTimersByTimeAsync(5000);
    return updates;
  } finally {
    controller.abort();
    await running;
  }
}

test.each([
  ['a silent TCP peer', 'connect', 'timeout', 4300],
  ['a silent identity read', 'identity', 'timeout', 4000],
  ['a silent power read', 'power', 'timeout', 4060],
  ['a closed identity socket', 'identity', 'closed', 0],
  ['an invalid power frame', 'power', 'protocol', 60],
  ['a different inverter', 'identity', 'different_serial', 0],
])('records stage, cause and elapsed time for %s', async (_, stage, reason, elapsedMs) => {
  jest.useFakeTimers();
  simulatedLogger(({socket, start, frame}) => {
    if ((stage === 'identity' && start === 23) || (stage === 'power' && start === 0)) {
      if (reason === 'timeout') return;
      if (reason === 'closed') { socket.emit('end'); return; }
      if (reason === 'different_serial') frame.write('OTHERUNIT0', 9);
      if (reason === 'protocol') frame.writeUInt16BE(88, 2);
    }
    socket.emit('data', frame);
  }, (socket, ready) => { if (stage !== 'connect') ready(); });
  const [connecting, failed] = await firstAttempt();
  expect(connecting.failure).toBeUndefined();
  expect(failed.failure).toEqual({stage, reason, elapsedMs, retryInMs: 3000});
});

test.each([
  ['ios', 'refused', 'connect', 'Connection refused'],
  ['ios', 'no_route', 'connect', 'No route to host'],
  ['ios', 'timeout', 'connect', 'Attempt to connect to host timed out'],
  ['ios', 'closed', 'connect', 'Socket closed by remote peer'],
  ['ios', 'permission_denied', 'permission', 'Operation not permitted'],
  ['ios', 'permission_denied', 'permission', 'Local network access denied'],
  ['android', 'timeout', 'connect', 'connect failed', {name: 'java.net.SocketTimeoutException'}],
  ['android', 'refused', 'connect', 'failed after 4000ms: ECONNREFUSED', {code: 'LoggerIO'}],
  ['android', 'no_route', 'connect', 'connect failed', {name: 'java.net.NoRouteToHostException'}],
  ['android', 'closed', 'connect', 'unspecified', {code: 'Closed'}],
  ['android', 'unknown', 'connect', 'connect failed after 4000ms', {code: 'LoggerIO'}],
  ['android', 'wifi_changed', 'wifi', 'unavailable', {code: 'WifiChanged'}],
])('%s reports %s at %s for "%s"', async (platform, reason, stage, message, details = {}) => {
  jest.useFakeTimers();
  Platform.OS = platform;
  const error = Object.assign(new Error(message + ' with 192.168.10.12 / SYNTHETIC0 / 00:11:22:33:44:55 / secret'), details);
  NativeModules.LoggerWifi.connect.mockRejectedValue(error);
  simulatedLogger(() => {}, socket => socket.emit('error', error));
  const [, failed] = await firstAttempt();
  expect(failed.failure).toEqual({stage, reason, elapsedMs: 0, retryInMs: 3000});
});

test.each([
  [{type: 'cellular'}, 'no_wifi'],
  [{...wifi, details: {...wifi.details, subnet: null}}, 'wifi_unavailable'],
  [{...wifi, details: {...wifi.details, ipAddress: '192.168.99.10'}}, 'wrong_subnet'],
])('records the Wi-Fi check that prevented a TCP attempt', async (network, reason) => {
  jest.useFakeTimers();
  NetInfo.fetch.mockResolvedValue(network);
  const [, failed] = await firstAttempt();
  expect(failed.failure).toEqual({stage: 'wifi', reason, elapsedMs: 0, retryInMs: 3000});
  expect(TcpSocket.Socket).not.toHaveBeenCalled();
});

test('a background transition before the lifecycle abort records no failure', async () => {
  jest.useFakeTimers();
  simulatedLogger(() => {}, socket => {
    AppState.currentState = 'background';
    socket.emit('error', new Error('Connection refused'));
  });
  expect((await firstAttempt()).map(update => update.status)).toEqual(['connecting']);
});

test.each([
  ['cellular', {type: 'cellular', isConnected: true}, 'wifi_unavailable'],
  ['a different subnet', {...wifi, details: {...wifi.details, ipAddress: '192.168.99.10'}}, 'wrong_subnet'],
])('rechecks the route when a TCP connection fails after moving to %s', async (_, nextWifi, expectedStatus) => {
  NetInfo.fetch.mockResolvedValueOnce(wifi).mockResolvedValue(nextWifi);
  simulatedLogger(() => {}, socket => socket.emit('error', new Error('Connection refused')));
  const controller = new AbortController();
  const statuses = [];
  await monitor({host, serial}, controller.signal, async update => {
    statuses.push(update.status);
    if (update.status !== 'connecting') controller.abort();
  });
  expect(statuses).toEqual(['connecting', expectedStatus]);
  expect(NetInfo.fetch).toHaveBeenCalledTimes(2);
});

test.each([
  ['permission denied at connect', 'permission_denied', null],
  ['an incomplete identity reply', 'identity_unavailable', 23],
  ['a failed measurement after the serial matches', 'reading_unavailable', 0],
])('distinguishes %s from an unreachable logger', async (_, expectedStatus, failingBlock) => {
  jest.useFakeTimers();
  simulatedLogger(({socket, start, frame}) => {
    if (start === failingBlock) socket.emit('end');
    else socket.emit('data', frame);
  }, (socket, ready) => {
    if (failingBlock === null) socket.emit('error', new Error('Operation not permitted'));
    else ready();
  });
  const controller = new AbortController();
  const updates = [];
  const running = monitor({host, serial}, controller.signal, async update => {
    updates.push(update);
    if (update.status !== 'connecting') controller.abort();
  });
  try {
    await jest.advanceTimersByTimeAsync(1000);
    expect(updates.map(update => update.status)).toEqual(['connecting', expectedStatus]);
    expect(updates.every(update => !update.sample)).toBe(true);
  } finally { controller.abort(); await running; }
});
