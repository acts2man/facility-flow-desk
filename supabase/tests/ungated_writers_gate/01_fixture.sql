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
create table public.t_overseers (uid uuid);
create table public.t_writers (uid uuid);
-- stand-ins for the real predicates (their own bodies are other PRs'): "is this login an overseer / a billing writer"
create function public.overseer_lock_applies() returns boolean language sql stable security definer as
  $$ select exists (select 1 from public.t_overseers where uid = auth.uid()) $$;
create function public.can_write_billing_data() returns boolean language sql stable security definer as
  $$ select exists (select 1 from public.t_writers where uid = auth.uid()) $$;

create table public.resident (id uuid primary key, income_setup_status text, is_soft_deleted boolean);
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
create table public.insurance_policy (id uuid primary key, mailing_address text, mailing_address_source text, address_verified_at timestamptz,
  address_verified_by text, updated_at timestamptz);
create table public.system_alert (id uuid primary key default gen_random_uuid(), context_key text, alert_type text, alert_domain text,
  resolved_at timestamptz, resolved_by text, resolved_notes text, updated_at timestamptz);
-- stand-ins for the two functions whose BODY the migration does not touch (only their grants change)
create function public.ensure_pay_periods(p_months_ahead integer) returns jsonb language plpgsql security definer set search_path to 'public'
  as $$ begin return jsonb_build_object('ok', true); end $$;
create function public.record_email_delivery_event(p_event_type text, p_recipient text, p_resend_email_id text, p_svix_id text,
  p_bounce_type text, p_bounce_subtype text, p_diagnostic text, p_occurred_at timestamp with time zone, p_payload jsonb)
  returns jsonb language plpgsql security definer set search_path to 'public' as $$ begin return jsonb_build_object('ok', true); end $$;
-- the definer caller that must keep working for a signed-in user (it stands for check_pay_period_coverage())
create function public.t_definer_caller() returns jsonb language plpgsql security definer set search_path to 'public'
  as $$ begin return public.ensure_pay_periods(1); end $$;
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
