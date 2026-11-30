-- Run ONLY in disposable localhost QA. All fixtures rollback; no HTTP/push sends.
begin;
set local statement_timeout='60s';
insert into auth.users(id,email,raw_app_meta_data,raw_user_meta_data) values
 ('c5000000-0000-4000-8000-000000000001','sos-owner@example.invalid','{}','{}'),
 ('c5000000-0000-4000-8000-000000000002','sos-other@example.invalid','{}','{}');
insert into public.patients(id,caregiver_id,full_name,date_of_birth) values
 ('c5000000-0000-4000-8000-000000000011','c5000000-0000-4000-8000-000000000001','Synthetic SOS','1950-01-01'),
 ('c5000000-0000-4000-8000-000000000012','c5000000-0000-4000-8000-000000000002','Synthetic other','1950-01-01');
insert into public.devices(id,device_identifier,device_model,paired_patient_id,paired_at) values
 ('c5000000-0000-4000-8000-000000000021','CL-SOSTEST00001','SYNTHETIC','c5000000-0000-4000-8000-000000000011',now());
insert into private.device_credentials(device_id,credential_hash) values
 ('c5000000-0000-4000-8000-000000000021',extensions.crypt(repeat('a',64),extensions.gen_salt('bf',4)));
update private.device_pairing_state set pairing_generation=4,legacy_ingestion_allowed=false
where device_id='c5000000-0000-4000-8000-000000000021';
insert into public.push_subscriptions(caregiver_id,endpoint,p256dh,auth_key) values
 ('c5000000-0000-4000-8000-000000000001','https://sos-owner.example.invalid/push',repeat('x',65),repeat('y',24)),
 ('c5000000-0000-4000-8000-000000000002','https://sos-other.example.invalid/push',repeat('x',65),repeat('y',24));
create temporary table sos_results(name text,passed boolean);
create function pg_temp.sos(p_id integer,p_gen integer default 4,p_time timestamptz default null,p_credential text default repeat('a',64))
returns jsonb language sql as $$ select public.ingest_carelink_sos('CL-SOSTEST00001',p_credential,
  ('c5000000-0000-4000-8000-'||lpad(p_id::text,12,'0'))::uuid,p_time,p_gen) $$;

