-- Throwaway fixture for 20261005200639_extend_timesheet_links.sql.
-- The three timesheet_link BEFORE INSERT triggers and has_finance_access() are
-- copied from the live database (ntkmjjfjlipdqxkykrtw, pg_get_functiondef,
-- 2026-10-05), comments trimmed. Tables carry only the columns the code reads.
--
-- Run on an empty Postgres 15+:
--   psql -d proof -f 01_fixture.sql
--   psql -d proof -f ../../migrations/20261005200639_extend_timesheet_links.sql
--   psql -d proof -f 02_behaviour.sql
-- or simply: bash scripts/verify-extend-timesheet-links-sql.sh
-- Throwaway stand-in for the live objects the migration touches.
-- Supabase's API roles, and Supabase's DEFAULT PRIVILEGES on public functions
-- (read from live pg_default_acl, 2026-10-06: postgres grants EXECUTE on every
-- new function in public to anon, authenticated and service_role). Without this
-- line a throwaway cluster would hide exactly the grant mistakes the
-- permission proofs exist to catch.
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
create schema auth;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to authenticated, anon, service_role;

create table user_profile (id uuid primary key, email text, first_name text, last_name text, display_name text,
  role text, department text, departments jsonb default '[]', is_active boolean default true);
create table finance_access_grant (user_id uuid, revoked_at timestamptz, starts_on date, expires_on date);
create table llc (llc_id text primary key, name text);
create table facility (id uuid primary key default gen_random_uuid(), display_name text, llc_id text);
create table staff (id uuid primary key default gen_random_uuid(), first_name text not null, last_name text not null);
create table pay_period (id uuid primary key default gen_random_uuid(), period_start date not null, period_end date not null,
  lock_at timestamptz not null, status text not null default 'open', pay_date date not null);
create table schedule_assignment (id uuid primary key default gen_random_uuid(), staff_id uuid, facility_id uuid not null,
  service_date date not null, shift_start timestamptz not null, shift_end timestamptz not null, status text not null default 'scheduled');
create table timesheet_link (id uuid primary key default gen_random_uuid(), token text not null unique,
  schedule_assignment_id uuid not null, staff_id uuid not null, facility_id uuid not null, llc_id text not null,
  valid_from timestamptz not null, valid_until timestamptz not null, sent_at timestamptz, used_at timestamptz,
  reissue_of uuid, status text not null default 'issued', created_at timestamptz not null default now());
create table audit_log (id uuid primary key default gen_random_uuid(), occurred_at timestamptz not null default now(),
  actor_id uuid, actor_email text, actor_name text, source text not null default 'user',
  event_category text not null default 'mutation', action text not null, entity_type text, entity_id text,
  resident_id text, field_changes jsonb, ip_address text, user_agent text, notes text);
-- Money / payroll tables: must come out of every call byte-for-byte unchanged.
create table timecard (id uuid primary key default gen_random_uuid(), staff_id uuid, facility_id uuid, work_date date, status text, schedule_assignment_id uuid);
create table contractor_payment (id uuid primary key default gen_random_uuid(), staff_id uuid, llc_id text not null,
  period_start date, period_end date, pay_date date not null, method text not null, net_amount numeric not null,
  payment_type text not null default 'contractor_payout', status text not null default 'recorded');
create table check_register (id uuid primary key default gen_random_uuid(), amount numeric, payee text);

-- has_finance_access(): VERBATIM from live (pg_get_functiondef, 2026-10-06).
CREATE OR REPLACE FUNCTION public.has_finance_access()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from user_profile up
    where up.id = auth.uid() and up.is_active
      and (up.role = 'admin'
           or up.department = 'accounting'
           or up.departments ? 'accounting')
  )
  or exists (
    select 1 from finance_access_grant g
    join user_profile up on up.id = g.user_id and up.is_active
    where g.user_id = auth.uid() and g.revoked_at is null
      and (now() at time zone 'America/Los_Angeles')::date between g.starts_on and g.expires_on
  );
