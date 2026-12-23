-- Throwaway-cluster stand-ins for the live objects the Plaid migrations touch. NOT for live.
create extension if not exists pgcrypto;
do $$ begin
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
exception when duplicate_object then null; end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as
$$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;

create schema vault;
create table vault.secrets (id uuid primary key default gen_random_uuid(), name text unique, secret text, description text);
create view vault.decrypted_secrets as select id, name, secret as decrypted_secret, description from vault.secrets;
create function vault.create_secret(p_secret text, p_name text default null, p_desc text default '') returns uuid
language sql as $$ insert into vault.secrets(name, secret, description) values (p_name, p_secret, p_desc) returning id $$;
create function vault.update_secret(p_id uuid, p_secret text) returns void
language sql as $$ update vault.secrets set secret = p_secret where id = p_id $$;

grant usage on schema public to anon, authenticated, service_role;

create table public.user_profile (id uuid primary key, role text, is_active boolean);
create function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
create function public.is_exec() returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select exists (select 1 from user_profile up where up.id = auth.uid() and up.is_active and up.role = 'admin') $$;
-- stand-in: a finance seat is role 'finance' in this fixture
create function public.can_use_billing_money_tables() returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select exists (select 1 from user_profile up where up.id = auth.uid() and up.is_active and up.role in ('admin','finance')) $$;

create table public.bank_account (id uuid primary key default gen_random_uuid(), llc_id text, bank_name text, last_four text,
  account_name text, account_type text, plaid_connected boolean default false, active boolean default true);
create table public.bank_transaction (
  id uuid primary key default gen_random_uuid(), bank_account_id uuid, llc_id text, facility_id uuid,
  transaction_date date not null, amount numeric not null, direction text not null, description text not null,
  vendor_name text, payee_vendor_id uuid, category_id uuid, check_number text, card_last_four text, receipt_url text,
  statement_month text, status text not null default 'pending_coding', notes text, import_batch_id text,
  legacy_base44_id text, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  has_matched_payments boolean not null default false, import_seq integer not null default 0);
grant select, insert, update, delete on public.bank_transaction, public.bank_account to authenticated;
grant all on public.bank_transaction, public.bank_account, public.user_profile to service_role;

insert into public.user_profile values
  ('00000000-0000-0000-0000-0000000000a1','admin',true),
  ('00000000-0000-0000-0000-0000000000f1','finance',true),
  ('00000000-0000-0000-0000-0000000000c1','staff',true);
insert into public.bank_account (id, llc_id, bank_name, last_four) values
  ('11111111-1111-1111-1111-111111111111','LLC-0001','Wells Fargo','2233'),
  ('22222222-2222-2222-2222-222222222222','LLC-0013','Chase','3809'),
  ('44444444-4444-4444-4444-444444444444','LLC-0008','Chase','3557');
-- manual rows: two identical same-day charges, one deposit, one older row
insert into public.bank_transaction (bank_account_id, llc_id, transaction_date, amount, direction, description, status, category_id, notes, import_seq) values
  ('11111111-1111-1111-1111-111111111111','LLC-0001','2026-12-22',25.00,'debit','PURCHASE AUTHORIZED ON 12/21 SAFEWAY CARD 1234','coded', gen_random_uuid(),'coded by Desiree',0),
  ('11111111-1111-1111-1111-111111111111','LLC-0001','2026-12-22',25.00,'debit','PURCHASE AUTHORIZED ON 12/21 SAFEWAY CARD 1234','pending_coding', null, null,1),
  ('11111111-1111-1111-1111-111111111111','LLC-0001','2026-12-22',500.00,'credit','MOBILE DEPOSIT','pending_coding', null, null,0),
  ('11111111-1111-1111-1111-111111111111','LLC-0001','2026-12-10',80.00,'debit','OLD ROW','coded', null, null,0);
