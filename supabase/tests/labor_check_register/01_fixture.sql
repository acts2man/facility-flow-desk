-- Fixture for the labor-check proof. Throwaway cluster only.
-- Tables: the live column lists (read 2026-12-30), no data.
-- Functions: the money ones verbatim from live (f_*.sql, md5-checked by the
-- harness); helpers that only format text are small stand-ins.
create extension if not exists pgcrypto;
do $$ begin
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
exception when duplicate_object then null; end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated, service_role;
grant execute on function auth.uid() to public;

create table public.user_profile (id uuid primary key, email text, display_name text, role text default 'user',
  department text, departments jsonb default '[]', is_active boolean default true);
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text,
  assigned_role text, additional_roles jsonb default '[]');
create table public.finance_access_grant (id uuid primary key default gen_random_uuid(), user_id uuid,
  starts_on date, expires_on date, revoked_at timestamptz);
create table public.app_config (key text primary key, value text);

create table public.bank_account (id uuid default gen_random_uuid() not null primary key, llc_id text, account_name text not null, bank_name text, account_type text, last_four text, plaid_connected boolean default false not null, active boolean default true not null, notes text, legacy_base44_id text, created_at timestamp with time zone default now() not null, updated_at timestamp with time zone default now() not null, import_mapping_template jsonb);
create table public.bank_transaction (id uuid default gen_random_uuid() not null primary key, bank_account_id uuid, llc_id text, facility_id uuid, transaction_date date not null, amount numeric not null, direction text not null, description text not null, vendor_name text, payee_vendor_id uuid, category_id uuid, check_number text, card_last_four text, receipt_url text, statement_month text, status text default 'pending_coding'::text not null, notes text, import_batch_id text, legacy_base44_id text, created_at timestamp with time zone default now() not null, updated_at timestamp with time zone default now() not null, has_matched_payments boolean default false not null, import_seq integer default 0 not null, plaid_transaction_id text, source text default 'csv'::text not null, pending boolean default false not null);
create table public.check_register (id uuid default gen_random_uuid() not null primary key, legacy_base44_id text, check_number text not null, bank_account_id uuid, llc_id text not null, vendor_id uuid, category_id uuid, amount numeric not null, check_date date not null, memo text, status text default 'outstanding'::text not null, matched_bank_transaction_id uuid, matched_at timestamp with time zone, voided_at timestamp with time zone, voided_reason text, created_by_user_id uuid, created_at timestamp with time zone default now() not null, updated_at timestamp with time zone default now() not null, matched_by text, method text default 'live_check'::text, allocations jsonb, check_type text default 'payment'::text not null, invoice_id uuid, income_attributed_to_vendor_id uuid, disbursement_entry_id uuid);
create table public.contractor_payment (id uuid default gen_random_uuid() not null primary key, staff_id uuid, vendor_id uuid, llc_id text not null, facility_id uuid, period_start date, period_end date, pay_date date not null, method text not null, reference text, bank_account_id uuid, days numeric(6,2), rate numeric(10,2), gross numeric(12,2), adjustments_total numeric(12,2) default 0 not null, loan_deduction numeric(12,2) default 0 not null, net_amount numeric(12,2) not null, payment_type text default 'contractor_payout'::text not null, taxable_1099 boolean default true not null, check_register_id uuid, status text default 'recorded'::text not null, source text default 'manual'::text not null, notes text, entered_by text, created_at timestamp with time zone default now() not null, updated_at timestamp with time zone default now() not null, covered_timecard_ids uuid[], applied_adjustment_ids uuid[], loan_id uuid, loan_installment_id uuid, transport_ride_ids uuid[], transport_ride_snapshot jsonb);
create table public.disbursement_batch (id uuid default gen_random_uuid() not null primary key, period_start date not null, period_end date not null, llc_id text, status text default 'draft'::text not null, total_gross numeric default 0 not null, entry_count integer default 0 not null, notes text, created_by text, created_at timestamp with time zone default now() not null, updated_at timestamp with time zone default now() not null, total_adjustments numeric default 0 not null, total_net numeric default 0 not null, approved_by uuid, approved_at timestamp with time zone, closed_by uuid, closed_at timestamp with time zone);
create table public.disbursement_entry (id uuid default gen_random_uuid() not null primary key, batch_id uuid not null, staff_id uuid not null, facility_id uuid, llc_id text, staff_name text, pay_basis text, rate numeric, days_worked numeric, gross_disbursement numeric default 0 not null, created_at timestamp with time zone default now() not null, adjustments_total numeric default 0 not null, net_disbursement numeric default 0 not null, payout_class text default 'A'::text, payment_method text, paid_date date, payment_reference text, payment_status text default 'pending'::text check (payment_status is null or payment_status in ('pending','sent','cleared','returned','voided')), paid_by uuid, paid_at timestamp with time zone, matched_bank_transaction_id uuid, payment_note text, check_register_id uuid, contractor_payment_id uuid, voided_at timestamp with time zone, voided_reason text, reissued_from_entry_id uuid);
create table public.expense_category (id uuid default gen_random_uuid() not null primary key, name text not null, code text, parent_id uuid, is_1099_reportable boolean default false not null, active boolean default true not null, notes text, legacy_base44_id text, created_at timestamp with time zone default now() not null, updated_at timestamp with time zone default now() not null, account_type text default 'expense'::text not null, allow_refund_coding boolean default false not null, reserve_class text, cost_scope text, reserve_smoothing_months integer);
create table public.facility (id uuid default gen_random_uuid() not null primary key, name text not null, address text, phone text, capacity integer, care_home_license_number text, administrator_name text, administrator_contact text, llc_id text not null, billing_entity_id uuid, home_number text, status text default 'active'::text not null, created_at timestamp with time zone default now(), updated_at timestamp with time zone default now(), legacy_base44_id text, image_url text, facility_type text default 'main'::text not null, break_count smallint default 2 not null, display_name text, licensee_staff_id uuid, licensee_admin_id uuid, licensee_name text, facility_email text);
create table public.llc (id uuid default gen_random_uuid() not null primary key, llc_id text not null unique, name text not null, ein text, principal_address text, licensee text, ccld text, default_collector_email text, status text default 'active'::text not null, notes text, created_at timestamp with time zone default now(), updated_at timestamp with time zone default now(), legacy_base44_id text, pending_license_change boolean default false, stripe_connect_account_id text, phone text, email text, website text, logo_url text, dba_name text, remit_to_name text, remit_to_address text, remit_instructions text, hosted_checkout_enabled boolean default false not null, statement_template_id text, company_level_coding_only boolean default false not null);
create table public.pay_period (id uuid default gen_random_uuid() not null primary key, period_start date not null, period_end date not null, lock_at timestamp with time zone not null, status text default 'open'::text not null, locked_at timestamp with time zone, created_at timestamp with time zone default now() not null, pay_date date not null);
create table public.schedule_assignment (id uuid default gen_random_uuid() not null primary key, staff_id uuid, facility_id uuid not null, service_date date not null, slot smallint default 1 not null, shift_start timestamp with time zone not null, shift_end timestamp with time zone not null, status text default 'scheduled'::text not null, source text default 'manual'::text not null, note text);
create table public.staff (id uuid default gen_random_uuid() not null primary key, first_name text not null, last_name text not null, role text, assigned_facility_id uuid, status text default 'active'::text not null, pay_rate numeric, pay_rate_type text, pay_frequency text, pay_cycle_start_date date, pay_one_time_date date, pto_eligible boolean default false not null, tax_id_type text, tax_id_last4 text, contact_email text, contact_phone text, profile_image_url text, notes text, legacy_base44_id text, created_at timestamp with time zone default now() not null, updated_at timestamp with time zone default now() not null, payment_method text, aka_names text[] default '{}'::text[] not null, payout_llc_override text, needs_facility_assignment boolean default false not null);
create table public.staff_loan (id uuid default gen_random_uuid() not null primary key, staff_id uuid not null, description text, original_principal numeric not null, installment_amount numeric not null, total_installments integer not null, installments_paid integer default 0 not null, balance_remaining numeric not null, status text default 'active'::text not null, notes text, created_at timestamp with time zone default now() not null, updated_at timestamp with time zone default now() not null, llc_id text, advanced_on date, advance_method text, advance_reference text, first_period_start date, first_period_end date);
create table public.staff_loan_installment (id uuid default gen_random_uuid() not null primary key, loan_id uuid not null, staff_id uuid not null, period_start date not null, period_end date not null, amount numeric(12,2) not null, taken_on date default ((now() AT TIME ZONE 'America/Los_Angeles'::text))::date not null, notes text, created_at timestamp with time zone default now() not null, batch_id uuid);
create table public.staff_payroll_adjustment (id uuid default gen_random_uuid() not null primary key, staff_id uuid not null, period_start date not null, period_end date not null, adjustment_type text not null, amount numeric not null, description text not null, approved_by text, llc_id text not null, applied boolean default false not null, taxable_1099 boolean default false not null, created_at timestamp with time zone default now() not null, applied_batch_id uuid, applied_at timestamp with time zone, days_count numeric(6,2), service_date date, ride_bank_transaction_id uuid);
create table public.staff_role_assignment (id uuid default gen_random_uuid() not null primary key, staff_id uuid not null, facility_id uuid not null, staff_role text not null, is_primary boolean default false not null, pay_rate numeric, pay_rate_type text, status text default 'active'::text not null);
create table public.timecard (id uuid default gen_random_uuid() not null primary key, staff_id uuid not null, facility_id uuid, work_date date not null, hours numeric, status text default 'pending'::text not null, is_time_off boolean default false not null, pay_code text, approved_by text, approved_at timestamp with time zone, disbursement_batch_id uuid, notes text, rejection_note text, pay_days numeric default 1.0 not null, contractor_payment_id uuid);
create table public.vendor (id uuid default gen_random_uuid() not null primary key, name text not null, default_expense_category_id uuid, is_1099 boolean default false not null, active boolean default true not null, created_at timestamp with time zone default now() not null, display_name text, is_active boolean default true, staff_id uuid);

