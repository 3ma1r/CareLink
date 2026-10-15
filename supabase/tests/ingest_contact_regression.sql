-- Synthetic-only, rollback-only. No secrets, codes, identifiers or readings returned.
-- Run against a local database with the candidate migration applied.
begin;
set local statement_timeout='30s';
insert into auth.users(instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at) values
('00000000-0000-0000-0000-000000000000','b2000000-0000-4000-8000-000000000001','authenticated','authenticated','ingest-one@example.invalid','',now(),'{}','{}',now(),now()),
('00000000-0000-0000-0000-000000000000','b2000000-0000-4000-8000-000000000002','authenticated','authenticated','ingest-two@example.invalid','',now(),'{}','{}',now(),now());
insert into public.patients(id,caregiver_id,full_name,date_of_birth) values
('b2000000-0000-4000-8000-000000000011','b2000000-0000-4000-8000-000000000001','Synthetic A','1950-01-01'),
('b2000000-0000-4000-8000-000000000012','b2000000-0000-4000-8000-000000000002','Synthetic B','1951-01-01');
insert into public.devices(id,device_identifier,device_model,paired_patient_id,paired_at) values
('b2000000-0000-4000-8000-000000000021','CL-INGESTTEST01','SYNTHETIC','b2000000-0000-4000-8000-000000000011',now()),
('b2000000-0000-4000-8000-000000000022','CL-INGESTTEST02','SYNTHETIC','b2000000-0000-4000-8000-000000000012',now());
update private.device_pairing_state set pairing_generation=4,legacy_ingestion_allowed=false
where device_id in ('b2000000-0000-4000-8000-000000000021','b2000000-0000-4000-8000-000000000022');
insert into private.device_credentials(device_id,credential_hash)
select id,extensions.crypt(repeat('a',64),extensions.gen_salt('bf',12)) from public.devices
where id in ('b2000000-0000-4000-8000-000000000021','b2000000-0000-4000-8000-000000000022');
create temporary table ingest_test_results(name text,passed boolean) on commit drop;

do $$
declare v_item jsonb;v_batch jsonb;v_bad jsonb;v_result jsonb;v_count bigint;v_i integer;
  v_contact timestamptz;v_measured timestamptz;
  v_device uuid:='b2000000-0000-4000-8000-000000000021';
