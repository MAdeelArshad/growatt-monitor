import React, { useEffect, useLayoutEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { NavigationContainer, DefaultTheme } from '@react-navigation/native';
import {
  createNativeStackNavigator,
  type NativeStackScreenProps,
} from '@react-navigation/native-stack';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { useMonitor, usePowerArchive, type MonitorState } from './src/model/useMonitor';
import { useLivePowerSession } from './src/livePowerSession';
import { usePowerArchiveNavigation } from './src/screens/usePowerArchiveNavigation';
import {displayName} from './app.json';
import { latestCloudMeasurement, reportedPower, recentReport } from './src/cloud/reportPower';
import type { CloudReading } from './src/cloud/api';
import { useGrowattCloud } from './src/cloud/useGrowattCloud';
import {
  Account,
  CloudContext,
  CloudDetails,
  CloudEquipmentDetails,
  CloudOverview,
  useCloud,
} from './src/screens/Cloud';
import {
  Devices,
  EquipmentDetails,
  type Equipment,
} from './src/screens/Device';
import { Events } from './src/screens/Events';
import { ConnectionHistory } from './src/screens/ConnectionHistory';
import { Overview } from './src/screens/Overview';
import { Pairing } from './src/screens/Pairing';
import {
  Action,
  AppCredit,
  Brand,
  ClockContext,
  Icon,
  MonitorContext,
  Note,
  palette,
  s,
  useConnection,
  useData,
} from './src/screens/ui';

type Routes = {
  Monitor: undefined;
  ConnectionHistory: undefined;
  Pair: { editAddress?: boolean } | undefined;
  Equipment: { id: Equipment; source?: 'cloud' | 'local' };
};
type Screen<K extends keyof Routes> = NativeStackScreenProps<Routes, K>;
const Stack = createNativeStackNavigator<Routes>();
const theme = {
  ...DefaultTheme,
  colors: {
    ...DefaultTheme.colors,
    background: palette.page,
    card: palette.paper,
    text: palette.ink,
    primary: palette.blue,
  },
};
const tabs = [
  { key: 'overview', title: 'Overview', icon: 'overview' },
  { key: 'device', title: 'Device', icon: 'device' },
  { key: 'events', title: 'Events', icon: 'events' },
] as const;
type Tab = (typeof tabs)[number]['key'];
const sources = [
  { key: 'auto', title: 'Auto' },
  { key: 'cloud', title: 'Growatt Cloud' },
  { key: 'local', title: 'Saved on phone' },
] as const;
type SourceChoice = (typeof sources)[number]['key'];

function newerMeasurement(candidate: string | null | undefined, reference: string | null) {
  const zone = /(?:Z|[+-]\d{2}:\d{2})$/i;
  return (
    !!candidate &&
    !!reference &&
    zone.test(candidate) &&
    zone.test(reference) &&
    Date.parse(candidate) > Date.parse(reference)
  );
}

function recentTelemetryAt(report: CloudReading | null, powerAt: string | null | undefined, now: number) {
  const measuredPowerAt = powerAt && recentReport(powerAt, now) ? powerAt : null;
  if (!report?.at || !recentReport(report.at, now) || newerMeasurement(measuredPowerAt, report.at)) {
    return measuredPowerAt;
  }
  const hasTelemetry = Number.isFinite(report.todayKwh) || Number.isFinite(report.totalKwh) ||
    report.groups.some(group => group.id !== 'status' && recentReport(group.at, now) &&
      group.rows.some(row => Number.isFinite(row.value)));
  return hasTelemetry ? report.at : measuredPowerAt;
}

function Connections({ pair }: { pair: () => void }) {
  const { target, disconnect } = useData();
  const { account, signOut } = useCloud();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const matches = !!account && target?.serial === account.serial;
  async function forget(logout: boolean) {
    setBusy(true);
    setError('');
    try {
      try {
        if (target) await disconnect();
      } finally {
        if (logout) await signOut();
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not update the connection. Try again.',
      );
    } finally {
      setBusy(false);
    }
  }
  function confirm(logout: boolean) {
    Alert.alert(
      logout ? 'Disconnect Growatt account?' : 'Disconnect local logger?',
      logout
        ? 'This removes the saved Growatt account from this phone. Local history is retained.'
        : 'You can reconnect to this inverter on Wi-Fi to see its saved history.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Disconnect',
          style: 'destructive',
          onPress: () => {
            forget(logout);
          },
        },
      ],
    );
  }
  return (
    <View style={s.card}>
      <Text accessibilityRole="header" style={s.h2}>
        Connections
      </Text>
      <Text style={s.small}>Account inverter</Text>
      <Text selectable style={s.h3}>
        {account?.serial}
      </Text>
      {matches && <Text style={s.body}>Local logger {target?.host}</Text>}
      <Action
        title={matches ? 'Update logger IP' : 'Set up local Wi-Fi'}
        secondary
        onPress={pair}
        disabled={busy}
      />
      {matches && (
        <Action
          title="Disconnect local logger"
          secondary
          onPress={() => confirm(false)}
          disabled={busy}
        />
      )}
      <Action
        title="Disconnect Growatt account"
        secondary
        onPress={() => confirm(true)}
        disabled={busy}
      />
      {!!error && <Note error>{error}</Note>}
    </View>
  );
}
const offlineNotice = {title: 'Inverter is offline', detail: null};

