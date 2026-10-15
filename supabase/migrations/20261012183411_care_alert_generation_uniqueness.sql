-- LOCAL CANDIDATE ONLY. Production application requires explicit user approval.
-- Fix generation isolation at the uniqueness boundary, not health rules/statuses.
-- Apply as one transaction through the tracked migration runner.
set local lock_timeout='5s';
set local statement_timeout='30s';

-- Fail closed if historical provenance cannot be derived without guessing.
do $$ begin
  if exists(select 1 from public.care_alerts a
    join public.device_measurements m on m.id=a.source_measurement_id
    where m.pairing_generation is null or m.device_id<>a.device_id or m.patient_id is distinct from a.patient_id) then
    raise exception 'Alert generation backfill requires proven source ownership';
  end if;
  if not exists(select 1 from pg_trigger where tgrelid='public.care_alerts'::regclass
    and tgname='care_alerts_lifecycle_before_update' and tgenabled='O') then
    raise exception 'Unexpected alert lifecycle trigger state';
  end if;
end $$;

alter table public.care_alerts add column pairing_generation integer check(pairing_generation>0);
-- ADD COLUMN holds the table lock until commit. No concurrent alert write can
-- occur while the lifecycle trigger is briefly disabled for this metadata-only
-- backfill. Preserve ALL old columns, including status and updated_at.
alter table public.care_alerts disable trigger care_alerts_lifecycle_before_update;
update public.care_alerts a set pairing_generation=m.pairing_generation
from public.device_measurements m where m.id=a.source_measurement_id;
alter table public.care_alerts enable trigger care_alerts_lifecycle_before_update;
alter table public.care_alerts alter column pairing_generation set not null;

create function private.carelink_alert_generation() returns trigger
language plpgsql security definer set search_path='' as $$
declare v_generation integer;
begin
  if tg_op='UPDATE' then
    if row(new.device_id,new.patient_id,new.source_measurement_id,new.pairing_generation)
      is distinct from row(old.device_id,old.patient_id,old.source_measurement_id,old.pairing_generation) then
      raise exception 'Alert source ownership is immutable' using errcode='42501';
    end if;
    return new;
  end if;
  select m.pairing_generation into v_generation from public.device_measurements m
  where m.id=new.source_measurement_id and m.device_id=new.device_id and m.patient_id=new.patient_id;
  if v_generation is null or (new.pairing_generation is not null and new.pairing_generation<>v_generation) then
    raise exception 'Alert source generation mismatch' using errcode='23514';
  end if;
  new.pairing_generation:=v_generation;
  return new;
end $$;
revoke all on function private.carelink_alert_generation() from public,anon,authenticated,service_role;
create trigger carelink_alert_generation before insert or update on public.care_alerts
for each row execute function private.carelink_alert_generation();

-- Never commit a gap without uniqueness enforcement. Preserve the index name.
create unique index care_alerts_one_open_vital_rule_generation
on public.care_alerts(patient_id,device_id,rule_id,rule_version,pairing_generation)
where alert_type='vital' and status in ('active','acknowledged');
drop index public.care_alerts_one_open_vital_rule;
alter index public.care_alerts_one_open_vital_rule_generation rename to care_alerts_one_open_vital_rule;

-- SELECT * views retain their old column list; append the new snapshot column.
-- CREATE OR REPLACE preserves the existing owner and grants.
create or replace view private.carelink_current_alerts with(security_invoker=true) as
select a.* from public.care_alerts a
join private.carelink_current_measurements m on m.id=a.source_measurement_id;
revoke all on private.carelink_current_alerts from public,anon,authenticated,service_role;
