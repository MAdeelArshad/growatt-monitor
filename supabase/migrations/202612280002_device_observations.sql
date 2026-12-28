create table growatt_private.device_observations (
  group_id text not null,
  observed_at timestamptz not null,
  values_json jsonb not null,
  primary key (group_id, observed_at)
);
alter table growatt_private.device_observations enable row level security;
revoke all on growatt_private.device_observations from public, anon, authenticated;

-- Preserve the existing RPC signature, privileges, and handling of queued legacy records.
-- Only numeric measurement fields can enter the observation table through this RPC.
create or replace function growatt_private.ingest(records jsonb)
returns integer language plpgsql security definer set search_path = ''
as $body$
declare
  token text := current_setting('request.headers', true)::jsonb ->> 'x-growatt-token';
  item jsonb;
  data jsonb;
  allowed_keys text[];
  readings jsonb;
begin
  if token is null or length(token) <> 64 or not exists (
    select 1 from growatt_private.collector
    where token_sha256 = encode(sha256(convert_to(token, 'UTF8')), 'hex')
  ) then
    raise insufficient_privilege using message = 'Invalid collector credential';
  end if;
  if jsonb_typeof(records) is distinct from 'array' then
    raise data_exception using message = 'Expected a collection of records';
  end if;
  if jsonb_array_length(records) not between 1 and 200 then
    raise data_exception using message = 'Invalid batch size';
  end if;
  for item in select value from jsonb_array_elements(records) loop
    data := item -> 'payload';
    case item ->> 'kind'
      when 'sample' then
        insert into growatt_private.samples
          (sampled_at, ac_w, pv_w, daily_kwh, energy_at, grid_hz, phase_v, state)
        values (
          (data ->> 'at')::timestamptz, (data ->> 'acW')::double precision,
          (data ->> 'pvW')::double precision, (data ->> 'todayKwh')::double precision,
          (data ->> 'energyAt')::timestamptz, (data ->> 'gridHz')::double precision,
          (data ->> 'phaseV')::double precision, (data ->> 'state')::integer
        ) on conflict (sampled_at) do nothing;
      when 'observation' then
        readings := data -> 'values';
        allowed_keys := case data ->> 'groupId'
          when 'solar' then array['pv1V','pv1A','pv1W','pv2V','pv2A','pv2W']
          when 'grid' then array['rV','rA','rVA','sV','sA','sVA','tV','tA','tVA','rsV','stV','trV']
          when 'energy' then array['todayKwh','totalKwh','runSeconds','pv1TodayKwh','pv1TotalKwh','pv2TodayKwh','pv2TotalKwh']
          when 'inverter' then array['pvTotalKwh','inverterC','ipmC','boostC','pBusV','nBusV','powerFactorRaw','reportedPercent','maxW','derating']
          when 'protection' then array['insulationKohm','rDciMa','sDciMa','tDciMa','residualMa']
          when 'diagnostics' then array['fanBits','apparentVA','reactiveVar','nominalVar','reactiveTotalRaw','afci','fftA','fftB']
          when 'codes' then array['fault','faultSub','warning','warningSub','warningBitsHigh']
        end;
        if allowed_keys is null or jsonb_typeof(readings) is distinct from 'object' then
          raise data_exception using message = 'Unknown measurement group';
        end if;
        if readings = '{}'::jsonb or readings - allowed_keys <> '{}'::jsonb or exists (
          select 1 from jsonb_each(readings) where jsonb_typeof(value) <> 'number'
        ) then
          raise data_exception using message = 'Invalid measurement fields';
        end if;
        insert into growatt_private.device_observations(group_id, observed_at, values_json)
        values (data ->> 'groupId', (data ->> 'at')::timestamptz, readings)
        on conflict (group_id, observed_at) do nothing;
      when 'event' then
        insert into growatt_private.events as previous
          (id, kind, code, subcode, started_at, last_seen_at, ended_at)
        values (
          (data ->> 'id')::uuid, data ->> 'kind', (data ->> 'code')::integer,
          (data ->> 'subcode')::integer, (data ->> 'startedAt')::timestamptz,
          (data ->> 'lastSeenAt')::timestamptz, (data ->> 'endedAt')::timestamptz
        ) on conflict (id) do update
          set last_seen_at = greatest(previous.last_seen_at, excluded.last_seen_at),
              ended_at = coalesce(previous.ended_at, excluded.ended_at);
      else
        raise data_exception using message = 'Unknown record kind';
    end case;
  end loop;
  return jsonb_array_length(records);
end
$body$;