function loggerNotice(status: MonitorState['status'], host?: string) {
  const unknown = 'Datalogger status unknown';
  if (status === 'storage_error') {
    return {title: unknown, detail: 'Phone storage is unavailable. Local monitoring is paused.'};
  }
  if (!host) {
    return {title: unknown, detail: 'Cloud reports show the last inverter reading. Pair on home Wi-Fi to check the logger.'};
  }
  switch (status) {
    case 'unreachable':
      return {title: 'Logger unavailable on Wi-Fi', detail: 'The paired logger at ' + host + ' did not respond. Retrying automatically.'};
    case 'connecting':
      return {title: 'Checking datalogger…', detail: 'Connecting to ' + host + ' on Wi-Fi.'};
    case 'wifi_unavailable':
      return {title: unknown, detail: 'No usable Wi-Fi connection. Join the logger’s Wi-Fi to check its status.'};
    case 'wrong_subnet':
      return {title: unknown, detail: 'The saved address is outside this Wi-Fi network. The app will retry on the logger’s Wi-Fi.'};
    case 'permission_denied':
      return {title: unknown, detail: 'Allow local network access for ' + displayName + ' in Settings to check the logger.'};
    case 'identity_mismatch':
      return {title: unknown, detail: 'A different inverter answered at ' + host + '. Check the saved logger IP.'};
    case 'identity_unavailable':
      return {title: unknown, detail: 'A device answered at ' + host + ' without confirming the inverter serial. Retrying automatically.'};
    case 'reading_unavailable':
      return {title: 'Datalogger replied on Wi-Fi', detail: 'The paired logger answered. Waiting for a complete inverter reading.'};
    case 'paused':
      return {title: unknown, detail: 'Local monitoring is paused.'};
    default:
      return {title: unknown, detail: 'Waiting for a verified reading from the paired logger.'};
  }
}

