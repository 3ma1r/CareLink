-- LOCAL CANDIDATE ONLY: deployment requires explicit user approval.
-- Preserve existing SECURITY DEFINER, empty search_path and function ACLs.
-- No ownership/generation/range/rounding/alert rules are changed.
CREATE OR REPLACE FUNCTION public.ingest_carelink_measurements(p_device_identifier text, p_device_credential text, p_firmware_version text, p_measurements jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 v_row_index integer:=-1; v_field text; v_reason text; v_constraint text; v_column text;
 v_device_id uuid; v_hash text; v_item jsonb; v_inserted int:=0; v_duplicates int:=0; v_rows int;
 v_hr_quality text; v_spo2_quality text; v_temp_quality text; v_measurement_id bigint;
 v_inserted_ids bigint[]:=array[]::bigint[];
begin
 select d.id,c.credential_hash into v_device_id,v_hash
 from public.devices d join private.device_credentials c on c.device_id=d.id and c.revoked_at is null
 where d.device_identifier=upper(btrim(p_device_identifier)) and d.status='active' for update of d;
 if v_device_id is null or v_hash is null or extensions.crypt(p_device_credential,v_hash)<>v_hash then
   return jsonb_build_object('ok',false);
 end if;
 if p_measurements is null or jsonb_typeof(p_measurements)<>'array' or jsonb_array_length(p_measurements) not between 1 and 10 then
   return jsonb_build_object('ok',false,'invalid_payload',true);
 end if;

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
 for v_item in select value from jsonb_array_elements(p_measurements) loop
   v_row_index:=v_row_index+1;
   v_field:='measured_at'; v_reason:='TYPE';
   if (v_item->>'measured_at')::timestamptz < now()-interval '30 days'
      or (v_item->>'measured_at')::timestamptz > now()+interval '5 minutes'
      or (v_item ? 'confirmed_fall' and jsonb_typeof(v_item->'confirmed_fall')<>'boolean') then
      if v_item ? 'confirmed_fall' and jsonb_typeof(v_item->'confirmed_fall')<>'boolean' then
        v_field:='confirmed_fall'; v_reason:='TYPE';
      else v_reason:='TIMESTAMP_WINDOW'; end if;
      -- Raising reaches the function's exception subtransaction: no prefix survives.
      raise exception using errcode='PCL01',message='Measurement rejected';
   end if;
   v_hr_quality:=coalesce(v_item->>'heart_rate_quality',case when v_item->>'heart_rate' is null then 'missing' else coalesce(v_item->>'quality','missing') end);
   v_spo2_quality:=coalesce(v_item->>'spo2_quality',case when v_item->>'spo2' is null then 'missing' else coalesce(v_item->>'quality','missing') end);
   v_temp_quality:=coalesce(v_item->>'temperature_quality',case when v_item->>'sensor_temperature' is null then 'missing' else coalesce(v_item->>'quality','missing') end);
   if v_hr_quality not in ('good','unstable','missing') or v_spo2_quality not in ('good','unstable','missing') or v_temp_quality not in ('good','unstable','missing')
      or ((v_item->>'heart_rate' is null) <> (v_hr_quality='missing'))
      or ((v_item->>'spo2' is null) <> (v_spo2_quality='missing'))
      or ((v_item->>'sensor_temperature' is null) <> (v_temp_quality='missing')) then
      v_field:='metric_qualities'; v_reason:='QUALITY_CONSISTENCY';
      raise exception using errcode='PCL01',message='Measurement rejected';
   end if;
   v_field:='measurement'; v_reason:='DATABASE_CONSTRAINT';
   v_measurement_id:=null;
   insert into public.device_measurements(device_id,message_id,measured_at,heart_rate,spo2,sensor_temperature,movement,latitude,longitude,gps_fix_at,quality,battery_percent,heart_rate_quality,spo2_quality,temperature_quality,confirmed_fall)
   values(v_device_id,v_item->>'message_id',(v_item->>'measured_at')::timestamptz,
     round((v_item->>'heart_rate')::numeric)::smallint,(v_item->>'spo2')::numeric,(v_item->>'sensor_temperature')::numeric,
     (v_item->>'movement')::numeric,(v_item->>'latitude')::numeric,(v_item->>'longitude')::numeric,
     (v_item->>'gps_fix_at')::timestamptz,coalesce(v_item->>'quality','missing'),(v_item->>'battery_percent')::numeric,
     v_hr_quality,v_spo2_quality,v_temp_quality,coalesce((v_item->>'confirmed_fall')::boolean,false))
   on conflict(device_id,message_id) do nothing returning id into v_measurement_id;
   get diagnostics v_rows=row_count;
   if v_rows=1 then
     v_inserted:=v_inserted+1;
     v_inserted_ids:=array_append(v_inserted_ids,v_measurement_id);
   else v_duplicates:=v_duplicates+1; end if;
 end loop;
 v_row_index:=-1; -- Analyzer/infrastructure errors are not attributed to a captured row.
 for v_measurement_id in
   select m.id from public.device_measurements m
   where m.id=any(v_inserted_ids) order by m.measured_at,m.id
 loop
   perform private.analyze_carelink_measurement(v_measurement_id);
 end loop;
 update public.devices set last_contact_at=now(),firmware_version=nullif(left(btrim(p_firmware_version),40),'') where id=v_device_id;
 return jsonb_build_object('ok',true,'inserted',v_inserted,'duplicates',v_duplicates);
exception when others then
 -- Do not expose SQL messages/details, identifiers, values or arbitrary names.
 -- This handler also rolls back ALL writes made by this invocation.
 get stacked diagnostics v_constraint=CONSTRAINT_NAME,v_column=COLUMN_NAME;
 if v_row_index>=0 and SQLSTATE in ('PCL01','23514','23502','22P02','22003','22007','22008') then
   if SQLSTATE='23514' then
     v_field:=case v_constraint
       when 'device_measurements_heart_rate_check' then 'heart_rate'
       when 'device_measurements_spo2_check' then 'spo2'
       when 'device_measurements_sensor_temperature_check' then 'sensor_temperature'
       when 'device_measurements_movement_check' then 'movement'
       when 'device_measurements_battery_percent_check' then 'battery_percent'
       when 'device_measurements_message_id_check' then 'message_id'
       when 'device_measurements_quality_check' then 'quality'
       when 'device_measurements_check' then 'gps'
       when 'device_measurements_heart_rate_quality_check' then 'metric_qualities'
       when 'device_measurements_spo2_quality_check' then 'metric_qualities'
       when 'device_measurements_temperature_quality_check' then 'metric_qualities'
       when 'device_measurements_pairing_generation_check' then 'pairing_generation'
       else 'measurement' end;
   elsif SQLSTATE='23502' then
     v_field:=case when v_column in ('message_id','measured_at') then v_column else 'measurement' end;
   end if;
   return jsonb_build_object('ok',false,'invalid_payload',true,
     'error_code','MEASUREMENT_REJECTED','row_index',v_row_index,'field',v_field,'reason',v_reason);
 end if;
 return jsonb_build_object('ok',false,'error_code','INGEST_UNAVAILABLE');
end $function$
;

CREATE OR REPLACE FUNCTION public.carelink_device_pairing_state(p_device_identifier text, p_device_credential text, p_activate_generation_protocol boolean DEFAULT false, p_expected_generation integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    update public.devices set last_contact_at=greatest(last_contact_at,v_now) where id=v_device.id;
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
  update public.devices set last_contact_at=greatest(last_contact_at,v_now) where id=v_device.id;
  return jsonb_build_object('ok',true,'protocol_version',1,'state','unpaired',
    'pairing_generation',v_state.pairing_generation,'generation_required',true,
    'pairing_code',v_code,'expires_at',v_session.expires_at);
end $function$
;
