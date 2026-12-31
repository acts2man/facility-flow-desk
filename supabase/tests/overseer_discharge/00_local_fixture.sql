-- Local fixture for 20270103194100_discharge_resident_with_rules.sql. Shapes follow live (read 2026-12-31) for the
-- columns discharge_resident() touches. discharge_resident() itself is the LIVE body (md5 checked in 01).
-- generate_discharge_final_invoice() and billing_profile_lapse_last_owed_day() are stubs that record the call.
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
grant usage on schema public to anon, authenticated, service_role;

create function public.normalize_role(t text) returns text language sql immutable as $$ select lower(btrim(t)) $$;
create table public.user_profile (id uuid primary key, email text, is_active boolean default true, role text default 'user',
  first_name text, last_name text, display_name text);
create table public.functional_assignment (user_email text, assigned_role text, additional_roles jsonb default '[]');
create table public.facility (id uuid primary key, name text, llc_id text, facility_type text default 'main', status text default 'active', home_number text);
create table public.room (id uuid primary key, facility_id uuid, status text default 'active', room_type text default 'private');
create table public.bed (id uuid primary key, room_id uuid, status text, updated_at timestamptz);
create table public.user_facility_access (user_id uuid, user_email text, facility_id uuid);
create table public.overseer_cover (covering uuid, facility_id uuid, starts date, ends date);
create table public.resident (id uuid primary key, first_name text, last_name text, status text, is_soft_deleted boolean default false,
  assigned_facility_id uuid, discharge_date date, discharge_type text, discharge_reason text);
create table public.assignment (id uuid primary key default gen_random_uuid(), resident_id uuid, bed_id uuid, status text, start_date date, end_date date, updated_at timestamptz, created_at timestamptz default now());
create table public.payer_alias (id uuid primary key, manual_only boolean, billing_type text, prepaid boolean);
create table public.billing_profile (id uuid primary key, resident_id uuid, payer_alias_id uuid, payer_name text, status text,
  rate_amount numeric, start_date date, billing_active boolean, end_date date);
create table public.accounting_invoice (id uuid primary key default gen_random_uuid(), billing_profile_id uuid, status text, period_end date, number text,
  resident_id uuid, llc_id text, created_at timestamptz default now());
create table public.billing_audit_log (id uuid primary key default gen_random_uuid(), resident_id text, entity_type text, entity_id text,
  action text, field_changes text, performed_by text, performed_at timestamptz, notes text, legacy_base44_id text,
  created_at timestamptz default now(), performed_by_email text, performed_by_id uuid);
create table public.resident_hold_event (id uuid primary key default gen_random_uuid(), resident_id uuid, status text, hold_start timestamptz,
  hold_end timestamptz, return_notes text, updated_at timestamptz);
create table public.system_alert (id uuid primary key default gen_random_uuid(), resident_id uuid, resolved_at timestamptz, resolved_by text,
  resolved_notes text, updated_at timestamptz, alert_type text, alert_domain text, severity text, assigned_to_user_id text, title text,
  description text, action_url text, context_key text, source_entity_type text, source_entity_id uuid, triggered_by_action text,
  escalation_status text, facility_id uuid, promotable boolean not null default true);
create table public.resident_document (id uuid primary key default gen_random_uuid(), resident_id uuid, document_type text, document_name text,
  file_url text, created_at timestamptz default now(), uploaded_at timestamptz);
create table public.final_invoice_calls (profile_id uuid, ps date, pe date);
create table public.review_tasks (resident_id uuid, status text);

create function public.billing_profile_lapse_last_owed_day(uuid) returns date language sql as $$ select null::date $$;
create function public.generate_discharge_final_invoice(p uuid, ps date, pe date, t text, r date, d date) returns jsonb
language plpgsql as $$ declare n text := 'T-INV-' || substr(p::text, 1, 8); begin
  insert into public.final_invoice_calls values (p, ps, pe);
  -- Same number in another company first, so the audit row must pick this resident's own invoice.
  insert into public.accounting_invoice (billing_profile_id, status, period_end, number, resident_id, llc_id)
    values (null, 'open', pe, n, gen_random_uuid(), 'LLC-OTHER');
  insert into public.accounting_invoice (billing_profile_id, status, period_end, number, resident_id, llc_id)
    values (p, 'open', pe, n, (select bp.resident_id from public.billing_profile bp where bp.id = p), 'LLC-T');
  return jsonb_build_object('created', true, 'invoice_number', n, 'amount', 1234.5, 'period_start', ps, 'period_end', pe,
                            'days', pe - ps + 1, 'payer_name', 'MasterCare', 'llc_id', 'LLC-T'); end $$;
create function public.review_task_trg() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin if new.status in ('discharged','deceased') and old.status is distinct from new.status then
  insert into public.review_tasks values (new.id, new.status); end if; return null; end $$;
create trigger trg_discharge_billing_review after update on public.resident for each row execute function public.review_task_trg();

-- the live helpers the wrapper uses (bodies as on live, simplified role read)
create function public.records_role_in(p_roles text[]) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.id = auth.uid() and up.is_active and (public.normalize_role(fa.assigned_role) = any (p_roles)
     or exists (select 1 from jsonb_array_elements_text(coalesce(fa.additional_roles,'[]'::jsonb)) ar where public.normalize_role(ar) = any (p_roles)))) $$;
create function public.overseer__is_overseer() returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email)
    where up.id = auth.uid() and public.normalize_role(fa.assigned_role) = 'home_overseer') $$;
create function public.overseer__current_homes() returns setof uuid language sql stable security definer set search_path = public, pg_temp as $$
  select distinct f.id from public.user_facility_access u join public.facility f on f.id = u.facility_id and f.facility_type='main' and f.status='active'
  where u.user_id = auth.uid() $$;
create function public.overseer__cover_homes() returns setof uuid language sql stable security definer set search_path = public, pg_temp as $$
  select c.facility_id from public.overseer_cover c where c.covering = auth.uid()
     and (now() at time zone 'America/Los_Angeles')::date between c.starts and c.ends $$;
create function public.can_change_resident_records() returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.records_role_in(array['resident_services_coordinator','accounting_manager','executive_director','app_manager','office_manager','home_director','compliance_manager']) $$;
-- live maps one owner login to the Executive Director seat; the test maps EX2 -> EX the same way
create function public.effective_actor_uuid(p_uid uuid default null) returns uuid language sql stable as $$
  select case when p_uid = '00000000-0000-0000-0000-0000000000e2' then '00000000-0000-0000-0000-0000000000e1'::uuid else p_uid end $$;
revoke all on function public.overseer__is_overseer(), public.overseer__current_homes(), public.overseer__cover_homes() from public;

-- row security like live: overseer may read but not write resident or billing tables
do $$ declare t text; begin
  foreach t in array array['resident','assignment','bed','billing_profile','accounting_invoice','resident_hold_event','system_alert','payer_alias','billing_audit_log'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('create policy sel on public.%I for select to authenticated using (true)', t);
    execute format($p$create policy wr on public.%I for update to authenticated using (public.records_role_in(array['resident_services_coordinator','executive_director'])) with check (true)$p$, t);
  end loop; end $$;
