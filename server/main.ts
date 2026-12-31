import 'reflect-metadata';
import { createReadStream, existsSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import { BadRequestException, Body, Controller, ForbiddenException, Get, Header, Headers, Module, NotFoundException, Put, Query, StreamableFile } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { CloudSync } from './cloud';
import { Collector, Device } from './device';
import { Store } from './store';
import { nameplate } from './nameplate';
import { isPanelCounts, type PanelCounts } from './panel-counts';
import type { DeviceGroup, FaultEvent, HistoryPoint, Overview, SyncStatus } from './types';

export async function createMonitorApp(
  store: Store, collector: Collector,
  syncStatus: () => SyncStatus = () => ({
    status: 'unconfigured', pending: store.pendingCount(), lastSyncedAt: store.lastSyncedAt(),
  }),
  webDirectory = resolve(__dirname, '../../web/dist'),
): Promise<NestExpressApplication> {
  @Controller('api')
  class MonitorController {
    @Get('overview')
    @Header('Cache-Control', 'no-store')
    overview(): Overview {
      return {
        sample: store.latestSample(), connection: collector.connection(), faults: store.events(true),
        faultsCheckedAt: store.faultsCheckedAt(), monitoringSince: store.monitoringSince(), sync: syncStatus(),
      };
    }

    @Get('history')
    @Header('Cache-Control', 'no-store')
    history(@Query('range') range: unknown = '15m'): {points: HistoryPoint[]} {
      if (range !== '15m' && range !== '1h' && range !== 'today') {
        throw new BadRequestException('Choose 15m, 1h, or today.');
      }
      return {points: store.history(range)};
    }

    @Get('device')
    @Header('Cache-Control', 'no-store')
    device(): {groups: DeviceGroup[]; panelCounts: PanelCounts} {
      return {groups: [...collector.deviceGroups(), nameplate], panelCounts: store.panelCounts()};
    }

    @Put('device/panel-counts')
    setPanelCounts(@Body() body: unknown, @Headers('origin') origin?: string, @Headers('host') host?: string): PanelCounts {
      if (origin && origin !== 'http://' + host) throw new ForbiddenException();
      if (!isPanelCounts(body)) throw new BadRequestException('Enter a positive whole number or leave the input blank.');
      store.savePanelCounts(body);
      return store.panelCounts();
    }

    @Get('faults')
    @Header('Cache-Control', 'no-store')
    faults(): {events: FaultEvent[]} { return {events: store.events()}; }
  }

  @Controller()
  class WebController {
    @Get(['device', 'faults', 'fault-history'])
    dashboard(): StreamableFile {
      const index = join(webDirectory, 'index.html');
      if (!existsSync(index)) throw new NotFoundException('Build the dashboard with npm run build:web.');
      return new StreamableFile(createReadStream(index), {type: 'text/html; charset=utf-8'});
    }
  }

  @Module({controllers: [MonitorController, WebController]})
  class MonitorModule {}

  const app = await NestFactory.create<NestExpressApplication>(MonitorModule, {logger: ['error', 'warn']});
  app.use((req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const host = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/i.exec(req.headers.host ?? '');
    if (!host || (host[1] && (Number(host[1]) < 1 || Number(host[1]) > 65535))) {
      res.writeHead(403).end();
      return;
    }
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.useStaticAssets(webDirectory);
  return app;
}

function port(setting: string, fallback: number): number {
  const value = process.env[setting];
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) throw new Error('Invalid port in ' + setting);
  return parsed;
}

async function main(): Promise<void> {
  const httpPort = port('PORT', 4173);
  const host = process.env.GROWATT_HOST?.trim();
  const serial = process.env.GROWATT_SERIAL?.trim();
  if (serial && !/^[!-~]{10}$/.test(serial)) throw new Error('GROWATT_SERIAL must be ten ASCII characters.');
  const device = host && serial ? new Device({host, serial, port: port('GROWATT_PORT', 502),
    loggerSerial: process.env.GROWATT_LOGGER_SERIAL?.trim()}) : null;
  const store = new Store(process.env.GROWATT_DB || 'data/monitor.sqlite');
  const collector = new Collector(store, device);
  const cloud = new CloudSync(store, process.env);
  const app = await createMonitorApp(store, collector, () => cloud.status());
  let closing: Promise<void> | undefined;
  const close = () => {
    closing ??= (async () => {
      await Promise.all([collector.stop(), cloud.stop()]);
      await app.close();
      store.close();
    })();
    return closing;
  };
  try {
    await app.listen(httpPort, '127.0.0.1');
    process.once('SIGINT', close);
    process.once('SIGTERM', close);
    collector.start();
    cloud.start();
    console.log('Growatt monitor listening at http://127.0.0.1:' + httpPort);
  } catch (error) {
    await close();
    throw error;
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error('Monitor startup failed:', error.message);
    process.exitCode = 1;
  });
}
