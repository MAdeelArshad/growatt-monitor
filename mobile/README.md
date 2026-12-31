# Growatt Insight for Android and iPhone

This React Native app monitors a Growatt MOD 10KTL3-X with a ShineWiFi-X logger. The phone connects directly to the logger at home and to the Growatt OpenAPI when away. The mobile app runs independently of the Mac collector and its Supabase project.

## Connect your inverter

1. On first launch, enter your Growatt API token. Leave **Global** selected or choose your account’s regional server, then tap **Find my inverters** and select yours. If you only have a username and password, tap **Sign in on Growatt to get a token** to open your regional Growatt portal, then return and paste the token. Tap **Where do I find my token?** for directions. In ShinePhone, open **Me → your username → API Token**. First-time account verification requires internet access. The app restores the token from the phone’s secure credential store on later launches. A portal address of server.growatt.com or openapi.growatt.com corresponds to Global. Error 10011 indicates permission was denied. Check the selected region and the account’s API access. If Growatt limits sign-in requests, the app saves the next permitted attempt time. Wait until that time before trying again.
2. After selecting your inverter, join its home Wi-Fi and tap **Find on Wi-Fi**. Allow local-network access when prompted. The phone connects when the serial matches. If you are away, tap **Use Growatt Cloud for now**. You can set up Wi-Fi later under **Device → Connections**. If Wi-Fi isolation blocks the logger, join the same non-guest network. If discovery misses it, enter its IPv4 address from your router. Discovery searches the phone's 256-address block. Manual entry also supports the rest of the directly connected private subnet.
3. Tap the solar panels, inverter or grid in the diagram for the corresponding measurements. Under Solar inputs, enter the panel count and rated watts per panel for each string to see its average panel power and rated output percentage. Each section remembers its expanded state on this phone.

## Data freshness and recovery

Local polling and discovery run in the foreground. Backgrounding closes active logger sessions and cancels outstanding retries. Returning to the app starts a new check of the paired inverter.

The AC output graph sits below the inverter and plant production totals. **Live** starts a fresh view when you open the app or return from the background. Use **Earlier** and **Later** to browse 15-minute windows of readings already saved on this phone, including previous sessions. An earlier window stays in place while live readings continue. Drag across either view to inspect a reading’s kW, time, and source. **Live** takes you back to current readings. Browsing works offline and makes no Growatt requests.

Recorded windows use the phone’s saved Wi-Fi readings and its three-day Growatt Cloud power cache. The controls skip empty stretches between recordings.

For this Pakistan installation the app uses the verified plant offset (UTC+05:00) when Growatt supplies a wall-clock measurement alongside a conflicting calendar. Saved reports use the same correction, including the original time of the last measured power. The setting follows the inverter when the phone travels. To reproduce a private build, place the serial-to-offset map in the Git-ignored `src/cloud/plantUtcOffsets.native.ts`, exporting `plantUtcOffsets` like its empty checked-in counterpart. Other inverters use an explicitly zoned measurement time or the server calendar.

| Connection | What you see |
| --- | --- |
| Verified home Wi-Fi | AC and PV power approximately every three seconds while the app is active. Energy, temperatures, three-phase measurements and fault codes carry their own observation times. |
| Away or logger unavailable | The last report uploaded to Growatt, requested at five-minute intervals. The report time is in the plant's time zone when supplied by the server. Delayed uploads remain delayed. |
| Both sources unavailable | Previously saved data for the selected inverter, identified by source and timestamp. An installation that has never collected anything has no offline history. |

