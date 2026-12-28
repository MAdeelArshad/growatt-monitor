# Growatt Monitor

A private local web dashboard for a Growatt MOD 10KTL3-X and ShineWiFi-X. A NestJS collector reads the verified inverter over Modbus TCP, stores measurements and observed fault transitions in SQLite, and uploads pending records to a private Supabase project. The React dashboard uses the local API.

The [standalone Android and iPhone app](mobile/README.md) can read the logger directly on home Wi-Fi and use your Growatt account when away.

## Run on the Mac

Use Node 22.16 or newer. Keep the Mac awake and connected to the logger's home network. For a fresh checkout, run the setup commands below.

```sh
npm ci
cp -n .env.example .env
chmod 600 .env
npm run build
```

Set `GROWATT_HOST` to the logger's local IP and `GROWATT_SERIAL` to the **inverter** serial. Set `GROWATT_LOGGER_SERIAL` to the serial from the logger label or device list. The collector compares the inverter serial on every new connection. This installation already has a private `.env` in the project directory.

```sh
npm start
```

Open [the local dashboard](http://127.0.0.1:4173). Closing the browser leaves collection running while the server and Mac stay awake. Stop the server with Ctrl+C. Run the same command to resume with the existing database. The default web listener is limited to this Mac.

## Measurements and faults

AC production and PV input are in watts in the API. The dashboard displays power in kW and energy in kWh. Main power reads start about three seconds apart. Current fault/warning codes and daily energy have independent observation times. Lost communication leaves a gap in the chart. A subsequent confirmed clear state closes an event. The fault timeline begins with local collection.

In **Solar inputs**, choose **Set counts** and enter the number of panels connected to PV1 and PV2. The monitor saves the counts in SQLite on this Mac. Each row shows measured string power and the calculated average watts per connected panel. An unknown count leaves that average blank. Use **Edit counts** when the array changes.

Select the solar panels, inverter or grid tower in the power-flow diagram to inspect the corresponding local readings. The inverter picture comes from [Growatt’s MOD 10–15KTL3-X datasheet](https://cdn.perthsolarwarehouse.com.au/wp-uploads/2023/09/Growatt-MOD_1015KTL3-X_Datasheet_202111.pdf).

The Device details page groups the two PV inputs, the three AC phases, energy and runtime counters, temperatures, diagnostics, equipment identity and nameplate ratings. Each set of measurements has its own observation time. On phones, Solar inputs starts expanded. Tap a section heading to open or close it. The browser remembers each choice on that device. The fault history preserves the original main code and subcode. Descriptions use the model's [installation and operation manual, section 13](https://device.report/manuals/growatt-mod-10k-15ktl3x-inverter-installation-manual-go-solar-australia). An unmapped code stays visible with its original number. The logger signal strength and faults from before local monitoring began have no verified local source on this installation.

Growatt lists the ShineWiFi-X as a supported logger for the MOD family. The [inverter product page](https://en.growatt.com/products/mod-3-15ktl3-x-x2%28pro%29), [logger datasheet directory](https://en.growatt.com/support/download/datasheet?keyword=ShineWiFi-x), and [Modbus register reference, version 1.24](https://www.amosplanet.org/wp-content/uploads/2023/06/Growatt-Inverter-Modbus-RTU-Protocol_II-V1_24-English.pdf) document the hardware and protocol. The three-second cadence was measured on this installation.

## Private cloud history

Set the project URL, publishable API key and collector token in the server's `.env`. The browser does not need cloud credentials. The supplied migrations install a private schema for samples, extended measurements, fault events and the collector credential digest. Cloud writes use a single ingestion function. The Mac queues records during a network outage and retries them with stable identifiers.

Use these steps to provision a new Supabase project.

1. Apply the SQL files in `supabase/migrations/` in filename order to the intended project.
2. Generate 32 random bytes as 64 hex characters on the Mac. Store that string as `GROWATT_INGEST_TOKEN` in the mode-0600 `.env` file. Compute the SHA-256 hex digest of the UTF-8 token string. Insert the digest into `growatt_private.collector(token_sha256)` using the project's SQL editor.
3. Copy the project URL and active publishable key into the matching environment variables. Run the collector and check its sync status. The project owner can inspect `growatt_private.samples`, `growatt_private.device_observations`, and `growatt_private.events` in the Supabase dashboard.

Never commit `.env`, production captures, or the contents of `data/`. Back up the SQLite database through a consistent SQLite backup or after stopping the service.

## Development

```sh
npm test
npm run build
```

- `GET /api/overview` returns the latest local sample, collector state, active events and cloud sync status.
- `GET /api/device` returns the latest independently timestamped measurement groups, panel counts and local equipment information.
- `PUT /api/device/panel-counts` stores the two installation counts locally. Each of `pv1` and `pv2` accepts a positive integer or `null` for unknown.
- `GET /api/history?range=15m` returns timestamped AC readings. Other ranges are `1h` and `today`.
- `GET /api/faults` returns locally observed fault and warning events.
