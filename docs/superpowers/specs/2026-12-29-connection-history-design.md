# Local logger connection history

When readings stop, a phone monitoring a paired inverter should retain enough evidence to identify the failed step before the household restarts any equipment. The user selected private, on-device storage and manual text sharing. Both platforms use the existing SQLite database. Diagnostics observe ordinary foreground polling, so they require no extra network requests.

A failure entry records the verified target's saved address, the step attempted, a bounded reason code, elapsed time, scheduled retry delay, and last known local and cloud measurement times. Consecutive equivalent failures count toward one entry. A new verified power sample closes the outage. Each inverter keeps its latest 100 entries across restarts. The report distinguishes an observed failure from a cause inside the logger or router, which the phone may be unable to determine.

Device → Diagnostics opens the history even when the dashboard is using cloud data. A user-initiated share exports labeled, time-stamped evidence. Credentials and raw error payloads stay out of the journal and the report. A background cancellation is an intentional pause.
