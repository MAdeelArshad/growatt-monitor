import { cloudTemperatures } from './temperatureLabels';
import React, { createContext, useContext, useState } from 'react';
import { recentReport, reportedPower } from '../cloud/reportPower';
import { inverterEfficiency } from '../model/inverterEfficiency';
import {
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  loginUrl,
  type CloudReading,
  type Region,
  type useGrowattCloud,
} from '../cloud/useGrowattCloud';
import { observed } from '../../../web/format';
import type { Equipment } from './Device';
import type { LivePowerSession } from '../livePowerSession';
import type { usePowerArchiveNavigation } from './usePowerArchiveNavigation';
import {
  ElectricalReadings,
  OverviewCardTitle,
  OverviewHeading,
  ProductionSummary,
  readingValue,
  TemperatureTiles,
} from './Overview';
import { DeviceReport, EquipmentReport, type DeviceReportData } from './Device';
import { cloudReportGroups } from './cloudReportGroups';
import {
  Action,
  Brand,
  ClockContext,
  Icon,
  Note,
  palette,
  reading,
  Row,
  s,
  useData,
} from './ui';

type CloudModel = ReturnType<typeof useGrowattCloud>;
export const CloudContext = createContext<CloudModel | null>(null);
export function useCloud() {
  const model = useContext(CloudContext);
  if (!model) throw new Error('The Growatt account context is missing.');
  return model;
}
const regions: Record<Region, string> = {
  global: 'Global',
  us: 'United States',
  au: 'Australia',
  cn: 'China',
};

