-- Synthetic devices only. NEVER outputs codes, credentials or private hashes.
-- Whole suite rolls back, including fixture users and all temporary rate-clock changes.
begin;
insert into auth.users(instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at) values
('00000000-0000-0000-0000-000000000000','b1000000-0000-4000-8000-000000000001','authenticated','authenticated','oled-one@example.invalid','',now(),'{}','{}',now(),now()),
('00000000-0000-0000-0000-000000000000','b1000000-0000-4000-8000-000000000002','authenticated','authenticated','oled-two@example.invalid','',now(),'{}','{}',now(),now());
insert into public.patients(id,caregiver_id,full_name,date_of_birth) values
('b1000000-0000-4000-8000-000000000011','b1000000-0000-4000-8000-000000000001','OLED Patient A','1950-01-01'),
('b1000000-0000-4000-8000-000000000012','b1000000-0000-4000-8000-000000000002','OLED Patient B','1951-01-01');
insert into public.devices(id,device_identifier,device_model) values
('b1000000-0000-4000-8000-000000000021','CL-OLEDTEST0001','SYNTHETIC'),
('b1000000-0000-4000-8000-000000000022','CL-OLEDTEST0002','SYNTHETIC');
create temporary table oled_test_secrets(device_id uuid,credential text) on commit drop;
insert into oled_test_secrets select id,encode(extensions.gen_random_bytes(32),'hex') from public.devices
where id in ('b1000000-0000-4000-8000-000000000021','b1000000-0000-4000-8000-000000000022');
insert into private.device_credentials(device_id,credential_hash)
select device_id,extensions.crypt(credential,extensions.gen_salt('bf',12)) from oled_test_secrets;

create function pg_temp.oled_state(p_id uuid,p_activate boolean default false,p_expected integer default null)
returns jsonb language plpgsql as $$
declare v_identifier text;v_credential text;
begin
  select d.device_identifier,s.credential into v_identifier,v_credential from public.devices d
  join oled_test_secrets s on s.device_id=d.id where d.id=p_id;
  -- Advance ONLY a synthetic device's rate clock, no waits and no production changes.
  update private.device_pairing_state set last_state_request_at=clock_timestamp()-interval '3 seconds' where device_id=p_id;
  return public.carelink_device_pairing_state(v_identifier,v_credential,p_activate,p_expected);
end $$;
create function pg_temp.oled_ingest(p_generation integer,p_message text,p_legacy boolean default false)
returns jsonb language plpgsql as $$
declare v_credential text;v_item jsonb;
begin
  select credential into v_credential from oled_test_secrets where device_id='b1000000-0000-4000-8000-000000000021';
  v_item:=jsonb_build_object('message_id',p_message,'measured_at',now()-interval '1 minute','heart_rate',72,'spo2',97,'sensor_temperature',36.5,'quality','good');
  if not p_legacy then v_item:=v_item||jsonb_build_object('pairing_generation',p_generation);end if;
  return public.ingest_carelink_measurements('CL-OLEDTEST0001',v_credential,'synthetic-part-a',jsonb_build_array(v_item));
end $$;

do $$
declare v_state jsonb;v_repeat jsonb;v_result jsonb;v_session uuid;v_code text;v_credential text;v_before bigint;v_i integer;
  v_device uuid:='b1000000-0000-4000-8000-000000000021';
  v_a uuid:='b1000000-0000-4000-8000-000000000001';v_b uuid:='b1000000-0000-4000-8000-000000000002';