function useAvailability() {
  const local = useData();
  const remote = useCloud();
  const { live, now } = useConnection();
  const matches = !!remote.account && local.target?.serial === remote.account.serial;
  const autoLocal = matches && live && remote.source === 'local';
  const cloudPower = reportedPower(remote.cloud);
  const freshCloud = recentReport(cloudPower?.at, now);
  const report = remote.cloud;
  const telemetryAt = recentTelemetryAt(report, cloudPower?.at, now);
  const wifiNotice = loggerNotice(local.status, matches ? local.target?.host : undefined);
  const offlineReply = recentReport(remote.offlineResponseAt, now) && !newerMeasurement(telemetryAt, remote.offlineResponseAt);
  const confirmedCloudOffline = offlineReply ||
    (!telemetryAt && report?.loggerLost === true && recentReport(report.receivedAt, now));
  const wifiReplied = matches && local.status === 'reading_unavailable';
  const wifiOffline = matches && local.status === 'unreachable';
  let notice: typeof wifiNotice | typeof offlineNotice = wifiNotice;
  if (confirmedCloudOffline) {
    notice = wifiReplied
      ? {...wifiNotice, detail: wifiNotice.detail + ' Growatt Cloud reports the device offline.'}
      : offlineNotice;
  } else if (telemetryAt) {
    if (wifiOffline) {
      notice = {...wifiNotice, detail: 'Growatt Cloud has a recent measurement. Retrying the local connection.'};
    } else if (!matches) {
      notice = {title: 'Recent Growatt Cloud reading', detail: 'Pair the logger on your home Wi-Fi for local readings.'};
    }
  }
  const noFreshReadings = !autoLocal && !telemetryAt && (!!remote.cloud || !!remote.cloudError);
  return {
    now, matches, autoLocal, cloudPower, freshCloud, confirmedCloudOffline, notice, noFreshReadings,
    allowPair: !matches && local.status !== 'storage_error',
  };
}

function LoggerBanner({state, pair}: {state: ReturnType<typeof useAvailability>; pair?: () => void}) {
  const {autoLocal, notice, noFreshReadings, allowPair} = state;
  if (autoLocal) return null;
  if (notice.detail === null) {
    return (
      <View style={[app.notice, app.unreachable]}>
        <Text accessibilityLiveRegion="polite" style={s.h3}>{notice.title}</Text>
      </View>
    );
  }
  return (
    <View style={app.notice}>
      <View style={s.between}>
        <Text accessibilityLiveRegion="polite" style={s.h3}>{notice.title}</Text>
        {pair && allowPair && (
          <Pressable accessibilityRole="button" accessibilityLabel="Pair datalogger" onPress={pair} style={s.linkTouch}>
            <Text style={s.link}>Pair logger</Text>
          </Pressable>
        )}
      </View>
      <Text style={s.small}>{notice.detail}</Text>
      {noFreshReadings && <Text style={s.small}>No fresh readings</Text>}
    </View>
  );
}

