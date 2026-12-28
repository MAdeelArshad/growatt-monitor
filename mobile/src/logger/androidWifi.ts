import {NativeModules} from 'react-native';

interface AndroidWifi {
  current(): Promise<{id: string; address: string; prefix: number}>;
  connect(id: number, networkId: string, local: string, host: string, timeout: number): Promise<string>;
  readChunk(id: number, request: string | null): Promise<string>;
  close(id: number): void;
}

export const androidWifi = NativeModules.LoggerWifi as AndroidWifi;