do $$ declare r jsonb; a uuid; d uuid; token uuid:=gen_random_uuid(); n integer; t timestamptz:=now()-interval '45 days';
begin
  r:=pg_temp.sos(1,4,t); a:=(r->>'alert_id')::uuid;
  if r->>'ok' is distinct from 'true' or a is null then raise exception 'SOS not accepted';end if;
  if not exists(select 1 from public.care_alerts where id=a and alert_type='sos' and metric='sos'
    and source_measurement_id is null and source_sos_event_id is not null and pairing_generation=4
    and patient_id='c5000000-0000-4000-8000-000000000011' and status='active' and severity='critical'
    and measurement_at=t and occurrence_count=1 and observed_value is null) then raise exception 'SOS alert shape invalid';end if;
  if exists(select 1 from public.device_measurements where device_id='c5000000-0000-4000-8000-000000000021') then raise exception 'manufactured vitals';end if;
  if (select count(*) from private.push_notification_deliveries where alert_id=a)<>1 or
    exists(select 1 from private.push_notification_deliveries where alert_id=a and caregiver_id<>'c5000000-0000-4000-8000-000000000001') then raise exception 'outbox ownership failed';end if;
  insert into sos_results values('one old offline press immediately creates event/alert/owned outbox without vitals',true);
  r:=pg_temp.sos(1,4,t);
  if r->>'alert_id' is distinct from a::text or (select count(*) from private.push_notification_deliveries where alert_id=a)<>1 then raise exception 'retry duplicated';end if;
  if pg_temp.sos(1,4,null)->>'error_code' is distinct from 'EVENT_CONFLICT' then raise exception 'identity mutable';end if;
  r:=pg_temp.sos(2);
  if r->>'ok' is distinct from 'true' or r->>'alert_id'=a::text then raise exception 'later press suppressed';end if;
  if not exists(select 1 from public.care_alerts where id=(r->>'alert_id')::uuid
    and threshold_metadata->>'time_source'='server_received' and threshold_metadata->>'captured_at' is null
    and measurement_at=now()) then raise exception 'unknown capture time fabricated';end if;
  insert into sos_results values('duplicate retry idempotent / conflicting retry rejected / repeated press independent / unknown time honest',true);
  if pg_temp.sos(3,3)->>'error_code' is distinct from 'GENERATION_MISMATCH'
    or pg_temp.sos(3,null)->>'error_code' is distinct from 'GENERATION_MISMATCH'
    or pg_temp.sos(3,4,now()+interval '6 minutes')->>'error_code' is distinct from 'INVALID_SOS'
    or pg_temp.sos(3,4,null,repeat('b',64))->>'error_code' is distinct from 'DEVICE_AUTH_FAILED' then raise exception 'authorization/validation failed';end if;
  update private.device_credentials set revoked_at=now() where device_id='c5000000-0000-4000-8000-000000000021';
  if pg_temp.sos(1,4,t)->>'error_code' is distinct from 'DEVICE_AUTH_FAILED' then raise exception 'revoked retry accepted';end if;
  update private.device_credentials set revoked_at=null where device_id='c5000000-0000-4000-8000-000000000021';
  insert into sos_results values('wrong/missing generation / bad clock / wrong or revoked credential reject',true);
  select count(*) into n from public.claim_carelink_sos_push_deliveries(token,a,20);
  if n<>1 then raise exception 'targeted claim failed';end if;
  if exists(select 1 from public.claim_carelink_sos_push_deliveries(gen_random_uuid(),a,20)) then raise exception 'lease double claim';end if;
  select id into d from private.push_notification_deliveries where alert_id=a;
  if public.complete_carelink_push_delivery(d,gen_random_uuid(),'delivered',201,null) then raise exception 'wrong lease completed';end if;
  if not public.complete_carelink_push_delivery(d,token,'retryable',503,'temporary') then raise exception 'retry completion failed';end if;
  if not exists(select 1 from private.push_notification_deliveries where id=d and status='retryable' and next_attempt_at>now()) then raise exception 'retry not durable';end if;
  if exists(select 1 from public.claim_carelink_sos_push_deliveries(token,a,20)) then raise exception 'backoff ignored';end if;
  update private.push_notification_deliveries set status='processing',attempt_count=5,lease_token=token,lease_expires_at=now()-interval '1 second' where id=d;
  perform public.claim_carelink_push_deliveries(gen_random_uuid(),20);
  if not exists(select 1 from private.push_notification_deliveries where id=d and status='permanent_failure' and last_error_category='max_attempts') then raise exception 'exhausted lease stranded';end if;
  insert into sos_results values('targeted dispatch / shared lease exclusion / durable backoff / final lease recovery',true);
end $$;

-- Force the existing enqueue trigger to fail after it has written: the RPC's
-- exception subtransaction must roll back ALL event/alert/outbox/contact writes.
create function pg_temp.fail_sos_enqueue() returns trigger language plpgsql as $$ begin
  if new.alert_type='sos' and new.device_id='c5000000-0000-4000-8000-000000000021' then
    raise exception 'synthetic enqueue fault';
  end if; return new; end $$;
create trigger z_sos_fault after insert on public.care_alerts for each row execute function pg_temp.fail_sos_enqueue();
do $$ declare n integer; c timestamptz; begin
  select count(*) into n from private.push_notification_deliveries;
  update public.devices set last_contact_at=now()-interval '1 hour' where id='c5000000-0000-4000-8000-000000000021';
  select last_contact_at into c from public.devices where id='c5000000-0000-4000-8000-000000000021';
  if pg_temp.sos(9)->>'error_code' is distinct from 'SOS_UNAVAILABLE' then raise exception 'injected failure missing';end if;
  if exists(select 1 from private.device_sos_events where event_id='c5000000-0000-4000-8000-000000000009')
    or (select count(*) from private.push_notification_deliveries)<>n
    or (select last_contact_at from public.devices where id='c5000000-0000-4000-8000-000000000021') is distinct from c then raise exception 'partial transaction survived';end if;
  insert into sos_results values('event / alert / notification enqueue / contact roll back atomically on injected failure',true);
