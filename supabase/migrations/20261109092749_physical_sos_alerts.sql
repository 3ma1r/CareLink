-- LOCAL ONLY. Requires the existing generation-uniqueness migration.
set local lock_timeout='5s';
set local statement_timeout='30s';

create table private.device_sos_events (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.devices(id) on delete restrict,
  event_id uuid not null,
  patient_id uuid not null references public.patients(id) on delete restrict,
  caregiver_id uuid not null references auth.users(id) on delete restrict,
  pairing_generation integer not null check(pairing_generation>0),
  captured_at timestamptz,
  received_at timestamptz not null default now(),
  unique(device_id,event_id)
);
create index device_sos_patient_idx on private.device_sos_events(patient_id);
create index device_sos_caregiver_idx on private.device_sos_events(caregiver_id);
alter table private.device_sos_events enable row level security;
alter table private.device_sos_events force row level security;
revoke all on private.device_sos_events from public,anon,authenticated,service_role;

alter table public.care_alerts alter column source_measurement_id drop not null;
alter table public.care_alerts add column source_sos_event_id uuid unique
  references private.device_sos_events(id) on delete restrict;
alter table public.care_alerts drop constraint care_alerts_alert_type_check;
alter table public.care_alerts drop constraint care_alerts_metric_check;
alter table public.care_alerts drop constraint care_alerts_check1;
alter table public.care_alerts add constraint care_alerts_alert_type_check check(alert_type in ('vital','fall','sos'));
alter table public.care_alerts add constraint care_alerts_metric_check check(metric in ('heart_rate','spo2','temperature','fall','sos'));
alter table public.care_alerts add constraint care_alerts_source_shape check(
  (alert_type='sos' and metric='sos' and source_measurement_id is null and source_sos_event_id is not null
    and observed_value is null and measurement_quality='not_applicable')
  or (alert_type='fall' and metric='fall' and source_measurement_id is not null and source_sos_event_id is null
    and observed_value is null and measurement_quality='not_applicable')
  or (alert_type='vital' and metric in ('heart_rate','spo2','temperature') and source_measurement_id is not null
    and source_sos_event_id is null and observed_value is not null and measurement_quality='good')
);

-- Extend the existing immutable source/generation boundary to event-backed alerts.
create or replace function private.carelink_alert_generation() returns trigger
language plpgsql security definer set search_path='' as $$
declare v_generation integer;
begin
  if tg_op='UPDATE' then
    if row(new.device_id,new.patient_id,new.source_measurement_id,new.source_sos_event_id,new.pairing_generation,new.alert_type)
      is distinct from row(old.device_id,old.patient_id,old.source_measurement_id,old.source_sos_event_id,old.pairing_generation,old.alert_type) then
      raise exception 'Alert source ownership is immutable' using errcode='42501';
    end if;
    return new;
  end if;
  if new.alert_type='sos' then
    select e.pairing_generation into v_generation from private.device_sos_events e
    where e.id=new.source_sos_event_id and e.device_id=new.device_id and e.patient_id=new.patient_id;
  else
    select m.pairing_generation into v_generation from public.device_measurements m
    where m.id=new.source_measurement_id and m.device_id=new.device_id and m.patient_id=new.patient_id;
  end if;
  if v_generation is null or (new.pairing_generation is not null and new.pairing_generation<>v_generation) then
    raise exception 'Alert source generation mismatch' using errcode='23514';
  end if;
  new.pairing_generation:=v_generation;
  return new;
end $$;

