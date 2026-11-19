-- Throwaway-cluster fixture ONLY (scripts/verify-placement-payouts-sql.sh).
-- Minimal shapes of what 20261118042615_placement_payouts_phase_a.sql reads,
-- taken from live 2026-11-17. Never run this against live.
\set ON_ERROR_STOP on

create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end $$;
grant usage on schema public to anon, authenticated, service_role;
-- Supabase default privileges: new public tables / functions reach these roles.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;

create table public.llc (llc_id text primary key, name text, status text default 'active');
insert into public.llc (llc_id, name) values ('LLC-0009', 'Loving Legacy Senior Care LLC'), ('LLC-0013', 'Two Bank Care LLC'), ('LLC-0014', 'Sacramento Senior Placement LLC');

create table public.facility (id uuid primary key default gen_random_uuid(), name text not null, home_number text,
  facility_type text, llc_id text not null, status text default 'active');
insert into public.facility (name, home_number, facility_type, llc_id) values
  ('#30 Main Home', '30', 'main', 'LLC-0009'),
  ('#90 Bed Lease Home', '90', 'bed_lease', 'LLC-0009'),
  ('#91 Room Board Home', '91', 'room_and_board', 'LLC-0009'),
  ('#40 Other Company Home', '40', 'assisted', 'LLC-0013');
create table public.room (id uuid primary key default gen_random_uuid(), facility_id uuid not null references public.facility(id), room_number text not null);
create table public.bed (id uuid primary key default gen_random_uuid(), room_id uuid not null references public.room(id), bed_label text not null, status text default 'vacant');
create table public.resident (
  id uuid primary key default gen_random_uuid(), first_name text not null, last_name text not null,
  date_of_birth date, resident_match_key text, status text default 'active', move_in_date date,
  discharge_date date, discharge_type text, source_lead_id uuid, is_soft_deleted boolean default false, llc_id text,
  created_at timestamptz not null default now());
create table public.lead (
  id uuid primary key default gen_random_uuid(), first_name text not null, last_name text not null,
  status text default 'lead', source text, source_other text, using_agent boolean not null default false,
  agent_payment_type text, agent_payment_amount numeric(12,2), assigned_agent text, payer_not_known boolean default false,
  converted_resident_id uuid, created_at timestamptz not null default now(), updated_at timestamptz default now(),
  stage_entered_at timestamptz);
create table public.assignment (id uuid primary key default gen_random_uuid(), resident_id uuid not null, bed_id uuid not null,
  status text default 'active', start_date date not null, end_date date);
create table public.billing_profile (
  id uuid primary key default gen_random_uuid(), resident_id uuid not null, payer_name text not null, payer_type text,
  status text, billing_active boolean, is_soft_deleted boolean default false, rate_type text, rate_amount numeric,
  start_date date, end_date date, is_primary boolean default false, billing_setup_complete boolean);

create table public.user_profile (id uuid primary key, email text, display_name text);
create table public.functional_assignment (user_email text, assigned_role text, additional_roles jsonb default '[]'::jsonb);
create or replace function public.normalize_role(r text) returns text language sql immutable as $$ select lower(btrim(r)) $$;
create or replace function public._has_functional_role(p_roles text[]) returns boolean language sql stable security definer as $$
  select exists (select 1 from user_profile up join functional_assignment fa on fa.user_email = up.email
   where up.id = auth.uid() and (normalize_role(fa.assigned_role) = any(p_roles)
     or exists (select 1 from jsonb_array_elements_text(coalesce(fa.additional_roles,'[]'::jsonb)) ar where normalize_role(ar) = any(p_roles))));
$$;
create or replace function public.can_run_payout() returns boolean language sql stable security definer set search_path to 'public' as $$
  select public._has_functional_role(array['app_manager','executive_director','office_manager']);
$$;
create or replace function public.effective_actor_uuid(p_uid uuid default null) returns uuid language sql stable set search_path to 'public' as $$
  select coalesce(p_uid, auth.uid())
