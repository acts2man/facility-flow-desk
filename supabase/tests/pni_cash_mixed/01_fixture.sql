-- Disposable PostgreSQL-only fixture. Never connects to the production CRM.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;

create table public.pni_transaction (
  id uuid primary key,
  llc_id text,
  txn_type text not null,
  amount numeric(12,2) not null,
  cash_not_deposited boolean not null default false,
  cash_taken_by text,
  cash_disposition text,
  voided_at timestamptz,
  deleted_at timestamptz,
  written_off_at timestamptz,
  bank_transaction_id uuid,
  check_group_id uuid
);
create table public.cash_allocation_rule (
  id uuid primary key,
  recipient_name text not null,
  recipient_staff_id uuid,
  pct numeric(8,2) not null,
  payout_type text not null,
  payout_class text not null,
  sort_order integer not null,
  active boolean not null default true,
  effective_from date not null,
  effective_to date
);
create table public.payment_allocation (
  id bigint generated always as identity primary key,
  pni_transaction_id uuid references public.pni_transaction(id) on delete cascade,
  payment_id uuid,
  recipient_name text not null,
  recipient_staff_id uuid,
  amount numeric(12,2) not null,
  pct numeric(8,2),
  payout_type text,
  payout_class text,
  source text,
  rule_id uuid,
  created_at timestamptz default now(),
  constraint parent_one check (num_nonnulls(pni_transaction_id,payment_id)=1),
  unique(pni_transaction_id,recipient_name)
);
insert into public.cash_allocation_rule
(id,recipient_name,recipient_staff_id,pct,payout_type,payout_class,sort_order,active,effective_from)
values
('11111111-1111-4111-8111-111111111111','Synthetic A',null,50,'owner_draw','B',1,true,'2020-01-01'),
('22222222-2222-4222-8222-222222222222','Synthetic B',null,50,'1099','B',2,true,'2020-01-01');
