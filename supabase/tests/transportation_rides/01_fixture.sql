-- Minimal shapes of the tables 20261013171758_transportation_rides_phase1.sql
-- touches or references (read from live 2026-10-13). Nothing here touches the
-- live database.
\set ON_ERROR_STOP on

create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create or replace function public.has_finance_access() returns boolean language sql stable as $$ select false $$;
create or replace function public.is_role_admin() returns boolean language sql stable as $$ select false $$;

create table public.vendor (
  id uuid primary key default gen_random_uuid(), name text not null, display_name text, legal_name text,
  dba_name text, is_1099 boolean default false, is_active boolean not null default true, w9_url text,
  w9_received_at date, staff_id uuid, tax_id_last4 text, notes text, created_by_user_id uuid, created_at timestamptz default now(),
  payee_type text, tax_id_type text);
-- Shapes the 1099 report (20261002194233, loaded by the script) and Phase 5 read.
create table public.staff (id uuid primary key default gen_random_uuid(), first_name text, last_name text,
  payout_llc_override text);  -- the paying-company override (live column); read by transport_ride_paying_llc()
create table public.audit_log (id uuid primary key default gen_random_uuid(), occurred_at timestamptz not null default now(),
  actor_id uuid, actor_email text, actor_name text, source text not null, event_category text not null, action text not null,
  entity_type text, entity_id text, resident_id text, field_changes jsonb, ip_address text, user_agent text, notes text);
create table public.facility (id uuid primary key, name text, llc_id text, home_number text);
create table public.llc (llc_id text primary key, name text, dba_name text);
insert into public.llc values ('LLC-0001', 'Oak LLC', null), ('LLC-0002', 'Elm LLC', null);
create table public.user_profile (id uuid primary key, email text, display_name text);
create table public.room (id uuid primary key, facility_id uuid references public.facility(id));
create table public.bed (id uuid primary key, room_id uuid references public.room(id));
create table public.resident (id uuid primary key, first_name text, last_name text, llc_id text, status text default 'active',
  discharge_date date, responsible_party_email text, is_soft_deleted boolean default false, assigned_facility_id uuid);
create table public.assignment (id uuid primary key, resident_id uuid, bed_id uuid references public.bed(id),
  start_date date, end_date date, status text, created_at timestamptz default now());
create table public.pni_transaction (id uuid primary key default gen_random_uuid(), resident_id uuid, llc_id text,
  txn_type text check (txn_type in ('deposit', 'purchase')), amount numeric check (amount >= 0),
  transaction_date date, description text, notes text, created_by_email text, reimbursable boolean default true,
  written_off_at timestamptz, check_group_id uuid, bank_transaction_id uuid,
  voided_at timestamptz, voided_by text, void_reason text, deleted_at timestamptz, deleted_by text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  constraint pni_transaction_llc_id_required check (nullif(btrim(llc_id), '') is not null or deleted_at is not null));
create table public.pni_statement (id uuid primary key default gen_random_uuid(), resident_id uuid not null,
  owed_amount numeric not null, statement_date date not null default current_date, status text not null default 'ready_to_send',
  transaction_ids uuid[] default '{}', sent_at timestamptz, created_at timestamptz not null default now());
-- Live body of pni_transaction_void_or_delete (read 2026-10-13).
CREATE OR REPLACE FUNCTION public.pni_transaction_void_or_delete(p_txn_id uuid, p_action text, p_reason text DEFAULT NULL::text, p_actor_email text DEFAULT NULL::text)
 RETURNS jsonb LANGUAGE plpgsql AS $function$
DECLARE
  v_txn pni_transaction%rowtype; v_touched_money boolean; v_on_sent_stmt boolean; v_draft_stmts uuid[];