$$;
create table public.audit_log (id uuid primary key default gen_random_uuid(), occurred_at timestamptz not null default now(),
  actor_id uuid, actor_email text, actor_name text, source text, event_category text, action text, entity_type text, entity_id text,
  resident_id text, field_changes jsonb, ip_address text, user_agent text, notes text);
create or replace function public.record_audit_event() returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_changes jsonb;
begin
  if tg_op = 'UPDATE' then
    select jsonb_object_agg(k, jsonb_build_object('old', to_jsonb(old) -> k, 'new', to_jsonb(new) -> k))
      into v_changes from jsonb_object_keys(to_jsonb(new)) k
     where (to_jsonb(old) -> k) is distinct from (to_jsonb(new) -> k) and k <> 'updated_at';
  end if;
  insert into public.audit_log (actor_id, source, event_category, action, entity_type, entity_id, resident_id, field_changes)
  values (auth.uid(), 'user', 'mutation', lower(tg_op), tg_table_name,
          coalesce(to_jsonb(new) ->> 'id', to_jsonb(old) ->> 'id'), coalesce(to_jsonb(new) ->> 'resident_id', to_jsonb(old) ->> 'resident_id'), v_changes);
  return null;
end $$;

-- ── Payment side (Phase B). Shapes taken from live 2026-11-18; the 1099 trigger
-- functions are copied from live so "Mike stays out of the 1099 report" is
-- proved against the same behaviour. form_1099_report_rows is a SIMPLIFIED
-- stand-in (same selection rules, no duplicate-suppression); the live rolled-back
-- proof runs the real one.
create table public.staff (id uuid primary key default gen_random_uuid(), first_name text, last_name text);
create table public.vendor (
  id uuid primary key default gen_random_uuid(), name text not null, display_name text, legal_name text, payee_type text,
  is_1099 boolean not null default false, is_active boolean default true, active boolean not null default true,
  staff_id uuid, form_1099_type text check (form_1099_type is null or form_1099_type in ('nec', 'misc_rent', 'none')),
  w9_on_file boolean not null default false, w9_url text, tax_id text, tax_id_type text, tax_id_last4 text, tax_id_encrypted text,
  w9_received_at date, created_by_user_id uuid, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table public.bank_account (
  id uuid primary key default gen_random_uuid(), llc_id text not null, account_name text, bank_name text, account_type text,
  last_four text, active boolean not null default true);
create table public.expense_category (
  id uuid primary key default gen_random_uuid(), name text not null, code text, active boolean default true,
  account_type text, is_1099_reportable boolean default false, created_at timestamptz not null default now());
create table public.check_register (
  id uuid primary key default gen_random_uuid(), check_number text not null, bank_account_id uuid references public.bank_account(id),
  llc_id text not null, vendor_id uuid references public.vendor(id), category_id uuid references public.expense_category(id),
  amount numeric not null, check_date date not null, memo text, status text not null default 'outstanding',
  matched_bank_transaction_id uuid, matched_at timestamptz, voided_at timestamptz, voided_reason text, created_by_user_id uuid,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), matched_by text,
  method text default 'live_check', allocations jsonb, check_type text not null default 'payment', invoice_id uuid,
  income_attributed_to_vendor_id uuid, disbursement_entry_id uuid);
create table public.contractor_payment (
  id uuid primary key default gen_random_uuid(), staff_id uuid references public.staff(id), vendor_id uuid references public.vendor(id),
  llc_id text not null, facility_id uuid, period_start date, period_end date, pay_date date not null, method text not null,
  reference text, bank_account_id uuid references public.bank_account(id), days numeric, rate numeric, gross numeric,
  adjustments_total numeric not null default 0, loan_deduction numeric not null default 0, net_amount numeric not null,
  payment_type text not null default 'contractor_payout', taxable_1099 boolean not null default true,
  check_register_id uuid references public.check_register(id) on delete set null, status text not null default 'recorded',
  source text not null default 'manual', notes text, entered_by text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  constraint contractor_payment_method_check check (method = any (array['ach', 'check', 'zelle', 'cash', 'other'])),
  constraint contractor_payment_payee_required check (staff_id is not null or vendor_id is not null),
  constraint contractor_payment_payment_type_check check (payment_type = any (array['contractor_payout', 'rate_correction', 'bonus',
    'extra_days', 'transportation', 'loan_advance', 'loan_repayment', 'reimbursement', 'other'])),
  constraint contractor_payment_source_check check (source = any (array['manual', 'check_register_backfill', 'disbursement_backfill', 'payments_ui', 'batch'])),
  constraint contractor_payment_status_check check (status = any (array['recorded', 'cleared', 'voided'])));
