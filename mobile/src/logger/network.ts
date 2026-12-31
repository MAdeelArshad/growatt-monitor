import {displayName} from '../../app.json';
import {androidWifi} from './androidWifi';
import NetInfo from '@react-native-community/netinfo';
import {AppState, PermissionsAndroid, Platform} from 'react-native';

// React Native provides the monotonic Performance clock on both platforms.
const clock = globalThis as typeof globalThis & {performance: {now(): number}};
export const nowMs = () => clock.performance.now();

// This app needs the Wi-Fi interface, including when the router has no internet.
NetInfo.configure({reachabilityShouldRun: () => false});

export function aborted() {
  const error = new Error('Logger connection cancelled.');
  error.name = 'AbortError';
  return error;
}

export function checkActive(signal: AbortSignal) {
  if (signal.aborted) {
    throw aborted();
  }
}

export function checkLocalIo(signal: AbortSignal) {
  checkActive(signal);
  if (AppState.currentState === 'background') throw aborted();
}

export async function pause(ms: number, signal: AbortSignal) {
  checkActive(signal);
  if (ms <= 0) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      reject(aborted());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, Math.ceil(ms));
    signal.addEventListener('abort', cancel);
  });
}

export function permissionError() {
  const setting = Platform.OS === 'ios' ? 'Local Network' : 'Nearby devices';
  const error = new Error(
    'Allow ' + setting + ' access for ' + displayName + ' in Settings, then try again.',
  );
  error.name = 'LocalNetworkPermission';
  return error;
}

export async function checkPermission(signal: AbortSignal, onPrompt?: () => void) {
  checkActive(signal);
  if (Platform.OS !== 'android' || Number(Platform.Version) < 37) {
    return;
  }
  const permission = PermissionsAndroid.PERMISSIONS.ACCESS_LOCAL_NETWORK;
  if (await PermissionsAndroid.check(permission)) {
    return;
  }
  checkActive(signal);
  if (!onPrompt) throw permissionError();
  onPrompt();
  const result = await PermissionsAndroid.request(permission);
  checkActive(signal);
  if (result !== PermissionsAndroid.RESULTS.GRANTED) {
    throw permissionError();
  }
}

export function checkSerial(serial: string) {
  if (!/^[!-~]{10}$/.test(serial)) {
    throw new Error('Enter the ten characters on the inverter serial label, including the original capitalization.');
  }
}

function ipv4Number(address: string | null) {
  const parts = address?.split('.');
  if (parts?.length !== 4 || parts.some(part => !/^(0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255)) {
    return NaN;
  }
  return parts.reduce((number, part) => number * 256 + Number(part), 0);
}

function ipv4Text(number: number) {
  return [24, 16, 8, 0].map(bits => Math.floor(number / 2 ** bits) % 256).join('.');
}

function privateRange(number: number) {
  if (Math.floor(number / 2 ** 24) === 10) {
    return 10;
  }
  if (Math.floor(number / 2 ** 20) === 0xac1) {
    return 172;
  }
  if (Math.floor(number / 2 ** 16) === 0xc0a8) {
    return 192;
  }
}

export interface WifiNetwork {
  id?: string;
  address: string;
  first: number;
  last: number;
}

export function sameWifi(a: WifiNetwork, b: WifiNetwork) {
  return a.id === b.id && a.address === b.address && a.first === b.first && a.last === b.last;
}

function wifiError(name: string, message: string) {
  return Object.assign(new Error(message), {name});
}

export function wifiChanged() {
  return wifiError('WifiChanged', 'Wi-Fi changed. Search again on the logger’s network.');
}

export function wifiSubnet(address: string | null, mask: string | null): WifiNetwork {
  const ip = ipv4Number(address);
  const size = 2 ** 32 - ipv4Number(mask);
  const base = ip - (ip % size);
  const broadcast = base + size - 1;
  const range = privateRange(ip);
  if (!address || !range || !Number.isInteger(Math.log2(size)) || size <= 1 ||
      (size > 2 && (ip === base || ip === broadcast)) || privateRange(base) !== range || privateRange(broadcast) !== range) {
    throw wifiError('WifiUnavailable', 'Join the logger’s private IPv4 Wi-Fi network so the phone can read its address and subnet.');
  }
  // A /31 link has two usable addresses. Larger subnets reserve both endpoints.
  return {address, first: size === 2 ? base : base + 1, last: size === 2 ? broadcast : broadcast - 1};
}

export async function currentWifi(signal: AbortSignal) {
  checkLocalIo(signal);
  if (Platform.OS === 'android') {
    const {id, address, prefix} = await androidWifi.current();
    checkLocalIo(signal);
    return {...wifiSubnet(address, ipv4Text(2 ** 32 - 2 ** (32 - prefix))), id};
  }
  // iOS measures isConnected against its default internet route. Wi-Fi can
  // still have an on-link IPv4 address while cellular carries internet traffic.
  const state = await NetInfo.fetch('wifi');
  checkLocalIo(signal);
  if (state.type !== 'wifi' || !state.details?.ipAddress || state.details.ipAddress === '0.0.0.0') {
    throw wifiError('NoWifi', 'Connect this phone to the same Wi-Fi as the ShineWiFi-X logger.');
  }
  return wifiSubnet(state.details.ipAddress, state.details.subnet);
}

export function onSubnet(host: string, network: WifiNetwork) {
  const number = ipv4Number(host);
  return number >= network.first && number <= network.last && host !== network.address;
}

export function checkHost(host: string, network: WifiNetwork) {
  if (!onSubnet(host, network)) {
    throw wifiError('WrongSubnet', 'Enter the logger’s IPv4 address on this phone’s current Wi-Fi subnet.');
  }
}

// On larger home subnets, bound discovery to the phone's own 256-address block.
// Manual entry can reach any usable address on the same directly attached subnet.
export function candidates(network: WifiNetwork) {
  const ip = ipv4Number(network.address);
  const block = ip - (ip % 256);
  const hosts: string[] = [];
  for (let n = Math.max(block, network.first); n <= Math.min(block + 255, network.last); n++) {
    if (n !== ip) {
      hosts.push(ipv4Text(n));
    }
  }
  return hosts;
}