function Home({ navigation }: Screen<'Monitor'>) {
  const local = useData();
  const remote = useCloud();
  const availability = useAvailability();
  const {matches, autoLocal, cloudPower, freshCloud, confirmedCloudOffline} = availability;
  const liveSession = useLivePowerSession(local, remote, availability.now);
  const readArchive = usePowerArchive(local, remote.account);
  const archive = usePowerArchiveNavigation(
    readArchive, liveSession.startedAt, availability.now, liveSession.trimmedBefore,
  );
  const [tab, setTab] = useState<Tab>('overview');
  const [choice, setChoice] = useState<SourceChoice>('auto');
  const hasSaved = matches && (!!local.sample || local.groups.length > 0);
  const savedIsBest = cloudPower
    ? (confirmedCloudOffline || !freshCloud || !!remote.cloudError) && newerMeasurement(local.sample?.at, cloudPower.at)
    : !!local.sample || local.groups.some(group => group.at && group.rows.length);
  const showLocal =
    autoLocal ||
    (hasSaved && (choice === 'local' || (choice === 'auto' && savedIsBest)));
  const localNotice = remote.cloudError
    ? (remote.cloudRetryAt ? '' : 'Growatt Cloud could not refresh. ') + remote.cloudError
    : !remote.cloud
    ? 'Checking Growatt Cloud for a report…'
    : null;
  const cloudLabel = remote.cloudError
    ? remote.cloud
      ? 'Saved cloud report'
      : confirmedCloudOffline ? 'Growatt Cloud' : 'Cloud unavailable'
    : remote.cloud
    ? 'Growatt Cloud'
    : 'Connecting to Growatt';
  const sourceLabel = showLocal
    ? autoLocal
      ? 'Datalogger online · Wi-Fi'
      : 'Saved on phone'
    : cloudLabel;
  const pair = () => navigation.navigate('Pair', { editAddress: matches });
  const openConnectionHistory = () => navigation.navigate('ConnectionHistory');
  const controls = (
    <View style={s.gap}>
      <Connections pair={pair} />
      <AppCredit />
    </View>
  );
  return (
    <View style={s.page}>
      <View style={app.header}>
        <Brand />
        <View style={app.status}>
          <View style={[app.dot, autoLocal && app.green]} />
          <Text style={app.statusText}>{sourceLabel}</Text>
        </View>
      </View>
      <LoggerBanner state={availability} pair={pair} />
      {hasSaved && !autoLocal && (
        <View style={app.sources}>
          {sources.map(item => (
            <Pressable
              key={item.title}
              accessibilityRole="button"
              accessibilityLabel={item.title + ' source'}
              accessibilityState={{ selected: item.key === choice }}
              onPress={() => setChoice(item.key)}
              style={[app.source, item.key === choice && app.sourceOn]}
            >
              <Text style={[s.small, item.key === choice && s.link]}>
                {item.title}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
      {showLocal && !autoLocal && !remote.offlineResponseAt && localNotice && (
        <Note error={!!remote.cloudError && !remote.cloudRetryAt}>{localNotice}</Note>
      )}
      {tab === 'overview' ? (
        showLocal ? (
          <Overview
            liveSession={liveSession}
            archive={archive}
            account={remote.account}
            cloud={remote.cloud}
            readPlantTotals={remote.plantOverviewTotals}
            open={id => navigation.navigate('Equipment', { id })}
            toEvents={() => setTab('events')}
          />
        ) : (
          <CloudOverview
            liveSession={liveSession}
            archive={archive}
            pair={pair}
            details={() => setTab('device')}
            open={id =>
              navigation.navigate('Equipment', { id, source: 'cloud' })
            }
            toEvents={() => setTab('events')}
            hasLocal={matches}
          />
        )
      ) : tab === 'device' ? (
        showLocal ? (
          <Devices connectionControls={controls} onOpenConnectionHistory={openConnectionHistory} />
        ) : (
          <CloudDetails controls={controls} onOpenConnectionHistory={openConnectionHistory} />
        )
      ) : (
        <Events />
      )}
      <View accessibilityRole="tablist" style={app.nav}>
        {tabs.map(item => (
          <Pressable
            key={item.key}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === item.key }}
            style={app.tab}
            onPress={() => setTab(item.key)}
          >
            <View style={[app.tabIcon, tab === item.key && app.activeIcon]}>
              <Icon
                name={item.icon}
                size={19}
                color={tab === item.key ? palette.blue : palette.muted}
              />
            </View>
            <Text style={[app.tabText, tab === item.key && app.activeText]}>
              {item.title}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
function Pair({ route, navigation }: Screen<'Pair'>) {
  const { account } = useCloud();
  return account ? (
    <Pairing
      serial={account.serial}
      editAddress={route.params?.editAddress}
      onClose={() => navigation.goBack()}
      onDone={() => navigation.goBack()}
    />
  ) : null;
}
function Details({ route, navigation }: Screen<'Equipment'>) {
  const local = useData();
  const { account } = useCloud();
  const availability = useAvailability();
  return (
    <View style={s.page}>
      <View style={app.backBar}>
        <Pressable
          accessibilityRole="button"
          onPress={() => navigation.goBack()}
          style={s.linkTouch}
        >
          <Text style={s.link}>‹ Back to overview</Text>
        </Pressable>
      </View>
      <LoggerBanner state={availability} />
      {account && route.params.source === 'cloud' ? (
        <CloudEquipmentDetails equipment={route.params.id} />
      ) : account && local.target?.serial === account.serial ? (
        <EquipmentDetails equipment={route.params.id} />
      ) : (
        <Note>Reconnect to the selected inverter to view local readings.</Note>
      )}
    </View>
  );
}
function ConnectionHistoryScreen({navigation}: Screen<'ConnectionHistory'>) {
  return <ConnectionHistory onBack={() => navigation.goBack()} />;
}

function Content() {
  const local = useMonitor();
  const cloud = useGrowattCloud(local.target, local.sample, local.status);
  const { setAccountSerial, setCloudReport } = local;
  const selectedSerial = cloud.ready ? cloud.account?.serial ?? null : null;
  useLayoutEffect(() => {
    setAccountSerial(selectedSerial);
    return () => setAccountSerial(null);
  }, [selectedSerial, setAccountSerial]);
  const cloudTime = latestCloudMeasurement(cloud.cloud);
  const cloudSerial = cloud.cloud?.serial;
  useEffect(() => {
    if (selectedSerial && selectedSerial === cloudSerial && cloudTime) {
      setCloudReport(selectedSerial, cloudTime);
    }
  }, [selectedSerial, cloudSerial, cloudTime, setCloudReport]);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    function tick(active: boolean) {
      clearInterval(timer);
      if (active) {
        setNow(Date.now());
        timer = setInterval(() => setNow(Date.now()), 3000);
      }
    }
    tick(AppState.currentState === 'active');
    const sub = AppState.addEventListener('change', state =>
      tick(state === 'active'),
    );
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, []);
  return (
    <ClockContext.Provider value={now}>
      <MonitorContext.Provider value={local}>
        <CloudContext.Provider value={cloud}>
          {!local.ready ||
          !cloud.ready ||
          (cloud.account &&
            local.loggerSetup === 'loading' &&
            local.status !== 'storage_error') ? (
            <View style={app.loading}>
              <Brand />
              <ActivityIndicator color={palette.blue} />
              <Text style={s.body}>Opening your monitor…</Text>
            </View>
          ) : !cloud.account ? (
            <Account />
          ) : local.loggerSetup === 'offer' ? (
            <Pairing
              key={cloud.account.serial}
              serial={cloud.account.serial}
              onDefer={local.deferLoggerSetup}
            />
          ) : (
            <NavigationContainer
              key={cloud.account.region + '-' + cloud.account.serial}
              theme={theme}
            >
              <Stack.Navigator screenOptions={{ headerShown: false }}>
                <Stack.Screen name="Monitor" component={Home} />
                <Stack.Screen name="ConnectionHistory" component={ConnectionHistoryScreen} />
                <Stack.Screen name="Pair" component={Pair} />
                <Stack.Screen name="Equipment" component={Details} />
              </Stack.Navigator>
            </NavigationContainer>
          )}
        </CloudContext.Provider>
      </MonitorContext.Provider>
    </ClockContext.Provider>
  );
}
export default function App() {
  return (
    <SafeAreaProvider>
      <SafeAreaView style={app.safe}>
        <StatusBar barStyle="dark-content" />
        <Content />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
const app = StyleSheet.create({
  safe: { flex: 1, backgroundColor: palette.paper },
  header: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 9,
    flexWrap: 'wrap',
    backgroundColor: palette.paper,
  },
  status: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: palette.blue },
  green: { backgroundColor: palette.green },
  statusText: { fontSize: 13, fontWeight: '600', color: palette.ink },
  notice: { backgroundColor: palette.wash, paddingHorizontal: 18, paddingVertical: 8, gap: 2 },
  unreachable: { backgroundColor: palette.amber },
  nav: {
    backgroundColor: palette.paper,
    flexDirection: 'row',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: palette.line,
  },
  tab: {
    flex: 1,
    minHeight: 56,
    paddingVertical: 5,
    gap: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabIcon: { paddingHorizontal: 16, paddingVertical: 4, borderRadius: 11 },
  activeIcon: { backgroundColor: palette.wash },
  tabText: { fontSize: 12, color: palette.muted },
  activeText: { color: palette.blue, fontWeight: '700' },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 20 },
  backBar: { paddingHorizontal: 18, backgroundColor: palette.paper },
  sources: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 7,
    paddingHorizontal: 14,
    backgroundColor: palette.paper,
  },
  source: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 10,
    borderBottomWidth: 2,
    borderColor: 'transparent',
  },
  sourceOn: { borderColor: palette.blue },
});