end $$;
drop trigger z_sos_fault on public.care_alerts;

-- Transfer only synthetic metadata; old events must never become the new owner's.
update public.devices set paired_patient_id=null where id='c5000000-0000-4000-8000-000000000021';
update public.devices set paired_patient_id='c5000000-0000-4000-8000-000000000012',paired_at=now() where id='c5000000-0000-4000-8000-000000000021';
update private.device_pairing_state set pairing_generation=5 where device_id='c5000000-0000-4000-8000-000000000021';
do $$ begin
  if pg_temp.sos(1)->>'error_code' is distinct from 'GENERATION_MISMATCH' then raise exception 'old retry crossed owner';end if;
  if pg_temp.sos(3,5)->>'ok' is distinct from 'true' then raise exception 'new owner event blocked';end if;
  insert into sos_results values('transfer rejects original generation and preserves historical ownership',true);
end $$;
update public.devices set paired_patient_id=null where id='c5000000-0000-4000-8000-000000000021';
do $$ begin if pg_temp.sos(4,5)->>'error_code' is distinct from 'DEVICE_UNPAIRED' then raise exception 'unpaired accepted';end if;end $$;
grant select,insert on sos_results to authenticated;
set local role authenticated;
select set_config('request.jwt.claim.sub','c5000000-0000-4000-8000-000000000002',true);
do $$ declare n integer; begin
  if (select count(*) from public.care_alerts where device_id='c5000000-0000-4000-8000-000000000021')<>1 then raise exception 'cross caregiver read';end if;
  update public.care_alerts set status='resolved' where patient_id='c5000000-0000-4000-8000-000000000011';
  get diagnostics n=row_count; if n<>0 then raise exception 'cross caregiver update';end if;
end $$;
select set_config('request.jwt.claim.sub','c5000000-0000-4000-8000-000000000001',true);
do $$ declare n integer; begin
  if (select count(*) from public.care_alerts where device_id='c5000000-0000-4000-8000-000000000021')<>2 then raise exception 'original caregiver lost history';end if;
  update public.care_alerts set status='acknowledged' where device_id='c5000000-0000-4000-8000-000000000021';
  get diagnostics n=row_count; if n<>2 then raise exception 'owner cannot acknowledge';end if;
  begin update public.care_alerts set source_sos_event_id=null; raise exception 'browser source write';exception when insufficient_privilege then null;end;
  begin insert into public.care_alerts default values; raise exception 'browser insert';exception when insufficient_privilege then null;end;
  insert into sos_results values('caregiver-only RLS read/update / historical history / immutable browser source / no insert',true);
end $$;
reset role;
do $$ begin
  if has_function_privilege('anon','public.ingest_carelink_sos(text,text,uuid,timestamptz,integer)','execute')
    or has_function_privilege('authenticated','public.ingest_carelink_sos(text,text,uuid,timestamptz,integer)','execute')
    or has_function_privilege('authenticated','public.claim_carelink_sos_push_deliveries(uuid,uuid,integer)','execute')
    or has_table_privilege('service_role','private.device_sos_events','select')
    or has_table_privilege('authenticated','private.device_sos_events','select')
    or exists(select 1 from pg_class where oid='private.device_sos_events'::regclass and (not relrowsecurity or not relforcerowsecurity)) then raise exception 'SOS ACL/RLS regression';end if;
  insert into sos_results values('service-only RPC / private forced-RLS event store / no browser access',true);
end $$;
select * from sos_results;
rollback;
