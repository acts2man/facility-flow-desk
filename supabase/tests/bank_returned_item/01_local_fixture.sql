-- Minimal stand-ins for the live objects bank_record_returned_item reads or writes, for a
-- throwaway PostgreSQL cluster (scripts/verify-bank-returned-item-sql.sh). Column names
-- follow live (read 2026-12-26). The real code_transaction, is_company_level_coding,
-- record_returned_payment and returned_payment_event come from their own migrations,
-- loaded after this file. Nothing here runs on live.
create role anon; create role authenticated; create role service_role;
set check_function_bodies = off;

create schema auth;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create function auth.role() returns text language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.role', true), '') $$;

create table llc (llc_id text primary key, status text default 'active', company_level_coding_only boolean default false);
create table facility (id uuid primary key, llc_id text, name text);
create table resident (id uuid primary key, first_name text, last_name text);
create table user_profile (id uuid primary key, email text, role text);
create table payer_alias (id uuid primary key, collections_track text);

create table expense_category (
  id uuid primary key default gen_random_uuid(), name text not null, code text, parent_id uuid,
  is_1099_reportable boolean not null default false, active boolean not null default true, notes text,
  legacy_base44_id text, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  account_type text not null default 'expense', allow_refund_coding boolean not null default false,
  reserve_class text, cost_scope text, reserve_smoothing_months int);

create table bank_transaction (
  id uuid primary key default gen_random_uuid(), bank_account_id uuid, llc_id text, facility_id uuid,
  transaction_date date, amount numeric, direction text, description text, vendor_name text,
  payee_vendor_id uuid, category_id uuid, check_number text, status text default 'pending_coding',
  notes text, has_matched_payments boolean default false, source text default 'csv', pending boolean default false,
  created_at timestamptz default now(), updated_at timestamptz default now());

create table transaction_allocation (
  id uuid primary key default gen_random_uuid(), bank_transaction_id uuid references bank_transaction(id),
  facility_id uuid, expense_category_id uuid, resident_id uuid, staff_id uuid, amount numeric, notes text,
  legacy_base44_id text, created_at timestamptz default now());

create table accounting_invoice (
  id uuid primary key default gen_random_uuid(), number text, resident_id uuid, payer_alias_id uuid,
  subtotal numeric(12,2), total numeric(12,2), amount_paid numeric(12,2) default 0, credits_applied numeric(12,2) default 0,
  write_offs_applied numeric(12,2) default 0, balance numeric(12,2), status text,
  period_start date, period_end date, due_date date, is_soft_deleted boolean default false, voided_at timestamptz,
  llc_id text, facility_id uuid, late_fee_applied boolean default false, last_edited_at timestamptz,
  delivery_status text, scheduled_send_at timestamptz, delivered_at timestamptz, created_at timestamptz default now());

create table accounting_payment (
  id uuid primary key default gen_random_uuid(), llc_id text, facility_id uuid, invoice_id uuid,
  resident_id uuid, amount numeric(12,2), payment_date date, method text, reference_number text,
  status text default 'completed', notes text, cascaded_from_payment_id uuid, cascade_reduced boolean default false,
  payment_kind text default 'care', bank_transaction_id uuid, is_soft_deleted boolean default false,
  soft_deleted_at timestamptz, soft_deleted_by text, soft_deleted_reason text, created_at timestamptz default now());

create table bank_payment_match (
  id uuid primary key default gen_random_uuid(), bank_transaction_id uuid not null, payment_id uuid not null,
  amount_applied numeric not null, match_method text not null default 'manual', matched_by text,
  matched_at timestamptz not null default now());
create table pni_transaction (id uuid primary key default gen_random_uuid(), bank_transaction_id uuid,
  voided_at timestamptz, deleted_at timestamptz);
create table invoice_line_item (id uuid primary key default gen_random_uuid(), invoice_id uuid, resident_id uuid,
  description text, charge_type text, quantity numeric, unit_price numeric, amount numeric, period_start date, period_end date);
create table billing_audit_log (id uuid primary key default gen_random_uuid(), resident_id text, entity_type text,
  entity_id text, action text, field_changes text, performed_by text, performed_at timestamptz, notes text,
  legacy_base44_id text, created_at timestamptz default now(), performed_by_email text, performed_by_id uuid);
create table collection_case (id uuid primary key, resident_id uuid);
create table collection_payment_plan (id uuid primary key, collection_case_id uuid, status text);
create table billing_flag (id uuid primary key, name text);
create table resident_billing_flag (resident_id uuid, billing_flag_id uuid, dismissed_at timestamptz);

-- Gate stand-in: a billing/finance seat is a user_profile with role 'money'.
create function can_use_billing_money_tables() returns boolean language sql stable as
  $$ select exists (select 1 from user_profile where id = auth.uid() and role = 'money') $$;
create function can_write_billing_data() returns boolean language sql stable as
  $$ select can_use_billing_money_tables() $$;
create function effective_actor_uuid(p_uid uuid default null) returns uuid language sql stable as $$ select p_uid $$;

-- Live bodies (read 2026-12-26).
create function money_rpc_caller_ok(p_scope text) returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select case
    when auth.uid() is not null then
      case p_scope
        when 'money' then coalesce(public.can_use_billing_money_tables(), false)
        when 'write' then coalesce(public.can_write_billing_data(), false)
        else false
      end
    else coalesce(auth.role(), '') = 'service_role'
         or session_user in ('postgres', 'supabase_admin')
  end;
$$;
create function payment_cascade_total(p_payment_id uuid) returns numeric language sql stable as $$
  select coalesce(p.amount, 0)
       + case when p.cascaded_from_payment_id is null
                   and coalesce(p.cascade_reduced, false)
              then coalesce((select sum(c.amount)
                               from public.accounting_payment c
                              where c.cascaded_from_payment_id = p.id
                                and not coalesce(c.is_soft_deleted, false)
                                and coalesce(c.status, '') <> 'reversed'), 0)
              else 0 end
    from public.accounting_payment p
   where p.id = p_payment_id
$$;