$function$;

-- The three BEFORE INSERT triggers, verbatim from live (pg_trigger, 2026-10-05).
CREATE OR REPLACE FUNCTION public.set_timesheet_link_expiry() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
declare v_service_date date; v_period_end date; v_rule timestamptz;
begin
  select sa.service_date into v_service_date from schedule_assignment sa where sa.id = NEW.schedule_assignment_id;
  if v_service_date is null then return NEW; end if;
  select p.period_end into v_period_end from pay_period p
   where v_service_date between p.period_start and p.period_end order by p.period_start limit 1;
  if v_period_end is null then return NEW; end if;
  v_rule := ((v_period_end + 2)::text || ' 06:59')::timestamp at time zone 'America/Los_Angeles';
  NEW.valid_until := greatest(v_rule, now() + interval '24 hours');
  return NEW;
end; $function$;
CREATE OR REPLACE FUNCTION public.enforce_timesheet_link_grace() RETURNS trigger LANGUAGE plpgsql
AS $function$
DECLARE v_end timestamptz; v_date date; v_lock timestamptz; v_base timestamptz;
BEGIN
  SELECT sa.shift_end, sa.service_date INTO v_end, v_date FROM public.schedule_assignment sa WHERE sa.id = NEW.schedule_assignment_id;
  IF v_end IS NULL THEN RETURN NEW; END IF;
  v_base := v_end + interval '24 hours';
  SELECT pp.lock_at INTO v_lock FROM public.pay_period pp
   WHERE v_date BETWEEN pp.period_start AND pp.period_end AND coalesce(pp.status,'open') = 'open' LIMIT 1;
  IF v_lock IS NOT NULL AND v_lock > v_base THEN NEW.valid_until := v_lock; ELSE NEW.valid_until := v_base; END IF;
  RETURN NEW;
END; $function$;
CREATE OR REPLACE FUNCTION public.enforce_timesheet_link_identity() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
declare v_staff uuid; v_fac uuid; v_llc text;
begin
  if TG_OP = 'UPDATE' and NEW.schedule_assignment_id is not distinct from OLD.schedule_assignment_id
     and NEW.staff_id is not distinct from OLD.staff_id and NEW.facility_id is not distinct from OLD.facility_id
     and NEW.llc_id is not distinct from OLD.llc_id then return NEW; end if;
  select sa.staff_id, sa.facility_id, f.llc_id into v_staff, v_fac, v_llc
    from schedule_assignment sa left join facility f on f.id = sa.facility_id where sa.id = NEW.schedule_assignment_id;
  if not found then return NEW; end if;
  if NEW.staff_id is distinct from v_staff then raise exception 'staff mismatch' using errcode = 'check_violation'; end if;
  if NEW.facility_id is distinct from v_fac then raise exception 'facility mismatch' using errcode = 'check_violation'; end if;
  if v_llc is not null and NEW.llc_id is distinct from v_llc then raise exception 'llc mismatch' using errcode = 'check_violation'; end if;
  return NEW;
end; $function$;
-- Trigger names as in live; Postgres fires same-timing triggers alphabetically,
-- so _expiry runs before _grace exactly as in production.
CREATE TRIGGER trg_timesheet_link_expiry BEFORE INSERT ON timesheet_link FOR EACH ROW EXECUTE FUNCTION set_timesheet_link_expiry();
CREATE TRIGGER trg_timesheet_link_grace  BEFORE INSERT ON timesheet_link FOR EACH ROW EXECUTE FUNCTION enforce_timesheet_link_grace();
CREATE TRIGGER trg_timesheet_link_identity BEFORE INSERT OR UPDATE ON timesheet_link FOR EACH ROW EXECUTE FUNCTION enforce_timesheet_link_identity();

-- The functions under test are SECURITY DEFINER and must work WITHOUT the
-- caller holding any table privilege, so the API roles get none here. (Live
-- grants more; that only makes the proof stricter, not weaker.)
grant usage on schema public to anon, authenticated, service_role;
