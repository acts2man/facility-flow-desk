-- Throwaway-cluster stand-ins: Supabase roles, auth.uid(), the tables the six functions touch (only the columns they use),
-- and stubs of the two helper predicates. Default privileges mimic Supabase's (EXECUTE on new functions to the three roles BY NAME).
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema public, auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;

create table public.user_profile (id uuid primary key, email text, is_active boolean, first_name text, last_name text, display_name text,
  profile_photo_url text, department text, inbox_email text);
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text,
  created_at timestamptz not null default now());
create table public.facility (id uuid primary key, facility_type text, status text);
create table public.user_facility_access (user_id uuid, user_email text, facility_id uuid);
create table public.overseer_cover (covering_user_id uuid, covered_user_id uuid, cancelled_at timestamptz, starts_on date, ends_on date);
create table public.room (id uuid primary key, facility_id uuid);
create table public.bed (id uuid primary key, room_id uuid);
create table public.assignment (id uuid primary key default gen_random_uuid(), resident_id uuid, bed_id uuid, status text);
create table public.t_writers (uid uuid);
-- The overseer predicates and home helpers are the REAL live bodies (md5-pinned in 02_before.sql), over minimal tables.
set check_function_bodies = off;   -- these bodies name tables created further down this file
do $$ begin
  execute 'create or replace function public.normalize_role(p text) returns text language sql immutable as $function$'
    || replace(E'\n  select case p\n    when ''care_home_admin''    then ''home_admin''\n    when ''care_home_director'' then ''home_director''\n    when ''care_home_staff''    then ''caregiver''\n    else p end;\n', E'\n', E'\r\n')
    || '$function$';
end $$;
create function public.overseer_lock_applies() returns boolean language sql stable security definer set search_path to 'public' as $q$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and public.normalize_role(fa.assigned_role) = 'home_overseer')
$q$;
create function public.overseer__today() returns date language sql stable as $q$ select (now() at time zone 'America/Los_Angeles')::date $q$;
create function public.overseer__role() returns text language sql stable security definer set search_path to 'public' as $q$
  select public.normalize_role(fa.assigned_role)
  from public.user_profile up
  join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
  where up.id = auth.uid() and coalesce(up.is_active, false)
  order by fa.created_at limit 1
$q$;
create function public.overseer__is_overseer() returns boolean language sql stable security definer set search_path to 'public' as $q$
  select coalesce(public.overseer__role() = 'home_overseer', false)
$q$;
create function public.overseer__my_homes() returns setof uuid language sql stable security definer set search_path to 'public' as $q$
  select distinct f.id
  from public.user_facility_access u
  join public.facility f on f.id = u.facility_id and f.facility_type = 'main' and f.status = 'active'
  where u.user_id = auth.uid()
     or lower(coalesce(u.user_email, '')) = lower(coalesce((select email from public.user_profile where id = auth.uid()), '~'))
$q$;
create function public.overseer__own_homes_of(p_user uuid) returns setof uuid language sql stable security definer set search_path to 'public' as $q$
  select distinct f.id
  from public.user_profile cp
  join public.user_facility_access u
    on u.user_id = cp.id or lower(coalesce(u.user_email, '')) = lower(coalesce(cp.email, '~'))
  join public.facility f on f.id = u.facility_id and f.facility_type = 'main' and f.status = 'active'
  where cp.id = p_user
$q$;
create function public.overseer__cover_homes() returns setof uuid language sql stable security definer set search_path to 'public' as $q$
  select distinct h.id
  from public.overseer_cover c
  join public.user_profile cov on cov.id = c.covering_user_id and coalesce(cov.is_active, false)
  join public.user_profile ov on ov.id = c.covered_user_id and coalesce(ov.is_active, false)
  cross join lateral public.overseer__own_homes_of(c.covered_user_id) as h(id)
  where c.covering_user_id = auth.uid()
    and c.cancelled_at is null
    and c.starts_on <= public.overseer__today()
    and c.ends_on >= public.overseer__today()
    and public.overseer__is_overseer()
    and exists (select 1 from public.functional_assignment fa
                where lower(fa.user_email) = lower(ov.email) and public.normalize_role(fa.assigned_role) = 'home_overseer')
$q$;
create function public.overseer__work_homes() returns setof uuid language sql stable security definer set search_path to 'public' as $q$
  select m from public.overseer__my_homes() as m
  union
  select c from public.overseer__cover_homes() as c
$q$;
create function public.overseer_can_access_resident(p_resident text) returns boolean language sql stable security definer set search_path to 'public' as $q$
  select public.overseer__is_overseer() and exists (
    select 1
    from public.resident r
    join public.assignment a on a.resident_id = r.id and a.status = 'active'
    join public.bed b on b.id = a.bed_id
    join public.room rm on rm.id = b.room_id
    where r.id::text = p_resident
      and r.status = 'active'
      and coalesce(r.is_soft_deleted, false) = false
      and rm.facility_id in (select public.overseer__work_homes()))
