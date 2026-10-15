-- Part A: physical-device-only temporary sessions and capture-generation isolation.
-- No credentials are rotated; only devices paired at rollout receive legacy compatibility.
create table private.device_pairing_state (
  device_id uuid primary key references public.devices(id) on delete cascade,
  pairing_generation integer not null default 1 check (pairing_generation > 0),
  legacy_ingestion_allowed boolean not null default false,
  enforcement_activated_at timestamptz,
  last_state_request_at timestamptz,
  last_unpaired_caregiver_id uuid
);
insert into private.device_pairing_state(device_id,legacy_ingestion_allowed)
select id,paired_patient_id is not null and status='active' from public.devices;
alter table private.pairing_codes add column pairing_generation integer check (pairing_generation > 0);
alter table private.pairing_codes add column session_nonce uuid;
alter table private.device_pairing_state enable row level security;
alter table private.device_pairing_state force row level security;
alter table private.pairing_codes enable row level security;
alter table private.pairing_codes force row level security;
alter table private.device_credentials enable row level security;
alter table private.device_credentials force row level security;
revoke all on private.device_pairing_state,private.pairing_codes,private.device_credentials
  from public,anon,authenticated,service_role;

-- Snapshot UUIDs deliberately have no cascading FK: historical ownership is immutable,
-- including after an account/patient deletion. Unknown pre-rollout provenance stays NULL.
alter table public.device_measurements add column patient_id uuid;
alter table public.device_measurements add column caregiver_id uuid;
alter table public.device_measurements add column pairing_generation integer check (pairing_generation > 0);
with evidence as (
  select source_measurement_id as id,patient_id from public.care_alerts
  union select source_measurement_id,patient_id from private.personalized_anomaly_evaluations
), proven as (
  select id,min(patient_id::text)::uuid as patient_id from evidence
  group by id having count(distinct patient_id)=1
)
update public.device_measurements m set patient_id=p.id,caregiver_id=p.caregiver_id,pairing_generation=1
from proven e join public.patients p on p.id=e.patient_id where m.id=e.id and m.patient_id is null;
update public.device_measurements m set patient_id=p.id,caregiver_id=p.caregiver_id,pairing_generation=1
from public.devices d join public.patients p on p.id=d.paired_patient_id
where m.device_id=d.id and m.patient_id is null and m.received_at>=d.paired_at
  and not exists(select 1 from public.care_alerts a where a.source_measurement_id=m.id)
  and not exists(select 1 from private.personalized_anomaly_evaluations e where e.source_measurement_id=m.id);
create index device_measurements_snapshot_owner_idx
on public.device_measurements(caregiver_id,device_id,measured_at desc);
drop policy device_measurements_select_owned on public.device_measurements;
create policy device_measurements_select_owned on public.device_measurements for select to authenticated
using (caregiver_id=(select auth.uid()));

create function private.carelink_pairing_transition() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='INSERT' then
    insert into private.device_pairing_state(device_id) values(new.id);
  elsif old.paired_patient_id is distinct from new.paired_patient_id then
    if old.paired_patient_id is not null then
      if new.paired_patient_id is not null then
        raise exception 'unpair required before transfer';
      end if;
      new.paired_at:=null;
      update private.device_pairing_state set pairing_generation=pairing_generation+1,
        legacy_ingestion_allowed=false,enforcement_activated_at=coalesce(enforcement_activated_at,clock_timestamp()),
        last_unpaired_caregiver_id=(select caregiver_id from public.patients where id=old.paired_patient_id)
      where device_id=old.id;
      update private.pairing_codes set locked_at=coalesce(locked_at,clock_timestamp())
      where device_id=old.id and consumed_at is null;
      -- Invalidate the device's derived cache, not readings, alerts, insights or evaluations.
      -- The unchanged algorithm rebuilds a new baseline solely from the new pairing.
      delete from public.personalized_baselines where device_id=old.id;
    else
      update private.device_pairing_state set last_unpaired_caregiver_id=null where device_id=new.id;
    end if;
  end if;
  return new;
