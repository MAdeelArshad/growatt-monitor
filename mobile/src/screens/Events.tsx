import React from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import type { FaultEvent } from '../model/useMonitor';
import { describeCode } from '../../../web/fault-codes';
import { observed } from '../../../web/format';
import { FaultSummary } from './Overview';
import { palette, Row, s, useConnection, useData } from './ui';

function EventCard({ event, now }: { event: FaultEvent; now: number }) {
  const open = !event.endedAt;
  return (
    <View style={s.card}>
      <View style={s.between}>
        <Text style={s.h3}>
          {event.kind === 'fault' ? 'Fault' : 'Warning'} {event.code} /{' '}
          {event.subcode}
        </Text>
        <Text style={[e.badge, open && e.open]}>
          {open ? 'Observed open' : 'Cleared'}
        </Text>
      </View>
      <Text style={s.h2}>{describeCode(event.kind, event.code)}</Text>
      <View>
        <Row
          label="First observed"
          value={observed(event.startedAt, now, true)}
        />
        <Row
          label="Last confirmed"
          value={observed(event.lastSeenAt, now, true)}
        />
        <Row
          label="First observed clear"
          value={
            event.endedAt
              ? observed(event.endedAt, now, true)
              : 'Awaiting clear'
          }
        />
      </View>
    </View>
  );
}
export function Events() {
  const local = useData();
  const { now } = useConnection();
  const data = local.events;
  return (
    <FlatList
      style={s.page}
      contentContainerStyle={s.container}
      data={data}
      keyExtractor={event => event.id}
      renderItem={({ item }) => <EventCard event={item} now={now} />}
      ListHeaderComponent={
        <View style={s.gap}>
          <Text accessibilityRole="header" style={s.title}>
            Fault history
          </Text>
          <Text style={s.body}>Recorded on this phone</Text>
          <View style={s.card}>
            <FaultSummary />
            <Text style={s.small}>
              {local.since
                ? 'Monitoring since ' + observed(local.since, now, true)
                : 'Waiting for the first local observation.'}
            </Text>
          </View>
        </View>
      }
      ListEmptyComponent={
        <View style={s.card}>
          <Text style={s.h3}>No events recorded</Text>
          <Text style={s.body}>
            Faults and warnings appear here when this phone observes their codes
            on the local logger.
          </Text>
        </View>
      }
    />
  );
}
const e = StyleSheet.create({
  badge: {
    backgroundColor: palette.page,
    color: palette.muted,
    fontSize: 13,
    fontWeight: '600',
    paddingVertical: 5,
    paddingHorizontal: 9,
    borderRadius: 8,
    overflow: 'hidden',
  },
  open: { backgroundColor: palette.amber, color: palette.rust },
});