create unique index idx_contractor_payment_register_once on public.contractor_payment (check_register_id) where check_register_id is not null;
create unique index check_register_matched_txn_uidx on public.check_register (matched_bank_transaction_id) where matched_bank_transaction_id is not null;
create table public.intercompany_transfer (id uuid primary key default gen_random_uuid());
create table public.bank_transaction (id uuid primary key default gen_random_uuid());

insert into public.vendor (id, name, display_name, payee_type, is_1099) values
  ('583909e8-968d-487e-8ab8-cb2643890163', 'Jose Aranda', 'Jose Aranda', '1099_contractor', true),
  ('c09acdda-5d4b-41c9-b225-ec7bcd7575ed', 'Mike Her', 'Mike Her', '1099_contractor', true),
  ('9a274baf-e6c3-4896-b0a8-161925415949', 'Pearls Placements for Seniors', 'Pearls Placements for Seniors', '1099_contractor', true);
update public.vendor set form_1099_type = 'nec' where name like 'Pearls%';
insert into public.bank_account (id, llc_id, account_name, bank_name, account_type, last_four) values
  ('08873a30-90b2-40a2-965e-f6f2d0a41b36', 'LLC-0014', 'Sacramento Senior Placement LLC ', 'Chase', 'Checking', '2327'),
  ('00000000-0000-0000-0000-00000000b009', 'LLC-0009', 'Loving Legacy operating', 'Wells Fargo', 'Checking', '9009'),
  ('00000000-0000-0000-0000-00000000b131', 'LLC-0013', 'Two Bank operating', 'Chase', 'Checking', '1053'),
  ('00000000-0000-0000-0000-00000000b132', 'LLC-0013', 'Two Bank payroll', 'Chase', 'Checking', '3809');
insert into public.expense_category (name, code, account_type, is_1099_reportable) values
  ('Contract Labor', '320', 'expense', true), ('Professional Services', '430', 'expense', true),
  ('Owner Draw / Owner Contribution', '920', 'non_expense', false), ('Transportation', '240', 'expense', false);

create or replace function public.payments_ui_register_method(p_method text) returns text language sql immutable as $$
  select case p_method when 'check' then 'live_check' when 'ach' then 'ach' when 'zelle' then 'zelle' when 'cash' then 'cash' else 'other' end
$$;
create or replace function public.payout_default_bank_account(p_llc_id text) returns uuid language sql stable set search_path to 'public' as $$
  select (select ba.id from bank_account ba where ba.llc_id = p_llc_id and ba.active limit 1)
   where (select count(*) from bank_account ba where ba.llc_id = p_llc_id and ba.active) = 1;
$$;
create or replace function public.form_1099_threshold(p_year int) returns numeric language sql immutable as $$
  select case when p_year <= 2025 then 600::numeric else 2000::numeric end