end $$;
create trigger carelink_pairing_initialize after insert on public.devices
for each row execute function private.carelink_pairing_transition();
create trigger carelink_pairing_transition before update of paired_patient_id on public.devices
for each row execute function private.carelink_pairing_transition();

create function private.carelink_measurement_snapshot() returns trigger
language plpgsql security definer set search_path='' as $$
declare v_patient uuid;v_caregiver uuid;v_generation integer;
begin
  if tg_op='UPDATE' then
    if row(old.device_id,old.patient_id,old.caregiver_id,old.pairing_generation)
       is distinct from row(new.device_id,new.patient_id,new.caregiver_id,new.pairing_generation) then
      raise exception 'measurement ownership is immutable';
    end if;
    return new;
  end if;
  -- Device lock is shared with pair/unpair/ingestion/analysis. No transfer can race an insert.
  select d.paired_patient_id,p.caregiver_id,s.pairing_generation into v_patient,v_caregiver,v_generation
  from public.devices d join private.device_pairing_state s on s.device_id=d.id
  join public.patients p on p.id=d.paired_patient_id where d.id=new.device_id for update of d;
  if v_patient is null then raise exception 'device must be paired'; end if;
  if (new.patient_id is not null and new.patient_id<>v_patient)
     or (new.caregiver_id is not null and new.caregiver_id<>v_caregiver)
     or (new.pairing_generation is not null and new.pairing_generation<>v_generation) then
    raise exception 'capture generation mismatch';
  end if;
  new.patient_id:=v_patient;new.caregiver_id:=v_caregiver;new.pairing_generation:=v_generation;
  return new;
end $$;
create trigger carelink_measurement_snapshot before insert or update on public.device_measurements
for each row execute function private.carelink_measurement_snapshot();

-- Recover the same code using a random nonce AND the authenticated physical-device
-- credential as HMAC key. Database records contain only bcrypt + nonce, never the code
-- or any decryptable copy/key. Use rejection sampling to avoid modulo bias.
create function private.carelink_session_code(p_credential text,p_nonce uuid,p_generation integer)
returns text language plpgsql immutable security invoker set search_path='' as $$
declare v_bytes bytea;v_value bigint;v_counter integer:=0;
begin
  loop
    v_bytes:=extensions.hmac('carelink-pairing-v1:'||p_nonce::text||':'||p_generation||':'||v_counter,p_credential,'sha256');
    v_value:=get_byte(v_bytes,0)::bigint*16777216+get_byte(v_bytes,1)::bigint*65536+
      get_byte(v_bytes,2)::bigint*256+get_byte(v_bytes,3)::bigint;
    if v_value<4294000000 then return lpad((v_value%1000000)::text,6,'0'); end if;
    v_counter:=v_counter+1;
  end loop;
end $$;