The production card uses Growatt Cloud for the selected inverter’s energy totals in both Wi-Fi and away modes. The phone reuses each successful cloud report for five minutes from retrieval, including across app restarts. The card keeps the measurement time supplied by the inverter. A delayed cloud upload can therefore show an earlier measurement after a refresh. Monthly and yearly inverter rows appear when a cloud report or a verified cloud opening counter establishes those totals. [Growatt device history](https://www.showdoc.com.cn/2540838290984246/11292916022305414)

**Plant production · Growatt Cloud** shows the entire plant's month-to-date energy alongside live Wi-Fi readings. **Show this year** adds year-to-date production and remembers the choice. Each cloud value carries its retrieval time, including when the app uses a saved value. [Growatt plant overview](https://www.showdoc.com.cn/262556420217021/1494061093808613)

**Best day this month** shows the highest reported plant-day energy in kWh, its date and the number of days with values. Today's energy is still accumulating. The overview reuses the daily counter from its regular cloud report. When days are missing, it fetches one batch covering up to seven dates per eligible foreground refresh. Completed daily values are cached. Unreported days stay outside the coverage count. Growatt's daily energy endpoint permits one request every five minutes and ten per day. [Growatt plant energy](https://www.showdoc.com.cn/262556420217021/1494061730868556)

**Inverter efficiency** shows the share of measured solar DC input converted to AC output. Both power readings come from the same observation. A stale, missing or inconsistent reading, or zero DC input, leaves efficiency unavailable.

**Today's observed peak** shows the highest inverter AC power the phone recorded on the plant date, the measurement time and its Wi-Fi or Growatt Cloud source. It reuses ordinary readings. The inverter can reach a higher power between observations or while the app is closed.

Wi-Fi and Growatt Cloud use the same three temperature labels for this MOD 10KTL3-X. MOSFET temperature uses input register 93 and AMTemp1, Heatsink temperature uses register 94 and INVTemp, and Internal air temperature uses register 95 and BTTemp. All three can show a measured zero. Cloud also shows Output temperature, Ambient temperature 2 and Power module temperature when their respective OUTTemp, AMTemp2 and IPM readings are nonzero.

Growatt’s current loss flag and a verified Wi-Fi connection have separate meanings. A confirmed outage shows a single line, **Inverter is offline**. Monitoring retries automatically. The overview uses the MOD 10KTL3-X’s 10 kW nameplate rating in both modes. Its capacity percentage uses the AC power reading shown on the card, including a saved reading while offline. Before the first measurement it shows the rating alone. **Device → About this app** contains the version and developer credit.

Whenever the app opens or returns from the background, it immediately checks the paired logger at its saved Wi-Fi address and verifies the inverter serial. Failed power reads retry after 3, 6, 12, 24, 48, then 60 seconds while the app is open. A successful read restores the normal three-second cadence.

A failed connection to the paired address shows **Logger unavailable on Wi-Fi**. A recent measurement from Growatt remains available even if its logger-loss flag disagrees. The app checks the measurement time and treats a measured zero as valid. Fetching an old report again preserves its original measurement time. A current loss flag accompanied only by old measurements, or an explicit device-offline reply from Growatt that is newer than the last measurement, can confirm an outage. **Datalogger status unknown** includes the reason when the phone lacks a usable route, permission, or a matching inverter identity. On a cloud-only phone with a current report, **Recent Growatt Cloud reading** includes a **Pair logger** button for home Wi-Fi. **Datalogger online · Wi-Fi** appears after the phone verifies the inverter serial and receives fresh power data.

When connection status is uncertain and the cloud has no power measurement with a verifiable time in the past 15 minutes, the app can show **No fresh readings**. Measured zero is preserved. A missing reading leaves a gap. Saved power keeps its measurement time, even when the server returns the same report again or omits power.

If the router assigns a new address, choose **Device → Connections → Update logger IP**. Enter the new address or search again. The phone verifies the serial before replacing the saved address. A valid local reading takes priority as soon as collection resumes. Cloud requests time out and retry with backoff. A failed alarm request leaves the available power data visible.

For a local outage, open **Device → Diagnostics → Connection history** before restarting equipment. A paired phone records failed foreground checks automatically and retains its latest 100 entries per inverter across app restarts. Consecutive failures at the same address, step and reason share one entry. The report includes the last good local measurement, the most recent known cloud measurement when available, and the first fresh local measurement after recovery. **Share report** opens the phone’s share sheet. The report includes the logger’s local IP address. It excludes tokens, serial numbers and raw network messages. A port timeout identifies the step that failed. Determining the underlying equipment fault may still require a router or logger log from the same time.

The phone records local samples and observed fault transitions in SQLite while the app is active. Switching apps, locking the screen or closing the app can leave gaps. **Events** opens the latest 30 plant-calendar days and lets you browse earlier windows. It combines local faults with cached and newly fetched Growatt alarms for the selected inverter. Coverage shows how many dates Growatt has supplied. The family-specific cloud alarm API is paginated by date, so a window fills as requests are permitted. [Growatt alarm history](https://www.showdoc.com.cn/262556420217021/6129824764736661)

## Build Android

Install Node 22.16 or newer, a JDK, and the Android SDK packages specified by android/build.gradle. Set JAVA_HOME and ANDROID_HOME, then run these commands from mobile/.

```sh
npm ci
sh scripts/prepare-signing.sh
cd android
./gradlew :app:assembleRelease
"$ANDROID_HOME/build-tools/37.0.0/apksigner" verify --verbose --print-certs app/build/outputs/apk/release/app-release.apk
```

The personal release key and its password file live under ~/.config/growatt-monitor/android-signing/. Keep a private backup of both for future APK updates. When verifying an update, compare its signer certificate SHA-256 digest with one from your trusted build. Install the signed APK on the phone or connect it with USB debugging enabled and run the following command from mobile/android/. [Android APK signature verification](https://developer.android.com/tools/apksigner)

```sh
"$ANDROID_HOME/platform-tools/adb" install -r app/build/outputs/apk/release/app-release.apk
```

## Install on your iPhone with Xcode

Install full Xcode with iOS support, open it once, and finish setup. Add your Apple ID in **Xcode → Settings → Accounts**. Install CocoaPods, then run these commands from mobile/.

```sh
npm ci
cd ios
pod install
open GrowattMonitor.xcworkspace
```

Connect and unlock your iPhone, trust the Mac and enable Developer Mode when iOS asks. In the GrowattMonitor target's **Signing & Capabilities**, enable automatic signing and select your Personal Team. Select the iPhone as the destination. In **Product → Scheme → Edit Scheme → Run**, choose **Release**, then press **Run**. This configuration includes the JavaScript bundle on the phone. A free Personal Team installation requires periodic re-signing through Xcode. [Apple account and personal provisioning](https://developer.apple.com/help/account/basics/about-your-developer-account/)

## Development checks

From mobile/, run npm test -- --runInBand, npx tsc --noEmit and npm run lint. From the repository root, run npm test and npm run build to verify the shared measurement decoder and web collector.

For new owner tokens, the app uses the [OpenAPI v4 device list](https://www.showdoc.com.cn/2540838290984246/11292915113214428) and the associated latest-data endpoint. It keeps the device family returned by Growatt. MOD 10KTL3-X units can report as MAX. Both MAX and MIN use family-specific measurements and alarm requests. Growatt also documents its [TL-X latest-data endpoint](https://www.showdoc.com.cn/262556420217021/6129822090975531) and [alarm endpoint](https://www.showdoc.com.cn/262556420217021/6129824764736661). The [Growatt integration guide](https://www.home-assistant.io/integrations/growatt_server/) includes regional setup and owner-token instructions.
