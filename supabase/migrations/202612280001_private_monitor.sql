create schema growatt_private;
revoke all on schema growatt_private from public, anon, authenticated;
create table growatt_private.collector (
  singleton boolean primary key default true check (singleton),
  token_sha256 text not null check (length(token_sha256) = 64)
);
create table growatt_private.samples (
  sampled_at timestamptz primary key,
  ac_w double precision not null,
  pv_w double precision not null,
  daily_kwh double precision,
  energy_at timestamptz,
  grid_hz double precision not null,
  phase_v double precision not null,
  state integer not null
);
create table growatt_private.events (
  id uuid primary key,
  kind text not null check (kind in ('fault', 'warning')),
  code integer not null,
  subcode integer not null,
  started_at timestamptz not null,
  last_seen_at timestamptz not null,
  ended_at timestamptz
);
alter table growatt_private.collector enable row level security;
alter table growatt_private.samples enable row level security;
alter table growatt_private.events enable row level security;
revoke all on all tables in schema growatt_private from public, anon, authenticated;

create function growatt_private.ingest(records jsonb)
returns integer language plpgsql security definer set search_path = ''
as $body$
declare
  token text := current_setting('request.headers', true)::jsonb ->> 'x-growatt-token';
  item jsonb;
  data jsonb;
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

-- PostgREST exposes the invoker wrapper. The collector credential is checked
-- before any writes, and API roles have no direct table privileges.
create function public.ingest_growatt_batch(records jsonb)
returns integer language sql security invoker set search_path = ''
as $body$ select growatt_private.ingest(records) $body$;
revoke all on function growatt_private.ingest(jsonb) from public, anon, authenticated;
revoke all on function public.ingest_growatt_batch(jsonb) from public, anon, authenticated;
grant usage on schema growatt_private to anon;
grant execute on function growatt_private.ingest(jsonb) to anon;
grant execute on function public.ingest_growatt_batch(jsonb) to anon;
