# Private Growatt web monitor

The owner wants to see what the rooftop array is producing now, whether the inverter needs attention, and how production changed over time. The web dashboard comes first. The React Native APK can use the same NestJS monitoring API later.

## Connection and storage

Connect to the MOD 10KTL3-X through the ShineWiFi-X logger using Modbus TCP on port 502, unit 1. Read holding registers 23–27 and match the ten-character serial against the inverter label's QR code. Keep this installation's serial and logger IP in local configuration. Compare the identity on connection or reconnect. Serialize read-only polls about three seconds apart with a bounded timeout and reconnect after failures.

Use zero-based input registers on this unit. Register 0 reports the operating state. Pairs 1–2 and 35–36 give PV input and AC output in tenths of watts, high word first. Pair 53–54 gives today's energy in tenths of kWh. Register 37 gives grid frequency in hundredths of Hz. Read fault main/sub at 105/107 and warning main/sub at 112/111. Preserve unknown codes for display. Verify the power, grid, energy, operating state, and fault fields against the inverter during the live test. [Growatt Modbus RTU reference, version 1.24](https://www.amosplanet.org/wp-content/uploads/2023/06/Growatt-Inverter-Modbus-RTU-Protocol_II-V1_24-English.pdf)

Read 39 input registers starting at 0 for production, and four starting at 53 for daily and lifetime energy. Request the fault block separately. Validate response lengths and keep the timestamp of each last successful measurement.

The owner selected local storage plus private Supabase sync for the first release. SQLite on this Mac stores samples and observed events before any upload. NestJS delivers the live dashboard from the local database. It retries pending cloud uploads in batches using stable keys so a retry or service restart cannot duplicate records. The Supabase tables are private, and the collector holds its credentials on the server. The UI shows when local data is current but cloud sync is pending. Keep the backlog while offline and resume after connectivity returns.

For the earlier local-only option, SQLite alone would provide the dashboard and fault timeline, but the owner also wants a cloud copy. A hosted collector alone would need a network path into the home to poll the inverter. Running the collector on this Mac uses the verified local path. Collection requires the Mac to be awake, and missing periods remain visible as gaps.

## Dashboard

Open directly to live production. Pair the current AC output in kW with today's production in kWh, the collection time, and a plain-language inverter state. Put a chart of actual AC production alongside the current reading on wide screens and beneath it on a phone. Provide recent and daily time ranges with local times and explicit units. Show sample values on pointer or keyboard interaction. Leave uncovered time intervals blank. Present the latest timestamp and the last known value when the logger stops responding.

Show active faults and warnings prominently with codes, first observed times and last confirmed activity. The fault timeline records transitions seen by the collector and keeps one entry per continuous event. A communications outage creates a monitoring gap. Close an observed fault only when the inverter reports a subsequent valid clear state. The history view explains when monitoring began. Importing older device faults requires a separately verified source.

Use a daylight palette, restrained blue for AC production, and amber or red alongside text for conditions needing attention. Align numbers and use consistent units. The live chart and latest value take visual priority. Support touch, keyboard navigation, reduced motion, and narrow screens.

Desktop layout, with sample labels for placement:

```text
Solar monitor                       Overview   Fault history

Live production                                 Updated <elapsed time> ago
<AC output> kW                                  <Operating state>
Today   <daily energy> kWh

Production over time                     Last 15 minutes   Today
┌──────────────────────────────────────────────────────────────┐
│ AC output (kW)                              latest sample ● │
│                    actual measured samples                  │
└──────────────────────────────────────────────────────────────┘
 Local time

Faults and warnings                             View history
<Latest fault and warning status>
```

On a narrow screen, place the update time below the live value and any active fault above the chart. Keep chart controls and the fault history accessible by touch. Device details and cloud sync status are secondary to the inverter's operating state.

## Delivery and acceptance

Serve the first version privately on this Mac by default. Store all history from the point collection starts. Expose the same local API for the later APK. A cloud project name or URL and an authorized connection are needed for the live sync test. Keep cloud secrets outside source control and the browser.

Proposed first-release startup is a single launch command on the Mac. Collection continues with the browser closed while the service is running and the Mac is awake. Starting it after a restart reopens the same history and resumes pending uploads.

The owner requested a separate Supabase account and a separate GitHub destination. Verify the project reference and repository owner/name using project-specific authentication before the first cloud migration, sync or push. Keep machine configuration, credentials, database files and real test captures out of Git. Use private visibility for a newly created repository.

Verify live readings against this inverter, exercise stale and reconnect behavior without altering the inverter, check SQLite persistence and fault transitions, and confirm an uploaded sample matches its local record in the selected Supabase project. Verify the dashboard at desktop and phone widths. Show a usable local URL and report which checks actually ran.

## Device details and motion

The owner requested all verified telemetry and equipment information, detailed fault history, and subtle animations. Add a Device details view that groups solar inputs, three-phase grid, generation and operating time, inverter temperatures and diagnostic readings, device identity, and nameplate specifications. Distinguish rated values from measurements and preserve the time of each data group. Show the locally observed event code, subcode, first and last confirmation, and clearance with documented descriptions where known. Use a short pulse on receipt of fresh data, a smooth capacity bar, and gentle view transitions. Respect reduced motion. The live measurement path stays local.