begin
  v_state:=pg_temp.oled_state(v_device);
  if v_state->>'state'<>'unpaired' or v_state->>'pairing_code' !~ '^\d{6}$'
     or abs(extract(epoch from (v_state->>'expires_at')::timestamptz-clock_timestamp())-600)>5 then
    raise exception 'six-digit / ten-minute session contract failed';end if;
  v_repeat:=pg_temp.oled_state(v_device);
  if v_repeat<>v_state then raise exception 'valid session not reused';end if;
  select id into v_session from private.pairing_codes where device_id=v_device and locked_at is null;
  if not exists(select 1 from private.pairing_codes where id=v_session and code_hash<>v_state->>'pairing_code'
    and extensions.crypt(v_state->>'pairing_code',code_hash)=code_hash and session_nonce is not null) then
    raise exception 'secure hash storage failed';end if;
  if exists(select 1 from information_schema.columns where table_schema='private' and table_name='pairing_codes'
    and column_name in ('pairing_code','plaintext_code','encrypted_code')) then raise exception 'plaintext/decryptable code column';end if;
  select credential into v_credential from oled_test_secrets where device_id=v_device;
  v_result:=public.carelink_device_pairing_state('CL-OLEDTEST0001',v_credential);
  if v_result->>'error_code'<>'RATE_LIMITED' then raise exception 'rate bound absent';end if;
  update private.pairing_codes set expires_at=clock_timestamp()-interval '1 second' where id=v_session;
  if (public.pair_carelink_device(v_a,'CL-OLEDTEST0001',v_state->>'pairing_code')->>'ok')::boolean then
    raise exception 'expired code accepted';end if;
  v_state:=pg_temp.oled_state(v_device);
  if (select id from private.pairing_codes where device_id=v_device and locked_at is null)=v_session then
    raise exception 'expiration did not rotate session';end if;
  select id into v_session from private.pairing_codes where device_id=v_device and locked_at is null;
  for v_i in 1..5 loop
    v_result:=public.pair_carelink_device(v_a,'CL-OLEDTEST0001','WRONGCODE');
    if (v_result->>'ok')::boolean then raise exception 'incorrect attempt accepted';end if;
  end loop;
  if not exists(select 1 from private.pairing_codes where id=v_session and failed_attempts=5 and locked_at is not null) then
    raise exception 'five attempt lock absent';end if;
  if (public.pair_carelink_device(v_a,'CL-OLEDTEST0001',v_state->>'pairing_code')->>'ok')::boolean then
    raise exception 'locked code accepted';end if;
  if pg_temp.oled_state(v_device)->>'error_code'<>'RATE_LIMITED' then raise exception 'lockout renewal cooldown absent';end if;
  update private.pairing_codes set locked_at=clock_timestamp()-interval '31 seconds' where id=v_session;
  v_state:=pg_temp.oled_state(v_device);v_code:=v_state->>'pairing_code';
  if (select id from private.pairing_codes where device_id=v_device and locked_at is null)=v_session then
    raise exception 'lockout did not rotate session';end if;
  if not (public.pair_carelink_device(v_a,'CL-OLEDTEST0001',v_code)->>'ok')::boolean then
    raise exception 'valid pairing failed';end if;
  if not exists(select 1 from private.pairing_codes where device_id=v_device and consumed_at is not null) then
    raise exception 'code not consumed';end if;
  if (public.pair_carelink_device(v_b,'CL-OLEDTEST0001',v_code)->>'ok')::boolean
     or (public.pair_carelink_device(v_a,'CL-OLEDTEST0001',v_code)->>'ok')::boolean then
    raise exception 'consumed/owned device paired again';end if;
  v_state:=pg_temp.oled_state(v_device);
  if v_state->>'state'<>'paired' or v_state ? 'pairing_code' or v_state ? 'expires_at'
    or v_state->>'pairing_generation'<>'1' then raise exception 'paired status response failed';end if;
  v_result:=pg_temp.oled_ingest(1,'oled-history-a-001');
  if v_result->>'inserted'<>'1' then raise exception 'current generation ingest failed';end if;
  if not exists(select 1 from public.device_measurements where device_id=v_device and patient_id='b1000000-0000-4000-8000-000000000011'
    and caregiver_id=v_a and pairing_generation=1) then raise exception 'snapshot missing';end if;
  if pg_temp.oled_ingest(1,'oled-history-a-001')->>'duplicates'<>'1' then raise exception 'idempotency lost';end if;
  if pg_temp.oled_ingest(1,'oled-no-gen-new001',true)->>'error_code'<>'GENERATION_REQUIRED' then
    raise exception 'newly provisioned device unexpectedly legacy';end if;
  -- Model the pre-rollout currently paired watch with this synthetic device ONLY.
  update private.device_pairing_state set legacy_ingestion_allowed=true where device_id=v_device;
  if pg_temp.oled_ingest(1,'oled-legacy-good01',true)->>'inserted'<>'1' then raise exception 'rollout legacy ingestion broken';end if;
  v_result:=pg_temp.oled_state(v_device,true,2);
  if v_result->>'error_code'<>'GENERATION_MISMATCH'
    or not (select legacy_ingestion_allowed from private.device_pairing_state where device_id=v_device) then
    raise exception 'mismatched handshake activated enforcement';end if;
  v_result:=pg_temp.oled_state(v_device,true,1);
  if v_result->>'generation_required'<>'true' then raise exception 'activation failed';end if;
  if pg_temp.oled_ingest(1,'oled-legacy-block1',true)->>'error_code'<>'GENERATION_REQUIRED' then
    raise exception 'missing generation accepted after handshake';end if;
  perform pg_temp.oled_state(v_device,false,null);
  if (select legacy_ingestion_allowed from private.device_pairing_state where device_id=v_device) then
    raise exception 'status downgraded enforcement';end if;
  if public.unpair_carelink_device(v_b,v_device) then raise exception 'other caregiver unpaired device';end if;
  select count(*) into v_before from public.device_measurements where device_id=v_device;
  if not public.unpair_carelink_device(v_a,v_device) then raise exception 'owner unpair failed';end if;
  if not public.unpair_carelink_device(v_a,v_device) or public.unpair_carelink_device(v_b,v_device) then
    raise exception 'unpair retry ownership/semantics failed';end if;
  if not exists(select 1 from private.device_pairing_state where device_id=v_device and pairing_generation=2 and not legacy_ingestion_allowed)
    or not exists(select 1 from private.device_credentials where device_id=v_device and revoked_at is null)
    or not exists(select 1 from public.devices where id=v_device and status='active' and paired_patient_id is null)
    then raise exception 'unpair revoked credential/status or wrong generation';end if;
  if (select count(*) from public.device_measurements where device_id=v_device)<>v_before then raise exception 'history deleted';end if;
  if pg_temp.oled_ingest(1,'oled-unpaired-old1')->>'error_code'<>'DEVICE_UNPAIRED' then raise exception 'unpaired upload accepted';end if;
  v_state:=pg_temp.oled_state(v_device);
  if v_state->>'pairing_generation'<>'2' then raise exception 'renewed session generation failed';end if;
  if not (public.pair_carelink_device(v_b,'CL-OLEDTEST0001',v_state->>'pairing_code')->>'ok')::boolean then
    raise exception 'new patient pair failed';end if;
  if public.unpair_carelink_device(v_a,v_device) then raise exception 'former owner unpaired new pairing';end if;
  if pg_temp.oled_ingest(1,'oled-queued-a-001')->>'error_code'<>'GENERATION_MISMATCH'
    or pg_temp.oled_ingest(2,'oled-queued-nogen',true)->>'error_code'<>'GENERATION_REQUIRED' then
    raise exception 'patient A queued reading accepted for B';end if;
  if pg_temp.oled_ingest(2,'oled-new-b-000001')->>'inserted'<>'1' then raise exception 'new generation rejected';end if;
  if not exists(select 1 from public.device_measurements where device_id=v_device and message_id='oled-new-b-000001'
    and patient_id='b1000000-0000-4000-8000-000000000012' and caregiver_id=v_b and pairing_generation=2) then
    raise exception 'new owner snapshot incorrect';end if;
  if (select count(*) from private.carelink_current_measurements where device_id=v_device)<>1 then
    raise exception 'analysis source includes former generation';end if;
  -- Old pending analysis must not be relabelled for B.
  perform private.analyze_carelink_personalized_measurement((select id from public.device_measurements where message_id='oled-history-a-001' and device_id=v_device));
  if exists(select 1 from private.personalized_anomaly_evaluations e join public.device_measurements m on m.id=e.source_measurement_id
    where m.device_id=v_device and m.pairing_generation=1 and e.patient_id='b1000000-0000-4000-8000-000000000012') then
    raise exception 'old analysis relabelled';end if;
  -- Whole-batch generation preflight: no partial insert before an invalid second record.
  v_result:=public.ingest_carelink_measurements('CL-OLEDTEST0001',v_credential,'test',jsonb_build_array(
    jsonb_build_object('message_id','oled-batch-good01','measured_at',now(),'pairing_generation',2),
    jsonb_build_object('message_id','oled-batch-old001','measured_at',now(),'pairing_generation',1)));
  if v_result->>'error_code'<>'GENERATION_MISMATCH' or exists(select 1 from public.device_measurements where device_id=v_device and message_id='oled-batch-good01') then
    raise exception 'batch generation check partially inserted';end if;
  if public.carelink_device_pairing_state('CL-OLEDTEST0001',null)->>'error_code'<>'DEVICE_AUTH_FAILED'
    or public.carelink_device_pairing_state('CL-OLEDTEST0001',repeat('f',64))->>'error_code'<>'DEVICE_AUTH_FAILED'
    or public.carelink_device_pairing_state('CL-NONEXIST0001',v_credential)->>'error_code'<>'DEVICE_AUTH_FAILED' then
    raise exception 'missing/invalid/unknown credential error leaked identity';end if;
  update public.devices set status='disabled' where id=v_device;
  if pg_temp.oled_state(v_device)->>'error_code'<>'DEVICE_AUTH_FAILED' then raise exception 'disabled device accepted';end if;
  update public.devices set status='active' where id=v_device;
  update private.device_credentials set revoked_at=now() where device_id=v_device;
  if pg_temp.oled_state(v_device)->>'error_code'<>'DEVICE_AUTH_FAILED' then raise exception 'revoked credential accepted';end if;
  if pg_temp.oled_ingest(2,'oled-revoked-0001')->>'ok'<>'false' then raise exception 'revoked ingestion accepted';end if;
  -- A distinct legacy synthetic device verifies ordinary unpair ALONE is a one-way cutoff.
  v_state:=pg_temp.oled_state('b1000000-0000-4000-8000-000000000022');
  if not (public.pair_carelink_device(v_a,'CL-OLEDTEST0002',v_state->>'pairing_code')->>'ok')::boolean then raise exception 'second synthetic pair failed';end if;
  update private.device_pairing_state set legacy_ingestion_allowed=true where device_id='b1000000-0000-4000-8000-000000000022';
  perform public.unpair_carelink_device(v_a,'b1000000-0000-4000-8000-000000000022');
  if (select legacy_ingestion_allowed from private.device_pairing_state where device_id='b1000000-0000-4000-8000-000000000022') then
    raise exception 'unpair did not disable legacy';end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub','b1000000-0000-4000-8000-000000000001',true);
