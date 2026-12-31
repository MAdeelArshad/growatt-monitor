# Connection history implementation plan

Use the existing React Native monitor and SQLite transactions on iOS and Android. Implement the [approved design](../specs/2026-12-29-connection-history-design.md) with the following checks.

- [x] Classify failures at Wi-Fi selection, permission, TCP connection, identity verification and power read. Test cancellation, timeout, refusal, closed connections and malformed replies.
- [x] Persist grouped failures per inverter and update open entries with available cloud measurements and recovery times. Test reopening the database, retention and account isolation.
- [x] Connect the polling controller to the journal, keep failures to save diagnostics separate from monitoring errors and test stale callbacks and duplicate samples.
- [x] Add an accessible Device diagnostics screen and a manual, allowlisted text export. Test loading, empty history, read errors, delayed results across account changes and sharing.
- [x] Verify both release builds and the signed update on the owner's iPhone.
