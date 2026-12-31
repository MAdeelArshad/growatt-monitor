import React, {useState} from 'react';
import {Keyboard, Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import {isPanelCounts} from '../../../server/panel-counts';
import {validRatings, type SolarInput} from '../model/panelSettings';
import {Action, Note, s, useData} from './ui';

const inputs: SolarInput[] = ['pv1', 'pv2'];
type Fields = Record<SolarInput, string>;
const blank = {pv1: '', pv2: ''};

function parse(value: string, rating = false) {
  const trimmed = value.trim().replace(',', '.');
  if (!trimmed) return null;
  const pattern = rating ? /^(?:\d+(?:\.\d*)?|\.\d+)$/ : /^\d+$/;
  return pattern.test(trimmed) ? Number(trimmed) : NaN;
}

export function PanelSettingsEditor() {
  const {counts, saveCounts} = useData();
  const [editing, setEditing] = useState(false);
  const [panels, setPanels] = useState<Fields>(blank);
  const [ratings, setRatings] = useState<Fields>(blank);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  function edit() {
    setPanels({pv1: String(counts.pv1 ?? ''), pv2: String(counts.pv2 ?? '')});
    setRatings({pv1: String(counts.ratedWatts?.pv1 ?? ''), pv2: String(counts.ratedWatts?.pv2 ?? '')});
    setError('');
    setSaved(false);
    setEditing(true);
  }

  async function save() {
    if (busy) return;
    const next = {
      pv1: parse(panels.pv1), pv2: parse(panels.pv2),
      ratedWatts: {pv1: parse(ratings.pv1, true), pv2: parse(ratings.pv2, true)},
    };
    if (!isPanelCounts(next)) return setError('Use positive whole numbers for panel counts, or leave them blank.');
    if (!validRatings(next.ratedWatts)) return setError('Use positive watts per panel, or leave the rating blank.');
    Keyboard.dismiss();
    setBusy(true);
    setError('');
    try {
      await saveCounts(next);
      setEditing(false);
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save panel settings.');
    } finally {
      setBusy(false);
    }
  }

  if (!editing) return (
    <View style={styles.actions}>
      <Pressable accessibilityRole="button" accessibilityLabel="Panel settings" onPress={edit} style={s.linkTouch}>
        <Text style={s.link}>Panel settings</Text>
      </Pressable>
      {saved && <Text accessibilityLiveRegion="polite" style={s.small}>Saved</Text>}
    </View>
  );

  return (
    <View style={s.gap}>
      <Text style={s.h3}>Panel settings</Text>
      <Text style={s.small}>Use the watts printed on one panel in each string. Leave unknown values blank.</Text>
      {inputs.map(key => (
        <View key={key} style={s.gap}>
          <Text style={s.h3}>{key.toUpperCase()}</Text>
          <View style={styles.fields}>
            <View style={styles.field}>
              <Text style={s.small}>Panel count</Text>
              <TextInput accessibilityLabel={key.toUpperCase() + ' panel count'} value={panels[key]}
                inputMode="numeric" editable={!busy} returnKeyType="done" style={s.field}
                onChangeText={text => setPanels(previous => ({...previous, [key]: text}))} />
            </View>
            <View style={styles.field}>
              <Text style={s.small}>Rated W per panel</Text>
              <TextInput accessibilityLabel={key.toUpperCase() + ' rated watts per panel'} value={ratings[key]}
                inputMode="decimal" editable={!busy} returnKeyType="done" style={s.field}
                onChangeText={text => setRatings(previous => ({...previous, [key]: text}))} />
            </View>
          </View>
        </View>
      ))}
      {!!error && <Note error>{error}</Note>}
      <View style={styles.actions}>
        <Action title={busy ? 'Saving…' : 'Save panel settings'} onPress={save} disabled={busy} />
        <Action title="Cancel" secondary onPress={() => setEditing(false)} disabled={busy} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fields: {flexDirection: 'row', flexWrap: 'wrap', gap: 10},
  field: {flexGrow: 1, flexBasis: 115},
  actions: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center'},
});
