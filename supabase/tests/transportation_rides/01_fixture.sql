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
  w9_received_at date, staff_id uuid, tax_id_last4 text, notes text, created_by_user_id uuid, created_at timestamptz default now());
create table public.facility (id uuid primary key, name text, llc_id text, home_number text);
create table public.llc (llc_id text primary key, name text, dba_name text);
create table public.user_profile (id uuid primary key, email text);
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
create table public.contractor_payment (id uuid primary key default gen_random_uuid(), vendor_id uuid, llc_id text,
  net_amount numeric);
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
insert into public.user_profile values ('00000000-0000-0000-0000-0000000004a1', 'rsc@example.com');
-- Ann: Oak until Oct 10, Elm from Oct 11.
insert into public.assignment values
  ('00000000-0000-0000-0000-0000000003a1', '00000000-0000-0000-0000-0000000002e1', '00000000-0000-0000-0000-0000000001a1',
   '2026-01-01', '2026-10-10', 'completed', '2026-01-01'),
  ('00000000-0000-0000-0000-0000000003a2', '00000000-0000-0000-0000-0000000002e1', '00000000-0000-0000-0000-0000000001b1',
   '2026-10-11', null, 'active', '2026-10-11');

insert into public.resident_transportation (id, resident_id, appointment_date, transport_type) values
  ('00000000-0000-0000-0000-0000000009a1', '00000000-0000-0000-0000-0000000002e1', '2026-09-01', 'motivecare');