export function Account() {
  const { authenticate, select, devices, restoreError, loginRetryAt } =
    useCloud();
  const [region, setRegion] = useState<Region>('global');
  const [token, setToken] = useState('');
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [queried, setQueried] = useState(false);
  const [tokenHelp, setTokenHelp] = useState(false);
  const [credentials, setCredentials] = useState(false);
  const choose = devices.length > 0 && !credentials;
  const visible = devices.filter(device =>
    device.serial.toUpperCase().includes(search.trim().toUpperCase()),
  );
  async function authorize() {
    if (busy || loginRetryAt) return;
    if (!token.trim()) {
      setError('Enter the API token from your Growatt account.');
      return;
    }
    Keyboard.dismiss();
    setBusy(true);
    setError('');
    try {
      await authenticate(region, token.trim());
      setToken('');
      setQueried(true);
      setCredentials(false);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not connect to Growatt. Check the token and server region.',
      );
    } finally {
      setBusy(false);
    }
  }
  async function selectInverter(serial: string) {
    if (busy) return;
    Keyboard.dismiss();
    setBusy(true);
    setError('');
    try {
      await select(serial);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not select that inverter. Try again.',
      );
    } finally {
      setBusy(false);
    }
  }
  async function openPortal() {
    try {
      await Linking.openURL(loginUrl(region));
    } catch {
      setError(
        'Could not open the Growatt sign-in page. Try the ShinePhone app to find your API token.',
      );
    }
  }
  return (
    <KeyboardAvoidingView
      style={s.page}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        contentContainerStyle={s.container}
        keyboardShouldPersistTaps="handled"
      >
        <Brand />
        <View style={s.titleSpace}>
          <Text accessibilityRole="header" style={s.title}>
            {choose ? 'Choose your inverter' : 'Enter your Growatt API token'}
          </Text>
          <Text style={s.body}>
            {choose
              ? 'Match the serial number on the inverter label to a device in your account.'
              : 'Connect your Growatt account, then set up your home Wi-Fi logger.'}
          </Text>
        </View>
        {!!restoreError && <Note error>{restoreError}</Note>}
        {choose ? (
          <View style={s.card}>
            <Text style={s.h3}>Inverters in your account</Text>
            <TextInput
              accessibilityLabel="Find inverter by serial number"
              placeholder="Search serial number"
              placeholderTextColor={palette.muted}
              value={search}
              onChangeText={setSearch}
              autoCapitalize="characters"
              autoCorrect={false}
              style={s.field}
            />
            {visible.map(device => (
              <Pressable
                key={device.serial}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel={'Select inverter ' + device.serial}
                onPress={() => selectInverter(device.serial)}
                style={a.device}
              >
                <View style={s.grow}>
                  <Text style={s.h3}>{device.serial}</Text>
                  {!!device.plant && (
                    <Text style={s.small}>{device.plant}</Text>
                  )}
                </View>
                <Icon name="right" size={17} />
              </Pressable>
            ))}
            {!visible.length && (
              <Note>No account inverter matches that serial.</Note>
            )}
            <Action
              title="Use another account"
              secondary
              onPress={() => {
                setCredentials(true);
                setError('');
              }}
              disabled={busy}
            />
          </View>
        ) : (
          <View style={s.card}>
            <Text style={s.h3}>API token</Text>
            <TextInput
              accessibilityLabel="Growatt API token"
              value={token}
              onChangeText={setToken}
              secureTextEntry
              maxLength={2048}
              autoCorrect={false}
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              importantForAutofill="no"
              editable={!busy}
              returnKeyType="go"
              onSubmitEditing={authorize}
              placeholder="Enter API token"
              placeholderTextColor={palette.muted}
              style={s.field}
            />
            <Text style={s.h3}>Growatt server</Text>
            <Text style={s.small}>
              Use the region of your Growatt sign-in page. For
              server.growatt.com or openapi.growatt.com, choose Global.
            </Text>
            <View style={a.regions}>
              {(Object.keys(regions) as Region[]).map(key => (
                <Pressable
                  key={key}
                  accessibilityRole="radio"
                  accessibilityLabel={regions[key] + ' server'}
                  accessibilityState={{
                    checked: region === key,
                    disabled: busy,
                  }}
                  disabled={busy}
                  style={[a.region, region === key && a.chosen]}
                  onPress={() => {
                    setRegion(key);
                    setError('');
                    setQueried(false);
                  }}
                >
                  <Text style={[s.small, region === key && a.white]}>
                    {regions[key]}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Action
              title={busy ? 'Checking account…' : 'Find my inverters'}
              onPress={authorize}
              disabled={busy || !!loginRetryAt}
            />
            {loginRetryAt && (
              <Note>
                Growatt is limiting requests. You can try again after{' '}
                {new Date(loginRetryAt).toLocaleString()}.
              </Note>
            )}
            <Action
              title="Sign in on Growatt to get a token"
              secondary
              onPress={openPortal}
              disabled={busy}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: tokenHelp }}
              style={s.linkTouch}
              onPress={() => setTokenHelp(open => !open)}
            >
              <Text style={s.link}>Where do I find my token?</Text>
            </Pressable>
            {tokenHelp && (
              <Text style={s.small}>
                After signing in, open Account Management and copy your API
                token. In ShinePhone, open Me, tap your username, then open API
                Token. Return here and paste the token above.
              </Text>
            )}
            {queried && !devices.length && (
              <Note>
                Growatt returned no eligible inverters for this account. Check
                the server region and plant access.
              </Note>
            )}
          </View>
        )}
        {!!error && !loginRetryAt && <Note error>{error}</Note>}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
function reportTime(report: Pick<CloudReading, 'at' | 'plantTime'>, now: number) {
  if (report.plantTime) return 'Plant time ' + report.plantTime;
  if (report.at) return 'Measured ' + observed(report.at, now, true);
  return 'Measurement time unavailable';
}

export function CloudOverview({
  liveSession,
  archive,
  pair,
  details,
  open,
  toEvents,
  hasLocal,
}: {
  liveSession: LivePowerSession;
  archive?: ReturnType<typeof usePowerArchiveNavigation>;
  pair: () => void;
  details: () => void;
  open: (id: Equipment) => void;
  toEvents: () => void;
  hasLocal: boolean;
}) {
  const { cloud, cloudError, cloudRetryAt, offlineResponseAt, account, plantOverviewTotals } = useCloud();
  const { status } = useData();
  const [chartDragging, setChartDragging] = useState(false);
  const now = useContext(ClockContext);
  const power = reportedPower(cloud);
  const historicalPower = cloud?.lastPower || (cloud?.loggerLost && !recentReport(power?.at, now)) || (cloud && cloudError);
  const stamp = cloud ? reportTime(cloud, now) : 'Awaiting first cloud reading';
  const grid = cloud?.groups.find(group => group.id === 'grid');
  const output = cloud?.groups.find(group => group.id === 'output');
  const state = cloud?.groups
    .find(group => group.id === 'status')
    ?.rows.find(row => row.label === 'Operating state');
  const thermal = cloudTemperatures(cloud);
  const pvW = readingValue(output, 'Total PV input power', 'W');
  const outputFresh = !!cloud && cloud.serial === account?.serial &&
    !cloud.loggerLost && !offlineResponseAt && !cloudError && recentReport(output?.at, now);
  const solarFresh = outputFresh && !cloud.fromCache;
  const efficiency = outputFresh && !cloud.lastPower && output?.at === cloud.at
    ? inverterEfficiency(readingValue(output, 'AC output power', 'W'), pvW)
    : null;
  const gridHz = readingValue(grid, 'Grid frequency', 'Hz');
  const meters = { pvW, acW: cloud?.acW ?? null, gridHz };
  const alarms = cloud?.alarms;
  return (
    <ScrollView style={s.page} contentContainerStyle={s.container} scrollEnabled={!chartDragging}>
      <OverviewHeading now={now} />
      {!!cloudError && !offlineResponseAt && (
        <Note error={!cloudRetryAt}>
          {cloudError}
          {cloud ? ' Showing the last saved cloud report.' : ''}
        </Note>
      )}
      <ProductionSummary
        liveSession={liveSession}
        archive={archive}
        onChartDrag={setChartDragging}
        account={account}
        cloud={cloud}
        readPlantTotals={plantOverviewTotals}
        heading={historicalPower ? 'Last reported AC output' : 'Reported AC output'}
        efficiency={efficiency}
        stamp={power ? reportTime(power, now) : 'No measured power available'}
        {...meters}
        acW={power?.acW ?? null}
        open={open}
        live={false}
        solarFresh={solarFresh}
      />
      <View style={s.card}>
        <OverviewCardTitle
          title="Inverter status"
          action="Details"
          onPress={() => open('inverter')}
        />
        <Text style={s.note}>
          {state?.value == null
            ? 'Operating state unavailable'
            : 'Inverter at last report · ' + reading(state)}
        </Text>
        {state?.value != null && <Text style={s.small}>{stamp}</Text>}
        <TemperatureTiles
          rows={thermal?.rows ?? []}
          stamp={
            thermal?.rows.length ? stamp : 'No reported temperature readings'
          }
        />
        <View>
          <ElectricalReadings
            {...meters}
            phaseV={readingValue(grid, 'Phase R voltage', 'V')}
          />
        </View>
      </View>
      <View style={s.card}>
        <OverviewCardTitle
          title="Faults & warnings"
          action="View history"
          onPress={toEvents}
        />
        <Text style={s.h3}>
          {alarms == null
            ? 'Cloud alarms unavailable'
            : alarms.length === 0
            ? 'No alarms reported for this date'
            : alarms.length +
              (alarms.length === 1 ? ' reported alarm' : ' reported alarms')}
        </Text>
        {!!cloud?.alarmDay && (
          <Text style={s.small}>Plant date {cloud.alarmDay}</Text>
        )}
        {!!cloud?.alarmError && <Note error>{cloud.alarmError}</Note>}
      </View>
      <View style={s.card}>
        <OverviewCardTitle
          title="Cloud report"
          action="Device details"
          onPress={details}
        />
        <Row label="Inverter serial" value={account?.serial ?? '—'} />
        <Row
          label="Lifetime generation"
          value={
            cloud?.totalKwh == null
              ? '—'
              : cloud.totalKwh.toLocaleString() + ' kWh'
          }
        />
        <Row
          label="Report received"
          value={
            cloud
              ? observed(cloud.receivedAt, now, true)
              : 'Awaiting first report'
          }
        />
      </View>
      <View style={s.card}>
        <Text style={s.h2}>Local Wi-Fi logger</Text>
        <Text style={s.body}>
          {hasLocal && status === 'identity_mismatch'
            ? 'The logger at the saved address reported a different serial. Check the address for this inverter on its Wi-Fi network.'
            : hasLocal
            ? 'The app reconnects to your verified logger when it is reachable on Wi-Fi.'
            : 'Connect to the logger on your home Wi-Fi for three-second power readings and detailed local history.'}
        </Text>
        <Action
          title={hasLocal ? 'Update logger IP' : 'Find on Wi-Fi'}
          onPress={pair}
        />
      </View>
    </ScrollView>
  );
}
function useCloudDeviceReport(): DeviceReportData {
  const { cloud, cloudError, cloudRetryAt, offlineResponseAt, account } = useCloud();
  const now = useContext(ClockContext);
  const report = cloud && cloud.serial === account?.serial ? cloud : null;
  const source = account ? 'Growatt Cloud · ' + account.serial : 'Growatt Cloud';
  const time = report ? reportTime(report, now) : null;
  return {
    source,
    cloud: true,
    groups: cloudReportGroups(report, account?.serial),
    groupTime: group => group.rows.length && group.id !== 'identity' ? time : null,
    notice: (
      <>
        {!!cloudError && !offlineResponseAt && <Note error={!cloudRetryAt}>{cloudError}</Note>}
        {!report && <Text style={s.small}>Awaiting the first cloud report for this inverter.</Text>}
      </>
    ),
  };
}

export function CloudDetails({ controls, onOpenConnectionHistory }: {
  controls: React.ReactNode;
  onOpenConnectionHistory?: () => void;
}) {
  const report = useCloudDeviceReport();
  return <DeviceReport key={report.source} report={report} controls={controls} onOpenConnectionHistory={onOpenConnectionHistory} />;
}

export function CloudEquipmentDetails({ equipment }: { equipment: Equipment }) {
  const report = useCloudDeviceReport();
  return <EquipmentReport key={report.source} report={report} equipment={equipment} />;
}
const a = StyleSheet.create({
  regions: { flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
  region: {
    paddingVertical: 10,
    paddingHorizontal: 10,
    minHeight: 44,
    justifyContent: 'center',
    borderRadius: 10,
    backgroundColor: palette.page,
  },
  chosen: { backgroundColor: palette.navy },
  white: { color: 'white', fontWeight: '700' },
  device: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: palette.page,
    padding: 13,
    borderRadius: 10,
    minHeight: 50,
  },

});