$$;
create or replace function public.form_1099_report_rows(p_tax_year integer)
returns table(form_type text, vendor_id uuid, staff_id uuid, total numeric, payment_count bigint, by_llc jsonb)
language sql stable security definer set search_path to 'public' as $$
  with rows_all as (
    select cp.vendor_id, cp.staff_id, cp.llc_id, cp.net_amount as amount
      from contractor_payment cp
     where cp.status <> 'voided' and cp.taxable_1099 = true and extract(year from cp.pay_date) = p_tax_year
    union all
    select cr.vendor_id, null::uuid, cr.llc_id, cr.amount
      from check_register cr
     where cr.check_type = 'contractor' and cr.status <> 'void' and extract(year from cr.check_date) = p_tax_year
       and not exists (select 1 from contractor_payment cp where cp.check_register_id = cr.id)
  ), per_llc as (select vendor_id, llc_id, sum(amount) t from rows_all group by 1, 2)
  select 'nec'::text, r.vendor_id, max(r.staff_id::text)::uuid, sum(r.amount), count(*),
         (select jsonb_agg(jsonb_build_object('llc_id', pl.llc_id, 'total', pl.t)) from per_llc pl where pl.vendor_id is not distinct from r.vendor_id)
    from rows_all r group by r.vendor_id
$$;
create or replace function public.vendor_1099_ytd_total(p_vendor_id uuid, p_tax_year integer) returns numeric
language sql stable security definer set search_path to 'public' as $$
  select coalesce(sum(r.total), 0) from public.form_1099_report_rows(p_tax_year) r where r.vendor_id = p_vendor_id;
$$;
-- copied from live
CREATE OR REPLACE FUNCTION public.vendor_1099_auto_flag(p_vendor_id uuid, p_tax_year integer)
 RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  v_vendor public.vendor%ROWTYPE; v_total numeric; v_thr numeric := public.form_1099_threshold(p_tax_year); v_name text; v_email text;
BEGIN
  SELECT * INTO v_vendor FROM public.vendor WHERE id = p_vendor_id;
  IF NOT FOUND OR v_vendor.is_1099 IS TRUE OR v_vendor.form_1099_type = 'none' THEN RETURN false; END IF;
  v_total := public.vendor_1099_ytd_total(p_vendor_id, p_tax_year);
  IF v_total < v_thr THEN RETURN false; END IF;
  UPDATE public.vendor SET is_1099 = true WHERE id = p_vendor_id AND is_1099 IS NOT TRUE;
  IF NOT FOUND THEN RETURN false; END IF;
  v_name := COALESCE(NULLIF(BTRIM(v_vendor.display_name), ''), v_vendor.name);
  SELECT up.email INTO v_email FROM public.user_profile up WHERE up.id = public.effective_actor_uuid();
  INSERT INTO public.audit_log (occurred_at, actor_id, actor_email, actor_name, source, event_category, action, entity_type, entity_id, resident_id, field_changes, ip_address, user_agent, notes)
  VALUES (now(), public.effective_actor_uuid(), v_email, NULL, 'system', 'mutation', 'update', 'vendor', p_vendor_id::text, NULL,
    jsonb_build_object('is_1099', jsonb_build_object('old', COALESCE(v_vendor.is_1099, false), 'new', true)), NULL, NULL,
    format('1099 required set automatically: %s was paid %s in %s, reaching the %s 1099 threshold.', v_name, to_char(v_total, 'FM$999,999,990.00'), p_tax_year, to_char(v_thr, 'FM$999,999,990.00')));
  RETURN true;
END; $function$;
CREATE OR REPLACE FUNCTION public.tg_contractor_payment_1099_auto_flag()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE v_vendor uuid;
BEGIN
  IF NEW.status = 'voided' OR NEW.taxable_1099 IS NOT TRUE OR NEW.pay_date IS NULL THEN RETURN NULL; END IF;
  v_vendor := COALESCE(NEW.vendor_id, (SELECT v.id FROM public.vendor v WHERE NEW.staff_id IS NOT NULL AND v.staff_id = NEW.staff_id
     ORDER BY (v.is_active IS DISTINCT FROM false) DESC, v.created_at LIMIT 1));
  IF v_vendor IS NULL OR EXISTS (SELECT 1 FROM public.vendor v WHERE v.id = v_vendor AND (v.is_1099 IS TRUE OR v.form_1099_type = 'none')) THEN RETURN NULL; END IF;
  BEGIN PERFORM public.vendor_1099_auto_flag(v_vendor, EXTRACT(YEAR FROM NEW.pay_date)::int);
  EXCEPTION WHEN OTHERS THEN RAISE WARNING '1099 auto-flag skipped for vendor %: %', v_vendor, SQLERRM; END;
  RETURN NULL;
