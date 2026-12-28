import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { Target } from '../model/useMonitor';
import { Action, Brand, Icon, Note, palette, s, useData } from './ui';

export function EquipmentPlate() {
  return (
    <View style={p.plate}>
      <View style={p.plateCopy}>
        <Text style={p.make}>Growatt</Text>
        <Text style={p.model}>MOD{'\n'}10KTL3-X</Text>
        <Text style={p.logger}>ShineWiFi-X logger</Text>
      </View>
      <Image
        accessible={false}
        source={require('./assets/inverter.png')}
        resizeMode="contain"
        style={p.inverter}
      />
    </View>
  );
}

export function Pairing({
  serial,
  onDone,
  onClose,
}: {
  serial: string;
  onDone: () => void;
  onClose?: () => void;
}) {
  const { target, ready, scan, connect, cancelScan, progress, status } =
    useData();
  const [host, setHost] = useState(
    target?.serial === serial ? target.host : '',
  );
  const [manual, setManual] = useState(false);
  const [matches, setMatches] = useState<Target[]>([]);
  const [busy, setBusy] = useState<'search' | 'connect' | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const task = useRef(0);
  const cancel = useRef(cancelScan);
  cancel.current = cancelScan;
  useEffect(
    () => () => {
      task.current++;
      cancel.current();
    },
    [],
  );

  async function find() {
    if (busy) return;
    Keyboard.dismiss();
    const id = ++task.current;
    setBusy('search');
    setMatches([]);
    setError('');
    setMessage('');
    try {
      const results = await scan(serial.trim());
      if (id !== task.current) return;
      const verified = results.filter(result => result.serial === serial);
      setMatches(verified);
      if (!verified.length)
        setMessage(
          'No matching inverter found. Check the serial number and Wi-Fi connection, or enter the logger IP address.',
        );
    } catch (err) {
      if (id === task.current)
        setError(
          err instanceof Error
            ? err.message
            : 'The Wi-Fi search failed. Try the logger IP address.',
        );
    } finally {
      if (id === task.current) setBusy(null);
    }
  }
  async function pair(candidate: Target) {
    if (busy) return;
    if (candidate.serial !== serial) {
      setError('Choose the inverter selected in your Growatt account.');
      return;
    }
    if (!candidate.host.trim()) {
      setError('Enter the logger’s local IP address.');
      return;
    }
    Keyboard.dismiss();
    const id = ++task.current;
    setBusy('connect');
    setError('');
    setMessage('');
    try {
      await connect(candidate);
      if (id === task.current) onDone();
    } catch (err) {
      if (id === task.current)
        setError(
          err instanceof Error
            ? err.message
            : 'Could not verify this inverter. Check the address and serial number.',
        );
    } finally {
      if (id === task.current) setBusy(null);
    }
  }
  function stop() {
    task.current++;
    cancelScan();
    setBusy(null);
    setMessage('Search cancelled.');
  }
  return (
    <KeyboardAvoidingView
      style={s.page}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={s.container}
      >
        <View style={s.between}>
          <Brand />
          {onClose && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close inverter setup"
              onPress={onClose}
              style={s.linkTouch}
            >
              <Icon name="close" />
            </Pressable>
          )}
        </View>
        <EquipmentPlate />
        <View style={s.titleSpace}>
          <Text accessibilityRole="header" style={s.title}>
            Connect your inverter
          </Text>
          <Text style={s.body}>
            Join the same Wi-Fi as your ShineWiFi-X logger. Check that the
            selected inverter serial matches its equipment label.
          </Text>
        </View>
        <View style={s.card}>
          <Text style={s.h3}>Inverter serial number</Text>
          <Text
            selectable
            accessibilityLabel={'Inverter serial number ' + serial}
            style={p.serial}
          >
            {serial}
          </Text>
          <Action
            title={busy === 'search' ? 'Searching Wi-Fi…' : 'Find on Wi-Fi'}
            disabled={!ready || !!busy}
            onPress={find}
          />
          {busy === 'search' && (
            <View style={s.gap}>
              <View style={s.inline}>
                <ActivityIndicator color={palette.blue} />
                <Text style={s.body}>
                  {progress
                    ? 'Checked ' +
                      progress.checked +
                      ' of ' +
                      progress.total +
                      ' addresses'
                    : 'Looking for your logger…'}
                </Text>
              </View>
              <Action title="Cancel search" secondary onPress={stop} />
            </View>
          )}
          {matches.length > 0 && (
            <View style={s.gap}>
              <Text style={s.h3}>
                Matching inverter{matches.length === 1 ? '' : 's'}
              </Text>
              {matches.map(candidate => (
                <Pressable
                  key={candidate.host}
                  accessibilityRole="button"
                  disabled={!!busy}
                  onPress={() => pair(candidate)}
                  style={p.match}
                >
                  <View style={s.grow}>
                    <Text style={s.h3}>{candidate.serial}</Text>
                    <Text style={s.small}>{candidate.host}</Text>
                  </View>
                  <Text style={s.link}>Connect</Text>
                </Pressable>
              ))}
            </View>
          )}
          {busy === 'connect' && (
            <Text accessibilityLiveRegion="polite" style={s.body}>
              Verifying inverter identity…
            </Text>
          )}
          {!!error && <Note error>{error}</Note>}
          {!!message && <Note>{message}</Note>}
          {status === 'storage_error' && (
            <Note error>
              Local storage is unavailable. Reopen the app to load saved devices
              and history.
            </Note>
          )}
        </View>
        <View style={s.card}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Enter IP address manually"
            accessibilityState={{ expanded: manual }}
            onPress={() => setManual(!manual)}
            style={p.manual}
          >
            <Text style={[s.h3, s.grow]}>Enter IP address manually</Text>
            <Icon name={manual ? 'down' : 'right'} size={17} />
          </Pressable>
          {manual && (
            <>
              <Text style={s.small}>
                Use the ShineWiFi-X logger’s IPv4 address from your router’s
                connected devices.
              </Text>
              <TextInput
                accessibilityLabel="Logger IP address"
                placeholder="192.168.1.42"
                placeholderTextColor={palette.muted}
                value={host}
                onChangeText={setHost}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType={
                  Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'default'
                }
                returnKeyType="go"
                editable={!busy}
                onSubmitEditing={() =>
                  pair({ host: host.trim(), serial: serial.trim() })
                }
                style={s.field}
              />
              <Action
                title="Connect by IP"
                secondary
                disabled={!ready || !!busy}
                onPress={() =>
                  pair({ host: host.trim(), serial: serial.trim() })
                }
              />
            </>
          )}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
const p = StyleSheet.create({
  plate: {
    backgroundColor: palette.navy,
    borderRadius: 21,
    flexDirection: 'row',
    padding: 22,
    alignItems: 'center',
    minHeight: 178,
    gap: 12,
  },
  plateCopy: { flex: 1, gap: 5 },
  make: { fontSize: 15, color: palette.gold, fontWeight: '600' },
  model: {
    fontSize: 31,
    fontWeight: '700',
    lineHeight: 33,
    letterSpacing: -0.9,
    color: 'white',
  },
  logger: { fontSize: 14, color: '#d6e3ee', marginTop: 5 },
  serial: { fontSize: 20, fontWeight: '600', color: palette.ink },
  inverter: { width: '37%', height: 147 },
  manual: { minHeight: 45, flexDirection: 'row', alignItems: 'center', gap: 8 },
  match: {
    padding: 12,
    backgroundColor: palette.mint,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
});
