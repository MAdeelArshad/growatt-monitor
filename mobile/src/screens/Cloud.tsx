import React, { createContext, useContext, useState } from 'react';
import {
  FlatList,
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
  type Region,
  type useGrowattCloud,
} from '../cloud/useGrowattCloud';
import { observed } from '../../../web/format';
import { GroupCard, Rows } from './Device';
import {
  Action,
  Brand,
  ClockContext,
  Icon,
  Note,
  palette,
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
              : 'Use the token from your Growatt owner account to find your inverter.'}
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
export function CloudOverview({
  pair,
  details,
  hasLocal,
}: {
  pair: () => void;
  details: () => void;
  hasLocal: boolean;
}) {
  const { cloud, cloudError, account } = useCloud();
  const { status } = useData();
  const now = useContext(ClockContext);
  const at = cloud?.at ? observed(cloud.at, now, true) : cloud?.plantTime;
  const stamp = cloud?.at ? 'Measured ' : 'Plant time ';
  return (
    <ScrollView style={s.page} contentContainerStyle={s.container}>
      <View style={s.titleSpace}>
        <Text accessibilityRole="header" style={s.title}>
          Overview
        </Text>
        <Text selectable style={s.body}>
          Inverter {account?.serial}
        </Text>
      </View>
      <View style={a.cloudHero}>
        <View style={s.between}>
          <Text style={a.heroHead}>Reported AC output</Text>
          <Text style={a.cloudBadge}>Growatt Cloud</Text>
        </View>
        <Text style={a.power}>
          {cloud?.acW == null ? '—' : (cloud.acW / 1000).toFixed(2)}{' '}
          <Text style={a.unit}>kW</Text>
        </Text>
        <Text style={a.heroSmall}>
          {at
            ? stamp + at
            : cloud
            ? 'Measurement time unavailable'
            : 'Awaiting first cloud reading'}
        </Text>
      </View>
      {!!cloudError && (
        <Note error>
          {cloudError}
          {cloud ? ' Showing the last saved cloud report.' : ''}
        </Note>
      )}
      {cloud && (
        <View style={s.card}>
          <Text style={s.h2}>Cloud report</Text>
          {cloud.todayKwh != null && (
            <Row
              label="Daily energy at last report"
              value={cloud.todayKwh.toLocaleString() + ' kWh'}
            />
          )}
          {cloud.totalKwh != null && (
            <Row
              label="Lifetime generation"
              value={cloud.totalKwh.toLocaleString() + ' kWh'}
            />
          )}
          <Row
            label="Report received"
            value={observed(cloud.receivedAt, now, true)}
          />
          <Action title="View reported details" secondary onPress={details} />
        </View>
      )}
      <View style={s.card}>
        <Text style={s.h2}>Local Wi-Fi logger</Text>
        <Text style={s.body}>
          {hasLocal && status === 'identity_mismatch'
            ? 'The logger at the saved address reported a different serial. Find your inverter again on its Wi-Fi network.'
            : hasLocal
            ? 'The app reconnects to your verified logger when it is reachable on Wi-Fi.'
            : 'Connect to the logger on your home Wi-Fi for three-second power readings and detailed local history.'}
        </Text>
        <Action title="Find on Wi-Fi" onPress={pair} />
      </View>
    </ScrollView>
  );
}
export function CloudDetails({ controls }: { controls: React.ReactNode }) {
  const { cloud, cloudError, account } = useCloud();
  const now = useContext(ClockContext);
  return (
    <FlatList
      contentContainerStyle={s.container}
      style={s.page}
      data={cloud?.groups ?? []}
      keyExtractor={g => g.id}
      renderItem={({ item }) => (
        <GroupCard group={item}>
          {!!item.source && <Text style={s.small}>{item.source}</Text>}
          {item.at && (
            <Text style={s.small}>Reported {observed(item.at, now, true)}</Text>
          )}
          <Rows group={item} />
        </GroupCard>
      )}
      ListHeaderComponent={
        <View style={s.gap}>
          <Text accessibilityRole="header" style={s.title}>
            Device details
          </Text>
          <Text style={s.body}>Growatt Cloud · {account?.serial}</Text>
          {!!cloud && (
            <Text style={s.small}>
              {cloud.at
                ? 'Last reported ' + observed(cloud.at, now, true)
                : cloud.plantTime
                ? 'Plant time ' + cloud.plantTime
                : 'Measurement time unavailable'}
            </Text>
          )}
          {!!cloudError && <Note error>{cloudError}</Note>}
        </View>
      }
      ListEmptyComponent={
        <Text style={s.body}>
          Growatt has not returned device measurements.
        </Text>
      }
      ListFooterComponent={<>{controls}</>}
    />
  );
}
export function CloudEvents() {
  const { cloud, cloudError } = useCloud();
  return (
    <FlatList
      contentContainerStyle={s.container}
      style={s.page}
      data={cloud?.alarms ?? []}
      keyExtractor={(event, i) =>
        [event.code, event.started, event.ended, i].join('-')
      }
      ListHeaderComponent={
        <View style={s.gap}>
          <Text accessibilityRole="header" style={s.title}>
            Fault history
          </Text>
          <Text style={s.body}>
            Growatt Cloud alarms
            {cloud?.alarmDay ? ' for ' + cloud.alarmDay : ''}
          </Text>
          {!!cloudError && <Note error>{cloudError}</Note>}
          {!!cloud?.alarmError && <Note error>{cloud.alarmError}</Note>}
        </View>
      }
      renderItem={({ item }) => (
        <View style={s.card}>
          <Text style={s.h2}>{item.message || 'Reported alarm'}</Text>
          {item.code != null && (
            <Row label="Alarm code" value={String(item.code)} />
          )}
          {item.started && <Row label="Reported start" value={item.started} />}
          {item.ended && <Row label="Reported end" value={item.ended} />}
        </View>
      )}
      ListEmptyComponent={
        <View style={s.card}>
          <Text style={s.h3}>
            {cloud?.alarms == null
              ? 'Cloud alarms unavailable'
              : 'No alarms reported for this date'}
          </Text>
        </View>
      }
    />
  );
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
  cloudHero: {
    backgroundColor: palette.navy,
    padding: 21,
    borderRadius: 21,
    gap: 7,
  },
  heroHead: { color: 'white', fontSize: 18, fontWeight: '600' },
  cloudBadge: { color: palette.gold, fontWeight: '600', fontSize: 13 },
  heroSmall: { color: '#d6e3ec', fontSize: 14 },
  power: {
    color: 'white',
    fontWeight: '600',
    fontSize: 52,
    fontVariant: ['tabular-nums'],
    letterSpacing: -2.2,
  },
  unit: { color: '#d6e3ec', fontSize: 23, letterSpacing: 0 },
});