END; $function$;
CREATE OR REPLACE FUNCTION public.tg_check_register_1099_auto_flag()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  IF NEW.check_type IS DISTINCT FROM 'contractor' OR NEW.status = 'void' OR NEW.vendor_id IS NULL OR NEW.check_date IS NULL THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.vendor v WHERE v.id = NEW.vendor_id AND (v.is_1099 IS TRUE OR v.form_1099_type = 'none')) THEN RETURN NULL; END IF;
  BEGIN PERFORM public.vendor_1099_auto_flag(NEW.vendor_id, EXTRACT(YEAR FROM NEW.check_date)::int);
  EXCEPTION WHEN OTHERS THEN RAISE WARNING '1099 auto-flag skipped for vendor %: %', NEW.vendor_id, SQLERRM; END;
  RETURN NULL;
END; $function$;
create trigger trg_contractor_payment_1099_auto_flag after insert or update on public.contractor_payment
  for each row execute function public.tg_contractor_payment_1099_auto_flag();
create trigger trg_check_register_1099_auto_flag after insert or update on public.check_register
  for each row execute function public.tg_check_register_1099_auto_flag();
-- copied from live
CREATE OR REPLACE FUNCTION public.vendor_1099_payment_warnings(p_vendor_id uuid, p_pay_date date, p_amount numeric)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE v_vendor public.vendor%ROWTYPE; v_year int; v_thr numeric; v_after numeric; v_name text; v_has_w9 boolean; v_out jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO v_vendor FROM public.vendor WHERE id = p_vendor_id;
  IF NOT FOUND OR p_pay_date IS NULL THEN RETURN v_out; END IF;
  v_name := COALESCE(NULLIF(BTRIM(v_vendor.display_name), ''), v_vendor.name);
  v_has_w9 := COALESCE(v_vendor.w9_on_file, false) OR NULLIF(BTRIM(COALESCE(v_vendor.w9_url, '')), '') IS NOT NULL;
  v_year := EXTRACT(YEAR FROM p_pay_date)::int; v_thr := public.form_1099_threshold(v_year);
  v_after := public.vendor_1099_ytd_total(p_vendor_id, v_year) + COALESCE(p_amount, 0);
  IF v_after >= v_thr AND v_vendor.form_1099_type IS DISTINCT FROM 'none' THEN
    IF NOT v_has_w9 THEN v_out := v_out || to_jsonb(format('With this payment %s has been paid %s in %s, at or over the %s 1099 threshold, and no W-9 is on file. Get a W-9 before year-end.', v_name, to_char(v_after, 'FM$999,999,990.00'), v_year, to_char(v_thr, 'FM$999,999,990.00'))); END IF;
    IF v_vendor.is_1099 IS NOT TRUE THEN v_out := v_out || to_jsonb(format('%s will be marked "1099 required".', v_name)); END IF;
  ELSIF NOT v_has_w9 THEN v_out := v_out || to_jsonb(format('No W-9 on file for %s.', v_name)); END IF;
  RETURN v_out;
END; $function$;

insert into public.user_profile (id, email) values
  ('00000000-0000-0000-0000-0000000000e1', 'exec@example.com'),
  ('00000000-0000-0000-0000-0000000000e2', 'office@example.com'),
  ('00000000-0000-0000-0000-0000000000a1', 'acct@example.com'),
  ('00000000-0000-0000-0000-0000000000a2', 'home@example.com'),
  ('00000000-0000-0000-0000-0000000000a3', 'cg@example.com');
insert into public.functional_assignment (user_email, assigned_role) values
  ('exec@example.com', 'executive_director'), ('office@example.com', 'office_manager'),
  ('acct@example.com', 'accounting_manager'), ('home@example.com', 'home_director'), ('cg@example.com', 'caregiver');