begin
  v_item:=jsonb_build_object('message_id','synthetic-single-01','measured_at',now()-interval '1 minute',
    'pairing_generation',4,'heart_rate',null,'spo2',null,'sensor_temperature',24.87,'movement',0,
    'quality','unstable','heart_rate_quality','missing','spo2_quality','missing','temperature_quality','good',
    'patient_id','b2000000-0000-4000-8000-000000000012','caregiver_id','b2000000-0000-4000-8000-000000000002');
  v_result:=public.ingest_carelink_measurements('CL-INGESTTEST01',repeat('a',64),'synthetic',jsonb_build_array(v_item));
  if v_result->>'inserted' is distinct from '1' then raise exception 'single/null/low-temperature ingestion failed';end if;
  v_result:=public.ingest_carelink_measurements('CL-INGESTTEST01',repeat('a',64),'synthetic',jsonb_build_array(v_item));
  if v_result->>'duplicates' is distinct from '1' then raise exception 'retry idempotency failed';end if;
  insert into ingest_test_results values('current generation single / null / low temperature / duplicate',true);
  v_batch:='[]';
  for v_i in 1..5 loop
    v_batch:=v_batch||jsonb_build_array(v_item||jsonb_build_object('message_id','synthetic-five-'||v_i,
      'heart_rate',73.2,'heart_rate_quality','unstable','temperature_quality','unstable'));
  end loop;
  v_result:=public.ingest_carelink_measurements('CL-INGESTTEST01',repeat('a',64),'synthetic',v_batch);
  if v_result->>'inserted' is distinct from '5' or exists(select 1 from public.device_measurements where device_id=v_device
    and message_id like 'synthetic-five-%' and (heart_rate<>73 or temperature_quality<>'unstable' or sensor_temperature<>24.87)) then
    raise exception 'five-row / fractional / unstable preservation failed';end if;
  v_result:=public.ingest_carelink_measurements('CL-INGESTTEST01',repeat('a',64),'synthetic',v_batch);
  if v_result->>'duplicates' is distinct from '5' then raise exception 'five-row retry failed';end if;
  if exists(select 1 from public.care_alerts a join public.device_measurements m on m.id=a.source_measurement_id
    where m.device_id=v_device and m.message_id like 'synthetic-five-%') then
    raise exception 'unstable finite metrics generated a fixed-rule alert';end if;
  insert into ingest_test_results values('five rows / fractional rounding / unstable finite / retry identity',true);
  select count(*),max(measured_at) into v_count,v_measured from public.device_measurements where device_id=v_device;
  for v_i in 1..7 loop
    v_bad:=v_item||jsonb_build_object('message_id','synthetic-reject-'||v_i);
    if v_i=1 then v_bad:=v_bad||jsonb_build_object('measured_at',now()-interval '31 days');
    elsif v_i=2 then v_bad:=v_bad||jsonb_build_object('measured_at',now()+interval '6 minutes');
    elsif v_i=3 then v_bad:=v_bad||jsonb_build_object('heart_rate_quality','good');
    elsif v_i=4 then v_bad:=v_bad||jsonb_build_object('pairing_generation',3);
    elsif v_i=5 then v_bad:=v_bad-'pairing_generation';
    elsif v_i=6 then v_bad:=v_bad||jsonb_build_object('sensor_temperature',86);
    else v_bad:=v_bad||jsonb_build_object('confirmed_fall','not-boolean');end if;
    v_batch:=jsonb_build_array(v_item||jsonb_build_object('message_id','synthetic-prefix-'||v_i),v_bad);
    v_result:=public.ingest_carelink_measurements('CL-INGESTTEST01',repeat('a',64),'synthetic',v_batch);
    if coalesce((v_result->>'ok')::boolean,false) or (select count(*) from public.device_measurements where device_id=v_device)<>v_count then
      raise exception 'mixed invalid batch not rejected atomically: case %',v_i;end if;
    if v_i in (1,2,3,6,7) and (v_result->>'row_index' is distinct from '1' or v_result->>'error_code' is distinct from 'MEASUREMENT_REJECTED') then
      raise exception 'safe row diagnostic absent: case %',v_i;end if;
  end loop;
  insert into ingest_test_results values('expired / future / quality / old or missing generation / range / malformed atomic rejection',true);
  if exists(select 1 from public.device_measurements where device_id=v_device and
    (patient_id<>'b2000000-0000-4000-8000-000000000011' or caregiver_id<>'b2000000-0000-4000-8000-000000000001' or pairing_generation<>4)) then
    raise exception 'ownership snapshot changed';end if;
  insert into ingest_test_results values('current owner and generation snapshot only',true);
  update public.devices set last_contact_at=now()-interval '10 minutes' where id=v_device;
  select last_contact_at into v_contact from public.devices where id=v_device;
  v_result:=public.carelink_device_pairing_state('CL-INGESTTEST01',repeat('b',64),false,4);
  if v_result->>'error_code' is distinct from 'DEVICE_AUTH_FAILED' or (select last_contact_at from public.devices where id=v_device) is distinct from v_contact then
    raise exception 'unauthenticated contact updated';end if;
  v_result:=public.carelink_device_pairing_state('CL-INGESTTEST01',repeat('a',64),false,3);
  if v_result->>'error_code' is distinct from 'GENERATION_MISMATCH' or (select last_contact_at from public.devices where id=v_device) is distinct from v_contact then
    raise exception 'failed state request updated contact';end if;
  update private.device_pairing_state set last_state_request_at=clock_timestamp()-interval '3 seconds' where device_id=v_device;
  v_result:=public.carelink_device_pairing_state('CL-INGESTTEST01',repeat('a',64),false,4);
  if v_result->>'state' is distinct from 'paired' or (select last_contact_at from public.devices where id=v_device)<=v_contact then
    raise exception 'successful authenticated contact not updated';end if;
  select last_contact_at into v_contact from public.devices where id=v_device;
  v_result:=public.carelink_device_pairing_state('CL-INGESTTEST01',repeat('a',64),false,4);
  if v_result->>'error_code' is distinct from 'RATE_LIMITED' or (select last_contact_at from public.devices where id=v_device) is distinct from v_contact then
    raise exception 'rate rejection updated contact';end if;
  if (select max(measured_at) from public.device_measurements where device_id=v_device) is distinct from v_measured
    or (select count(*) from public.device_measurements where device_id=v_device)<>v_count then raise exception 'state check manufactured measurement freshness';end if;
  insert into ingest_test_results values('authenticated contact only / no invented measurement / rejected requests unchanged',true);
  if not public.unpair_carelink_device('b2000000-0000-4000-8000-000000000002','b2000000-0000-4000-8000-000000000022') then
    raise exception 'synthetic unpair setup failed';end if;
  update public.devices set last_contact_at=now()-interval '10 minutes' where id='b2000000-0000-4000-8000-000000000022';
  v_result:=public.carelink_device_pairing_state('CL-INGESTTEST02',repeat('a',64),false,null);
  if v_result->>'state' is distinct from 'unpaired' or (select last_contact_at from public.devices where id='b2000000-0000-4000-8000-000000000022')<now()-interval '1 minute' then
    raise exception 'authenticated unpaired contact failed';end if;
  insert into ingest_test_results values('authenticated unpaired contact without measurement',true);
  if has_function_privilege('anon','public.ingest_carelink_measurements(text,text,text,jsonb)','EXECUTE')
    or has_function_privilege('authenticated','public.ingest_carelink_measurements(text,text,text,jsonb)','EXECUTE')
    or has_function_privilege('authenticated','public.carelink_device_pairing_state(text,text,boolean,integer)','EXECUTE') then
    raise exception 'privileged RPC exposed';end if;
  insert into ingest_test_results values('privileged RPC ACL preserved',true);