do $$ begin
  if (select count(*) from public.device_measurements where device_id='b1000000-0000-4000-8000-000000000021')<>2
     or exists(select 1 from public.device_measurements where message_id='oled-new-b-000001') then
    raise exception 'A lost history or can see B history';end if;
  begin perform * from private.pairing_codes;raise exception 'browser read code hashes';exception when insufficient_privilege then null;end;
  begin update private.pairing_codes set failed_attempts=0;raise exception 'browser edited sessions';exception when insufficient_privilege then null;end;
end $$;
select set_config('request.jwt.claim.sub','b1000000-0000-4000-8000-000000000002',true);
do $$ begin
  if (select count(*) from public.device_measurements where device_id='b1000000-0000-4000-8000-000000000021')<>1 then
    raise exception 'B can see A history';end if;
end $$;
reset role;
do $$ declare v_role text;v_signature text;begin
  foreach v_role in array array['anon','authenticated'] loop
    foreach v_signature in array array['public.carelink_device_pairing_state(text,text,boolean,integer)',
      'public.pair_carelink_device(uuid,text,text)','public.unpair_carelink_device(uuid,uuid)',
      'public.ingest_carelink_measurements(text,text,text,jsonb)'] loop
      if has_function_privilege(v_role,v_signature,'EXECUTE') then raise exception 'browser privileged RPC execution';end if;
    end loop;
    if has_table_privilege(v_role,'private.pairing_codes','SELECT') or has_table_privilege(v_role,'private.device_pairing_state','SELECT') then
      raise exception 'private table readable';end if;
  end loop;
  if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='private'
    and c.relname in ('device_pairing_state','pairing_codes','device_credentials') and not(c.relrowsecurity and c.relforcerowsecurity)) then
    raise exception 'private RLS not forced';end if;
  -- No-policy RLS is intentional default deny, supplemented by owner-only ACLs.
  -- Assert the full access boundary, including service_role's lack of direct access.
  foreach v_role in array array['anon','authenticated','service_role'] loop
    if has_schema_privilege(v_role,'private','USAGE') then raise exception 'private schema exposed';end if;
    foreach v_signature in array array['private.device_credentials','private.device_pairing_state','private.pairing_codes'] loop
      if has_table_privilege(v_role,v_signature,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') then
        raise exception 'private table API privilege';end if;
    end loop;
  end loop;
  if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
    cross join lateral aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
    where n.nspname='private' and c.relname in ('device_pairing_state','pairing_codes','device_credentials')
      and a.grantee=0) then raise exception 'private table PUBLIC privilege';end if;
end $$;
rollback;
