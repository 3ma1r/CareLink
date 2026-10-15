-- Synthetic-only, rollback-only. Also reproduces the pre-fix failure locally.
begin;
set local statement_timeout='30s';
insert into auth.users(instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
values('00000000-0000-0000-0000-000000000000','b3000000-0000-4000-8000-000000000001','authenticated','authenticated','generation-alert@example.invalid','',now(),'{}','{}',now(),now());
insert into public.patients(id,caregiver_id,full_name,date_of_birth)
values('b3000000-0000-4000-8000-000000000011','b3000000-0000-4000-8000-000000000001','Synthetic generation alert','1950-01-01');
insert into public.devices(id,device_identifier,device_model,paired_patient_id,paired_at)
values('b3000000-0000-4000-8000-000000000021','CL-GENALERT0001','SYNTHETIC','b3000000-0000-4000-8000-000000000011',now());
insert into private.device_credentials(device_id,credential_hash)
values('b3000000-0000-4000-8000-000000000021',extensions.crypt(repeat('a',64),extensions.gen_salt('bf',12)));
insert into public.push_subscriptions(caregiver_id,endpoint,p256dh,auth_key)
values('b3000000-0000-4000-8000-000000000001','https://generation-alert.example.invalid/push',repeat('x',65),repeat('y',24));
create temporary table generation_alert_results(name text,passed boolean) on commit drop;
create function pg_temp.synthetic_alert_row(p_id text,p_generation integer,p_time timestamptz) returns jsonb
language sql as $$select jsonb_build_object('message_id',p_id,'pairing_generation',p_generation,'measured_at',p_time,
  'heart_rate',null,'spo2',null,'sensor_temperature',24.87,'movement',0,'quality','unstable',
  'heart_rate_quality','missing','spo2_quality','missing','temperature_quality','good')$$;
do $$
declare v_result jsonb;v_batch jsonb:='[]';v_i integer;v_old_alert uuid;v_snapshot jsonb;v_constraint text;
  v_other_source bigint;v_deliveries jsonb;
begin
  v_result:=public.ingest_carelink_measurements('CL-GENALERT0001',repeat('a',64),'synthetic',jsonb_build_array(
    pg_temp.synthetic_alert_row('synthetic-generation-one-1',1,now()-interval '10 minutes'),
    pg_temp.synthetic_alert_row('synthetic-generation-one-2',1,now()-interval '9 minutes')));
  if v_result->>'inserted' is distinct from '2' then raise exception 'generation-one setup failed';end if;
  select id,to_jsonb(a) into v_old_alert,v_snapshot from public.care_alerts a
  where device_id='b3000000-0000-4000-8000-000000000021' and rule_id='temperature_low' and status='active';
  if v_old_alert is null then raise exception 'historical open alert setup failed';end if;
  -- Only synthetic metadata changes. Real device/pairing data is never referenced.
  update private.device_pairing_state set pairing_generation=4,legacy_ingestion_allowed=false
  where device_id='b3000000-0000-4000-8000-000000000021';
  for v_i in 1..5 loop
    v_batch:=v_batch||jsonb_build_array(pg_temp.synthetic_alert_row('synthetic-generation-four-'||v_i,4,
      now()-make_interval(secs=>120-v_i*10)));
  end loop;
  v_result:=public.ingest_carelink_measurements('CL-GENALERT0001',repeat('a',64),'synthetic',v_batch);
  if v_result->>'inserted' is distinct from '5' then
    -- Static labels only; no payload or SQL detail enters failure output.
    raise exception 'generation-four batch blocked by historical open alert';
  end if;
  insert into generation_alert_results values('generation 4 five-row batch succeeds with generation 1 open alert',true);
  if (select to_jsonb(a) from public.care_alerts a where id=v_old_alert) is distinct from v_snapshot then
    raise exception 'historical alert changed';end if;
  if (select count(*) from public.care_alerts where device_id='b3000000-0000-4000-8000-000000000021'
    and status='active' and rule_id='temperature_low')<>2 then raise exception 'generation-isolated alerts missing';end if;
  if (select count(*) from private.carelink_current_alerts where device_id='b3000000-0000-4000-8000-000000000021')<>1 then
    raise exception 'historical alert leaked into current analysis';end if;
  if not exists(select 1 from private.push_notification_deliveries p join public.care_alerts a on a.id=p.alert_id
    where a.device_id='b3000000-0000-4000-8000-000000000021' and a.id<>v_old_alert and p.status='pending') then
    raise exception 'current alert synthetic outbox missing';end if;
  insert into generation_alert_results values('historical alert unchanged / current view isolated / synthetic push enqueued',true);
  select jsonb_agg(p.id order by p.id) into v_deliveries from private.push_notification_deliveries p
  join public.care_alerts a on a.id=p.alert_id
  where a.device_id='b3000000-0000-4000-8000-000000000021';
  v_result:=public.ingest_carelink_measurements('CL-GENALERT0001',repeat('a',64),'synthetic',v_batch);
  if v_result->>'duplicates' is distinct from '5' then raise exception 'generation-four retry not idempotent';end if;
  -- Metadata-only UPDATEs, unlike new alert INSERTs, must never enqueue pushes.
  update public.care_alerts set pairing_generation=pairing_generation
  where device_id='b3000000-0000-4000-8000-000000000021' and id<>v_old_alert;
  if (select jsonb_agg(p.id order by p.id) from private.push_notification_deliveries p
    join public.care_alerts a on a.id=p.alert_id
    where a.device_id='b3000000-0000-4000-8000-000000000021') is distinct from v_deliveries then
    raise exception 'duplicate retry or metadata update enqueued notification';end if;
  insert into generation_alert_results values('duplicate retry / metadata-only update creates no notification deliveries',true);
  v_result:=public.ingest_carelink_measurements('CL-GENALERT0001',repeat('a',64),'synthetic',
    jsonb_build_array(pg_temp.synthetic_alert_row('synthetic-old-generation-retry',1,now())));
  if v_result->>'error_code' is distinct from 'GENERATION_MISMATCH' then raise exception 'former generation accepted';end if;
  insert into generation_alert_results values('duplicate retry / former-generation rejection',true);
  select id into v_other_source from public.device_measurements m
  where m.device_id='b3000000-0000-4000-8000-000000000021' and m.pairing_generation=4
    and not exists(select 1 from public.care_alerts a where a.source_measurement_id=m.id) limit 1;
  begin
    insert into public.care_alerts(patient_id,device_id,source_measurement_id,rule_id,rule_version,alert_type,metric,
      severity,title,message,observed_value,unit,measurement_quality,threshold_metadata,measurement_at,first_triggered_at,last_seen_at)
    select patient_id,device_id,v_other_source,rule_id,rule_version,alert_type,metric,severity,title,message,
      observed_value,unit,measurement_quality,threshold_metadata,measurement_at,first_triggered_at,last_seen_at
    from public.care_alerts where device_id='b3000000-0000-4000-8000-000000000021' and id<>v_old_alert;
    raise exception 'same-generation open-alert uniqueness lost';
  exception when unique_violation then
    get stacked diagnostics v_constraint=CONSTRAINT_NAME;
    if v_constraint<>'care_alerts_one_open_vital_rule' then raise exception 'wrong uniqueness invariant tested';end if;
  end;
  begin
    update public.care_alerts set pairing_generation=99 where id=v_old_alert;
    raise exception 'historical alert generation mutable';
  exception when insufficient_privilege then null;end;
  insert into generation_alert_results values('same-generation uniqueness / immutable historical generation',true);
  if has_function_privilege('anon','private.carelink_alert_generation()','EXECUTE')
    or has_function_privilege('authenticated','private.carelink_alert_generation()','EXECUTE')
    or has_function_privilege('service_role','private.carelink_alert_generation()','EXECUTE')
    or has_column_privilege('authenticated','public.care_alerts','pairing_generation','UPDATE')
    or has_table_privilege('authenticated','private.carelink_current_alerts','SELECT') then
    raise exception 'new snapshot or private view exposed';end if;
  insert into generation_alert_results values('private trigger function / browser generation write / private view ACL',true);
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','b3000000-0000-4000-8000-000000000001',true);
do $$ begin
  if (select count(*) from public.care_alerts where device_id='b3000000-0000-4000-8000-000000000021')<>2 then
    raise exception 'caregiver alert history RLS failed';end if;
end $$;
select set_config('request.jwt.claim.sub','b3000000-0000-4000-8000-000000000002',true);
do $$ begin
  if exists(select 1 from public.care_alerts where device_id='b3000000-0000-4000-8000-000000000021') then
    raise exception 'cross-caregiver alert history exposed';end if;
end $$;
reset role;
insert into generation_alert_results values('owner alert history visible / cross-caregiver alert RLS enforced',true);
select * from generation_alert_results order by name;
rollback;