-- verbatim live helpers
CREATE OR REPLACE FUNCTION public.normalize_role(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $function$
  select case p when 'care_home_admin' then 'home_admin' when 'care_home_director' then 'home_director'
    when 'care_home_staff' then 'caregiver' else p end; $function$;
CREATE OR REPLACE FUNCTION public._has_functional_role(p_roles text[])
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  select exists (
    select 1
      from user_profile up
      join functional_assignment fa on fa.user_email = up.email
     where up.id = auth.uid()
       and (
         normalize_role(fa.assigned_role) = any(p_roles)
         or exists (
           select 1
             from jsonb_array_elements_text(coalesce(fa.additional_roles,'[]'::jsonb)) ar
            where normalize_role(ar) = any(p_roles)
         )
       )
  );
$function$;
CREATE OR REPLACE FUNCTION public.can_run_payout()
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT public._has_functional_role(ARRAY['app_manager','executive_director','office_manager']); $function$;
CREATE OR REPLACE FUNCTION public.has_finance_access()
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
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
CREATE OR REPLACE FUNCTION public.payments_ui_category_id(p_payment_type text)
 RETURNS uuid LANGUAGE sql STABLE SET search_path TO 'public'
AS $function$
  SELECT ec.id
    FROM expense_category ec
   WHERE ec.name = CASE p_payment_type
                     WHEN 'loan_advance'   THEN 'Worker Advances (Repayable)'
                     WHEN 'transportation' THEN 'Transportation'
                     ELSE 'Contract Labor'
                   END
     AND COALESCE(ec.active, true)
   ORDER BY ec.created_at
   LIMIT 1;
$function$;
CREATE OR REPLACE FUNCTION public.payments_ui_register_method(p_method text)
 RETURNS text LANGUAGE sql IMMUTABLE
AS $function$
  SELECT CASE p_method WHEN 'check' THEN 'live_check' WHEN 'ach' THEN 'ach' WHEN 'zelle' THEN 'zelle'
           WHEN 'cash' THEN 'cash' ELSE 'other' END;
$function$;
CREATE OR REPLACE FUNCTION public.payout_default_bank_account(p_llc_id text)
 RETURNS uuid LANGUAGE sql STABLE SET search_path TO 'public'
AS $function$
  SELECT (SELECT ba.id FROM bank_account ba WHERE ba.llc_id = p_llc_id AND ba.active LIMIT 1)
   WHERE (SELECT count(*) FROM bank_account ba WHERE ba.llc_id = p_llc_id AND ba.active) = 1; $function$;
CREATE OR REPLACE FUNCTION public.payout_rate_at_home()
 RETURNS TABLE(staff_id uuid, facility_id uuid, pay_rate numeric, rate_source text)
 LANGUAGE sql STABLE
AS $function$
WITH role_rate AS (
  SELECT sra.staff_id, sra.facility_id, max(sra.pay_rate) AS pay_rate
    FROM public.staff_role_assignment sra
   WHERE sra.status = 'active' AND sra.staff_id IS NOT NULL AND sra.facility_id IS NOT NULL
   GROUP BY sra.staff_id, sra.facility_id
)
SELECT st.id, f.id, COALESCE(rr.pay_rate, st.pay_rate),
       CASE WHEN rr.pay_rate IS NOT NULL THEN 'role_assignment' WHEN st.pay_rate IS NOT NULL THEN 'staff' END
  FROM public.staff st CROSS JOIN public.facility f
  LEFT JOIN role_rate rr ON rr.staff_id = st.id AND rr.facility_id = f.id
 WHERE (SELECT public.can_run_payout()) OR current_user = 'postgres';
$function$;

-- stand-ins (text only; no money)
create function public.payout_llc_label(p text) returns text language sql stable as
  $$ select coalesce((select name from public.llc where llc_id = p), p) $$;
create function public.payout_check_memo(w text, s date, e date, l text, n text, adm boolean) returns text language sql stable as
  $$ select w || ' - caregiver payout ' || to_char(s,'MM/DD/YYYY') || '-' || to_char(e,'MM/DD/YYYY') || ' - ' || public.payout_llc_label(l) $$;
create function public.staff_is_administrator(uuid) returns boolean language sql stable as $$ select false $$;
create function public.timecard_board_match(uuid, uuid, date) returns text language sql stable as $$ select 'match'::text $$;
create function public.payout_unsettled_days(s date, e date)
  returns table(staff_id uuid, llc_id text, facility_id uuid, service_date date, open_timecard boolean)
  language sql stable as $$ select null::uuid, null::text, null::uuid, null::date, false where false $$;
create function public.get_pay_period(d date default null) returns table(period_start date, period_end date)
  language sql stable as $$ select period_start, period_end from public.pay_period order by period_start desc limit 1 $$;

-- signed-in users reach the tables as on live (grants + the finance RLS on the money ledgers)
grant select, insert, update, delete on all tables in schema public to authenticated;
alter table public.check_register enable row level security;
alter table public.contractor_payment enable row level security;
create policy finance_all on public.check_register for all to authenticated using (public.has_finance_access()) with check (public.has_finance_access());
create policy finance_all on public.contractor_payment for all to authenticated using (public.has_finance_access()) with check (public.has_finance_access());
