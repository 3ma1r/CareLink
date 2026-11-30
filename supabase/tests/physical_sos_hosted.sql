-- Hosted synthetic-only deployment regression. ONE transaction, always ROLLBACK.
-- No Edge acceptance, HTTP, broad worker claims, real device edits or persistent DDL.
-- All writes/lease completions target the new c500 synthetic fixtures only.
begin;
set local statement_timeout='60s';
insert into auth.users(instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at) values
 ('00000000-0000-0000-0000-000000000000','c5000000-0000-4000-8000-000000000001','authenticated','authenticated','sos-owner@example.invalid','',now(),'{}','{}',now(),now()),
 ('00000000-0000-0000-0000-000000000000','c5000000-0000-4000-8000-000000000002','authenticated','authenticated','sos-other@example.invalid','',now(),'{}','{}',now(),now());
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
  insert into sos_results values('targeted dispatch / shared lease exclusion / durable backoff',true);
end $$;

-- Generation changes only on the new synthetic fixture. No unpair call/ownership mutation.
update private.device_pairing_state set pairing_generation=5 where device_id='c5000000-0000-4000-8000-000000000021';
do $$ begin
  if pg_temp.sos(1)->>'error_code' is distinct from 'GENERATION_MISMATCH' then raise exception 'old retry crossed generation';end if;
  insert into sos_results values('old-generation retry rejected without rewriting original events',true);
end $$;
update private.device_pairing_state set pairing_generation=4 where device_id='c5000000-0000-4000-8000-000000000021';
-- Created unpaired; never unpair any device during deployment checks.
insert into public.devices(id,device_identifier,device_model) values
 ('c5000000-0000-4000-8000-000000000022','CL-SOSUNPAIR001','SYNTHETIC');
insert into private.device_credentials(device_id,credential_hash) values
 ('c5000000-0000-4000-8000-000000000022',extensions.crypt(repeat('a',64),extensions.gen_salt('bf',4)));
do $$ begin
  if public.ingest_carelink_sos('CL-SOSUNPAIR001',repeat('a',64),'c5000000-0000-4000-8000-000000000004',null,1)->>'error_code'
    is distinct from 'DEVICE_UNPAIRED' then raise exception 'unpaired fixture accepted';end if;
  begin
    update public.care_alerts set pairing_generation=99 where device_id='c5000000-0000-4000-8000-000000000021';
    raise exception 'SOS source generation mutable';
  exception when insufficient_privilege then null;end;
  insert into sos_results values('unpaired fixture rejected / source generation immutable',true);
end $$;
grant select,insert on sos_results to authenticated;
set local role authenticated;
select set_config('request.jwt.claim.sub','c5000000-0000-4000-8000-000000000002',true);
do $$ declare n integer; begin
  if exists(select 1 from public.care_alerts where device_id='c5000000-0000-4000-8000-000000000021') then raise exception 'cross caregiver read';end if;
  update public.care_alerts set status='resolved' where patient_id='c5000000-0000-4000-8000-000000000011';
  get diagnostics n=row_count; if n<>0 then raise exception 'cross caregiver update';end if;
end $$;
select set_config('request.jwt.claim.sub','c5000000-0000-4000-8000-000000000001',true);
do $$ declare n integer; begin
  if (select count(*) from public.care_alerts where device_id='c5000000-0000-4000-8000-000000000021')<>2 then raise exception 'owner lost history';end if;
  update public.care_alerts set status='acknowledged' where device_id='c5000000-0000-4000-8000-000000000021';
  get diagnostics n=row_count; if n<>2 then raise exception 'owner cannot acknowledge';end if;
  begin update public.care_alerts set source_sos_event_id=null where device_id='c5000000-0000-4000-8000-000000000021'; raise exception 'browser source write';exception when insufficient_privilege then null;end;
  begin insert into public.care_alerts default values; raise exception 'browser insert';exception when insufficient_privilege then null;end;
  insert into sos_results values('caregiver-only RLS read/update / owner history / immutable browser source / no insert',true);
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
