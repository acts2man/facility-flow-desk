-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Rent is sometimes paid in 2 installments because Wells Fargo caps
-- outbound payments at $5,000 per day. Total rent lives on facility_lease;
-- the actual scheduled payments live here.

create table if not exists public.facility_lease_payment (
  id uuid primary key default gen_random_uuid(),
  lease_id uuid not null references public.facility_lease(id) on delete cascade,
  installment_number integer not null default 1,
  installment_label text,
  amount numeric(12,2) not null,
  due_day smallint,
  due_day_label text,
  autopay boolean not null default true,
  bank_memo text,
  paying_bank_label text,
  split_reason text,
  active boolean not null default true,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_flp_lease on public.facility_lease_payment(lease_id);

-- lease-level additions the updated Rent sheet requires
alter table public.facility_lease
  add column if not exists total_monthly_rent numeric(12,2),
  add column if not exists is_split_payment boolean not null default false,
  add column if not exists autopay boolean not null default false,
  add column if not exists payment_portal_url text,
  add column if not exists portal_login_email text,
  add column if not exists portal_login_notes text,
  add column if not exists paying_bank_label text,
  add column if not exists bank_memo text;

drop trigger if exists trg_facility_lease_payment_updated_at on public.facility_lease_payment;
create trigger trg_facility_lease_payment_updated_at before update on public.facility_lease_payment
  for each row execute function public.set_updated_at();

alter table public.facility_lease_payment enable row level security;
drop policy if exists facility_lease_payment_authenticated_all on public.facility_lease_payment;
create policy facility_lease_payment_authenticated_all on public.facility_lease_payment
  for all to authenticated using (true) with check (true);

notify pgrst, 'reload schema';