BEGIN
  SELECT * INTO v_txn FROM pni_transaction WHERE id = p_txn_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'pni_transaction not found'); END IF;
  IF v_txn.voided_at IS NOT NULL THEN RETURN jsonb_build_object('ok', true, 'already', 'voided', 'txn_id', p_txn_id); END IF;
  IF v_txn.deleted_at IS NOT NULL THEN RETURN jsonb_build_object('ok', true, 'already', 'deleted', 'txn_id', p_txn_id); END IF;
  v_touched_money := (v_txn.check_group_id IS NOT NULL OR v_txn.bank_transaction_id IS NOT NULL);
  v_on_sent_stmt := EXISTS (SELECT 1 FROM pni_statement s WHERE s.sent_at IS NOT NULL AND p_txn_id::text = ANY (s.transaction_ids::text[]));
  SELECT COALESCE(array_agg(s.id), '{}') INTO v_draft_stmts FROM pni_statement s WHERE s.sent_at IS NULL AND p_txn_id::text = ANY (s.transaction_ids::text[]);
  IF p_action = 'delete' THEN
    IF v_touched_money OR v_on_sent_stmt THEN
      RETURN jsonb_build_object('ok', false, 'must_void', true, 'error', 'must void', 'touched_money', v_touched_money, 'on_sent_statement', v_on_sent_stmt);
    END IF;
    UPDATE pni_transaction SET deleted_at = now(), deleted_by = p_actor_email, updated_at = now() WHERE id = p_txn_id;
    RETURN jsonb_build_object('ok', true, 'action', 'deleted', 'txn_id', p_txn_id, 'affected_draft_statements', v_draft_stmts);
  ELSIF p_action = 'void' THEN
    UPDATE pni_transaction SET voided_at = now(), voided_by = p_actor_email, void_reason = p_reason, updated_at = now() WHERE id = p_txn_id;
    RETURN jsonb_build_object('ok', true, 'action', 'voided', 'txn_id', p_txn_id, 'on_sent_statement', v_on_sent_stmt, 'affected_draft_statements', v_draft_stmts);
  ELSE
    RETURN jsonb_build_object('ok', false, 'error', 'invalid action');
  END IF;
END; $function$;
create table public.bank_account (id uuid primary key default gen_random_uuid(), llc_id text, account_name text,
  active boolean default true);
create table public.expense_category (id uuid primary key default gen_random_uuid(), name text, code text,
  active boolean default true, reserve_class text, cost_scope text, reserve_smoothing_months integer,
  created_at timestamptz default now());
create table public.check_register (id uuid primary key default gen_random_uuid(), check_number text not null,
  bank_account_id uuid, llc_id text not null, vendor_id uuid, category_id uuid, amount numeric not null,
  check_date date not null, memo text, status text not null default 'outstanding', method text,
  allocations jsonb, check_type text not null default 'payment', created_by_user_id uuid,
  voided_at timestamptz, voided_reason text, disbursement_entry_id uuid, created_at timestamptz not null default now(),
  -- bank-rec match columns (live shape, 2026-10-17)
  matched_bank_transaction_id uuid, matched_at timestamptz, matched_by text);
create table public.contractor_payment (id uuid primary key default gen_random_uuid(), staff_id uuid, vendor_id uuid,
  llc_id text, facility_id uuid, period_start date, period_end date, pay_date date, method text, reference text,
  bank_account_id uuid, gross numeric, adjustments_total numeric default 0, loan_deduction numeric default 0,
  net_amount numeric, payment_type text default 'contractor_payout', taxable_1099 boolean default true,
  check_register_id uuid, status text default 'recorded', source text default 'manual', notes text, entered_by text,
  created_at timestamptz not null default now());  -- live column; the Paid tab orders by it
-- Payout gate + helpers as live (2026-10-16). The gate reads a session flag here.
create or replace function public.can_run_payout() returns boolean language sql stable as $$
  select coalesce(current_setting('test.can_run_payout', true), 'off') = 'on' $$;
create or replace function public.payments_ui_register_method(p_method text) returns text language sql immutable as $$
  select case p_method when 'check' then 'live_check' when 'ach' then 'ach' when 'zelle' then 'zelle'
         when 'cash' then 'cash' else 'other' end $$;
create or replace function public.payout_default_bank_account(p_llc_id text) returns uuid language sql stable as $$
  select (select ba.id from bank_account ba where ba.llc_id = p_llc_id and ba.active limit 1)
   where (select count(*) from bank_account ba where ba.llc_id = p_llc_id and ba.active) = 1 $$;
-- Live void cascade (2026-10-16): ONLY Payout Run checks (disbursement_entry_id
-- set) void their ledger row. Payments-UI checks do not — Phase 4 adds that for
-- transportation.
create or replace function public.tg_check_register_void_cascade() returns trigger language plpgsql as $$
begin
  if new.status = 'void' and coalesce(old.status, '') <> 'void' and new.disbursement_entry_id is not null then
    update contractor_payment set status = 'voided' where check_register_id = new.id and status <> 'voided';
  end if;
  return new;
end $$;
create trigger trg_check_register_void_cascade after update of status on public.check_register
  for each row execute function public.tg_check_register_void_cascade();