end $$;
-- Exercise alert confirmation and subsequent updates, not just a lone abnormal row.
do $$
declare v_row jsonb;v_batch jsonb:='[]';v_result jsonb;v_i integer;
begin
  v_row:=jsonb_build_object('pairing_generation',4,'heart_rate',null,'spo2',null,
    'sensor_temperature',24.87,'movement',0,'quality','unstable',
    'heart_rate_quality','missing','spo2_quality','missing','temperature_quality','good');
  for v_i in 1..5 loop
    v_batch:=v_batch||jsonb_build_array(v_row||jsonb_build_object(
      'message_id','synthetic-abnormal-'||v_i,'measured_at',now()-make_interval(secs=>120-v_i*10)));
  end loop;
  v_result:=public.ingest_carelink_measurements('CL-INGESTTEST01',repeat('a',64),'synthetic',v_batch);
  if v_result->>'inserted' is distinct from '5' then raise exception 'abnormal five-row ingestion failed';end if;
  v_result:=public.ingest_carelink_measurements('CL-INGESTTEST01',repeat('a',64),'synthetic',v_batch);
  if v_result->>'duplicates' is distinct from '5' then raise exception 'abnormal retry failed';end if;
  if not exists(select 1 from public.care_alerts where device_id='b2000000-0000-4000-8000-000000000021'
    and rule_id='temperature_low' and occurrence_count>=2) then raise exception 'synthetic alert confirmation failed';end if;
  v_result:=public.ingest_carelink_measurements('CL-INGESTTEST01',repeat('a',64),'synthetic',
    jsonb_build_array(v_row||jsonb_build_object('message_id','synthetic-abnormal-next','measured_at',now()-interval '1 second')));
  if v_result->>'inserted' is distinct from '1' then raise exception 'existing synthetic alert update failed';end if;
  insert into ingest_test_results values('abnormal five rows / duplicate / confirmed alert / existing alert update',true);
end $$;
select set_config('request.jwt.claim.sub','b2000000-0000-4000-8000-000000000002',true);
set local role authenticated;
do $$ begin
  if exists(select 1 from public.device_measurements where device_id='b2000000-0000-4000-8000-000000000021') then raise exception 'cross-patient RLS failed';end if;
  begin
    update public.devices set last_contact_at=now() where id='b2000000-0000-4000-8000-000000000022';
    raise exception 'browser contact write allowed';
  exception when insufficient_privilege then null;end;
end $$;
reset role;
insert into ingest_test_results values('cross-caregiver RLS / browser cannot write contact',true);
select * from ingest_test_results order by name;
rollback;
