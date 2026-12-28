# Growatt web monitor implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkboxes for tracking.

**Goal:** Deliver a working private web dashboard with real three-second inverter readings, observed faults, and a Supabase copy.

**Architecture:** NestJS serves a React client and a read-only API on loopback. A single collector reads the identified inverter, persists results to SQLite, and asynchronously synchronizes them with private Postgres tables.

**Tech stack:** Node 22.16+, TypeScript, NestJS, SQLite, React, Vite, Supabase Postgres.

**Spec:** `docs/superpowers/specs/2026-12-28-web-monitor-design.md`

## Global constraints

Private to the owner. Use local configuration for the device identity and cloud credential. Live reads work when the cloud is offline. The web server and collector run together on the Mac.

## Review focus

1. A different device receives the logger's DHCP address. Reject samples until its inverter serial matches.
2. TCP fragments or truncates a read. Verify framing, byte count, unit ID and transaction ID.
3. Monitoring stops during an active fault. Keep the observed event open until a valid reading clears it.
4. The cloud accepts a batch and the response is lost. Retrying produces exactly one cloud row per local record.
5. The logger or server stops responding. Show the last known time and break the chart at collection gaps.

### Task 1: Local collector, SQLite and API

- [x] Implement `server/device.ts`, `server/store.ts`, and `server/main.ts`. Read identity at holding 23–27. Use the tested input blocks 0–38, 53–56, and 105–112. Store samples and open/closed observed events. Serialize requests, refresh energy and codes separately if needed to keep power fresh.
- [x] Serve `GET /api/overview` with `sample`, `connection`, `faults`, `monitoringSince`, and `sync`; `GET /api/history?range=15m|1h|today` with `points`; and `GET /api/faults` with `events`. Use ISO timestamps. Sample fields include `at,acW,pvW,todayKwh,gridHz,phaseV,state`. Faults carry `id,kind,code,subcode,startedAt,endedAt`.
- [x] Exercise identity mismatch, malformed reads, restart-safe persistence, fault deduplication and outage recovery. Check against the actual device.

### Task 2: Private Supabase sync

- [x] Add SQL under `supabase/migrations/` and `server/cloud.ts`. Use a dedicated private schema and a restricted ingestion function using stable record keys. Grant the collector only ingestion rights through its credential. Keep its configured secret outside Git and out of URLs.
- [x] Persist unsent work locally and retry independently of the collector. Verify idempotent replay and upload a sample to the configured private project. Verify private access and that the cloud record matches SQLite.

### Task 3: React dashboard

- [x] Implement the responsive overview, real production chart with keyboard and pointer inspection, selectable ranges, and fault timeline in `web/`. Handle empty, stale, recovering and active-fault states.
- [x] Verify the local production server in Chrome at desktop and phone widths. Check chart navigation, actual live updates, and that cloud and inverter statuses are distinct.

### Task 5: Device details and motion

- [x] Collect and display the verified extended readings and device information. Persist and sync extended measurements, enrich fault history, and add the selected reduced-motion-aware animations.
- [x] Verify actual extended values and repeated updates, local/cloud agreement, direct navigation, mobile layout and motion preferences.

### Task 4: Delivery

- [x] Pin dependencies, add startup and environment instructions, and provide one local launch command.
- [ ] Review the staged file list for credentials and real readings. Publish source to the private repository `madeelarshad/growatt-monitor`, verify its visibility, and provide the local dashboard and repository links.
