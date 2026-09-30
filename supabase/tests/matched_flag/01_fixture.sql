-- Minimal shapes of the four tables 20260930182100_sync_has_matched_payments.sql
-- touches (only the columns it reads or writes), plus the Supabase roles its
-- REVOKEs name. Nothing here touches the live database.
\set ON_ERROR_STOP on

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
end $$;

create table public.bank_transaction (
  id uuid primary key,
  status text not null default 'pending_coding',
  has_matched_payments boolean not null default false,
  updated_at timestamptz
);
create table public.bank_payment_match (
  id uuid primary key default gen_random_uuid(),
  bank_transaction_id uuid,
  payment_id uuid
);
create table public.accounting_payment (
  id uuid primary key,
  bank_transaction_id uuid,
  is_soft_deleted boolean
);
create table public.pni_transaction (
  id uuid primary key,
  bank_transaction_id uuid,
  voided_at timestamptz,
  deleted_at timestamptz
);

-- d1..d6 deposits. d5 is the "drifted TRUE, linked via accounting_payment"
-- shape (flag already true, link already there before the migration); d6 is
-- the "drifted FALSE, bank_payment_match row exists" shape. Neither may be
-- touched by the migration itself — it must not rebuild existing values.
insert into public.bank_transaction (id, status, has_matched_payments) values
  ('00000000-0000-0000-0000-0000000000d1', 'pending_coding', false),
  ('00000000-0000-0000-0000-0000000000d2', 'pending_coding', false),
  ('00000000-0000-0000-0000-0000000000d3', 'pending_coding', false),
  ('00000000-0000-0000-0000-0000000000d4', 'pending_coding', false),
  ('00000000-0000-0000-0000-0000000000d5', 'reconciled',     true),
  ('00000000-0000-0000-0000-0000000000d6', 'pending_coding', false),
  ('00000000-0000-0000-0000-0000000000d7', 'reconciled',     true);
insert into public.accounting_payment (id, bank_transaction_id) values
  ('00000000-0000-0000-0000-0000000000a5', '00000000-0000-0000-0000-0000000000d5');
insert into public.bank_payment_match (bank_transaction_id, payment_id) values
  ('00000000-0000-0000-0000-0000000000d6', '00000000-0000-0000-0000-0000000000a6');
