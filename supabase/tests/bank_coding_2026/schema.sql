create extension if not exists pgcrypto;
create table llc (llc_id text primary key, status text, company_level_coding_only boolean default false);
create table facility (id uuid primary key, llc_id text);
create table expense_category (id uuid primary key, code text, account_type text, allow_refund_coding boolean default false);
create table bank_transaction (id uuid primary key, llc_id text, amount numeric, direction text, status text, has_matched_payments boolean default false, vendor_name text, payee_vendor_id uuid, updated_at timestamptz);
create table accounting_payment (id uuid primary key, llc_id text, amount numeric, bank_transaction_id uuid, is_soft_deleted boolean default false, cash_not_deposited boolean default false, updated_at timestamptz);
create table pni_transaction (id uuid primary key, amount numeric, bank_transaction_id uuid, written_off_at timestamptz, voided_at timestamptz, deleted_at timestamptz, txn_type text, cash_not_deposited boolean);
create table bank_payment_match (bank_transaction_id uuid);
create table transaction_allocation (id uuid primary key default gen_random_uuid(), bank_transaction_id uuid not null, facility_id uuid, expense_category_id uuid, resident_id uuid, staff_id uuid, amount numeric not null, notes text, created_at timestamptz not null default now());
create function set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
create function bank_transaction_is_linked(p_id uuid) returns boolean language sql stable as $$
  SELECT p_id IS NOT NULL AND (EXISTS (SELECT 1 FROM public.bank_payment_match m WHERE m.bank_transaction_id = p_id)
    OR EXISTS (SELECT 1 FROM public.accounting_payment ap WHERE ap.bank_transaction_id = p_id AND COALESCE(ap.is_soft_deleted, false) = false)
    OR EXISTS (SELECT 1 FROM public.pni_transaction pt WHERE pt.bank_transaction_id = p_id AND pt.voided_at IS NULL AND pt.deleted_at IS NULL)); $$;
create function trg_guard_has_matched_payments() returns trigger language plpgsql as $$ BEGIN NEW.has_matched_payments := public.bank_transaction_is_linked(NEW.id); RETURN NEW; END; $$;
create trigger trg_bank_transaction_updated before update on bank_transaction for each row execute function set_updated_at();
create trigger trg_bt_guard_matched_flag before update on bank_transaction for each row execute function trg_guard_has_matched_payments();
create function is_company_level_coding(p_llc_id text) returns boolean language sql stable as $$
  SELECT EXISTS (SELECT 1 FROM llc l WHERE l.llc_id = p_llc_id AND (l.company_level_coding_only OR (l.status = 'active' AND NOT EXISTS (SELECT 1 FROM facility f WHERE f.llc_id = l.llc_id)))); $$;
create table vendor (id uuid primary key, name text, display_name text, legal_name text, dba_name text);
