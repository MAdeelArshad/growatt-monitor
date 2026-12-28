# Growatt Monitor for Android and iPhone

This React Native app monitors a Growatt MOD 10KTL3-X with a ShineWiFi-X logger. The phone connects directly to the logger at home and to the Growatt OpenAPI when away. The mobile app runs independently of the Mac collector and its Supabase project.

## Connect your inverter

1. On first launch, enter your Growatt API token. Leave **Global** selected or choose your account’s regional server, then tap **Find my inverters** and select yours. If you only have a username and password, tap **Sign in on Growatt to get a token** to open your regional Growatt portal, then return and paste the token. Tap **Where do I find my token?** for directions. In ShinePhone, open **Me → your username → API Token**. First-time account verification requires internet access. The app restores the token from the phone’s secure credential store on later launches. A portal address of server.growatt.com or openapi.growatt.com corresponds to Global. Error 10011 indicates permission was denied. Check the selected region and the account’s API access. If Growatt limits sign-in requests, the app saves the next permitted attempt time. Wait until that time before trying again.
2. After selecting your inverter, join its home Wi-Fi and tap **Find on Wi-Fi**. Allow local-network access when prompted. The phone connects when the serial matches. If you are away, tap **Use Growatt Cloud for now**. You can set up Wi-Fi later under **Device → Connections**. If Wi-Fi isolation blocks the logger, join the same non-guest network. If discovery misses it, enter its IPv4 address from your router. Discovery searches the phone's 256-address block. Manual entry also supports the rest of the directly connected private subnet.
3. Tap the solar panels, inverter or grid in the diagram for the corresponding measurements. Enter your panel counts under Solar inputs to calculate the average watts per panel on each string. Each section remembers its expanded state on this phone.

## Data freshness and recovery

| Connection | What you see |
| --- | --- |
| Verified home Wi-Fi | AC and PV power approximately every three seconds while the app is active. Energy, temperatures, three-phase measurements and fault codes carry their own observation times. |
| Away or logger unavailable | The last report uploaded to Growatt, requested at five-minute intervals. The report time is in the plant's time zone when supplied by the server. Delayed uploads remain delayed. |
| Both sources unavailable | Previously saved data for the selected inverter, identified by source and timestamp. An installation that has never collected anything has no offline history. |

Whenever the app opens or returns from the background, it immediately checks the paired logger at its saved Wi-Fi address and verifies the inverter serial. Failed power reads retry after 3, 6, 12, 24, 48, then 60 seconds while the app is open. A successful read restores the normal three-second cadence.

If the local source is unavailable and the cloud has no power measurement with a verifiable time in the past 15 minutes, the app shows **No fresh readings**. Measured zero is preserved. A missing reading leaves a gap. Saved power keeps its measurement time, even when the server returns the same report again or omits power. The app cannot determine the cause of an outage from silence alone.

If the router assigns a new address, choose **Device → Connections → Update logger IP**. Enter the new address or search again. The phone verifies the serial before replacing the saved address. A valid local reading takes priority as soon as collection resumes. Cloud requests time out and retry with backoff. A failed alarm request leaves the available power data visible.

The phone records local samples and observed fault transitions in SQLite while the app is active. Switching apps, locking the screen or closing the app can leave gaps. The Events tab distinguishes locally observed faults from Growatt alarms for the date of the cloud report. For unattended recording, the existing Mac collector can keep its own history separately.

## Build Android

Install Node 22.16 or newer, a JDK, and the Android SDK packages specified by android/build.gradle. Set JAVA_HOME and ANDROID_HOME, then run these commands from mobile/.

```sh
npm ci
sh scripts/prepare-signing.sh
cd android
./gradlew :app:assembleRelease
"$ANDROID_HOME/build-tools/37.0.0/apksigner" verify --verbose app/build/outputs/apk/release/app-release.apk
```

The personal release key and its password file live under ~/.config/growatt-monitor/android-signing/. Keep a private backup of both for future APK updates. Install the signed APK on the phone or connect it with USB debugging enabled and run the following command from mobile/android/.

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