$q$;
reset check_function_bodies;
-- stand-in for the billing predicate (its own body is another PR's): "is this login a billing writer"
create function public.can_write_billing_data() returns boolean language sql stable security definer as
  $$ select exists (select 1 from public.t_writers where uid = auth.uid()) $$;

create table public.resident (id uuid primary key, income_setup_status text, is_soft_deleted boolean, status text default 'active');
create table public.billing_flag (id uuid primary key, name text, group_key text, derived_rule_key text, is_active boolean);
create table public.resident_billing_flag (resident_id uuid, billing_flag_id uuid, billing_flag_name text, group_key text, source text,
  created_by text, dismissed_at timestamptz);
create table public.resident_hold_event (resident_id uuid, status text, hold_start timestamptz);
create table public.resident_autopay (resident_id uuid, status text, method_kind text);
create table public.payer_alias (id uuid primary key default gen_random_uuid(), canonical text, alias text);
create table public.billing_profile (id uuid primary key default gen_random_uuid(), resident_id uuid, payer_alias_id uuid, status text,
  recurring_enabled boolean, billing_active boolean, end_date date, updated_at timestamptz, payer_name text, billing_type text,
  recurring_frequency text, start_date date, rate_type text, rate_amount numeric, pay_terms text, next_invoice_date date,
  is_soft_deleted boolean, billing_contact_email text, billing_contact_name text, rate_exception boolean);
create function public.generate_invoices_for_profile(p uuid) returns jsonb language sql as $$ select '{"created": false}'::jsonb $$;
create table public.insurance_policy (id uuid primary key, resident_id uuid, mailing_address text, mailing_address_source text, address_verified_at timestamptz,
  address_verified_by text, updated_at timestamptz);
create table public.system_alert (id uuid primary key default gen_random_uuid(), context_key text, alert_type text, alert_domain text,
  resolved_at timestamptz, resolved_by text, resolved_notes text, updated_at timestamptz);
-- stand-ins for the two functions whose BODY the migration does not touch (only their grants change)
create function public.ensure_pay_periods(p_months_ahead integer default 12) returns jsonb language plpgsql security definer set search_path to 'public'
  as $$ begin return jsonb_build_object('ok', true); end $$;
create function public.record_email_delivery_event(p_event_type text, p_recipient text,
  p_resend_email_id text default null, p_svix_id text default null, p_bounce_type text default null, p_bounce_subtype text default null,
  p_diagnostic text default null, p_occurred_at timestamp with time zone default null, p_payload jsonb default null)
  returns jsonb language plpgsql security definer set search_path to 'public' as $$ begin return jsonb_build_object('ok', true); end $$;
-- run a statement, catch its SQLSTATE: t_expect(sql, expected sqlstate or 'ok', label)
create function public.t_expect(p_sql text, p_expect text, p_label text) returns void language plpgsql as $$
declare v_state text := 'ok'; v_msg text;
begin
  begin execute p_sql; exception when others then v_state := sqlstate; v_msg := sqlerrm; end;
  if v_state = p_expect then raise notice 'PASS: %', p_label;
  else raise notice 'FAIL: % (expected %, got % %)', p_label, p_expect, v_state, coalesce(v_msg, ''); end if;
end $$;
grant execute on function public.t_expect(text, text, text) to public;
create function public.t_is(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if coalesce(p_ok, false) then raise notice 'PASS: %', p_label; else raise notice 'FAIL: %', p_label; end if; end $$;
grant execute on function public.t_is(boolean, text) to public;
-- helper: what a function looks like (md5 of body, guard block removed; CR removed)
create function public.t_body_md5(p_name text) returns text language sql as $$
  select md5(regexp_replace(replace(p.prosrc, E'\r', ''), E'  -- >>> G access guard\n.*?  -- <<< G access guard\n', '', 's'))
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = p_name $$;
create function public.t_chat_inner_md5() returns text language sql as $$
  select md5(regexp_replace(rtrim(btrim(regexp_replace(regexp_replace(replace(p.prosrc, E'\r', ''), '^.*return \(', '', 's'), E'\\);\\s*end;\\s*$', '', 's'), E' \n'), ';'), '\s+', ' ', 'g'))
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'list_internal_chat_users' $$;
create function public.t_chat_live_md5() returns text language sql as $$
  select md5(regexp_replace(rtrim(btrim(replace(p.prosrc, E'\r', ''), E' \n'), ';'), '\s+', ' ', 'g'))
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'list_internal_chat_users' $$;