create function public.carelink_device_pairing_state(
  p_device_identifier text,p_device_credential text,
  p_activate_generation_protocol boolean default false,p_expected_generation integer default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare v_device public.devices;v_hash text;v_state private.device_pairing_state;
  v_has_active_credential boolean;v_matches boolean;
  v_session private.pairing_codes;v_code text;v_now timestamptz:=clock_timestamp();
begin
  if p_device_identifier is null or p_device_identifier !~ '^CL-[A-Z0-9]{12}$'
     or p_device_credential is null or p_device_credential !~ '^[a-f0-9]{64}$' then
    return jsonb_build_object('ok',false,'error_code','DEVICE_AUTH_FAILED');
  end if;
  select d.* into v_device from public.devices d where d.device_identifier=p_device_identifier for update;
  select credential_hash into v_hash from private.device_credentials
  where device_id=v_device.id and revoked_at is null;
  v_has_active_credential:=v_hash is not null;
  -- Equal-cost bcrypt work even for an unknown/revoked identifier. The fallback
  -- hash is never sufficient to authenticate; existence/status are separate gates.
  v_hash:=coalesce(v_hash,(select credential_hash from private.device_credentials order by id limit 1));
  v_matches:=extensions.crypt(p_device_credential,v_hash)=v_hash;
  if v_device.id is null or v_device.status<>'active' or not v_has_active_credential
     or not coalesce(v_matches,false) then
    return jsonb_build_object('ok',false,'error_code','DEVICE_AUTH_FAILED');
  end if;
  select * into v_state from private.device_pairing_state where device_id=v_device.id;
  if v_state.last_state_request_at>v_now-interval '2 seconds' then
    return jsonb_build_object('ok',false,'error_code','RATE_LIMITED','retry_after_seconds',2);
  end if;
  update private.device_pairing_state set last_state_request_at=v_now where device_id=v_device.id;
  -- Optional conditional paired check: allows deployment verification without ever
  -- creating a session, even if an independent unpair races the status request.
  if p_expected_generation is not null and (v_device.paired_patient_id is null
      or p_expected_generation<>v_state.pairing_generation) then
    return jsonb_build_object('ok',false,'error_code','GENERATION_MISMATCH');
  end if;
  if p_activate_generation_protocol then
    if v_device.paired_patient_id is null or p_expected_generation is distinct from v_state.pairing_generation then
      return jsonb_build_object('ok',false,'error_code','GENERATION_MISMATCH');
    end if;
    update private.device_pairing_state set legacy_ingestion_allowed=false,
      enforcement_activated_at=coalesce(enforcement_activated_at,v_now) where device_id=v_device.id;
    v_state.legacy_ingestion_allowed:=false;
  end if;
  if v_device.paired_patient_id is not null then
    return jsonb_build_object('ok',true,'protocol_version',1,'state','paired',
      'pairing_generation',v_state.pairing_generation,'generation_required',not v_state.legacy_ingestion_allowed);
  end if;
  select * into v_session from private.pairing_codes where device_id=v_device.id
  and consumed_at is null and locked_at is null for update;
  if v_session.id is null and exists(select 1 from private.pairing_codes where device_id=v_device.id
      and failed_attempts=5 and locked_at>v_now-interval '30 seconds') then
    return jsonb_build_object('ok',false,'error_code','RATE_LIMITED','retry_after_seconds',30);
  end if;
  if v_session.id is not null and (v_session.expires_at<=v_now or v_session.session_nonce is null
      or v_session.pairing_generation is distinct from v_state.pairing_generation) then
    update private.pairing_codes set locked_at=v_now where id=v_session.id;
    v_session.id:=null;
  end if;
  if v_session.id is null then
    v_session.session_nonce:=gen_random_uuid();
    v_code:=private.carelink_session_code(p_device_credential,v_session.session_nonce,v_state.pairing_generation);
    insert into private.pairing_codes(device_id,code_hash,expires_at,pairing_generation,session_nonce)
    values(v_device.id,extensions.crypt(v_code,extensions.gen_salt('bf',12)),v_now+interval '10 minutes',
      v_state.pairing_generation,v_session.session_nonce) returning * into v_session;
  else
    v_code:=private.carelink_session_code(p_device_credential,v_session.session_nonce,v_state.pairing_generation);
  end if;
  return jsonb_build_object('ok',true,'protocol_version',1,'state','unpaired',
    'pairing_generation',v_state.pairing_generation,'generation_required',true,
    'pairing_code',v_code,'expires_at',v_session.expires_at);
end $$;

create or replace function public.pair_carelink_device(p_user_id uuid,p_device_identifier text,p_pairing_code text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_device public.devices;v_code private.pairing_codes;v_patient uuid;v_generation integer;
begin
  if p_user_id is null or p_device_identifier is null or char_length(p_device_identifier)>40
     or p_pairing_code is null or char_length(p_pairing_code)>40 then return jsonb_build_object('ok',false);end if;
  select * into v_device from public.devices where device_identifier=upper(btrim(p_device_identifier)) for update;
  if v_device.id is null or v_device.status<>'active' or v_device.paired_patient_id is not null
     or not exists(select 1 from private.device_credentials where device_id=v_device.id and revoked_at is null)
     then return jsonb_build_object('ok',false);end if;
  select id into v_patient from public.patients where caregiver_id=p_user_id for update;
  if v_patient is null or exists(select 1 from public.devices where paired_patient_id=v_patient) then
    return jsonb_build_object('ok',false);end if;
  select pairing_generation into v_generation from private.device_pairing_state where device_id=v_device.id;
  select * into v_code from private.pairing_codes where device_id=v_device.id
    and consumed_at is null and locked_at is null for update;
  if v_code.id is null or v_code.expires_at<=clock_timestamp() or v_code.failed_attempts>=5
     or (v_code.pairing_generation is not null and v_code.pairing_generation<>v_generation)
     -- Legacy manufacturer codes remain usable only before the first transfer.
     or (v_code.pairing_generation is null and v_generation<>1) then return jsonb_build_object('ok',false);end if;
  if extensions.crypt(upper(btrim(p_pairing_code)),v_code.code_hash)<>v_code.code_hash then
    update private.pairing_codes set failed_attempts=failed_attempts+1,
      locked_at=case when failed_attempts+1>=5 then clock_timestamp() else null end where id=v_code.id;
    return jsonb_build_object('ok',false);
  end if;
  update public.devices set paired_patient_id=v_patient,paired_at=clock_timestamp() where id=v_device.id;
  update private.pairing_codes set consumed_at=clock_timestamp() where id=v_code.id;
  return jsonb_build_object('ok',true,'device_identifier',v_device.device_identifier);
exception when unique_violation then return jsonb_build_object('ok',false);
end $$;

create or replace function public.unpair_carelink_device(p_user_id uuid,p_device_id uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare v_device public.devices;
begin
  if p_user_id is null then return false;end if;
  select * into v_device from public.devices where id=p_device_id for update;
  if v_device.id is null then return false;end if;
  if v_device.paired_patient_id is null then
    return exists(select 1 from private.device_pairing_state where device_id=p_device_id
      and last_unpaired_caregiver_id=p_user_id);
  end if;
  if not exists(select 1 from public.patients where id=v_device.paired_patient_id and caregiver_id=p_user_id)
    then return false;end if;
  -- Transition trigger increments exactly once and locks sessions. Credential/status untouched.
  update public.devices set paired_patient_id=null,paired_at=null where id=p_device_id;
  return true;
end $$;

-- Keep the existing ingest validation, alert calls and idempotency implementation.
-- Insert an authenticated, whole-batch preflight before its first insert.
do $ingest$
declare v_sql text;v_anchor text:=' for v_item in select value from jsonb_array_elements(p_measurements) loop';
begin
  v_sql:=pg_get_functiondef('public.ingest_carelink_measurements(text,text,text,jsonb)'::regprocedure);
  if position(v_anchor in v_sql)=0 then raise exception 'unexpected ingest definition';end if;
  v_sql:=replace(v_sql,'if jsonb_typeof(p_measurements)', 'if p_measurements is null or jsonb_typeof(p_measurements)');
  v_sql:=replace(v_sql,v_anchor,$preflight$
 if not exists(select 1 from public.devices where id=v_device_id and paired_patient_id is not null) then
   return jsonb_build_object('ok',false,'error_code','DEVICE_UNPAIRED');
 end if;
 for v_item in select value from jsonb_array_elements(p_measurements) loop
   if jsonb_typeof(v_item)<>'object' then return jsonb_build_object('ok',false,'invalid_payload',true);end if;
   if v_item ? 'pairing_generation' then
     if jsonb_typeof(v_item->'pairing_generation')<>'number'
        or (v_item->>'pairing_generation')::numeric not between 1 and 2147483647
        or trunc((v_item->>'pairing_generation')::numeric)<>(v_item->>'pairing_generation')::numeric then
       return jsonb_build_object('ok',false,'invalid_payload',true);
     end if;
     if (v_item->>'pairing_generation')::numeric<>(select pairing_generation from private.device_pairing_state where device_id=v_device_id) then
       return jsonb_build_object('ok',false,'error_code','GENERATION_MISMATCH');
     end if;
   elsif not (select legacy_ingestion_allowed from private.device_pairing_state where device_id=v_device_id) then
     return jsonb_build_object('ok',false,'error_code','GENERATION_REQUIRED');
   end if;
 end loop;
 for v_item in select value from jsonb_array_elements(p_measurements) loop$preflight$);
  execute v_sql;
end $ingest$;

-- Ownership boundary only: unchanged health rules/math must not consult another
-- pairing's history, or process an old pending reading as the new patient's reading.
-- Views are private, unexposed, invoker-security, with no browser/service grants.
create view private.carelink_current_measurements with (security_invoker=true) as
select m.* from public.device_measurements m join public.devices d on d.id=m.device_id
join private.device_pairing_state s on s.device_id=d.id
where m.patient_id=d.paired_patient_id and m.pairing_generation=s.pairing_generation;
create view private.carelink_current_alerts with (security_invoker=true) as
select a.* from public.care_alerts a join private.carelink_current_measurements m on m.id=a.source_measurement_id;
create view private.carelink_current_insights with (security_invoker=true) as
select i.* from public.personalized_insights i join private.carelink_current_measurements m on m.id=i.first_source_measurement_id;
alter table public.personalized_insights add column pairing_generation integer not null default 1 check (pairing_generation>0);
-- Recreate view after adding the column (SELECT * row layout used by existing analysis).
drop view private.carelink_current_insights;
create view private.carelink_current_insights with (security_invoker=true) as
select i.* from public.personalized_insights i join private.carelink_current_measurements m on m.id=i.first_source_measurement_id;
drop index public.personalized_insights_one_active_metric;
create unique index personalized_insights_one_active_metric
on public.personalized_insights(device_id,metric,algorithm_version,pairing_generation) where status='active';
create function private.carelink_insight_generation() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  select pairing_generation into new.pairing_generation from public.device_measurements where id=new.first_source_measurement_id;
  return new;
end $$;
create trigger carelink_insight_generation before insert on public.personalized_insights
for each row execute function private.carelink_insight_generation();
do $ownership$
declare v_signature text;v_sql text;
begin
  foreach v_signature in array array[
    'private.analyze_carelink_measurement(bigint)',
    'private.calculate_carelink_personalized_baseline(uuid,text,timestamp with time zone)',
    'private.analyze_carelink_personalized_measurement(bigint)',
    'private.run_carelink_personalized_analysis(integer)'
  ] loop
    v_sql:=pg_get_functiondef(v_signature::regprocedure);
    if position('from public.device_measurements' in v_sql)=0 then raise exception 'unexpected analysis definition';end if;
    -- Only SELECT sources change. UPDATE/INSERT targets and all rules stay unchanged.
    v_sql:=replace(v_sql,'from public.device_measurements','from private.carelink_current_measurements');
    v_sql:=replace(v_sql,'from public.care_alerts','from private.carelink_current_alerts');
    v_sql:=replace(v_sql,'from public.personalized_insights','from private.carelink_current_insights');
    if v_signature='private.analyze_carelink_personalized_measurement(bigint)' then
      -- Lock before the generation-scoped SELECT to serialize with transfer.
      v_sql:=regexp_replace(v_sql,'begin[[:space:]]+select \* into v_measurement',
        'begin'||chr(10)||'  perform d.id from public.devices d join public.device_measurements m on m.device_id=d.id where m.id=p_measurement_id for update of d;'||chr(10)||'  select * into v_measurement');
      if position('where m.id=p_measurement_id for update of d;' in v_sql)=0 then
        raise exception 'analysis ownership lock was not installed';end if;
      v_sql:=replace(v_sql,'on conflict (device_id,metric,algorithm_version) where',
        'on conflict (device_id,metric,algorithm_version,pairing_generation) where');
    end if;
    execute v_sql;
  end loop;
end $ownership$;

revoke all on private.carelink_current_measurements,private.carelink_current_alerts,private.carelink_current_insights
from public,anon,authenticated,service_role;
revoke all on function private.carelink_pairing_transition(),private.carelink_measurement_snapshot(),
private.carelink_session_code(text,uuid,integer),private.carelink_insight_generation()
from public,anon,authenticated,service_role;
revoke all on function public.carelink_device_pairing_state(text,text,boolean,integer) from public,anon,authenticated;
grant execute on function public.carelink_device_pairing_state(text,text,boolean,integer) to service_role;
-- CREATE OR REPLACE preserves existing narrowly granted RPC ACLs.