create function public.ingest_carelink_sos(p_device_identifier text,p_device_credential text,
  p_event_id uuid,p_captured_at timestamptz,p_pairing_generation integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_device public.devices; v_hash text; v_active boolean; v_matches boolean;
  v_generation integer; v_owner uuid; v_event private.device_sos_events; v_alert uuid; v_time timestamptz;
begin
  if p_device_identifier is null or p_device_identifier !~ '^CL-[A-Z0-9]{12}$'
    or p_device_credential is null or p_device_credential !~ '^[a-f0-9]{64}$' then
    return jsonb_build_object('ok',false,'error_code','DEVICE_AUTH_FAILED');
  end if;
  -- Same device lock used by pairing/unpair/ingestion: no ownership transfer race.
  select * into v_device from public.devices where device_identifier=p_device_identifier for update;
  select credential_hash into v_hash from private.device_credentials where device_id=v_device.id and revoked_at is null;
  v_active:=v_hash is not null;
  v_hash:=coalesce(v_hash,(select credential_hash from private.device_credentials order by id limit 1));
  v_matches:=extensions.crypt(p_device_credential,v_hash)=v_hash;
  if v_device.id is null or v_device.status<>'active' or not v_active or not coalesce(v_matches,false) then
    return jsonb_build_object('ok',false,'error_code','DEVICE_AUTH_FAILED');
  end if;
  if v_device.paired_patient_id is null then
    return jsonb_build_object('ok',false,'error_code','DEVICE_UNPAIRED');
  end if;
  select pairing_generation into v_generation from private.device_pairing_state where device_id=v_device.id;
  if p_pairing_generation is null or p_pairing_generation is distinct from v_generation then
    return jsonb_build_object('ok',false,'error_code','GENERATION_MISMATCH');
  end if;
  if p_event_id is null or p_event_id::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or (p_captured_at is not null and (not isfinite(p_captured_at) or p_captured_at<'2023-11-14T22:13:20Z')) then
    return jsonb_build_object('ok',false,'error_code','INVALID_SOS');
  end if;
  select * into v_event from private.device_sos_events where device_id=v_device.id and event_id=p_event_id;
  if found then
    if v_event.pairing_generation<>p_pairing_generation or v_event.patient_id<>v_device.paired_patient_id
      or v_event.captured_at is distinct from p_captured_at then
      return jsonb_build_object('ok',false,'error_code','EVENT_CONFLICT');
    end if;
    select id into v_alert from public.care_alerts where source_sos_event_id=v_event.id;
  else
    if p_captured_at>now()+interval '5 minutes' then
      return jsonb_build_object('ok',false,'error_code','INVALID_SOS');
    end if;
    select caregiver_id into strict v_owner from public.patients where id=v_device.paired_patient_id;
    insert into private.device_sos_events(device_id,event_id,patient_id,caregiver_id,pairing_generation,captured_at)
    values(v_device.id,p_event_id,v_device.paired_patient_id,v_owner,p_pairing_generation,p_captured_at)
    returning * into v_event;
    -- Unknown capture time stays null in the event/evidence. Alert ordering uses receipt time explicitly.
    v_time:=coalesce(p_captured_at,v_event.received_at);
    insert into public.care_alerts(patient_id,device_id,source_sos_event_id,pairing_generation,rule_id,rule_version,
      alert_type,metric,severity,title,message,measurement_quality,threshold_metadata,measurement_at,first_triggered_at,last_seen_at)
    values(v_event.patient_id,v_device.id,v_event.id,p_pairing_generation,'physical_sos',1,'sos','sos','critical',
      'SOS request','The wearable SOS button was pressed. Contact the patient.','not_applicable',
      jsonb_build_object('captured_at',p_captured_at,'received_at',v_event.received_at,
        'time_source',case when p_captured_at is null then 'server_received' else 'device_capture' end),v_time,v_time,v_time)
    returning id into v_alert;
    -- Existing AFTER INSERT trigger enqueues caregiver subscriptions in this same transaction.
  end if;
  update public.devices set last_contact_at=now() where id=v_device.id;
  if v_alert is null then raise exception 'SOS alert invariant failed'; end if;
  return jsonb_build_object('ok',true,'alert_id',v_alert);
exception when others then
  -- Roll back event, alert, trigger outbox and contact together. No raw database details.
  return jsonb_build_object('ok',false,'error_code','SOS_UNAVAILABLE');
end $$;
revoke all on function public.ingest_carelink_sos(text,text,uuid,timestamptz,integer) from public,anon,authenticated;
grant execute on function public.ingest_carelink_sos(text,text,uuid,timestamptz,integer) to service_role;

-- Targeted kickoff cannot be starved by older vitals deliveries. Scheduled worker
-- still reclaims these same rows after a lost runtime/lease, including attempt 5.
create function public.claim_carelink_sos_push_deliveries(p_worker_token uuid,p_alert_id uuid,p_limit integer default 20)
returns table(delivery_id uuid,subscription_id uuid,endpoint text,p256dh text,auth_key text,attempt_number integer)
language sql security definer set search_path='' as $$
  with candidates as (
    select d.id from private.push_notification_deliveries d
    join public.push_subscriptions s on s.id=d.subscription_id
    join public.care_alerts a on a.id=d.alert_id and a.alert_type='sos'
    where d.alert_id=p_alert_id and s.active and d.attempt_count<5
      and ((d.status in ('pending','retryable') and d.next_attempt_at<=now())
        or (d.status='processing' and d.lease_expires_at<=now()))
    order by d.next_attempt_at,d.created_at for update of d skip locked
    limit least(greatest(p_limit,1),100)
  ), claimed as (
    update private.push_notification_deliveries d set status='processing',attempt_count=d.attempt_count+1,
      lease_token=p_worker_token,lease_expires_at=now()+interval '5 minutes'
    from candidates c where d.id=c.id returning d.id,d.subscription_id,d.attempt_count
  ) select c.id,s.id,s.endpoint,s.p256dh,s.auth_key,c.attempt_count
    from claimed c join public.push_subscriptions s on s.id=c.subscription_id;
$$;
revoke all on function public.claim_carelink_sos_push_deliveries(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.claim_carelink_sos_push_deliveries(uuid,uuid,integer) to service_role;
