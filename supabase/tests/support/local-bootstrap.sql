-- Disposable local PostgreSQL only. Auth/extension scheduling shims, no remote calls.
do $$ begin
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin;end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin;end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls;end if;
end $$;
create schema auth;
create schema extensions;
grant usage on schema public,auth to anon,authenticated,service_role;
create table auth.users(instance_id uuid,id uuid primary key,aud text,role text,email text,
encrypted_password text,email_confirmed_at timestamptz,raw_app_meta_data jsonb,
raw_user_meta_data jsonb,created_at timestamptz,updated_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$
select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
create function public.rls_auto_enable() returns void language sql as $$ select $$;
create schema cron;
create table cron.job(jobid bigint generated always as identity,jobname text,command text);
create function cron.schedule(text,text,text) returns bigint language plpgsql as $$
declare i bigint;begin insert into cron.job(jobname,command) values($1,$3) returning jobid into i;return i;end $$;
create function cron.unschedule(bigint) returns boolean language plpgsql as $$
begin delete from cron.job where jobid=$1;return found;end $$;
create schema vault;
create table vault.decrypted_secrets(name text,decrypted_secret text);
create schema net;
create function net.http_post(url text,body jsonb,params jsonb default '{}',headers jsonb default '{}',timeout_milliseconds integer default 5000)
returns bigint language sql as $$select 1::bigint$$;