-- Shapes get_reserve_targets reads (empty here; only its definition is exercised).
create table public.facility_lease (facility_id uuid, total_monthly_rent numeric, monthly_rent numeric, status text);
create table public.facility_insurance_policy (facility_id uuid, premium_total numeric, is_active boolean);
create table public.facility_utility_account (facility_id uuid, typical_amount numeric, status text);
create table public.bank_transaction (id uuid primary key, transaction_date date);
create table public.transaction_allocation (bank_transaction_id uuid, facility_id uuid, expense_category_id uuid, amount numeric);
create table public.bed_lease_monthly_owed (facility_id uuid, month date, owed numeric);
create table public.bank_statement_balance (bank_account_id uuid, closing_balance numeric, period_end date);
create table public.resident_transportation (
  id uuid primary key default gen_random_uuid(), resident_id uuid, appointment_date date, destination text,
  status text default 'scheduled', notes text, transport_type text not null default 'motivecare',
  private_company text, private_company_other text);

insert into public.vendor (id, name, display_name, is_1099, w9_url, staff_id, created_at) values
  ('00000000-0000-0000-0000-00000000a001', 'Gina Walker', 'Gina Walker', true, null, null, '2026-01-01'),
  ('00000000-0000-0000-0000-00000000a002', 'Timoci Nakalevu', 'Timoci Nakalevu', true, null,
   '00000000-0000-0000-0000-00000000f001', '2026-01-01'),
  ('00000000-0000-0000-0000-00000000a003', 'COMPASS CARE RIDES LLC', 'COMPASS CARE RIDES LLC', true, null, null, '2025-01-01'),
  ('00000000-0000-0000-0000-00000000a004', 'Has W9', 'Has W9', true, 'https://x/w9.pdf', null, '2026-01-01'),
  ('00000000-0000-0000-0000-00000000a005', 'Bob Driver', 'Bob Driver', false, null, null, '2026-01-01');
-- Live shape: the real Compass payee is an individual's vendor row whose LEGAL
-- name is the LLC and which carries the tax id; an older, empty duplicate
-- carries the LLC as its display name. The tax-id row must win.
insert into public.vendor (id, name, display_name, legal_name, dba_name, is_1099, tax_id_last4, created_at) values
  ('00000000-0000-0000-0000-00000000a006', 'Goutham Rattu', 'Goutham Rattu', 'Compass Care Rides LLC',
   'Compass Care Rides', true, '1234', '2026-05-30');

insert into public.facility values
  ('00000000-0000-0000-0000-0000000000f1', 'Oak', 'LLC-0001'),
  ('00000000-0000-0000-0000-0000000000f2', 'Elm', 'LLC-0002');
insert into public.room values
  ('00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-0000000000f1'),
  ('00000000-0000-0000-0000-000000000102', '00000000-0000-0000-0000-0000000000f2');
insert into public.bed values
  ('00000000-0000-0000-0000-0000000001a1', '00000000-0000-0000-0000-000000000101'),
  ('00000000-0000-0000-0000-0000000001b1', '00000000-0000-0000-0000-000000000102');
insert into public.resident values
  ('00000000-0000-0000-0000-0000000002e1', 'Ann', 'Moved', 'LLC-0009'),
  ('00000000-0000-0000-0000-0000000002e2', 'Ned', 'NoBed', 'LLC-0007');
insert into public.resident (id, first_name, last_name, llc_id) values
  ('00000000-0000-0000-0000-0000000002e3', 'Lia', 'NoLlc', null);
insert into public.user_profile values ('00000000-0000-0000-0000-0000000004a1', 'rsc@example.com', null);
insert into public.bank_account (id, llc_id, account_name) values
  ('00000000-0000-0000-0000-00000000b001', 'LLC-0002', 'Elm Operating'),
  ('00000000-0000-0000-0000-00000000b002', 'LLC-0001', 'Oak Operating');
insert into public.expense_category (name, code, reserve_class, cost_scope) values
  ('Transportation', '240', 'reserve', 'facility'), ('Reimbursable - Resident', '960', 'exclude', null),
  ('Contract Labor', '320', 'reserve', 'facility');
-- Ann: Oak until Oct 10, Elm from Oct 11.
insert into public.assignment values
  ('00000000-0000-0000-0000-0000000003a1', '00000000-0000-0000-0000-0000000002e1', '00000000-0000-0000-0000-0000000001a1',
   '2026-01-01', '2026-10-10', 'completed', '2026-01-01'),
  ('00000000-0000-0000-0000-0000000003a2', '00000000-0000-0000-0000-0000000002e1', '00000000-0000-0000-0000-0000000001b1',
   '2026-10-11', null, 'active', '2026-10-11');

insert into public.resident_transportation (id, resident_id, appointment_date, transport_type) values
  ('00000000-0000-0000-0000-0000000009a1', '00000000-0000-0000-0000-0000000002e1', '2026-09-01', 'motivecare');
